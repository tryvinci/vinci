---
name: studio
description: Make images, videos and Shows in the user's Vinci Studio with the vinci MCP tools (vinci.*, vinci.olf_*). Use when the user asks to generate, animate or price an image or video clip with Vinci, to make or change a show (bible, storyboard, 3D stage, renders, takes, cut, export), or to check a Vinci run. Covers price first, polling, start images, the Shows workflow, Studio links, refused calls and how to write video prompts that move.
---

# Vinci Studio

The `vinci` MCP server runs the user's Vinci Studio. A run costs the same credits as in the Studio and shows in the Studio (`studio_url` in each run). The hosted server is `https://app.tryvinci.com/mcp`. The first call opens a Vinci sign-in page. There is no API key.

## Tools

Read the tool list from the server (`tools/list`). It is the source of truth: new tools come with their own descriptions. These are the core tools; the Shows tools are in [Shows](#shows). The local daemon has more (skills, workflows).

| Tool | Use | Credits |
| --- | --- | --- |
| `vinci.models_list` | Models the user can run (`capability`: `image` or `video`), with `pricing`, `constraints` and `capabilities` (`t2i`, `i2i`, `t2v`, `i2v`) | 0 |
| `vinci.cost_estimate` | Price of one run (`model_id`, `inputs`) and the user's `balance` and `enough` | 0 |
| `vinci.image_generate` | Start an image run (`prompt`; optional `model_id`, `inputs`, `max_credits`) | model price |
| `vinci.video_generate` | Start a video run (same arguments) | clip price |
| `vinci.jobs_get` | Read a run (`run_id`). Reading it also moves it forward | 0 |
| `vinci.media_inspect` | Read one asset (`vinci://assets/{id}` or the id): type, size, url | 0 |

## Steps

1. **Pick a model.** Call `vinci.models_list` with the capability. Use a `model_id` from it, never a guessed id. Read `constraints` for the allowed `inputs` (for example `aspect_ratio`, `resolution`, `duration` in seconds). No `model_id` gives the default model.
2. **Price first.** Call `vinci.cost_estimate` with the same `model_id` and `inputs`. Tell the user the credits and the balance. Get the user's yes before each paid run. A run on the user's own provider account (Connect) costs 0 credits.
3. **Start with a cap.** Send `max_credits` equal to the price the user agreed to. A higher price refuses the run, and nothing starts.
4. **Poll.** The start returns a `run_id`. Call `vinci.jobs_get` every 10–20 s until `state` is `completed` or `failed`. On the hosted server nothing runs between reads, so do not stop polling early. Do not start the run again to "retry": each start is a new charge.
5. **Report.** When completed, each item in `outputs` has an `id` and a `url`. Give the user the url and the `studio_url`.

## Shows

A show is a series in the Studio: a bible (characters, locations, props, voices, the style), episodes, scenes and shots. Each shot gets takes: keyframes (stills), videos and dialogue. Approved takes make an episode's cut, and the cut exports as a video. The tools are `vinci.olf_*`; `path` is the show (`show:<id>`, or `show_id`).

1. **Find or make the show.** `vinci.olf_shows` lists the user's shows. `vinci.olf_new` makes one: `title`, `medium` (for example `2D anime`), `aspect`, a first `character` (`name`, `description`, `sheet_asset_id`), and a `script` for episode 1. Scene headings (`EXT. PIER - NIGHT`) make scenes and locations, and each action sentence or line makes a shot. `sample: true` copies the rendered Lamp Oil sample to learn from.
2. **Read it.** `vinci.olf_project` gives the bible, the episodes, scenes and shots with their takes, and the issues. `vinci.olf_resolve` gives one shot: its cast, place, camera, prompts and the price of each render kind.
3. **Write the bible.** `vinci.olf_bible`: `add_character` (`name`, `description`, optional `sheet_asset_id`), `add_location` and `add_prop` (`name`, `description`, optional `reference_asset_id`); each answer has the new `entry` id. Also `update` (name, description), `add_sheet` and `add_reference` with an image `asset_id` (make the image with `vinci.image_generate`, or send one with `vinci.upload_start`), `write_yaml` for any other field.
4. **Write the storyboard.** `vinci.olf_storyboard`: `add_scene`, `add_shot`, `set_shot` (`fields`: description, duration, `framing`, `lens`, `angle`, `move`), `set_cast` (who is in a scene), `set_direction` (one shot's own `characters`, `props` and `dialogue` lines `{speaker, line}`: a key you leave out stays, `null` takes the scene's again, `[]` states none), `delete` (one of `episode`, `scene` or `shot`, with all its shots and takes: ask the user first), `import_script`. Then `vinci.olf_validate`, and fix each error before a render.
5. **Stage in 3D (option).** `vinci.olf_stage` with `action: prompt` and a shot (or scene) as `target` returns the Stage prompt. Answer it yourself: one HTML file with the scene JSON in `<script id="vinci-scene">`. Send it with `action: save`: a shot returns `try` and its check `issues`; a scene returns `room_try`, which you promote to a new room version with `action: keep_room` (`room_try` or edited `pieces`). `action: check` validates an unsaved shot try (`target`, `data`; `room` defaults to the scene's newest). To use a shot try as the shot's keyframe layout, no browser is needed:
   1. Iterate on the scene HTML with the user (show them a preview) until they agree it is final.
   2. Save that final HTML with `vinci.olf_stage` `action: save`.
   3. Render the try's start frame from your HTML: the clay set and the striped pins, seen from the shot's camera, as a PNG. For a shot with `camera.render: reference`, also record its pin video (MP4, 2-30 s). Send each with `vinci.upload_start` and `vinci.upload_complete`.
   4. Call `vinci.olf_stage` with `action: use`, the shot as `target`, `try`, `frame_asset_id` (and `video_asset_id`; `pin` is the pin shape you drew: `pin`, `one-piece` or `capsule`). The answer shows the new layout frame and the shot's `studio_url`. Then render keyframes.
6. **Render.** `vinci.olf_render` with `dry_run: true` gives the plan and the price. Get the user's yes, then render with `max_credits` equal to that price. Keyframes first (cheap stills, `count` up to 4), then the video from the approved keyframe. Poll with `vinci.jobs_get` (`wait_seconds: 25`) until the takes are recorded. `audio` (dialogue) needs the user's own ElevenLabs key on Connect.
7. **Review.** `vinci.olf_review` with `take` and `status: approved` approves a take and makes it the shot's pick. Show the user the previews first.
8. **Cut and export.** `vinci.olf_cut`: `use_approved` puts the approved takes in the episode's cut and keeps the edits of each clip; `set_clip` changes one clip (`clip` counts from 0), also its color: `fields: {"grade": {"warmth": 20}}` (warmth, brightness, contrast, saturation, -100 to 100); `export` starts the video export; `export_status` (every 20-30 s) gives the files and their download urls.

**Give the user the Studio link.** Each Shows answer has `studio_url`: it opens that show, shot, bible entry or cut in Vinci Studio, signed in, in the right project. After each step, give the user the link to the place you changed, so they can see it and change it by hand. Example: `https://app.tryvinci.com/studio?project=…#shows/night-ferry-1aa7feaa/shot/e01/s02/sh010`.

## Start images

A start image is an **asset id from an earlier output** (`outputs[].id`), not a web link. Put it in `inputs.image` (or `inputs.first_frame_url`). A start image switches the run to image-to-image or image-to-video, so pick a model whose `capabilities` has `i2i` or `i2v`. Common chain: make a still, check it with the user, then animate it with `vinci.video_generate`.

## Refused calls

A refused call is a tool result with `isError: true` and one sentence that says what to fix: not enough credits, a price above `max_credits`, a model that cannot make this kind of output, a bad argument. Read the sentence, fix that one thing, and tell the user. Do not loop on the same call.

## Video prompts that move

These rules come from the Seedance prompt reference that the Vinci Shows engine uses ([ai-filmmaking-camera-control-seedance-2-5](https://github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5), MIT; see `docs/prompt-anatomy.md` there). They apply to most video models.

- **Write each move as start, direction and arrival.** "Mira walks from frame left toward the table, then stops beside it", not "Mira at the table". A move under about 1 m often comes out small or not at all, so make moves full steps.
- **No still words.** "Still", "motionless", "stands still", "does not move" make a statue. For a person who keeps their place, write a small live action (breathes, turns the head, shifts weight).
- **No locked-off clips.** A clip where nothing moves comes back stiff. Give the camera one move (a slow push in, a pan, a dolly) or give a person a full move.
- **Images are for looks only.** A start or reference image sets how people and things look. The model also copies its layout, so a picture of the place fixes the framing. Write the blocking and the moves in words.
- **One shot, one idea.** Name the subject, the action, the camera move and the look, in that order. Give sizes and places in the frame ("fills half the frame height, at frame left") when framing matters.

## Local daemon (option)

The open-source Vinci runtime serves the same tool names at `POST /mcp` on the local daemon (default `http://127.0.0.1:4310/mcp`), on the user's own provider keys. `./scripts/vinci mcp print-config` prints the client config. To use it in Claude Code: `claude mcp add --transport http vinci-local http://127.0.0.1:4310/mcp`. Tool list: `packages/mcp/README.md` in [tryvinci/vinci](https://github.com/tryvinci/vinci).
