# Provider submit-window test contract (free gate)

**Scope:** Local loopback fake providers only (`VINCI_TEST_LOOPBACK_I2I_URL`). This document describes **test guarantees**, not production exactly-once across regions or vendors.

## What we prove

| Guarantee | Mechanism |
|-----------|-----------|
| No duplicate **external submit** after ref is persisted (same `VINCI_HOME` or ledger child) | Durable **prepare** on `{parent}:provider_inflight:{node}` before `provider.submit` (workflow `generate` nodes and **adapt** `ai_extend` targets use `adapt:{index}`); committed row includes `provider_job_ref` before poll; resume uses `submit_resume` / `submit_resume_ledger` |
| No double submit across accept→ledger gap | Pending `provider_inflight` without `provider_job_ref` after provider accept → **fail closed** unless same-home SQLite still holds the ref (then ledger commit completes and resume polls) |
| Loopback **request counts** | `LoopbackI2IHandler` global `submit_count` + optional `VINCI_TEST_LOOPBACK_SUBMIT_COUNTER_PATH` |
| Role-scoped effects | `effects.jsonl` phases: `submit`, `submit_accepted`, `submit_resume`, `completion`, `ledger_commit` |
| Zero stale compute after lease takeover | `stale` role forbidden phases in `test_midcompute_takeover.py` |
| Acknowledged journal data survives home wipe | Parent op + receipts remain in ledger; **provider ref** is also on committed `{parent}:provider_inflight:{node}` when journaling is enabled |

## Without a journal: the local Studio and the apps (COREPRODUC-926)

The same request (same model and inputs, so the same idempotency key) is not paid again when an earlier try lost its answer or its result. `tests/test_paid_once.py` proves it with a fake Wavespeed that counts the submits.

- **A trace before the submit.** The job row is saved as `created`, with no ref, before `provider.submit`. A refused request ends it as `failed`.
- **The answer is lost** (the connection breaks, a read timeout; an HTTP 5xx where the provider has a list): Vinci never sends the request again by itself. It looks 3 times in the provider's list of jobs (`find_submitted`). One job found: the run goes on with it. None: the error says that there is no job, so nothing is paid. Not sure: the error says that the provider can still charge.
- **The next try** (`_earlier_submit`) looks first for an open job of the same request: one with a ref (a restart or a timeout during the render), or one with no ref (looked up in the list). It goes on with that job. A job that failed, that the provider does not know, whose result file is gone, or that is still not done after a day is made again. When the provider does not answer, nothing is sent. When the list cannot tell, the request **is** sent: the person had the warning, and decides.
- **One paid job has one receipt with a cost**, also when two tries share it.
- **At the start of the daemon** the runs that a stop left as `running` end as `failed` (`recover_interrupted_jobs`). Before, they stayed `running` for ever, and the resident daemon never went idle.

Limits:

- Only Wavespeed has `find_submitted`. It takes no idempotency key, and its list has no prompt: a job is ours when it is the **only** unknown job of that model, from 1 minute before the submit to 1 minute after the lost answer (after a restart: up to 6 minutes after the submit). So a job that another program made with the same key and model in that time, while ours never arrived, can be taken for ours. The log has a warning with its ID, and such a result is never a cached answer.
- A render in another process on the same home (`python -m vinci_olf render`) shows as `failed` when the daemon starts during it, and as `completed` when it ends. It is not paid again.
- With a journal nothing of this section applies.
- For the other providers, a submit with no saved ref is sent again when the person tries again, after the warning.

Bug fixed (first occurrence 2026-12-23, found in the final review of the director view with a fake provider; 0 user reports): after a broken connection, a stop of Vinci or a poll timeout, **Try again** paid for the same render a second time.

## What we do **not** claim

- **Cross-home-wipe without ledger ref:** Non-journaled runs whose home is gone may resubmit once (honest `submit_count==2` in legacy test). **With journal:** `:provider_inflight` child + loopback reconciliation → **one** external submit (`submit_count==1`).
- **Fail closed:** Ledger ref + vendor without `durable_job_reconciliation` (e.g. OpenAI sync image) → error, no blind resubmit.
- **Dedup without terminal receipt:** Idempotent HTTP replay returns the same **acknowledged** operation response; it does **not** prove prior compute finished. Terminal work is evidenced by committed `:output` / `:batch_bundle` rows, not digest alone.
- **Ledger commit digest upgrade:** Local SQLite and Cloudflare DO `/commit` allow a **single** payload digest change only for a **pending** `submit_intent` row upgrading empty `provider_job_ref` → committed ref, with **unchanged** `kind`, `path`, and payload identity fields (`run_id`, `node_id`, `job_id`, `model_id`, `provider`, `idempotency_key`). Any other pending digest mismatch or mutated identity field is `payload_conflict` (no blanket bypass).
- **Cancellation mid-poll:** See `DURABLE_CONTROL_PLANE.md` uncancelable in-flight limits.

## Barriers (deterministic)

- `VINCI_TEST_SLEEP_AFTER_SUBMIT_MS` — after `provider_job_ref` is persisted, before status polling (barrier for takeover)
- `VINCI_TEST_SLEEP_DURING_EXECUTE_MS` — before execute entry (not after submit)
- `VINCI_TEST_EXIT_AFTER_SUBMIT` — crash after persisting `provider_job_ref` and committing ledger inflight (same-home resume test)
- `VINCI_TEST_EXIT_AFTER_SUBMIT_ACCEPTED` — crash after provider accept + SQLite ref but **before** ledger inflight commit (home-wipe fail closed; same-home ledger completion)
