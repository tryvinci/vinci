"""Render a shot through the Vinci runtime: a keyframe still, a video, or the dialogue audio.

The spec says what to make, not how (SPEC.md, Overview). This module is Vinci's "how":
it turns a resolved shot into a prompt plus reference images (or one speech request per
dialogue line), runs an inline workflow on the local runtime (demo mode costs $0), and
writes take files with provenance.
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import math
import mimetypes
import os
import re
import subprocess
import tempfile
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from vinci_olf.explain import save_inputs
from vinci_olf.layout import shot_plan, slot_place
from vinci_olf.project import OlfError, Project, own_fields, read, sheets_of, write
from vinci_olf.qa import palette_check, palettes
from vinci_olf.resolve import from_keyframe, hash_view, inputs_hash, people, resolve

log = logging.getLogger(__name__)
REF_LIMIT = 8  # same cap as Studio Library refs
EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "audio/wav": "wav",
    "audio/mpeg": "mp3",
}
PREFERENCES = ("cheapest", "fastest", "quality")
KINDS = ("keyframe", "video", "audio")
LINE_GAP = 0.3  # seconds of silence between dialogue lines in an audio take
MAX_VARIATIONS = 4  # keyframes one render can draw
# The camera fields an engine move reads; `canvas` lets a pan use the room of a larger drawing.
MOVE_KEYS = ("move", "direction", "amount", "ease", "hold_start", "hold_end", "center", "canvas")
SOFT = 1.25  # an engine move that enlarges the keyframe more than this gets a note
LOCAL = "local:ffmpeg:v1"  # the runtime's model ID for a local media job
# Extension keys that would change a core field (SPEC.md, Extensions, rule 4): the clip length
# and the number of outputs. The engine sets these, and the price check could not see them.
RESERVED = frozenset(
    {
        "duration",
        "seconds",
        "num_frames",
        "n",
        "num_images",
        "num_outputs",
        "num_videos",
        "batch_size",
    }
)


def references(view: dict[str, Any], again: bool = False) -> list[str]:
    """Pick reference images in priority order: characters, props, location, style.

    Each node sends the first as ``image`` and all of them as ``image_urls``. Models that take
    several (fal, Higgsfield, Wavespeed's Seedream and Nano Banana Pro edit routes) read all.
    ``again``: the shot starts from its finished picture in another format (``films.again``), so
    that one is the first, also for a model that takes one.
    """
    refs: list[str] = []
    for char in view.get("characters") or []:
        # A form's front view shows the chosen look; else every whole sheet of the character.
        front = ((char.get("form") or {}).get("views") or {}).get("front")
        refs += [front] if front else sheets_of(char) or _leaves(char.get("references"))[:1]
    for prop in view.get("props") or []:
        refs += _leaves(prop.get("references"))[:1]
    refs += _leaves((view.get("location") or {}).get("references"))[:1]
    refs += _leaves((view.get("style") or {}).get("references"))
    # The pill frame goes last, inside the cap: it places the cast (author.add_storyboard).
    board = _leaves((view.get("control") or {}).get("storyboard"))[:1]
    rest = [r for r in dict.fromkeys(refs) if r not in board][: REF_LIMIT - len(board)]
    return board + rest if again else rest + board


def _leaves(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value] if value.startswith("asset/") else []
    items = (
        list(value.values())
        if isinstance(value, dict)
        else value
        if isinstance(value, list)
        else []
    )
    return [leaf for item in items for leaf in _leaves(item)]


def prompt(
    view: dict[str, Any],
    kind: str,
    plan: dict[str, Any] | None = None,
    *,
    from_frame: bool = False,
    staging: dict[str, str] | None = None,
) -> str:
    """Write a model-agnostic prompt from a resolved shot.

    Args:
        view: The resolved shot.
        kind: ``keyframe`` (blocks: ``_keyframe_words``) or ``video``.
        plan: The shot's pills (``layout.shot_plan``): a keyframe prompt says who stands where.
        from_frame: A video that starts from a picture (the keyframe) gets motion blocks
            (``_video_words``); with no picture it gets the whole shot in words.
        staging: A keyframe layout from a scene lab try (``scene_lab.layout_words``): what its
            grey shapes stand for, and the camera in numbers.
    """
    if kind == "keyframe":
        return _keyframe_words(view, plan, staging or {})
    if kind == "video" and (view.get("camera") or {}).get("render") == "reference":
        return _reference_words(view, plan, staging or {})
    if from_frame:
        return _video_words(view)
    cam = view.get("camera") or {}
    parts = [_shot_words(cam, kind), view.get("description"), _template_words(view, "prompt")]
    parts += [*_cast_lines(view), *_place_lines(view), _style_words(view)]
    parts.append(f"Mood: {view['mood']}" if view.get("mood") else None)
    names = {c["id"]: c.get("name", c["id"]) for c in view.get("characters") or []}
    lines = view.get("dialogue") or []
    if lines and all(line["speaker"] not in names for line in lines):
        parts.append("Nobody in the picture speaks")
    for line in lines:
        # No name for a voice from outside the picture: a name draws the person.
        who = names.get(line["speaker"], "A voice from outside the picture")
        delivery = f" ({line['delivery']})" if line.get("delivery") else ""
        parts.append(f'{who}{delivery} says: "{line["line"]}"')
    return " ".join(_sentence(str(x)) for x in parts if x)


def _staging(p: Project, shot: str) -> dict[str, str]:
    """The scene lab's words for the shot's keyframe layout (``scene_lab.layout_words``). When the
    layout is a finished picture, the one of this shot in another format (``films.again``), only
    ``again``: the format of the film."""
    from vinci_olf.scene_lab import layout_words

    board = _leaves((p.docs[shot].data.get("control") or {}).get("storyboard"))[:1]
    entry = p.lock.get(board[0]) if board else None
    if isinstance(entry, dict) and str(entry.get("uri") or "").startswith("takes/"):
        return {"again": str(p.defaults(shot.split("/")[0]).get("aspect") or "16:9")}
    return layout_words(p, shot)


def _shot_words(cam: dict[str, Any], kind: str = "keyframe") -> str:
    words = [f"{cam.get('framing', 'medium')} shot"]
    words += [f"{cam['angle']} angle"] if cam.get("angle") else []
    words += [f"{cam['lens']} lens"] if cam.get("lens") else []
    if kind == "video" and cam.get("move"):
        words.append(" ".join(filter(None, [cam["move"], cam.get("direction")])))
    return ", ".join(words).replace("_", " ").capitalize()


def _cast_lines(view: dict[str, Any]) -> list[str]:
    """Each character's look: description, form, outfit and the shot's blocking."""
    blocking, out = view.get("blocking") or {}, []
    for char in view.get("characters") or []:
        outfit = (char.get("outfit") or {}).get("description")
        looks = [char.get("description"), (char.get("form") or {}).get("description")]
        looks += [f"Wearing: {outfit}" if outfit else None, blocking.get(char["id"])]
        out.append(f"{char.get('name', char['id'])}: " + " ".join(_sentence(x) for x in looks if x))
    return out


def _place_lines(view: dict[str, Any]) -> list[str]:
    out = [f"Prop: {prop.get('description')}" for prop in view.get("props") or []]
    if loc := view.get("location"):
        variant = f", {loc['variant']}" if loc.get("variant") else ""
        out += [f"Location: {loc.get('name')}{variant}", loc.get("description")]
    return out


def _style_words(view: dict[str, Any]) -> str | None:
    look = (view.get("style") or {}).get("look")
    if not look:
        return None
    pairs = (f"{k} {', '.join(v) if isinstance(v, list) else v}" for k, v in look.items())
    return "Style: " + "; ".join(pairs)


# The picture of the same shot in another format of the film (``films.again``).
AGAIN = (
    "Image {n} is this same moment, finished, in another picture format. Draw it again for a "
    "{shape} picture: the same people in the same clothes and poses, the same place and things, "
    "the same light, colours and drawing. Compose it anew, so that what matters fills the new "
    "shape: move the camera, and show more of the place where the picture needs it. Never crop "
    "image {n}, never put it in a frame, and add no bars and no borders"
)
SHAPES = {"9:16": "tall 9:16", "16:9": "wide 16:9", "1:1": "square 1:1"}
# How to read the 3D pill frame of ``control.storyboard`` (``author.add_storyboard``): the sketch
# route of github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5 (MIT), for a still.
BOARD = (
    "Image {n} is a 3D layout render, not a picture of the scene: a plain grey clay set in which "
    "each person is replaced by {pin}, as tall as they are and "
    "standing where they stand, with a round white dot on the {head} on the side they face. Read "
    "from it only how the shot is framed, where each person stands, how large they are in the "
    "frame and which way they face: a dot in the middle of the {head} faces the viewer, a dot at "
    "its edge is a profile, and no dot is a person seen from behind. Each pin becomes the person "
    "it stands for and has no pose of its own, so every pose comes from these words. Never draw "
    "a pin, a stripe, the white dot, the grey clay or the bare floor: build the real place from "
    "the description. The stripe colors only say who is who: no clothing, skin, prop or surface "
    "takes those colors or stripes"
)


def _keyframe_words(
    view: dict[str, Any], plan: dict[str, Any] | None, staging: dict[str, str]
) -> str:
    """The keyframe prompt in blocks: Goal, References, People and place, Camera, Look, Keep.

    The blocks follow the previs prompts of
    github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5 (MIT; docs/prompt-anatomy.md):
    each reference image has one narrow role, each pin is named by its stripes and becomes its
    person, and the words carry every pose and the whole place.

    Bug (COREPRODUC-671 and 673, Lamp Oil e01/s03 sh030 and sh040; 4 of 5 tries): an
    over-the-shoulder keyframe drew a second, whole copy of a character. The prompt described
    each character in full, gave the sheets (four views of one person) no role and sent no layout.
    """
    from vinci_olf.layout import STRIPES

    cam = view.get("camera") or {}
    cast = [c for c in view.get("characters") or [] if isinstance(c, dict)]
    names = {c["id"]: str(c.get("name", c["id"])) for c in cast}
    look = (view.get("style") or {}).get("look") or {}
    medium = str(look.get("medium") or "illustration")
    again = staging.get("again")  # a finished picture, and no pins
    board = bool(_leaves((view.get("control") or {}).get("storyboard"))) and not again
    pills = sorted(
        (x for x in (plan or {}).get("start") or [] if x.get("id") in names and 0 <= x["x"] <= 1),
        key=lambda x: x["x"],
    )  # who is in the frame when the shot starts, from left to right
    people: list[Any] = []
    if names:
        count = len(pills) if plan else len(names)  # `start: []`: nobody is in frame yet
        people.append(
            "No person is in the picture: the shot starts on the empty place"
            if not count
            else f"Exactly {count} {'person is' if count == 1 else 'people are'} in the picture, "
            + ("one time only" if count == 1 else "each one time only")
        )
    for pill in pills:
        who, place = names[pill["id"]], _pill_place(pill)
        stripe = STRIPES.get(str(pill.get("color")), ("", "grey"))[1]
        people.append(
            f"The {stripe}-and-black striped pin is {who}: {place}"
            if board
            else f"{who} is {place}"
        )
    people += [*_cast_lines(view), *_place_lines(view)]
    if view.get("location"):
        people.append("Build the real place from these words, with real materials and wear")
    if board:  # a frame from a scene lab try: its grey shapes by name, its camera in numbers
        people.append(staging.get("shapes"))
    camera = [_shot_words(cam), _template_words(view, "keyframe")]
    camera.append(staging.get("camera") if board else None)
    if len(pills) > 1:
        order = ", then ".join(names[x["id"]] for x in pills)
        camera.append(f"From left to right: {order}, as on their side of the scene's line")
    keep = (
        "Keep each person's face, hair and clothing as in their sheet, each person one time "
        "only, who stands on which side, and the light of the scene"
    )
    blocks: list[tuple[str, list[Any]]] = [
        (
            "Goal",
            [
                f"One {medium} keyframe, a single still picture",
                # The keyframe is the first frame of its clip or engine move: a description that
                # tells an action ("then the wick catches") must not be drawn finished.
                "It is the first frame of the shot: draw the moment the shot starts",
                view.get("description"),
            ],
        ),
        ("References", _reference_roles(view, names, staging.get("pin", "pin"), again)),
        ("People and place", people),
        ("Camera", camera),
        ("Look", [_style_words(view), f"Mood: {view['mood']}" if view.get("mood") else None]),
        ("Keep", [keep] if names else []),
    ]
    return "\n\n".join(
        f"{title}: " + " ".join(_sentence(str(x)) for x in words if x)
        for title, words in blocks
        if any(words)
    )


# The first line of a reference render, after the bridge's line of the blockout editor
# (github.com/cbunseng/seedance-blockout-editor-private, DRAFT-FLOW.md, Apache-2.0).
BLOCKOUT = (
    "@Video1 is a coarse 3D blockout of this exact shot, a rough previs: a plain grey clay set "
    "in which each person is a striped pin. Follow its motion exactly, second by second: the "
    "same camera path, speed, height, angles, turns, lens and timing, and every person in the "
    "same place, size and facing at the same moment, moving when their pin moves. The pictures "
    "only show what things look like, never the camera, the framing or the timing"
)
REFERENCE_KEYS = ("reference_videos", "reference_images")  # the inputs of a reference render
REFERENCE_IMAGES = 9  # pictures a Seedance reference render takes


def _reference_words(
    view: dict[str, Any], plan: dict[str, Any] | None, staging: dict[str, str]
) -> str:
    """The prompt of a reference video render (``camera.render: reference``, COREPRODUC-732),
    in the blocks of the blockout editor's camera skill (skills/camera-control/references/
    prompt-blocks.md): Goal, References, People and place, Camera, Look, Keep. Its three
    realism lines are in: each grey shape becomes its real object, the stripes only label
    people, and the look is the show's, never grey clay. From a scene lab try, the Camera block
    gets each person's measured size and place, and the Action block names each move
    (``scene_lab.layout_words``, COREPRODUC-741: the pin carries no body, so a move the words do
    not name does not happen).
    """
    from vinci_olf.layout import STRIPES

    cam = view.get("camera") or {}
    names = {c["id"]: str(c.get("name", c["id"])) for c in view.get("characters") or []}
    look = (view.get("style") or {}).get("look") or {}
    medium = str(look.get("medium") or "animated")
    pills = sorted(
        (x for x in (plan or {}).get("start") or [] if x.get("id") in names),
        key=lambda x: x["x"],
    )
    people: list[Any] = [
        f"The {STRIPES.get(str(x.get('color')), ('', 'grey'))[1]}-and-black striped pin in "
        f"@Video1 is {names[x['id']]}"
        for x in pills
    ]
    if pills:
        people.append(
            "Each pin becomes its person, with a real face, hands and body: the walk, the "
            "gestures and the expressions come from these words, never from the pin"
        )
    people += [*_cast_lines(view), *_place_lines(view)]
    shapes = staging.get("shapes")
    people.append(shapes.replace("in the picture", "in the video") if shapes else None)
    people.append(
        "The stripe colors only say who is who: no clothing, skin, prop or surface takes those "
        "colors or stripes, and no striped pin appears at any moment"
    )
    talk = _mouths(view)  # the pin has no mouth: each line's speaker moves theirs
    blocks: list[tuple[str, list[Any]]] = [
        (
            "Goal",
            [
                f"One {medium} shot in one take, {float(view.get('duration') or 0):g} s long",
                view.get("description"),
            ],
        ),
        (
            "References",
            [
                BLOCKOUT,
                "@Image1 is the shot's approved keyframe: take from it the look of the people, "
                "the place, the light and the drawing, not its framing",
                "The other pictures show the cast and the place: faces, hair, clothing and "
                "materials only",
            ],
        ),
        ("People and place", people),
        (
            "Camera",
            [_shot_words(cam, "video"), _template_words(view, "prompt"), staging.get("framing")],
        ),
        ("Action", [staging.get("moves"), *talk]),
        (
            "Look",
            [
                _style_words(view),
                f"Mood: {view['mood']}" if view.get("mood") else None,
                f"A finished {medium} picture in every frame, never grey clay or a 3D blockout",
            ],
        ),
        (
            "Keep",
            [
                "Keep each person's face, hair and clothing, the place, the light and the time "
                "of day the same from the first frame to the last"
            ],
        ),
    ]
    return "\n\n".join(
        f"{title}: " + " ".join(_sentence(str(x)) for x in words if x)
        for title, words in blocks
        if any(words)
    )


def _mouths(view: dict[str, Any]) -> list[str]:
    """Whose mouth moves in a video, line by line. During a voice from outside the picture
    (SPEC.md, Dialogue) nobody's does.

    Bug fixed (since the first script import, found in a real test on 2026-12-28, 0 reports,
    COREPRODUC-1047): the person of an ``(O.S.)`` line spoke in the picture.
    """
    names = {c["id"]: c.get("name", c["id"]) for c in view.get("characters") or []}
    speakers = [names.get(line["speaker"]) for line in view.get("dialogue") or []]
    if speakers and not any(speakers):
        return ["Nobody in the picture speaks: every mouth stays closed; there is no text"]
    out = []
    for n, (who, before) in enumerate(zip(speakers, [None, *speakers], strict=False)):
        if who:
            out.append(f"{who}'s mouth moves to speak a short line; there is no sound and no text")
        elif before or not n:  # one sentence for all lines from outside that follow each other
            out.append(
                f"{'Then' if n else 'First'} everybody in the picture listens with a closed mouth"
            )
    return out


def _video_words(view: dict[str, Any]) -> str:
    """The prompt of a video that starts from its keyframe, in blocks: Goal, First frame,
    Camera, Action, Motion, Keep. The 2D anime defaults: limited animation that holds on drawings.

    It does not describe the picture again: in image-to-video, words that describe the image
    fight it (skills/cinematic-previs/references/rulebook.md of
    github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5, MIT). Bug (COREPRODUC-671
    and 673, Lamp Oil e01/s03/sh020, first report): the prompt described the lamp room again
    ("warm lamp light", the lamp's wick), and Hailuo 02 lit the great lamp and pulled the camera
    back within 0.5 s of a "static" insert of oil being poured. Then (sh050, the next try): the
    words "the drawing holds" and "line art" were filmed literally, and at 1.85 s the clip
    dissolved into a pencil sketch of four strangers. So: no "drawing" or "line art", and the
    repo's unbroken-take line (docs/prompt-anatomy.md, "Continuity and match cuts").
    Then (sh060, twice): an insert with nobody in it got a stranger who walked in to light the
    lamp; a shot with no cast now says that no person enters.
    """
    cam = view.get("camera") or {}
    seconds = float(view.get("duration") or 0)
    look = (view.get("style") or {}).get("look") or {}
    medium = str(look.get("medium") or "animated")
    move = " ".join(filter(None, [cam.get("move"), cam.get("direction")])).replace("_", " ")
    camera = (
        "Locked-off camera: the frame does not move, zoom, pan or shake"
        if move in ("", "static")
        else f"One camera move only, at a steady speed: {move}"
    )
    names = {c["id"]: c.get("name", c["id"]) for c in view.get("characters") or []}
    action: list[Any] = [view.get("description"), _template_words(view, "prompt"), *_mouths(view)]
    blocks: list[tuple[str, list[Any]]] = [
        (
            "Goal",
            [
                f"Animate the first frame as one {medium} shot",
                f"The action happens in the first {seconds:g} seconds" if seconds else None,
                "It is one single, unbroken take in the look of the first frame from the first "
                "frame to the last: no cut, dissolve, fade or change of style",
            ],
        ),
        (
            "First frame",
            [
                "The first frame is the shot's keyframe: keep its look, its framing, and the "
                "people, objects and place exactly as they are. Animate only the action below",
            ],
        ),
        ("Camera", [camera]),
        ("Action", action),
        (
            "Motion",
            [
                f"Limited {medium} animation: few movements, each one clean, and shapes, hands, "
                "faces and objects keep their form from frame to frame",
            ],
        ),
        (
            "Keep",
            [
                "Nothing appears that is not in the first frame unless the action brings it in. "
                "Every light that is off in the first frame stays off unless the action lights "
                "it. No text and no subtitles appear",
                # An insert with nobody in it: Hailuo 02 walked a stranger in twice (sh060).
                None
                if names
                else "No person enters the frame at any moment; a hand that is in the first "
                "frame may move, and no other hand or arm appears",
            ],
        ),
    ]
    return "\n\n".join(
        f"{title}: " + " ".join(_sentence(str(x)) for x in words if x)
        for title, words in blocks
        if any(words)
    )


def _pill_place(pill: dict[str, Any]) -> str:
    """Where a pill stands, in words: its side of the frame, near or far, and its facing."""
    x, facing, near = pill["x"], pill.get("facing"), pill["size"] >= 0.5
    side = (
        "at the left of the frame"
        if x < 0.4
        else "at the right of the frame"
        if x > 0.6
        else "in the middle of the frame"
    )
    if facing == "away":
        close = "close to the camera, " if near else ""
        return f"{side}, {close}seen from behind: only the back of the head and the shoulders show"
    turn = {"left": "turned toward frame left", "right": "turned toward frame right"}
    look = turn.get(str(facing)) or ("facing the viewer" if facing == "camera" else None)
    return ", ".join(filter(None, [side, "close to the camera" if near else None, look]))


# How the frame's stand-in reads, by pin shape (the comparison, COREPRODUC-718): the words, and
# where its dot sits. Today's pin keeps its old words, so its keyframes keep their prompt.
PINS = {
    "pin": ("a striped pin, a head on a slim body", "head"),
    "one-piece": ("a striped pin in one piece, its head, neck and body one smooth shape", "head"),
    "capsule": ("a striped capsule in one piece, with no head", "top"),
}


def _reference_roles(
    view: dict[str, Any], names: dict[str, str], pin: str = "pin", again: str | None = None
) -> list[str]:
    """One narrow role for each reference image, numbered in the order ``references`` sends.
    ``again``: the first one is this shot in another format, and this is the format to draw."""
    sheets = {r: names[c["id"]] for c in view.get("characters") or [] if c.get("id") in names
              for r in references({"characters": [c]})}  # fmt: skip
    # A prop by its name (`prop/great-lamp`: "great lamp"); its description is in People and place.
    props = {
        r: str(x.get("name") or str(x.get("id", "")).split("/")[-1].replace("-", " "))
        for x in view.get("props") or []
        for r in _leaves(x.get("references"))[:1]
    }
    place = _leaves((view.get("location") or {}).get("references"))[:1]
    board = _leaves((view.get("control") or {}).get("storyboard"))[:1]
    words = []
    for n, ref in enumerate(references(view, bool(again)), 1):
        if ref in board and again:
            words.append(AGAIN.format(n=n, shape=SHAPES.get(again, again)))
        elif ref in board:
            stand_in, head = PINS.get(pin, PINS["pin"])
            words.append(BOARD.format(n=n, pin=stand_in, head=head))
        elif ref in sheets:
            who = sheets[ref]
            words.append(
                f"Image {n} is {who}'s model sheet, one person shown in several views: use it "
                f"only for {who}'s face, hair, build and clothing. {who} appears one time only, "
                "in this shot's pose; its background and its row of views are not copied"
            )
        elif ref in props:
            words.append(
                # Bug fixed (since COREPRODUC-674, found in a first real test, 0 reports,
                # COREPRODUC-1039): "only for its shape and material" lost the label of a product.
                f"Image {n} shows the {props[ref]}: use it for its shape, material and colours, "
                "and for each label, logo and lettering on it, exactly as in the picture; its "
                "state in this shot (lit or dark, open or shut) comes from these words, and its "
                "background is not copied"
            )
        elif ref in place:
            words.append(f"Image {n} shows the place: use it for the set and its light only")
        else:
            words.append(f"Image {n} is a style reference: use it only for the drawing style")
    return words


def _template_words(view: dict[str, Any], key: str) -> str | None:
    """The words of the shot's camerawork template for a prompt (``keyframe`` or ``prompt``).

    A slot token (``{a}``, ``{b}``, ``{c}`` … ``{z}``, ``{aa}``) becomes the name of the shot's
    character in that place, so one template serves each cast. A shot with another move than its
    template takes no motion words from it: a prompt asked for both moves (COREPRODUC-932).
    """
    found = (view.get("camera") or {}).get("template")
    template = found if isinstance(found, dict) else {}
    text = None if key == "prompt" and template.get("replaced") else template.get(key)
    if not text:
        return None
    names = [str(c.get("name", c["id"])) for c in view.get("characters") or []]

    def name(token: re.Match[str]) -> str:  # no limit on people (COREPRODUC-716)
        place = slot_place(token[1])
        if place < len(names):
            return names[place]
        return "the character" if place < 3 else token[0]  # a missing 4th+ person stays literal

    # One scan of the template: a name that holds a token (`Agent {d}`) is not filled again.
    return re.sub(r"\{([a-z]+)\}", name, str(text)).strip()


def _sentence(text: str) -> str:
    text = text.strip().rstrip(".")
    return f"{text[:1].upper()}{text[1:]}."


def _next_take(p: Project, shot_id: str, prefix: str, held: set[str] | None = None) -> str:
    """Return the next free take ID, for example ``e02/s03/sh014/kf2``.

    ``held``: take IDs approved Shows renders claimed but have not written yet (``_held``), so a
    render cannot take an ID that such a run writes later (CodeRabbit on #830).
    """
    files = (p.root / "takes" / shot_id).glob(f"{prefix}*")
    used = [int(m[1]) for f in files if (m := re.fullmatch(rf"{prefix}(\d+)", f.stem))]
    used += list(_numbers(shot_id, prefix, set(p.docs) | (held or set())))
    return f"{shot_id}/{prefix}{max(used, default=0) + 1}"


def _held(engine: Any, p: Project, skip: str = "") -> set[str]:
    """Take IDs that approved, unrecorded Shows renders of this show claimed (``record_parked``).

    Empty for an engine with no run store (the hosted Studio plans with its own engine).
    """
    list_runs = getattr(getattr(engine, "store", None), "list_runs", None)
    rows = [r.get("olf") or {} for r in (list_runs() if list_runs else []) if r.get("id") != skip]
    mine = [o for o in rows if o.get("path") == str(p.root.resolve())]
    jobs = [o["job"] for o in mine if o.get("claimed") and not o.get("recorded")]
    return {str(n["params"].get("olf_take")) for job in jobs for n in job["nodes"]}


def render(
    p: Project,
    shot_id: str,
    *,
    kind: str = "video",
    model: str | None = None,
    keyframe_model: str | None = None,
    count: int = 1,
    yes: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
    engine: Any = None,
    retake: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Plan a shot render, show its price, and (unless ``dry_run``) run it and write the takes.

    A video render animates from the selected keyframe (``select.keyframe``) when
    ``control.first_frame`` is ``keyframe``. With no selection it renders a new keyframe
    first. With ``camera.render: engine`` no video model runs: the runtime moves the frame
    over that keyframe (an engine move, $0), and it needs no connected provider. An audio
    render speaks each dialogue line in its speaker's voice and joins the lines into one take.
    The engine never writes ``select``: picking a take is a human choice.
    Each node also gets ``extensions.<provider>`` of the planned model as parameters: the
    speaker's voice entry first, then the shot's levels (``_extensions``).
    This is ``plan_render``, the price check, a run on ``engine``, then ``record_render``.

    Args:
        p: The loaded project.
        shot_id: The shot to render.
        kind: ``keyframe`` (a still only), ``video``, or ``audio`` (the shot's dialogue).
        model: Model ID for the last step. Default: routing by preference.
        keyframe_model: Model ID for a new keyframe inside a video render.
        count: Keyframe variations to draw at once (1 to 4); each is its own take.
        yes: Allow a render that costs money. Without it, a paid render stops before it runs.
        max_total: The price a person confirmed (Studio, MCP). A plan above it stops, so a show
            that changed after the confirm cannot spend more than was approved.
        dry_run: Return the plan and price only. Nothing is staged, run or written.
        engine: A ``vinci_runtime.engine.Engine``. Default: the one for ``$VINCI_HOME``.
        retake: The proposal that this render is for (``vinci_olf.retake.confirm``,
            ``vinci_olf.recast.confirm``): its ``operation`` names the run, and the record of the
            take writes its ``changes``.

    Returns:
        ``{"plan": [{"node", "model", "amount", "extensions"}], "total": USD, "unpriced",
        "takes": [new take IDs]}``. ``extensions`` lists the keys a node gets from the show.
        An engine move that enlarges its keyframe adds ``"notes"``.

    Raises:
        OlfError: The project, the price, or the run stops the render.
    """
    if engine is None:
        from vinci_runtime.engine import Engine

        engine = Engine()
    result, job = plan_render(
        p,
        shot_id,
        kind=kind,
        model=model,
        keyframe_model=keyframe_model,
        count=count,
        engine=engine,
    )
    if dry_run:
        return result
    text = ", ".join(f"{r['node']}: {r['model']} ${r['amount']:.2f}" for r in result["plan"])
    if max_total is not None and result["total"] > max_total + 1e-9:
        raise OlfError(
            f"the price changed: this render costs ${result['total']:.2f}, more than the "
            f"${max_total:.2f} you confirmed. Check the price again"
        )
    if (result["total"] > 0 or result["unpriced"]) and not yes:
        more = (
            f", plus {', '.join(result['unpriced'])} with no flat price"
            if result["unpriced"]
            else ""
        )
        raise OlfError(
            f"this render costs ${result['total']:.2f}{more} ({text}). "
            "Run again with --yes to spend it"
        )
    with at_work(p.root, [(shot_id, kind)]):
        return _run(p, job, result, engine, retake)


def _run(
    p: Project,
    job: dict[str, Any],
    result: dict[str, Any],
    engine: Any,
    retake: dict[str, Any] | None,
) -> dict[str, Any]:
    """Run the ``job`` of a render, and write its takes: ``render``'s answer."""
    from vinci_protocol.models import WorkflowSpec

    shot_id = job["shot"]
    job["license"] = take_license(p)
    staged: dict[str, str] = {}
    nodes: list[dict[str, Any]] = []
    for node in job["nodes"]:  # the run gets runtime CAS IDs; the job keeps the asset IDs
        for key in ("image", "image_urls", "last_frame_url", "media", *REFERENCE_KEYS):
            value = node["params"].get(key)
            for ref in value if isinstance(value, list) else [value]:
                if isinstance(ref, str) and ref.startswith("asset/") and ref not in staged:
                    staged[ref] = _stage(engine, p, ref)
        params = {
            k: [staged.get(x, x) for x in v] if isinstance(v, list) else staged.get(v, v)
            for k, v in node["params"].items()
        }
        nodes.append(node | {"params": params})
    shape = {"id": f"olf:{shot_id}", "version": "0.1.0", "edges": job["edges"]}
    asked = {
        "workflow": WorkflowSpec.model_validate(
            shape | {"preference": job["preference"], "nodes": nodes}
        ),
        "preference": job["preference"],
        "max_cost": job["max_cost"],
    }
    try:
        if retake is None:
            run = _start(engine, **asked)
        else:  # the run has the job before it starts, so a restart after it still records the take
            job["retake"] = retake
            olf = {"path": str(p.root.resolve()), "job": job}
            run = _start(engine, retake["operation"], olf, **asked)
    except Exception as exc:  # a removed ElevenLabs voice: name the character (COREPRODUC-797)
        if why := voice_refused(job, str(exc)):
            raise OlfError(why) from exc
        raise
    if run.get("state") == "awaiting_approval":  # Approve records the takes (record_parked)
        parked = run | {"olf": {"path": str(p.root.resolve()), "job": job}}
        engine.store.put_run(str(run["id"]), parked, run["state"])
    if run.get("state") != "completed":
        reason = run.get("awaiting_reason") or run.get("error") or "unknown"
        if why := voice_refused(job, str(reason)):  # a failed run that did not raise
            raise OlfError(why)
        raise OlfError(f"run {run.get('id')} is {run.get('state')}: {reason}")
    log.info("render %s: run %s completed", shot_id, run.get("id"))
    if retake is not None:  # once, also when a show load records it first
        record_parked(engine, str(run["id"]))
        result["takes"] = engine.store.get_run(str(run["id"]))["olf"].get("takes") or []
        return result
    result["takes"] = record_render(p, job | {"run": run["id"]}, *_collect(engine, run, nodes))
    return result


def _start(
    engine: Any, operation: str | None = None, olf: dict[str, Any] | None = None, **asked: Any
) -> dict[str, Any]:
    """Run a workflow: once for an operation ID, else each time. The run holds ``olf`` before a
    model is asked.

    Bug fixed (first occurrence, since 2026-11-08, found in the review of COREPRODUC-1012, 0
    reports): the error of a provider was not an ``OlfError``, so the Studio got "Internal Server
    Error" without the reason, and one failed render ended a whole batch.

    Raises:
        OlfError: The provider refused the job, or it failed there, with the reason. ``status`` is
            502 when nobody knows (a timeout, a lost answer): the provider can still make the job,
            and charge for it.
    """
    run = engine.accept_run(None, {}, operation_id=operation, **asked)
    if olf is not None:
        engine.store.put_run(str(run["id"]), run | {"olf": olf}, run["state"])
    try:
        started: dict[str, Any] = engine.dispatch_run(str(run["id"]))
    except Exception as exc:
        log.warning("run %s failed", run["id"], exc_info=True)
        error = OlfError(f"run {run['id']} is failed: {exc}")
        error.status = 502 if engine.still_open(str(run["id"])) else 400
        raise error from exc
    return started


_AT_WORK: list[tuple[Path, str, str]] = []  # (show, shot, kind) of each render of this process
_CLAIMING = threading.Lock()


@contextlib.contextmanager
def at_work(
    root: Path, rows: list[tuple[str, str]], *, alone: bool = False
) -> Iterator[list[tuple[str, str]]]:
    """``running`` names these renders (a shot and a kind) until the block ends.

    ``alone``: only the ones that nobody renders now. The block gets the rows that it has.
    """
    with _CLAIMING:  # a look and a claim in one step: of two windows, one gets it
        busy = renders_now(root) if alone else set()
        got = [row for row in rows if row not in busy]
        mine = [(root.resolve(), shot, kind) for shot, kind in got]
        _AT_WORK.extend(mine)
    try:
        yield got
    finally:
        for one in mine:
            _AT_WORK.remove(one)


def renders_now(root: Path) -> set[tuple[str, str]]:
    """The shot and kind of each render of the show that runs in this process, or waits in a batch.
    With one, no plan changes the show."""
    top = root.resolve()
    return {(shot, kind) for show, shot, kind in list(_AT_WORK) if show == top}


def running(engine: Any, root: Path | str) -> list[dict[str, str]]:
    """The ``shot`` and ``kind`` of each render of a show that runs now, or waits in a change of the
    bible that renders: a page must not offer the same paid render again.

    From this process only, however it started: by a page, by a proposal, or by an approval on the
    Cost report. The command line and an agent's own Vinci render in processes of their own.
    """
    try:
        top = Path(root).expanduser().resolve()
    except (OSError, RuntimeError, ValueError):  # as `project.stamp`: the caller says why
        return []
    rows = renders_now(top)
    for run_id in list(engine.executing):  # an approved run holds its job
        olf = (engine.store.get_run(run_id) or {}).get("olf") or {}
        if olf.get("path") == str(top) and "job" in olf:
            rows.add((olf["job"]["shot"], olf["job"]["kind"]))
    return [{"shot": shot, "kind": kind} for shot, kind in sorted(rows)]


def _collect(
    engine: Any, run: dict[str, Any], nodes: list[dict[str, Any]]
) -> tuple[dict[str, bytes], dict[str, dict[str, Any]]]:
    """Each node's output bytes (runtime CAS) and receipt, as ``record_render`` takes them."""
    outputs: dict[str, bytes] = {}
    receipts: dict[str, dict[str, Any]] = {}
    for node in nodes:
        info = run["nodes"][node["id"]]
        outputs[node["id"]] = engine.cas.get(str(info["output"]))
        found = engine.store.get_job(info["job_id"])
        receipt = found.receipt if found is not None else None
        receipts[node["id"]] = {"model": found.model_id if found is not None else None} | (
            {
                "provider": receipt.provider,
                "cost": receipt.computed_cost,
                "currency": receipt.currency,
            }
            if receipt is not None
            else {}
        )
    ours = ((run.get("olf") or {}).get("job") or {}).get("retake") or {}
    for row in (ours.get("pictures") or {}).values():  # of a changed bible entry (recast.py)
        outputs[row["new"]] = engine.cas.get(row["new"])
    return outputs, receipts


# One record at a time (an approve, a show load, a render): a take ID is checked, then written.
_RECORDING = threading.RLock()


def record_parked(engine: Any, run_id: str) -> list[str]:
    """Write the takes of a Shows render that waited for approval, or of a proposed take, once
    (COREPRODUC-804, 910).

    ``render`` keeps the job on a run that stops at ``awaiting_approval`` (``run["olf"]``:
    ``path``, ``job``). When that run completes after Approve, this writes its takes with
    ``record_render``, as a render under the limit does. The take IDs move past takes written
    while the run waited, and are saved on the run first (``claimed``), so a restart during the
    record writes the same takes again, not new ones. A failed or cancelled run records nothing.
    Bug fixed (first occurrence 2026-11-27, a local test; 0 user reports): an approved Shows
    render completed with its output only in the CAS, and the show got no take.

    Args:
        engine: The ``vinci_runtime.engine.Engine`` that ran the render.
        run_id: The run to record.

    Returns:
        The new take IDs; empty when the run has no parked job, is not completed, was recorded,
        or the record failed (logged; the next show load tries again).
    """
    from vinci_olf.project import load

    with _RECORDING:
        run = engine.store.get_run(run_id) or {}
        olf = run.get("olf")
        if not olf or olf.get("recorded") or run.get("state") != "completed":
            return []
        try:
            p = load(Path(olf["path"]))
            if not olf.get("claimed"):  # IDs other approved runs claimed are not free either
                olf |= {"job": _fresh_ids(p, olf["job"], _held(engine, p, run_id)), "claimed": True}
                engine.store.put_run(run_id, run, run["state"])
            # The final IDs are saved before a file is written: a retry reuses them (_own_ids).
            olf["job"] = _own_ids(p, olf["job"] | {"run": run_id})
            engine.store.put_run(run_id, run, run["state"])
            takes = record_render(p, olf["job"], *_collect(engine, run, olf["job"]["nodes"]))
        except Exception:  # the show moved or a file is gone: keep the run unrecorded
            log.exception("approved render %s: takes not recorded", run_id)
            return []
        olf |= {"takes": takes, "recorded": True}
        engine.store.put_run(run_id, run, run["state"])
        log.info("approved render %s: recorded %s in %s", run_id, takes, p.root)
        return takes


def record_parked_runs(engine: Any, root: Path) -> list[str]:
    """Record every approved, completed render of the show at ``root`` (a show load, a restart)."""
    runs = [r for r in engine.store.list_runs() if r.get("state") == "completed"]
    mine = [r for r in runs if (r.get("olf") or {}).get("path") == str(root.resolve())]
    return [take for run in mine for take in record_parked(engine, str(run["id"]))]


def _fresh_ids(p: Project, job: dict[str, Any], taken: set[str]) -> dict[str, Any]:
    """Move a parked job's take IDs past the takes written while it waited, and past ``taken``
    (IDs other approved runs claimed), by the same shift for each kind."""
    shot, moved = job["shot"], dict[str, str]()
    takes = {str(node["params"].get("olf_take")) for node in job["nodes"]}
    for prefix in ("kf", "v", "a"):
        if planned := _numbers(shot, prefix, takes):
            free = int(_next_take(p, shot, prefix, taken).rsplit(prefix, 1)[1])
            shift = max(0, free - min(planned))
            moved |= {take: f"{shot}/{prefix}{n + shift}" for n, take in planned.items()}
    if any(old != new for old, new in moved.items()):
        log.info("parked render %s: take IDs %s", shot, moved)
    return _renamed(job, moved)


def _renamed(job: dict[str, Any], moved: dict[str, str]) -> dict[str, Any]:
    """The job with its take IDs moved (``olf_take`` of each node, and ``ids``)."""
    nodes = []
    for node in job["nodes"]:
        take = node["params"]["olf_take"]
        nodes.append(node | {"params": node["params"] | {"olf_take": moved.get(take, take)}})
    return job | {"nodes": nodes, "ids": {k: moved.get(v, v) for k, v in job["ids"].items()}}


def _numbers(shot: str, prefix: str, ids: set[str]) -> dict[int, str]:
    """The take numbers among ``ids`` of this shot and kind: ``{3: "<shot>/kf3"}``."""
    found = [(re.fullmatch(rf"{re.escape(shot)}/{prefix}(\d+)", t), t) for t in ids]
    return {int(m[1]): take for m, take in found if m}


def take_license(p: Project) -> dict[str, Any]:
    """The license every generated take gets: ``license`` in project.yaml (owner and terms).

    Raises:
        OlfError: project.yaml has no license with an owner and terms.
    """
    license_ = p.manifest.get("license")
    if not isinstance(license_, dict) or not {"owner", "terms"} <= license_.keys():
        raise OlfError(
            "project.yaml needs license.owner and license.terms: every generated take gets them"
        )
    return dict(license_)


# The ElevenLabs plugin's VOICE_REFUSED codes; olf does not depend on the plugin (a test keeps
# the two lists equal).
VOICE_CODES = ("voice_not_found", "voice_access_denied", "invalid_voice_id")


def voice_refused(job: dict[str, Any], error: str) -> str:
    """The user message when ElevenLabs refused a voice of a dialogue ``job``, else "".

    The ElevenLabs plugin names the refused voice ID and code (``voice_not_found``,
    ``voice_access_denied``, ``invalid_voice_id``); this names every character who speaks in it.
    Bug (COREPRODUC-797, found before the first report): the Default voices of ElevenLabs
    expire on 2026-12-31, and a render in a removed voice showed a raw provider error.
    """
    code = next((c for c in VOICE_CODES if c in error), "")
    names, label, found = [], "", ""
    for char in (job.get("view") or {}).get("characters") or []:
        voice = char.get("voice") if isinstance(char, dict) else None
        voice = voice if isinstance(voice, dict) else {}
        vid = str(_extensions("elevenlabs", voice).get("voice_id") or "")
        if code and vid and vid in error:  # every speaker of a shared voice (PR-Agent on #807)
            names.append(str(char.get("name") or char.get("id")))
            label, found = str(voice.get("description") or ""), vid
    if not names:
        return ""
    who = " and ".join(names)
    label = f'"{label[:40]}" ' if label else ""  # short: the Studio cuts a notice at 320
    return (
        f"{who}'s voice {label}({found}) is gone from ElevenLabs or not on this account "
        f"({code}). Pick another voice for {who}"
    )


def plan_render(
    p: Project,
    shot_id: str,
    *,
    kind: str = "video",
    model: str | None = None,
    keyframe_model: str | None = None,
    count: int = 1,
    engine: Any = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Plan a shot render: its price, and the job that a run executes and ``record_render`` writes.

    ``render`` joins the plan, the run and the record on the local runtime. A host that runs the
    nodes itself (the hosted Studio starts one paid node per poll) calls this, runs
    ``job["nodes"]`` (``asset/<sha256>`` params name show files), then calls ``record_render``.

    Args:
        p: The loaded project.
        shot_id: The shot to render.
        kind: ``keyframe``, ``video`` or ``audio``, as in ``render``.
        model: Model ID for the last step. Default: routing by preference.
        keyframe_model: Model ID for a new keyframe inside a video render.
        count: Keyframe variations to draw at once (1 to 4).
        engine: Anything with ``catalog()``, ``routing_providers()`` and ``config.preference``.
            Default: the ``vinci_runtime.engine.Engine`` for ``$VINCI_HOME``.

    Returns:
        ``(result, job)``. ``result`` is ``render``'s answer before the run (``takes`` empty).
        ``job`` holds ``shot``, ``kind``, ``nodes`` (models pinned), ``edges``, ``preference``,
        ``max_cost``, ``view`` (the resolved shot the takes are hashed from), ``refs``,
        ``ref_files`` (reference -> project file) and ``ids``.

    Raises:
        OlfError: The project or the connected models cannot make the render.
    """
    if kind not in KINDS:  # an empty workflow would run and write nothing
        raise OlfError(f"kind must be keyframe, video or audio, not {kind!r}")
    if not 1 <= count <= MAX_VARIATIONS or (count > 1 and kind != "keyframe"):
        raise OlfError(f"count must be 1 to {MAX_VARIATIONS}, and more than 1 only for keyframes")
    from vinci_core.catalog import price_key
    from vinci_core.cost import fit_duration, plan_workflow
    from vinci_protocol.models import WorkflowSpec

    if engine is None:
        from vinci_runtime.engine import Engine

        engine = Engine()
    view = resolve(p, shot_id)
    control, picked = view.get("control") or {}, (view.get("select") or {}).get("keyframe")
    # An engine move: a held drawing with camera work on top, made with no video model.
    engine_move = kind == "video" and (view.get("camera") or {}).get("render") == "engine"
    # A reference render: the shot's pin video gives the camera and the timing (COREPRODUC-732).
    reference = kind == "video" and (view.get("camera") or {}).get("render") == "reference"
    kf_used = f"{shot_id}/{picked}" if picked else None
    if kind == "video" and kf_used and kf_used not in p.docs:
        raise OlfError(f"select.keyframe {picked}: take {kf_used} is missing")
    new_kf = kind == "keyframe" or (kind == "video" and from_keyframe(view) and kf_used is None)
    if reference and new_kf:  # its look is the approved keyframe: it cannot draw one in-line
        raise OlfError(
            f"{shot_id}: a reference video takes the chosen keyframe as its look: approve a "
            "keyframe first"
        )
    if reference and not control.get("reference_video"):
        raise OlfError(
            f"{shot_id}: render reference needs a reference video: use a scene lab try "
            "(Use records the pin video)"
        )
    if (new_kf or not engine_move) and not engine.routing_providers():
        raise OlfError("no providers are connected: run `vinci init --demo` or add a provider key")
    held = _held(engine, p)  # IDs an approved render will still write (CodeRabbit on #830)
    ids = {
        "keyframe": _next_take(p, shot_id, "kf", held) if new_kf else kf_used,
        "video": _next_take(p, shot_id, "v", held),
        "audio": _next_take(p, shot_id, "a", held),
    }
    router = (view.get("extensions") or {}).get("x-router") or {}
    pref = router.get("prefer") or engine.config.preference or "cheapest"
    if pref not in PREFERENCES:
        raise OlfError(
            f"extensions.x-router.prefer must be one of {', '.join(PREFERENCES)}, not {pref!r}"
        )
    base = {"aspect_ratio": (view.get("defaults") or {}).get("aspect")}
    base["negative_prompt"] = ", ".join((view.get("style") or {}).get("negative") or [])
    staged = _staging(p, shot_id)
    refs = references(view, "again" in staged) if new_kf else []
    nodes: list[dict[str, Any]] = []
    # Params hold asset IDs while planning; they are staged into the runtime CAS only to run.
    # A drawing larger than the frame (camera.canvas, for a pan or a tilt) has the canvas shape.
    canvas = (view.get("camera") or {}).get("canvas")
    if new_kf:
        params = (
            base
            | {"prompt": prompt(view, "keyframe", shot_plan(p, shot_id), staging=staged)}
            | ({"aspect_ratio": canvas} if canvas else {})
        )
        if refs:
            params |= {"image": refs[0], "image_urls": refs}
        kf_model = model if kind == "keyframe" else keyframe_model
        first = int(str(ids["keyframe"]).rsplit("kf", 1)[1])
        for n in range(count):  # variations: kf3, kf4, ... each a node of its own
            take_id = f"{shot_id}/kf{first + n}"
            cap = "i2i" if refs else "t2i"
            nodes.append(
                _node("keyframe" if n == 0 else f"keyframe{n + 1}", cap, kf_model, params, take_id)
            )
    notes: list[str] = []
    if kind == "video":
        source = control.get("first_frame")  # what the video starts from: a stated file, or
        if from_keyframe(view):  # the keyframe (the new one, else the chosen one)
            source = "{{nodes.keyframe.output}}" if new_kf else _output(p, kf_used)
        if engine_move:
            nodes.append(_move_node(view, source, str(ids["video"])))
            notes = _soft(p, view, source)
        elif reference:  # the pin video, and the keyframe then the cast's sheets as the look
            # Only when the chosen keyframe is the look: a stated first_frame file is not it.
            look = kf_used if from_keyframe(view) and not new_kf else None
            notes = _layout_note(p, control, look) + _drift_note(p, shot_id)
            board = _leaves(control.get("storyboard"))
            looks = [source, *(r for r in references(view) if r not in board)]
            params = base | {
                "prompt": prompt(view, "video", shot_plan(p, shot_id), staging=staged),
                "duration": math.ceil(float(view["duration"])),
                "reference_videos": [control["reference_video"]],
                "reference_images": list(dict.fromkeys(looks))[:REFERENCE_IMAGES],
            }
            nodes.append(_node("video", "r2v", model, params, ids["video"]))
        else:
            params = base | {
                "prompt": prompt(view, "video", from_frame=bool(source)),
                "duration": math.ceil(float(view["duration"])),
            }
            template = (view.get("camera") or {}).get("template")
            words = template if isinstance(template, dict) else {}
            if (avoid := words.get("avoid")) and not words.get("replaced"):
                # The template's avoid words join the style's negative words (video only).
                params["negative_prompt"] = ", ".join(
                    [*filter(None, [base["negative_prompt"]]), *avoid]
                )
            if source:
                params["image"] = source
            if control.get("last_frame") not in (None, "keyframe"):
                params["last_frame_url"] = control["last_frame"]
            cap = "i2v" if "image" in params else "t2v"
            nodes.append(_node("video", cap, model, params, ids["video"]))
    voices: dict[str, Any] = {}  # dialogue node -> the speaker's voice entry, for extensions
    speakers: dict[str, str] = {}  # dialogue node -> its speaker, to name one with no voice
    if kind == "audio":
        cast = {c["id"]: c for c in people(view)}
        lines = [x for x in view.get("dialogue") or [] if isinstance(x, dict) and x.get("line")]
        if not lines:
            raise OlfError(f"{shot_id} has no dialogue to speak")
        for i, line in enumerate(lines, 1):  # one speech request per line, in the line's voice
            voices[f"line{i}"] = (cast.get(line.get("speaker")) or {}).get("voice")
            speakers[f"line{i}"] = str(line.get("speaker") or "the speaker")
            nodes.append(
                _node(f"line{i}", "tts", model, {"prompt": str(line["line"])}, ids["audio"])
            )
    edges = (
        [{"src": "keyframe", "dst": "video", "input_key": "media" if engine_move else "image"}]
        if new_kf and kind == "video"
        else []
    )
    shape = {"id": f"olf:{shot_id}", "version": "0.1.0", "edges": edges, "preference": pref}
    try:
        rows = plan_workflow(
            engine.catalog(),
            WorkflowSpec.model_validate(shape | {"nodes": nodes}),
            available_providers=engine.routing_providers(),
        )
    except (KeyError, ValueError) as exc:  # the connected providers cannot make a step
        if reference and model is None:  # no routed model takes a reference video (hosted: none)
            stop = OlfError(
                "no routed model renders a reference video: pick one in the video model menu "
                "(Seedance 2.5 reference)"
            )
            # Hosted always stops here, so the Video step gets the notes with the error. Bug
            # (first occurrence 2026-11-20, the #736 production check): the layout note never
            # showed on app.tryvinci.com.
            stop.notes = tuple(notes)
            # A pick, not a failure: the shot page shows it as a hint. Bug (COREPRODUC-793, first
            # occurrence 2026-11-25): the Lamp Oil sample's sh010 opened with a red error.
            stop.pick = True
            raise stop from exc
        detail = exc.args[0] if exc.args else exc
        raise OlfError(
            f"no connected model can render this {kind} ({detail}): run `vinci init --demo` or "
            "add a provider key"
        ) from exc
    caps = {node["id"]: node.get("capability") for node in nodes}  # a model menu lists these
    for row in rows if canvas else []:  # stop at the plan: the shape is a promise of the drawing
        shapes = list(getattr(row["model"].constraints, "aspect_ratios", None) or [])
        if caps.get(row["node_id"]) in ("t2i", "i2i") and shapes and canvas not in shapes:
            raise OlfError(
                f"{row['model'].id} cannot draw a {canvas} keyframe for camera.canvas (it draws "
                f"{', '.join(shapes)}): pick another keyframe model, or another canvas"
            )
    plan = [
        {
            "node": row["node_id"],
            "model": row["model"].id,
            "label": row["model"].display_name,
            "amount": float(row["estimate"].amount),
            "capability": caps.get(row["node_id"]),
        }
        for row in rows
    ]
    if engine_move:  # the runtime's local job: no model, so no price and no menu
        free = {"model": LOCAL, "label": "Camera move", "amount": 0.0, "capability": None}
        plan.append({"node": "video"} | free)
    chosen = {row["node_id"]: row["model"] for row in rows}
    added: dict[str, list[str]] = {}  # node -> keys from extensions, shown with the plan
    for node in nodes:  # pin the planned model, so the extensions of its provider apply
        if (spec_model := chosen.get(node["id"])) is not None:
            node["model_id"] = spec_model.id
            if node["id"] == "video":  # a model takes only some clip lengths
                fitted = fit_duration(
                    float(view["duration"]), getattr(spec_model, "constraints", None)
                )
                if fitted != node["params"]["duration"]:
                    log.info(
                        "render %s: %s takes %s s clips, so the %s s shot asks for %s s",
                        shot_id,
                        spec_model.id,
                        "/".join(f"{d:g}" for d in spec_model.constraints.durations)
                        or f"up to {spec_model.constraints.max_duration:g}",
                        view["duration"],
                        fitted,
                    )
                node["params"]["duration"] = fitted
            extra = _extensions(spec_model.provider, voices.get(node["id"]), view)
            if refused := sorted(set(extra) & RESERVED):
                log.warning(
                    "render %s %s: extensions.%s cannot set %s (the engine sets them)",
                    shot_id,
                    node["id"],
                    spec_model.provider,
                    ", ".join(refused),
                )
            # Core params win: an extension only adds detail (SPEC.md, Extensions, rule 4).
            extra = {
                k: v for k, v in extra.items() if k not in node["params"] and k not in RESERVED
            }
            node["params"] |= extra
            added[node["id"]] = sorted(extra)
            if (
                node["id"] in speakers
                and spec_model.provider == "elevenlabs"
                and "voice_id" not in node["params"]
                and not os.environ.get("ELEVENLABS_VOICE_ID")
            ):  # ElevenLabs has no default voice: say so before the price check, not after it
                raise OlfError(
                    f"{speakers[node['id']]} has no ElevenLabs voice: pick one on its bible page"
                )
            if extra:
                log.info(
                    "render %s %s: extensions.%s adds %s",
                    shot_id,
                    node["id"],
                    spec_model.provider,
                    ", ".join(sorted(extra)),
                )
    for row in plan:  # show what the show adds, so the price is checked with it in view
        if added.get(row["node"]):
            row["extensions"] = added[row["node"]]
    # Amount 0 on a live provider means "no flat price" (per-token billing), not free.
    unpriced = [row["model"].id for row in rows if price_key(row["model"])[0]]
    result: dict[str, Any] = {
        "plan": plan,
        "total": sum(r["amount"] for r in plan),
        "unpriced": unpriced,
        "takes": [],
    } | ({"notes": notes} if notes else {})
    text = ", ".join(f"{r['node']}: {r['model']} ${r['amount']:.2f}" for r in plan)
    log.info("render %s plan: %s (total $%.2f)", shot_id, text, result["total"])
    job = {
        "shot": shot_id,
        "kind": kind,
        "nodes": nodes,
        "edges": edges,
        "preference": pref,
        "max_cost": router.get("max_cost_usd"),
        "view": view,
        "refs": refs,
        # Reference files this plan hashed: the record locks them if they are still the same.
        "ref_files": {
            a: p.rel(p.files[a[6:]])
            for a in refs
            # Not a picture that waits in the runtime's store: recast.write_entry locks that one.
            if a[6:] in p.files and p.files[a[6:]].is_relative_to(p.root)
        },
        "ids": ids,
    }
    return result, job


def named_model(engine: Any, words: str, capability: str) -> str:
    """The ID of the connected model that a person means with ``words``.

    One name is good for each shot of a step: a model can have a row for pictures from words and
    another one for pictures from pictures ("Nano Banana Pro", "Nano Banana Pro Edit"), so what a
    row does ("edit", "i2v", "image to video") does not count. An exact name wins over a part of
    one, and only a price in the currency of the routing can be confirmed.

    Args:
        engine: The runtime with the catalog of the connected providers.
        words: A name as "Nano Banana Pro", or an ID of the catalog.
        capability: What the model has to do, as ``i2i``.

    Raises:
        OlfError: No model, or more than one: with the names and prices of those that can do it.
    """
    from vinci_core.catalog import price_key

    def key(text: str) -> set[str]:
        does = r"\b([it]2[iv]|edit|(image|text)[ -]to[ -](image|video))\b"
        found = re.findall(r"[a-z]+|\d+(?:\.\d+)*", re.sub(does, " ", text.lower()))
        return {word.removesuffix(".0") for word in found}  # "Kling 3" is "Kling 3.0" too

    catalog, connected = engine.catalog(), engine.routing_providers()
    rows = [
        model
        for model in catalog.by_capability(capability)
        if model.provider in connected
        and model.status.value == "active"
        and model.pricing.currency.upper() == catalog.currency.upper()
        and not price_key(model)[0]
    ]
    # The checked rows first, then the whole list of a provider (``live``), which can be hundreds.
    rows.sort(key=lambda model: (model.live, model.pricing.amount))
    want = key(words)
    exact = [m for m in rows if words == m.id or want == key(m.display_name)]
    near = [m for m in rows if want <= key(m.display_name)]
    if exact or (want and len(near) == 1):
        return str((exact or near)[0].id)
    shown = near or rows
    names = ", ".join(f"{m.display_name} (${m.pricing.amount:g})" for m in shown[:12])
    more = f", and {len(shown) - 12} more" if len(shown) > 12 else ""
    # Not "connected model": the Studio reads that as "open Connect" (``steps.price``).
    said = "more than one model is called" if want and near else "no model with a price is called"
    raise OlfError(f"{said} {words[:60]!r}. For this there are: {names or 'none'}{more}")


def run_one(
    capability: str,
    params: dict[str, Any],
    *,
    model: str | None = None,
    yes: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
    engine: Any = None,
    own: tuple[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Plan one model call, check its price, then (unless ``dry_run``) run it, as a render does.

    Text steps (``t2t``) and music and SFX cues use it; a shot render has its own workflow.
    ``own``: the operation ID of the run and what it holds as ``olf`` (``_start``).

    Returns:
        ``{"plan": [{"node", "model", "amount", "capability"}], "total", "unpriced", "output",
        "provenance"}``. ``output`` is the result's bytes and ``provenance`` the take's
        provenance (provider, model, prompt, parameters, created, cost); both None for a dry run.

    Raises:
        OlfError: No connected model has the capability, the price stops it, or the run fails.
    """
    from vinci_core.catalog import price_key
    from vinci_core.cost import plan_workflow
    from vinci_protocol.models import WorkflowSpec

    if engine is None:
        from vinci_runtime.engine import Engine

        engine = Engine()
    if not engine.routing_providers():
        raise OlfError("no providers are connected: run `vinci init --demo` or add a provider key")
    node = _node(capability, capability, model, params, params.get("olf_take"))
    shape = {"id": f"olf:{capability}", "version": "0.1.0", "edges": []}
    shape["preference"] = engine.config.preference or "cheapest"
    try:
        rows = plan_workflow(
            engine.catalog(),
            WorkflowSpec.model_validate(shape | {"nodes": [node]}),
            available_providers=engine.routing_providers(),
        )
    except (KeyError, ValueError) as exc:
        raise OlfError(f"no connected model can make {capability} ({exc})") from exc
    spec, amount = rows[0]["model"], float(rows[0]["estimate"].amount)
    unpriced = [spec.id] if price_key(spec)[0] else []  # amount 0 on a live provider: per token
    plan = [
        {"node": capability, "model": spec.id, "label": spec.display_name, "amount": amount}
        | {"capability": capability}
    ]
    result: dict[str, Any] = {"plan": plan, "total": amount, "unpriced": unpriced}
    result |= {"output": None, "provenance": None}
    log.info(
        "%s plan: %s $%.4f%s", capability, spec.id, amount, " (no flat price)" * bool(unpriced)
    )
    if dry_run:
        return result
    if max_total is not None and amount > max_total + 1e-9:
        raise OlfError(
            f"the price changed: this costs ${amount:.2f}, more than the ${max_total:.2f} you "
            "confirmed. Check the price again"
        )
    if (amount > 0 or unpriced) and not yes:
        extra = f" ({spec.id} has no flat price)" if unpriced else ""
        raise OlfError(f"this costs ${amount:.2f}{extra}. Run again with --yes to spend it")
    node["model_id"] = spec.id  # run the model that was priced
    asked: dict[str, Any] = {"workflow": WorkflowSpec.model_validate(shape | {"nodes": [node]})}
    asked["preference"] = shape["preference"]
    run = _start(engine, *(own or ()), **asked)
    if run.get("state") != "completed":
        reason = run.get("awaiting_reason") or run.get("error") or "unknown"
        raise OlfError(f"run {run.get('id')} is {run.get('state')}: {reason}")
    info = run["nodes"][capability]
    job = engine.store.get_job(info["job_id"])
    receipt = job.receipt if job is not None else None
    result["output"] = engine.cas.get(str(info["output"]))
    result["provenance"] = {
        "provider": receipt.provider if receipt else spec.provider,
        "model": spec.id,
        "prompt": str(params.get("prompt") or ""),
        "parameters": {k: params[k] for k in ("duration",) if k in params},
        "created": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        **(
            {"cost": {"amount": round(receipt.computed_cost, 6), "currency": receipt.currency}}
            if receipt
            else {}
        ),
    }
    log.info("%s run %s: %s, %d bytes", capability, run.get("id"), spec.id, len(result["output"]))
    return result


def _node(
    node_id: str, cap: str, model: str | None, params: dict[str, Any], take_id: str | None
) -> dict[str, Any]:
    # olf_take is Vinci-only: providers send only the params they know. It makes each take a new
    # generation, not a $0 replay of the last identical request.
    params = {k: v for k, v in params.items() if v not in (None, "")} | {"olf_take": take_id}
    return {
        "id": node_id,
        "type": "generate",
        "capability": cap,
        "model_id": model,
        "params": params,
    }


def _move_node(view: dict[str, Any], still: Any, take_id: str) -> dict[str, Any]:
    """The media node of an engine move: the held still under the shot's camera move.

    Raises:
        OlfError: A still cannot do the move (a dolly, a crane, an orbit, handheld).
    """
    from vinci_media import MediaError
    from vinci_media.camera import MOVES, check

    from vinci_olf.validate import schema_errors

    camera, defaults = view.get("camera") or {}, view.get("defaults") or {}
    move = camera.get("move") or "static"
    if move not in MOVES:
        raise OlfError(
            f"the engine cannot make a {move} move from a held drawing: use one of "
            f"{', '.join(MOVES)}, or set camera.render to model"
        )
    # Render does not validate the show first, so check what the move reads: a wrong type or a
    # huge frame must stop here with a plain reason, not inside the runtime.
    fields = {k: v for k, v in camera.items() if k != "template"}
    if errors := schema_errors("camera", fields):
        raise OlfError(f"camera.{errors[0]}")
    size, fps = str(defaults.get("resolution") or "1920x1080"), defaults.get("fps") or 24
    try:
        wide, _, high = size.partition("x")
        check(int(wide), int(high), float(fps), float(view["duration"]))
    except (MediaError, ValueError) as exc:
        raise OlfError(f"an engine move cannot use defaults {size} at {fps} fps: {exc}") from exc
    params = {
        "op": "camera_move",
        "media": still,
        "size": size,
        "fps": fps,
        "seconds": float(view["duration"]),
        "move": move,
        **{k: camera[k] for k in MOVE_KEYS[1:] if k in camera},
        "seed": take_id,  # the same shake for the same take
        "olf_take": take_id,
    }
    return {"id": "video", "type": "media", "params": params}


def _layout_note(p: Project, control: dict[str, Any], take: str | None) -> list[str]:
    """Say when a reference render's keyframe was not drawn from the shot's keyframe layout: the
    clip copies the keyframe's framing (COREPRODUC-742). A keyframe drawn from the pin frame has it
    in its recorded references (``references`` puts it last), so a keyframe drawn from an older pin
    frame gets the note too (CodeRabbit on #736).

    Measured on Lamp Oil sh010 (2026-11-20): with kf1, drawn before the scene lab and kept, the
    clip came out wide (people about 0.45 of the frame height); with a keyframe drawn from the
    pin frame, it kept the pin video's framing (about 0.85).
    """
    board = _leaves(control.get("storyboard"))[:1]
    if not take or not board or take not in p.docs:
        return []
    if board[0] in ((p.docs[take].data or {}).get("inputs") or {}).get("references", []):
        return []
    name = take.rsplit("/", 1)[-1]
    return [
        f"{name} was not drawn from this shot's keyframe layout, so the clip copies {name}'s "
        "framing, not the pin video's. Draw a new keyframe: it starts from the pin frame"
    ]


def _drift_note(p: Project, shot: str) -> list[str]:
    """Say when the shot's camera words or length changed after its pin video was recorded
    (``scene_lab.pin_video_drift``): the clip plays the old camera and timing until Use records
    it again. It joins ``_layout_note``, so the hosted Studio gets it with its stop too."""
    from vinci_olf.scene_lab import pin_video_drift

    drift = pin_video_drift(p, shot)
    if not drift:
        return []
    return [
        f"the pin video was recorded before {', '.join(drift)} changed; open Stage and click "
        "Use again to re-record it"
    ]


def _soft(p: Project, view: dict[str, Any], still: Any) -> list[str]:
    """Say when an engine move enlarges its keyframe: a push shows the size of the drawing."""
    from vinci_media.camera import drawing_size, upscale

    if not str(still).startswith("asset/"):
        return []  # a keyframe that this render draws first has no size yet
    camera = view.get("camera") or {}
    size = str((view.get("defaults") or {}).get("resolution") or "1920x1080").partition("x")
    path = p.local_file(str(still))  # a missing file stops the render (OlfError)
    try:
        drawing = drawing_size(path)
    except (OSError, ValueError):  # no image that Pillow reads: the note is only advice
        log.info("render %s: no size for %s, so no note on the move", view.get("id"), path.name)
        return []
    factor = upscale(
        drawing,
        (int(size[0]), int(size[2])),
        camera.get("move") or "static",
        amount=camera.get("amount"),
        center=camera.get("center"),
        canvas=camera.get("canvas"),
    )
    if factor <= SOFT:
        return []
    return [
        f"the keyframe is {drawing[0]} px wide and this move enlarges it {factor:.1f}x, so "
        "the picture can look soft: use a larger keyframe or a smaller amount"
    ]


def _extensions(provider: str, *levels: Any) -> dict[str, Any]:
    """Return model parameters from ``extensions.<provider>`` of each level, lower levels last.

    The namespace is the Vinci provider ID of the planned model (``elevenlabs``, ``fal``,
    ``mock``), for example a voice's ``elevenlabs: { voice_id: ... }``. Other namespaces,
    such as ``x-router``, are not parameters (SPEC.md, Extensions). Empty values are left out.
    """
    found: dict[str, Any] = {}
    for level in levels:
        ext = level.get("extensions") if isinstance(level, dict) else None
        ext = ext.get(provider) if isinstance(ext, dict) else None
        if isinstance(ext, dict):
            found |= {k: v for k, v in ext.items() if v not in (None, "")}
    return found


def _output(p: Project, take_id: str | None) -> str:
    output = p.docs[str(take_id)].data.get("output")
    if not output:
        raise OlfError(f"take {take_id} has no output")
    return str(output)


def _stage(engine: Any, p: Project, ref: str) -> str:
    """Copy a whole reference file into the runtime CAS and return its ID."""
    from vinci_provider_sdk.local_image import sniff_media_mime

    path = p.local_file(ref)
    data = path.read_bytes()
    staged = str(
        engine.ingest_bytes(data, mime=sniff_media_mime(data) or "image/png", filename=path.name).id
    )
    log.info("staged %s as %s", ref, staged)
    return staged


def record_render(
    p: Project,
    job: dict[str, Any],
    outputs: dict[str, bytes],
    receipts: dict[str, dict[str, Any]] | None = None,
) -> list[str]:
    """Write a finished render job: each output into ``takes/`` with its take file, and the lock.

    A keyframe or video node is one take. The dialogue nodes (``line1``, ``line2``, ...) are
    one audio take together: their audio is joined in order (``_speech``).

    Args:
        p: The project, loaded again when time passed since the plan. The takes keep the plan's
            view, so a take made while the show changed shows as stale, not as fresh.
        job: ``plan_render``'s job. Its ``license`` (``take_license``) goes on every take; a job
            without one gets the show's license now.
        outputs: Node ID -> the node's output bytes.
        receipts: Node ID -> ``{"provider", "model", "cost", "currency"}``, for provenance.

    Returns:
        The new take IDs.
    """
    with _RECORDING:  # a local run's IDs are chosen and written under one lock
        return _record_takes(p, _own_ids(p, job) if job.get("run") else job, outputs, receipts)


def _own_ids(p: Project, job: dict[str, Any]) -> dict[str, Any]:
    """The final take IDs of a local run's job, all chosen before a file is written.

    Each local take names its run (``extensions.x-vinci.run``). A planned ID whose take file
    belongs to another run moves to the next free ID past every ID the job plans, so a variation
    never lands on another variation of the same job. The run's own take (a retry) keeps its ID.
    ``record_parked`` saves the result on the run before the write, so a retry after a failed
    write reuses the same IDs. Bugs (CodeRabbit on #830, found in review, 0 reports): a render
    and an approval that both planned kf1 replaced one take; a moved variation then wrote over
    its own second variation; and a retry after a moved write made a duplicate take.
    """
    run, moved = str(job["run"]), dict[str, str]()
    planned = list(dict.fromkeys(str(n["params"]["olf_take"]) for n in job["nodes"]))
    taken = set(planned)
    for take in planned:
        path = p.root / "takes" / f"{take}.yaml"
        if path.is_file() and own_fields(read(path)).get("run") != run:
            shot, name = take.rsplit("/", 1)
            moved[take] = _next_take(p, shot, re.sub(r"\d+$", "", name), taken)
            taken.add(moved[take])
    if moved:
        log.warning("run %s: other renders hold %s, so it writes %s", run, list(moved), moved)
    return _renamed(job, moved)


def _record_takes(
    p: Project,
    job: dict[str, Any],
    outputs: dict[str, bytes],
    receipts: dict[str, dict[str, Any]] | None = None,
) -> list[str]:
    """``record_render`` without its lock."""
    from vinci_provider_sdk.local_image import sniff_media_mime

    nodes, view, refs, ids = job["nodes"], job["view"], job["refs"], job["ids"]
    license_, receipts = job.get("license") or take_license(p), receipts or {}
    created, written, lock = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"), [], {}
    # The input files this render used (SPEC.md: the engine adds them to the lock file).
    for asset, rel in (job.get("ref_files") or {}).items():
        digest, path = asset.removeprefix("asset/"), p.root / rel
        if asset in p.lock or not path.is_file() or p.sha256(path) != digest:
            continue  # locked already, or the file changed after the plan
        # A hosted show's stand-in file has no bytes to sniff, so its name gives the type.
        mime = sniff_media_mime(path.read_bytes()) or mimetypes.guess_type(rel)[0]
        lock[asset] = _lock_entry(
            rel, digest, mime or "application/octet-stream", "uploaded", license_
        )
    speech = nodes and nodes[0].get("capability") == "tts"
    kinds = [("video" if node["id"] == "video" else "keyframe", [node]) for node in nodes]
    groups = [("audio", nodes)] if speech else kinds
    for kind, group in groups:
        take_id = str(group[0]["params"]["olf_take"])  # each node names its take
        spans: list[list[float]] = []
        if speech:
            blob, spans = _speech([outputs[n["id"]] for n in group])
        else:
            blob = outputs[group[0]["id"]]
        digest = hashlib.sha256(blob).hexdigest()  # the CAS digest too: CAS keys are SHA-256
        mime = sniff_media_mime(blob) or "application/octet-stream"
        rel = Path("takes", f"{take_id}.{EXT.get(mime, 'bin')}")
        (p.root / rel).parent.mkdir(parents=True, exist_ok=True)
        (p.root / rel).write_bytes(blob)
        lock[f"asset/{digest}"] = _lock_entry(rel.as_posix(), digest, mime, "generated", license_)
        take: dict[str, Any] = {
            "id": take_id,
            "kind": kind,
            "status": "draft",
            "output": f"asset/{digest}",
        }
        if job.get("run"):  # the run that wrote it: its retry may write it again (_own_ids)
            take["extensions"] = {"x-vinci": {"run": str(job["run"])}}
            if job.get("retake"):  # the message that proposed it (proposal.add_state)
                take["extensions"]["x-vinci"]["proposal"] = job["retake"]["proposal"]
        if len(spans) > 1:  # where each line is in the file (vinci_olf.sounds); in no hash
            take.setdefault("extensions", {}).setdefault("x-vinci", {})["lines"] = spans
        inputs: dict[str, Any] = {"references": refs} if kind == "keyframe" and refs else {}
        frames: dict[str, str] = {}
        moved = group[0].get("type") == "media"  # an engine move, exact to the frame
        if kind != "keyframe" and (duration := _duration(p.root / rel, exact=moved)):
            take["duration"] = duration
        if kind == "video" and from_keyframe(view):
            new = outputs.get("keyframe")  # drawn in this render, else the chosen keyframe
            frames = {
                "first_frame": f"asset/{hashlib.sha256(new).hexdigest()}"
                if new is not None
                else _output(p, ids["keyframe"])
            }
            inputs = {"first_frame": ids["keyframe"]}
        take["inputs_hash"] = inputs_hash(view, kind, frames)
        save_inputs(p, take_id, hash_view(view, kind, frames))  # explains a later stale state
        if inputs:
            take["inputs"] = inputs
        got = [receipts.get(node["id"]) or {} for node in group]
        paid = [row for row in got if row.get("cost") is not None]
        params = group[0]["params"]
        prompts = [node["params"]["prompt"] for node in group if "prompt" in node["params"]]
        take["provenance"] = {
            "provider": (paid[0].get("provider") if paid else None) or "unknown",
            "model": got[0].get("model") or "unknown",
            **({"prompt": "\n".join(prompts)} if prompts else {}),  # one per line; none for a move
            **(
                {"negative_prompt": params["negative_prompt"]}
                if params.get("negative_prompt")
                else {}
            ),
            "parameters": {
                k: params[k] for k in ("aspect_ratio", "duration", *MOVE_KEYS) if k in params
            },
            "created": created,
            **(
                {
                    "cost": {
                        "amount": round(sum(row["cost"] for row in paid), 6),
                        "currency": paid[0].get("currency"),
                    }
                }
                if paid
                else {}
            ),
        }
        if kind != "audio" and (check := palette_check(p.root / rel, palettes(view))):
            take["qa"] = [check]  # the palette check: a cheap signal, not a likeness score
        write(take, p.root / "takes" / f"{take_id}.yaml")
        log.info("wrote take %s (%s, model %s)", take_id, rel, take["provenance"]["model"])
        written.append(take_id)
    p.add_to_lock(lock)
    if ours := job.get("retake"):
        from vinci_olf import recast, retake

        if "entry" in ours:
            recast.write_entry(p, ours, outputs)
        else:
            said = ours["changes"], ours["before"]
            retake.write_changes(p, job["shot"], *said, written, voice=bool(speech))
    return written


def _speech(blobs: list[bytes]) -> tuple[bytes, list[list[float]]]:
    """Join the audio of each dialogue line, in order, into one WAV (``LINE_GAP`` s between).

    Returns:
        The WAV, and the start and the end of each line's file in it, in seconds.
    """
    from vinci_media import join_audio

    from vinci_olf.sounds import RATE, samples

    with tempfile.TemporaryDirectory(prefix="olf-audio-") as raw:
        parts = [Path(raw, f"line{i}") for i in range(len(blobs))]
        for part, blob in zip(parts, blobs, strict=True):
            part.write_bytes(blob)
        joined = join_audio(parts, Path(raw, "dialogue.wav"), gap=LINE_GAP).read_bytes()
        spans, at = list[list[float]](), 0.0
        try:
            for part in parts if len(parts) > 1 else ():  # an MP3's own length is not exact
                end = at + len(samples(part)) / RATE
                spans.append([round(at, 3), round(end, 3)])
                at = end + LINE_GAP
        except (OSError, subprocess.SubprocessError) as exc:  # never lose a take that was paid
            log.warning("no line times for this dialogue take: %s", exc)
            spans = []
        return joined, spans


def _lock_entry(
    uri: str, digest: str, mime: str, source: str, license_: dict[str, Any]
) -> dict[str, Any]:
    return {
        "uri": uri,
        "hash": f"sha256:{digest}",
        "type": mime,
        "source": source,
        "license": dict(license_),
    }


def _duration(path: Path, exact: bool = False) -> str | None:
    """Probe the real clip length (a model can round the asked duration).

    ``exact`` keeps the millisecond (``0.542s``), for an engine move: it is exact to the frame,
    and a tenth of a second is more than two frames, so the cut would lose a frame.
    """
    try:
        from vinci_media import probe

        return f"{probe(path)['duration']:.{3 if exact else 1}f}s"
    except Exception as exc:  # noqa: BLE001 - a missing ffprobe must not lose the take
        log.warning("could not probe %s: %s", path, exc)
        return None
