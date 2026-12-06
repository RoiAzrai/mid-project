# AGENTS.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed. They favor caution over speed; for trivial tasks use judgment.

1. **Think before coding.** State assumptions. If something is unclear or has several readings, name it and ask; don't pick silently. Push back if a simpler approach exists.
2. **Simplicity first.** The minimum code that solves the request: no extra features, no single-use abstractions, no handling of impossible cases.
3. **Surgical changes.** Every changed line traces to the request. Don't refactor or restyle adjacent code. Remove only what your own change orphaned; mention other dead code instead of deleting it.
4. **Goal-driven.** Turn the task into a check (a failing test, then green), state a short plan for multi-step work, and loop until the check passes.

Project rules are in `.claude/rules/repo.md`. Which skills to use at which step: `docs/agent-skills.md`.

## Project map (TheraBrief)

TheraBrief gives a therapist a sourced pre-session brief (RAG) and lets patients book published slots through a safe scheduling agent. Synthetic data only. Each project is a separate folder under `services/`, with its own uv project, `.venv` and `.env`.

| Project | Local port | Role |
| --- | --- | --- |
| `appointments-service` | 8001 | Published slots, booking (conditional write, 409 on conflict), cancel. |
| `records-service` | 8002 | Patients, notes, consent, publish flag, S3 files, therapist alerts. The only service that manages S3. |
| `ai-service` | 8003 | Brief (RAG), transcript → draft summary, scheduling agent. The only service that calls the LLM. |
| `transcribe-lambda` | none | Plain Python handler: S3 upload → Transcribe → callback to ai-service. |
| `frontend` | 3000 | Next.js UI, Hebrew RTL. One login screen for every user; dev users (scrypt hashes) in the gitignored file at `DEV_USERS_FILE`. Calls records and appointments; the browser never sees a token or a service URL. |

Run a service locally from its folder: `uv run uvicorn main:app --port <port>`.
Run the whole app locally without AWS (moto, the two services, the frontend, demo logins): `scripts/local/README.md`.

- Spec: `docs/spec.md`. Approved decisions that change it, and milestone status: `docs/build-plan.md`. Where they differ, the build plan wins.
- API contracts, data keys and AI parameters are proposed at the start of the milestone that needs them and implemented only after approval.
- One PR per milestone, tests first. CI runs on every pull request.
