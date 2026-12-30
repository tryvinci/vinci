# vinci-mcp

Authored MCP tools served by the local daemon at `POST /mcp`.

The tool and argument names match the hosted Studio server (`app.tryvinci.com/mcp`), so one agent setup works on both. `initialize` takes the client's `protocolVersion` when it is one of 2025-11-25, 2025-06-18, 2025-03-26 or 2024-11-05 (else the newest), and returns `instructions`: price with `vinci.cost_estimate`, start a run, then poll `vinci.jobs_get`. Every tool lists a JSON Schema with a description per argument and its required arguments. A notification gets HTTP 202 with no body; `ping` answers `{}`.

A tool that fails returns a result with `isError: true` and one sentence the agent can act on (for example "Check the arguments: vinci.jobs_cancel needs run_id."). An unknown tool is JSON-RPC error -32602 and an unknown method -32601. A run that waits for approval (over `max_cost`, the monthly cap or `require_approval_over`) adds a second text block: the price, the reason, and the Studio link where the person approves or cancels it, `http://127.0.0.1:4311/#cost/<run_id>` (the port is `VINCI_STUDIO_PORT`), with `vinci jobs approve <run_id>` as the terminal fallback. No tool approves spend: only the person can (COREPRODUC-786).

Local and hosted differ in one argument: `max_cost` here is **USD**; the hosted server takes `max_credits` (Vinci credits). A top-level `prompt` goes into `inputs.prompt`, and the other `inputs` stay.

| Tool | Daemon |
| --- | --- |
| `vinci.models_list` | `GET /models` |
| `vinci.skills_search` | `GET /skills` |
| `vinci.image_generate` | `POST /runs` (`@tryvinci/image-generate`): `prompt` (required), `model_id`, `inputs`, `max_cost` |
| `vinci.video_generate` | `POST /runs` (`@tryvinci/video-generate`), same arguments |
| `vinci.media_inspect` | asset metadata |
| `vinci.workflow_run` | `POST /runs`: `skill` or `workflow`, plus the run arguments and `preference` |
| `vinci.jobs_get` | `run_id` (as hosted): `GET /runs/{id}`, the run with its state and outputs. `job_id`: `GET /jobs/{id}`, and a run id given as `job_id` reads the run |
| `vinci.jobs_cancel` | `POST /runs/{id}/cancel` |
| `vinci.cost_estimate` | estimate only (USD): `skill`, or only `model_id` and `inputs` as hosted (a video model picks `@tryvinci/video-generate`) |
| `vinci.presets_list` | `GET /presets` (generic, partner, and custom, each tagged with `source`) |
| `vinci.adapts_run` | `POST /adapts/batch` with one item (`asset_id` or `source_url`, plus `preset_ids`). Returns `batch_id`. |
| `vinci.batch_status` | `GET /adapts/batch/{batch_id}` |
| `vinci.olf_validate` | `vinci olf validate` (only when `vinci-olf` is installed, as the `/olf` routes) |
| `vinci.olf_resolve` | `GET /olf/shot` without the prices: resolved view, hashes, prompts, references |
| `vinci.olf_status` | `vinci olf status`: takes with kind, status and `stale` |
| `vinci.olf_render` | `POST /olf/render`: plans first; a paid render runs only within `max_cost`, and a model with no flat price is refused (`olf_tools.py`) |
| `vinci.olf_frame` | One frame of a take, or a file of a note (`file`), as an image block (JPEG, at most 1280 px), and the marks on it (`vinci_olf.marks`) |
| `vinci.olf_annotate` | Numbered boxes and arrows on a frame or a range, as a message in a review thread (`thread`, or a new one); `GET /olf/threads` gives them to the Studio. Returns the marked frame |
| `vinci.olf_grade` | A frame of a clip with a color grade on it, as an image block; with `propose`, the grade goes in a review thread for the director to accept. Never changes the cut |
| `vinci.olf_cut` | The film of an episode: its clips, sounds and length; with `clips` or `audio`, the film as it would be, with what changes and what is wrong; with `propose`, it goes in a review thread for the director to play and use. Never changes the film |
| `vinci.olf_retake` | The directions of a clip's shot, or of a `shot` and a `kind` (its next keyframe, video or voice), and what can change; with `changes`, the price of a new take; with `propose`, the changes go in a review thread for the director to confirm. Never renders |
| `vinci.olf_recast` | A bible entry and each shot that uses it; with `changes`, what a new look renders and costs in all episodes; with `propose`, the changes go in a review thread for the director to confirm. Never renders, and never changes the bible |
| `vinci.olf_world` | The characters, places, things and look of a show, and what is wrong with them. `do` adds somebody new in words, changes words that no take shows, offers a picture of the director, gets a lost picture back, repairs a file that does not read, or takes out an entry that nothing uses. Free: it draws nothing and changes no take |
| `vinci.olf_threads` | The review threads of a show: the director's notes and the agents' answers (`vinci_olf.threads`) |
| `vinci.olf_reply` | An answer with text only in a review thread |
| `vinci.olf_plan` | Only for an agent that answers in a review thread: the plan of its show (template, title, look, frame, characters, places, props, episodes from a script, a film once more in another format or version, who and what is in each shot). With no arguments it reads the plan and says what is missing; with some, it writes them, all or nothing. Free: it draws nothing and approves nothing |
| `vinci.olf_ask` | One to three short questions with two to four options each in a review thread; the director picks or types an answer in the Studio, which is their next note |
| `vinci.olf_make`, `vinci.olf_approve` | Offer the director the next step of the show: make pictures, videos or voices, also with other directions for some shots (`changes`), or approve takes. The director answers with a press in the Studio, so neither tool confirms a price or approves; a step that costs nothing, or fits in the director's budget, starts at once. After the director pressed **Go on without me**, `vinci.olf_approve` approves at once, only takes that the agent looked at (`vinci_daemon.olf_alone`). Not on `/mcp` (`olf_tools.HOST`, `vinci_daemon.olf_steps`) |
| `vinci.olf_propose` | Propose threads to the director: each one has a title, its whole task and the parts of the show that it brings to their end. The director starts one or all of them in the Studio. Not on `/mcp` |
| `vinci.olf_view` | What the director looks at in the open director view; with a place (`shot`, `take`, `episode`, `time`, `thread`), the view goes there, or offers it while the director works. Only in the daemon (`olf_tools.HOST`, `vinci_daemon.olf_view`) |
| `vinci.olf_agents`, `vinci.olf_start`, `vinci.olf_send`, `vinci.olf_wait`, `vinci.olf_stop` | Start, message, wait for and stop agents in review threads. Not on `/mcp`: only an agent that answers in a review thread has them (`olf_tools.HOST`, `vinci_daemon.olf_team`) |

`vinci mcp print-config` prints a client config whose URL is the daemon `/mcp` endpoint.

Remote MCP servers that publish OAuth discovery and dynamic client registration can sign in through `POST /providers/{id}/oauth` and `GET /providers/oauth/callback`. The sign-in asks for the protected resource's `scopes_supported`, plus `offline_access` when the authorization server lists it (COREPRODUC-610: before, only `openid offline_access`, which Magnific's audience and Higgsfield's email claim need more than). The callback answers with `result_page()` (`vinci_mcp/oauth.py`): one page in the Studio's dark tokens, with no script and no files, which the hosted backend sends too. Other servers connect and list tools; generation still requires an explicit tool mapping or Vinci's own `vinci.*` tools.

Higgsfield (`mcp_higgsfield`) and Magnific (`mcp_magnific`) are presets with a live tool mapping (`connectors.py`, captured from a signed-in `tools/list` on 2026-11-12, COREPRODUC-614):

| | Higgsfield | Magnific |
| --- | --- | --- |
| Rows | Seedream 4.5, Soul 2.0 (stills, 1 credit), Hailuo 2.3 Fast 6 s 768p (clip, 4 credits) | Seedream 4.5, Mystic 2.5 (stills, 50 credits), Hailuo 2.3 Fast 6 s 768p (clip, 150 credits) |
| Generate | `generate_image`, `generate_video` with `{"params": {model, prompt, aspect_ratio, use_unlim: false, medias}}` | `images_generate` (`mode`), `video_generate` (`slug`, `keyframes.start`) |
| Status | `job_status {jobId}`: `generation.status`, `results.rawUrl` | `creation_status {creationIdentifier}`: `status`, `results.url` |
| Price preview (free) | `estimate_image_cost` / `estimate_video_cost` with the same `params` (before 2026-11-20: the generate tool with `get_cost: true`, now refused) | `simulate_cost {tool, arguments}` |
| Start frame | `media_upload` + PUT + `media_confirm`; a public link: `media_import_url` | `creations_request_upload` + PUT + `creations_finalize_upload` (not in the library); a link: `creations_upload_image` |

A row's price is in the provider's own credits (currency `Higgsfield credits` / `Magnific credits`). Before each run the adapter asks the free preview, and a live price above the row's price stops the run before any spend. A submit keeps one MCP session for its calls (uploads, the preview, the generate), and `with provider.session():` around `estimate` and `submit` puts the estimate's `tools/list` in the same session; the adapter reuses its `tools/list` names for 60 s (COREPRODUC-800). The PUT sends a named User-Agent: Higgsfield's upload host refuses Python's default one (Cloudflare 1010). A host with several processes keeps a pending sign-in with `pending_export` / `pending_import`. The package's `__init__` loads the authored server on first use, so a host that only runs connectors (the hosted Studio) installs `vinci-mcp` with no deps. The Mac app bundle lock does not yet include the `mcp` package; regenerate it on a macOS builder before shipping a desktop build that signs in.

Bugs fixed (first occurrence, 2026-11-24 code read, 0 user reports, COREPRODUC-775): (1) `vinci.video_generate` (and `vinci.workflow_run`) dropped `model_id`, so the route's default model ran. (2) `prompt` with `inputs` lost the prompt. (3) `vinci.jobs_get` read only jobs, but the run tools return a run id, and on the durable-journal path `job_ids` is empty, so an agent could not poll its run. (4) Every tool failure was JSON-RPC error -32000 "KeyError: ...". (5) Schemas had no descriptions or required arguments, `initialize` had a fixed 2024-11-05 and no instructions, and a notification got 200 `{}`. (6) A run that waited for approval gave the agent no next step. Tests: `tests/test_mcp_agents.py`.
