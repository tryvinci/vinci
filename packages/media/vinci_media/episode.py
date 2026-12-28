"""Episode assembly for exports: clips in one format, joined with cuts or fades, with subtitles.

The OLF engine (``vinci_olf.export``) uses these. Subtitles are caption images
(``vinci_media.letters``) laid over the video with ffmpeg's ``overlay`` filter, so they work with
any ffmpeg build: Homebrew ffmpeg has neither ``drawtext`` nor ``subtitles`` (libass).
"""

from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from vinci_media.encoders import pick_video_encoder
from vinci_media.ops import FFMPEG, FFPROBE, MediaError, probe, require_ffmpeg

log = logging.getLogger(__name__)
# Tags that say "BT.709, limited range": how a player reads the pixels.
NAME_709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709"
TAG_709 = f"{NAME_709}:range=tv"
BT_601 = ("smpte170m", "bt470bg")
BITRATE = "8M"  # h264_videotoolbox needs a bitrate; 8 Mb/s keeps 1080p clean


def _run(cmd: list[str], what: str) -> None:
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if proc.returncode != 0:
        raise MediaError(proc.stderr.strip()[-600:] or f"ffmpeg {what} failed")


def has_audio(path: Path) -> bool:
    """Return True when the file has a sound stream."""
    require_ffmpeg()
    proc = subprocess.run(
        [
            FFPROBE,
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
            str(path),
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    return bool(proc.stdout.strip())


def _color(path: Path) -> tuple[str, str]:
    """The YUV matrix a video names (``""`` when it names none), and the one a browser reads it
    with: its own, else BT.709 from 720 lines up and BT.601 below. ffmpeg takes BT.601 for both."""
    entries = ["-select_streams", "v:0", "-show_entries", "stream=height,color_space", "-of"]
    proc = subprocess.run(
        [FFPROBE, "-v", "error", *entries, "json", str(path)],
        check=False,
        capture_output=True,
        text=True,
    )
    streams: list[dict[str, Any]] = json.loads(proc.stdout or "{}").get("streams") or [{}]
    stream = streams[0]
    tag = str(stream.get("color_space") or "").replace("unknown", "")
    return tag, tag or ("bt709" if int(stream.get("height") or 0) >= 720 else "smpte170m")


def _color_filter(src: Path, still: bool, matrix: list[float] | None, lut: Path) -> str:
    """The ffmpeg filters that make a clip BT.709 as a browser shows it, with its grade.

    A clip that a browser reads as BT.709 and that has no grade keeps its numbers: it only gets
    the name of its colors. Without a name, a player reads the export by its size, so a small clip
    or a still changed color in an HD export (COREPRODUC-907, first seen 2026-12-23).

    A 3D LUT with only the 8 corners holds the matrix exactly: ffmpeg interpolates between them in
    a straight line and clips only the result. (``colorchannelmixer`` stops at a gain of 2.)

    Args:
        src: The clip's file: its color tags say how to read its YUV.
        still: ``src`` is an image, which ffmpeg already reads as a browser does.
        matrix: The grade as ``feColorMatrix`` has it: 3 rows of ``red, green, blue, offset``, for
            sRGB values from 0 to 1. ``None``: no grade.
        lut: Where to write the LUT (``.cube``).
    """
    tag, read = _color(src)
    source = "auto" if still or tag else read  # auto: the file's own tags
    log.info("color %s: read as %s (tag %s), matrix %s", src.name, source, tag or "none", matrix)
    if matrix is None and not still and read not in BT_601:
        return "" if tag else f"{NAME_709},"
    grade = f"lut3d=file={_lut(matrix, lut)}," if matrix else ""
    exact = "flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp"
    return (
        f"scale=in_color_matrix={source}:out_range=pc:{exact},format=gbrp16le,{grade}"
        f"scale=out_color_matrix=bt709:out_range=tv:{exact},format=yuv420p,{TAG_709},"
    )


def _lut(matrix: list[float], lut: Path) -> str:
    """Write a color matrix as a LUT of 8 corners; its path, as an ffmpeg filter takes it."""
    corners = [(r, g, b) for b in (0, 1) for g in (0, 1) for r in (0, 1)]  # red changes first
    rows = [matrix[i : i + 4] for i in (0, 4, 8)]
    values = [
        " ".join(f"{m[0] * r + m[1] * g + m[2] * b + m[3]:.6f}" for m in rows)
        for r, g, b in corners
    ]
    lut.write_text("\n".join(["LUT_3D_SIZE 2", *values, ""]), encoding="utf-8")
    # A path in a filter is escaped twice: for the option, then for the filter graph.
    name = re.sub(r"([\\':])", r"\\\1", str(lut))
    return re.sub(r"([\\'\[\],;])", r"\\\1", name)


def normalize_clip(
    src: Path,
    dst: Path,
    start: float,
    end: float,
    width: int,
    height: int,
    fps: int,
    *,
    still: bool = False,
    audio: Path | None = None,
    matrix: list[float] | None = None,
) -> Path:
    """Cut ``start`` to ``end`` seconds of a clip into the episode format.

    The result is ``width`` x ``height`` (fit, then pad), ``fps`` frames a second, with stereo
    AAC sound, so clips can be joined with fades. The sound is ``audio`` when given (from the
    start of the clip), else the clip's own, else silence; a shorter sound ends in silence.

    Args:
        src: A video, or a still image when ``still`` is True (it plays for ``end - start`` s).
        dst: The output file.
        start: First second of the clip to keep.
        end: Last second of the clip to keep.
        width: Frame width of the episode.
        height: Frame height of the episode.
        fps: Frames per second of the episode.
        still: ``src`` is an image (a keyframe take in the cut).
        audio: A separate sound for the clip, such as an OLF dialogue take.
        matrix: The clip's color grade (``vinci_olf.grade.matrix``): 3 rows of ``red, green, blue,
            offset``. The black bars of the pad get no grade.

    The result names its colors (``_color_filter``), so each player shows them as the preview does.
    """
    require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    length = f"{max(end - start, 0.04):.3f}"
    inputs = (
        ["-loop", "1", "-t", length, "-i", str(src)]
        if still
        else ["-ss", f"{start:.3f}", "-t", length, "-i", str(src)]
    )
    sound = audio is None and not still and has_audio(src)
    if audio is not None:
        inputs += ["-i", str(audio)]
    elif not sound:
        inputs += [
            "-f",
            "lavfi",
            "-t",
            length,
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
        ]
    lut = dst.with_suffix(".cube")
    color = _color_filter(src, still, matrix, lut)
    # Bug fixed (since the first export, 2026-11-08, found by a test, COREPRODUC-1053): after the
    # filter `scale` of FFmpeg 7.1.0, which the apps bring, the last picture stays for one frame
    # only. A video with 2 pictures a second (the free test model) then ended before a fade could
    # start, and the film lost a clip. So `tpad` keeps the last picture, as `apad` does for a sound.
    vf = (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease,{color}"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},"
        "tpad=stop=-1:stop_mode=clone,format=yuv420p"
    )
    _run(
        [
            FFMPEG,
            "-y",
            "-v",
            "error",
            *inputs,
            "-vf",
            vf,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0" if sound else "1:a:0",
            "-af",
            "apad",  # a shorter sound ends in silence; -t cuts the clip to its length
            "-t",
            length,
            "-c:v",
            pick_video_encoder(),
            "-b:v",
            BITRATE,
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-ac",
            "2",
            str(dst),
        ],
        "normalize",
    )
    lut.unlink(missing_ok=True)
    return dst


def join_clips(paths: list[Path], transitions: list[str], dst: Path, *, fade: float = 0.5) -> Path:
    """Join clips (all in one format, see ``normalize_clip``) in order.

    Each clip after the first starts with a cut, or with a crossfade of ``fade`` seconds when
    its transition is ``fade``. A fade overlaps the end of the clip before it.
    """
    require_ffmpeg()
    if not paths:
        raise MediaError("the cut has no clips")
    dst.parent.mkdir(parents=True, exist_ok=True)
    if len(paths) == 1:
        shutil.copyfile(paths[0], dst)
        return dst
    lengths = [float(probe(path)["duration"]) for path in paths]
    graph: list[str] = []
    video, audio, total = "[0:v]", "[0:a]", lengths[0]
    for i in range(1, len(paths)):
        if transitions[i] == "fade":
            d = min(fade, lengths[i] / 2, total / 2)  # a short clip gets a shorter fade
            # Bug fixed (since the first export, 2026-11-08, 0 reports, COREPRODUC-1048): a fade
            # after a hard cut stopped the export. concat counts in microseconds and a clip in the
            # units of its file, and xfade takes only two inputs with the same unit.
            graph.append(f"{video}settb=AVTB[m{i}];[{i}:v]settb=AVTB[n{i}]")
            graph.append(
                f"[m{i}][n{i}]xfade=transition=fade:duration={d:.3f}:offset={total - d:.3f}[v{i}]"
            )
            graph.append(f"{audio}[{i}:a]acrossfade=d={d:.3f}[a{i}]")
            total += lengths[i] - d
        else:
            graph.append(f"{video}{audio}[{i}:v][{i}:a]concat=n=2:v=1:a=1[v{i}][a{i}]")
            total += lengths[i]
        video, audio = f"[v{i}]", f"[a{i}]"
    inputs = [arg for path in paths for arg in ("-i", str(path))]
    _run(
        [
            FFMPEG,
            "-y",
            "-v",
            "error",
            *inputs,
            "-filter_complex",
            ";".join(graph),
            "-map",
            video,
            "-map",
            audio,
            "-c:v",
            pick_video_encoder(),
            "-b:v",
            BITRATE,
            "-c:a",
            "aac",
            "-pix_fmt",
            "yuv420p",
            str(dst),
        ],
        "join",
    )
    return dst


CUE_FORMAT = "aformat=sample_rates=48000:channel_layouts=stereo"


def _placed(i: int, cue: dict[str, Any]) -> str:
    """The filter chain of input ``i``: the cue at its start (``adelay``) and its volume."""
    delay = round(float(cue["start"]) * 1000)
    return f"[{i}:a]{CUE_FORMAT},adelay={delay}:all=1,volume={float(cue['volume']):.3f}"


def mix_cues(video: Path, cues: list[dict[str, Any]], dst: Path) -> Path:
    """Lay music and SFX cues over a video's sound (OLF episode ``audio`` list).

    Each cue starts at ``start`` seconds, plays at ``volume``, and with ``duck`` gets quieter
    while the video's own sound (the dialogue) plays: ffmpeg ``sidechaincompress`` keyed by that
    sound. The video stream is copied, and the mix lasts as long as the video.

    Args:
        video: The joined episode, with a sound stream (``normalize_clip`` gives every clip one).
        cues: ``[{"file": Path, "start": s, "volume": v, "duck": bool}]``.
    """
    require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not cues:
        shutil.copyfile(video, dst)
        return dst
    keys = [i for i, cue in enumerate(cues, 1) if cue["duck"]]  # one copy of the sound per duck
    graph = [f"[0:a]{CUE_FORMAT},asplit={len(keys) + 1}[main]" + "".join(f"[key{i}]" for i in keys)]
    for i, cue in enumerate(cues, 1):
        chain = _placed(i, cue)
        if cue["duck"]:
            graph += [
                f"{chain}[raw{i}]",
                f"[raw{i}][key{i}]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[c{i}]",
            ]
        else:
            graph.append(f"{chain}[c{i}]")
    mix = "".join(f"[c{i}]" for i in range(1, len(cues) + 1))
    graph.append(f"[main]{mix}amix=inputs={len(cues) + 1}:duration=first:normalize=0[out]")
    inputs = [arg for path in [video, *(cue["file"] for cue in cues)] for arg in ("-i", str(path))]
    _run(
        [FFMPEG, "-y", "-v", "error", *inputs, "-filter_complex", ";".join(graph)]
        + ["-map", "0:v", "-map", "[out]", "-c:v", "copy", "-c:a", "aac", str(dst)],
        "mix cues",
    )
    return dst


def extract_audio(video: Path, dst: Path) -> Path:
    """The sound of a video as a WAV: the dialogue stem of an OLF export."""
    require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    _run(
        [FFMPEG, "-y", "-v", "error", "-i", str(video), "-vn", "-c:a", "pcm_s16le", str(dst)],
        "audio",
    )
    return dst


def stem_cues(cues: list[dict[str, Any]], seconds: float, dst: Path) -> Path:
    """One WAV of ``seconds`` with each cue at its ``start`` and ``volume``, not ducked: a music
    or SFX stem of an OLF export (``cues`` as for ``mix_cues``)."""
    require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    graph = [f"{_placed(i, cue)}[c{i}]" for i, cue in enumerate(cues, 1)]
    mix = "".join(f"[c{i}]" for i in range(1, len(cues) + 1))
    graph.append(f"[0:a]{mix}amix=inputs={len(cues) + 1}:duration=first:normalize=0[out]")
    silence = ["-f", "lavfi", "-t", f"{seconds:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    inputs = [arg for cue in cues for arg in ("-i", str(cue["file"]))]
    _run(
        [FFMPEG, "-y", "-v", "error", *silence, *inputs, "-filter_complex", ";".join(graph)]
        + ["-map", "[out]", "-c:a", "pcm_s16le", str(dst)],
        "stem",
    )
    return dst


def join_audio(paths: list[Path], dst: Path, *, gap: float = 0.3) -> Path:
    """Join speech files in order into one WAV (mono, 48 kHz), with ``gap`` seconds between.

    The OLF engine joins the lines of a shot's dialogue into one audio take with this. The
    files can differ in format (MP3 from a provider, WAV from the mock); ffmpeg decodes each.
    """
    require_ffmpeg()
    if not paths:
        raise MediaError("no audio to join")
    dst.parent.mkdir(parents=True, exist_ok=True)
    graph = [
        f"[{i}:a]aformat=sample_rates=48000:channel_layouts=mono"
        + (f",apad=pad_dur={gap:.3f}" if i < len(paths) - 1 else "")
        + f"[a{i}]"
        for i in range(len(paths))
    ]
    graph.append(
        "".join(f"[a{i}]" for i in range(len(paths))) + f"concat=n={len(paths)}:v=0:a=1[out]"
    )
    inputs = [arg for path in paths for arg in ("-i", str(path))]
    _run(
        [FFMPEG, "-y", "-v", "error", *inputs, "-filter_complex", ";".join(graph)]
        + ["-map", "[out]", "-c:a", "pcm_s16le", str(dst)],
        "join audio",
    )
    return dst


def burn_cues(
    src: Path,
    dst: Path,
    cues: list[tuple[float, float, str]],
    *,
    width: int,
    height: int,
    sound: bool = True,
    audio: str = "copy",
) -> Path:
    """Burn subtitles into a video: each cue ``(start, end, text)`` shows between its times.

    Each cue is a caption image (white text on a dark box, bottom center, ``vinci_media.letters``)
    laid over the video with ``overlay``. Without cues the video is copied as it is. With
    ``sound=False`` the result has no audio stream; ``audio`` is its encoder.
    """
    from vinci_media.letters import font  # imported here: only exports need Pillow

    require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not cues and sound:
        shutil.copyfile(src, dst)
        return dst
    if not cues:  # no subtitles to burn: copy the picture only
        _run(
            [
                FFMPEG,
                "-y",
                "-v",
                "error",
                "-i",
                str(src),
                "-map",
                "0:v",
                "-c:v",
                "copy",
                "-an",
                str(dst),
            ],
            "mute",
        )
        return dst
    letters = font(max(20, height // 24))  # 45 px on a 1080 px frame, 80 px on a 1920 px frame
    margin = int(height * 0.06)
    with tempfile.TemporaryDirectory(prefix="vinci-cues-") as raw:
        images = [
            _caption(Path(raw) / f"cue{i}.png", text, letters, width)
            for i, (_, _, text) in enumerate(cues)
        ]
        graph, label = [], "[0:v]"
        for i, (start, end, _) in enumerate(cues, 1):
            graph.append(
                # Half-open [start, end): `between` includes both ends, so the frame where one line
                # ends and the next begins showed both (COREPRODUC-671, Lamp Oil export at 4.000 s).
                f"{label}[{i}:v]overlay=x=(W-w)/2:y=H-h-{margin}"
                f":enable='gte(t,{start:.3f})*lt(t,{end:.3f})'[o{i}]"
            )
            label = f"[o{i}]"
        inputs = ["-i", str(src), *[arg for image in images for arg in ("-i", str(image))]]
        _run(
            [
                FFMPEG,
                "-y",
                "-v",
                "error",
                *inputs,
                "-filter_complex",
                ";".join(graph),
                "-map",
                label,
                *(["-map", "0:a?", "-c:a", audio] if sound else ["-an"]),
                "-c:v",
                pick_video_encoder(),
                "-b:v",
                BITRATE,
                "-pix_fmt",
                "yuv420p",
                str(dst),
            ],
            "subtitles",
        )
    return dst


def _caption(path: Path, text: str, font: Any, width: int) -> Path:
    """Draw one caption image: the text wrapped to 86% of the frame width, on a rounded dark box."""
    from PIL import Image, ImageDraw

    from vinci_media.letters import depth, length, wrap, write

    rows = wrap(" ".join(text.split()), font, width * 0.86)
    pad, deep = int(font.size * 0.45), [depth(row, font) for row in rows]
    step = max(int(font.size * 1.25), max(deep) + font.size // 5)
    box_w = int(max(length(row, font) for row in rows)) + 2 * pad
    box_h = step * (len(rows) - 1) + pad + max(font.size + pad, deep[-1] + pad // 2)
    image = Image.new("RGBA", (box_w, box_h), (0, 0, 0, 0))
    box = (0, 0, box_w - 1, box_h - 1)
    ImageDraw.Draw(image).rounded_rectangle(box, radius=pad, fill=(0, 0, 0, 150))
    for i, row in enumerate(rows):
        write(image, ((box_w - length(row, font)) / 2, pad + i * step), row, font, "white")
    image.save(path)
    return path
