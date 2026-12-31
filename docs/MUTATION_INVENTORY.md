# Acknowledged mutation inventory (Vinci OSS daemon)

Paths that change durable application state or accept work that must survive abrupt container kill when `VINCI_DURABLE_JOURNAL` is enabled. Read-only and streaming endpoints are excluded.

| Path | Method | Durable intent | Blob-before-DO | Notes |
|------|--------|----------------|----------------|-------|
| `/init` | POST | home bootstrap | optional | demo seed |
| `/settings` | PATCH | settings record | no | preference, caps, gsheet refs |
| `/runs` | POST | run acceptance | outputs later | job intent + operation id |
| `/runs/{id}/approve` | POST | run state | no | spend gate |
| `/runs/{id}/cancel` | POST | run state | no | |
| `/assets` | POST | asset metadata | **yes** (CAS/R2) | upload |
| `/skills/install` | POST | skill install | optional | filesystem |
| `/workflows/import/comfy` | POST | workflow + optional run | optional | |
| `/adapt/estimate` | POST | estimate only | no | read-mostly |
| `/adapt/run` | POST | adapt job | outputs | provider spend gated |
| `/presets` | POST | preset config | no | |
| `/presets/{id}` | DELETE | preset config | no | |
| `/adapts/batch` | POST | batch job | outputs | |
| `/integrations/gsheet/sync` | POST | sheet sync rows | optional | external API |
| `/providers` | POST | provider secret config | no | secrets at rest in home |
| `/providers/{name}` | DELETE | provider config | no | |
| `/providers/{name}/oauth` | POST | oauth state | no | |
| `/providers/{name}/disconnect` | POST | drop oauth tokens | no | provider URL stays |
| `/providers/oauth/callback` | GET | oauth tokens at rest | no | code is not stored in the journal payload |
| `/agent/plan` | POST | plan artifact | no | ephemeral unless persisted |
| `/collab/sessions` | POST | collab session | no | |
| `/collab/sessions/{sid}` | PUT | canvas snapshot | optional | |
| `/catalog/refresh` | POST | catalog cache | no | |
| `/projects` | POST | project row | no | COREPRODUC-702 |
| `/projects/{id}` | PATCH, DELETE | project row (name, archive; delete only when empty) | no | |
| `/projects/{id}/board` | PUT | canvas board + `board_rev` | no | stale `board_rev` answers 409 |
| `/mcp` | POST | tool side effects | per tool | not fully journaled in v1 |
| `/olf/sample` | POST | none (copies a show into `$VINCI_HOME/shows`) | no | project files, not journaled |
| `/olf/render` | POST | runtime run + project files | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545) |
| `/olf/retake` | POST | runtime run + project files (the take that an agent proposed, then the shot's changed directions); `dry_run` writes nothing | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545); the run's ID comes from the message, so two presses start one render |
| `/olf/recast` | POST | runtime runs + project files (one new take for each shot that a proposed bible entry changes; the entry's file with the first take); `dry_run` writes nothing | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545); the IDs of the runs come from the message, so two presses start one job |
| `/olf/recast/use` | POST | the `cut` of each episode with a new take; the run of a shot keeps the takes from before, for Undo. A look that no take shows: the entry's file, its new picture and the lock file | no | project files, not journaled; a revision check for each cut |
| `/olf/recast/back` | POST | the entry's file: the words and pictures from before a proposed look, or of that look again. No picture file goes | no | project files, not journaled; refused when the entry changed since |
| `/olf/batch` | POST | runtime runs + project files (one render per job) | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545) |
| `/olf/film` | POST | the `cut` and the `audio` of an episode in one save (the film that an agent proposed, or with `undo` the one from before); a runtime run and project files (a cue and its take) for each new sound; `dry_run` writes nothing | outputs (sounds) | **409 while the journal is on**; a revision check; the run's ID comes from the message, so two presses pay once |
| `/olf/threads` | POST, PATCH, DELETE | `threads/<id>.yaml` in the show folder (a director's message or its correction, Settle, Snooze, Hide marks, Rename; DELETE removes a director message or the whole thread, and the file when no message is left; `vinci.olf_annotate`, `vinci.olf_grade`, `vinci.olf_cut`, `vinci.olf_retake` and `vinci.olf_recast` with `propose`, `vinci.olf_world`, `vinci.olf_reply`, `vinci.olf_ask`, `vinci.olf_make` and `vinci.olf_approve` add agent messages; `vinci.olf_start` and `vinci.olf_send` add messages and threads of agents), and `threads/files/<sha256>.<ending>` (a file of a note; deleted with the last message that names it) | no | review threads: project files, not daemon state, so not journaled |
| `/olf/step` | POST | the pictures of entries as `/olf/cast`, or runtime runs and takes as `/olf/render` (with other directions for a shot also its file, as `/olf/retake`), one after the other on a thread of the daemon; for an approval `select` and the `status` of each take and the `cut` of its episode; for proposed threads a new `threads/<id>.yaml` for each one that the person starts, and an agent in it; then a message in the thread and `agents/budgets.json` in the home. `dry_run` writes nothing | outputs | **409 while the journal is on**; the state comes from the takes, so a second press makes nothing twice, and after a restart the step is open for what is left; it wakes the person's own agent |
| `/olf/budget` | PUT | `agents/budgets.json` in the home: what the agents of a show may spend with no question; with `alone` (they decide in the person's place) also a message in `threads/<id>.yaml` of each talk that goes on, and all that its agents then do | outputs, from the budget | a decision of the person on this computer, not journaled |
| `/olf/threads/agent`, `/olf/agents/install` | POST | none: `agents/` in the home (session IDs, `turns.json`, work folders, adapters) | no | starts the person's own agent, or installs its adapter; the answer goes to `threads/<id>.yaml` |
| `/olf/agents/model` | POST | `agents/models.json` in the home: the model and the effort of a talk, and the last choice | no | a choice of the person for their own agent, not journaled |
| `/olf/agents` | PATCH | `agents/settings.json` in the home (`suggest`) | no | a setting of the person's agents, not journaled |
| `/mcp/thread` | POST | none | no | the show tools of one agent turn; its own token. `vinci.olf_start`, `olf_send` and `olf_stop` start or stop the person's own agents in other threads; `/mcp` refuses them |
| `/olf/view` | POST | none: what the open director views show, and the move that waits for them, in memory only | no | a screen, not state: gone after a restart, not journaled |
| `/olf/take` | PATCH | project file (take status, approved_at, notes) | no | user's folder, not journaled |
| `/olf/shot` | PATCH, POST | project file (shot fields; a new inline shot) | no | user's folder, not journaled |
| `/olf/scene`, `/olf/episode` | POST | new scene or episode files, plus the list that names them | no | user's folder, not journaled |
| `/olf/new` | POST | a new show folder in `$VINCI_HOME/shows` (project, bible, character, episode 1) | no | user's folder, not journaled |
| `/olf/start` | POST | a new show folder as `/olf/new`, its start thread with the files of the note, and `agents/` in the home; no folder stays when a part fails | no | starts the person's own agent; user's folder, not journaled; the ID of the message makes a second Send open the same show |
| `/olf/cast` | POST | runtime runs + project files (`bible/characters/<slug>/sheet….png`, the character's `sheet` and the lock file); `dry_run` writes nothing | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545); a character with the same words is never paid twice |
| `/olf/world/picture` | POST | with `file` a message in the thread (Vinci offers a picture of the person for an entry); with `message` the entry's file, and for a new picture a copy of it beside the entry and its row in the lock file; `undo` writes the old name back | no | user's folder, not journaled; a second press changes nothing; no picture file is deleted |
| `/olf/script` | POST | new scene files, new location and character files, and `episode.yaml`; in a 2D anime show also the `kuchipaku-hold` template file in the bible | no | user's folder, not journaled |
| `/olf/script/model`, `/olf/draft` | POST | a runtime run (one text-model step) | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545) |
| `/olf/cue` | POST | a runtime run (one music or SFX cue), the cue take, `episode.yaml` (`cues`, `audio`) | outputs | **409 while the journal is on** (not journaled yet, COREPRODUC-545) |
| `/olf/sheet`, `/olf/form` | POST | bible image files and the character file | no | user's folder, not journaled |
| `/olf/entry` (PATCH), `/olf/reference`, `/olf/variant` | PATCH, POST | a bible entry file and its reference images (COREPRODUC-682) | no | user's folder, not journaled |
| `/olf/source` | PUT | a bible entry file, as a person wrote it (Edit YAML, COREPRODUC-683) | no | user's folder, not journaled |
| `/olf/camerawork` | POST | a camerawork template file in the bible (a copy of a library template) and the shot's `camera`, `duration` and `characters` lines | no | user's folder, not journaled |
| `/olf/previs` | POST | `previs/<episode>/` (the e-conte sheet as PDF and PNG pages, the animatic MP4, and with `mock` the mock render MP4): derived files, not in the lock file | no | user's folder, not journaled |
| `/olf/voice` | POST | the voice entry (`bible/voices/<slug>/<slug>.yaml`) and the character's `voice` | no | user's folder, not journaled |
| `/olf/voice/clone` | POST | an ElevenLabs voice (one voice slot), then the voice entry, its new `sample` file and lock entry, and the character's `voice`; then it removes the replaced sample file and its lock entry | no | user's folder and the ElevenLabs account, not journaled |
| `/olf/keep` | POST | a take file (`inputs_hash`, `kept_from`) and its `.inputs.json` | no | user's folder, not journaled |
| `/olf/select` | PATCH | project file (shot `select`) | no | user's folder, not journaled |
| `/olf/cut` | PATCH | project file (episode `cut` list: takes, trims, transitions, sound, color grades); 409 and no write when `revision` is old | no | user's folder, not journaled |
| `/olf/export` | POST | files in `exports/<episode>/` (MP4s, `.srt`, `.otio`, stems); the first C2PA export makes the local signer in `$VINCI_HOME/c2pa/` | no | derived files in the user's folder, not journaled |

**Coverage in this branch:** all rows above except `/adapt/estimate` and `/agent/plan` (non-durable / read-mostly) and the `/olf/*` rows are wired through `with_journal_ack` when `VINCI_DURABLE_JOURNAL` is `local` or `do`. The `/olf/*` routes write files in the user's show folder, not daemon state; `/olf/render`, `/olf/retake`, `/olf/recast`, `/olf/film` and `/olf/batch` return 409 while the journal is on (COREPRODUC-545). `/mcp` is journaled at the HTTP boundary only; per-tool side effects are not individually ledgered in v1. The OLF tools (`vinci.olf_*`) write the user's show folder, not daemon state, so they are not in `MUTATING_TOOLS`; `vinci.olf_render` refuses to spend while the journal is on (COREPRODUC-545).

**Authority:** Cloudflare DO SQLite (`VinciHost`) when `VINCI_DURABLE_JOURNAL=do`. Local SQLite journal file when `local` (default for loopback). R2 remains immutable blob CAS only. Timer home snapshots are compaction backup only, not an ack durability boundary.
