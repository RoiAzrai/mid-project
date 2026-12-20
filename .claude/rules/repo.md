# Repository rules

- Each Python project under `services/` is its own uv project. Run `uv` commands (`uv sync`, `uv run pytest`, `uv run uvicorn ...`) from the folder of the project you are working on, never from the repo root.
- Services never import each other's code. They talk over HTTP only. A small `auth.py` is copied into each service that needs it, not shared as a package.
- All settings come from each service's `config.py` (pydantic-settings), read from `.env`. Never hardcode URLs, ports, timeouts, secrets, model IDs or table names. Add every new key to `.env.example`.
- Don't commit `.env` files (except `.env.example`), coverage output, or anything with secrets. They are in `.gitignore`.
- Synthetic data only. Never log or trace a real name, and never put patient text in log lines.
- Don't edit `docs/spec.md` in a feature PR. Spec changes go in their own PR. Approved decisions that change the spec are listed in `docs/build-plan.md`.
- Tests never call AWS, an LLM, or any external API. Use fakes and moto. Every safety or permission rule gets its own named test, on top of the 85% coverage gate.
- Stop points: never stage, unstage, commit, push, merge, or open or merge a PR on your own. Before any commit or merge, ASK the owner and wait for a clear yes in that turn; show the diff summary and the proposed message first. A yes for one commit does not cover the next. These rules override any skill's commit, branch, worktree or merge steps (including superpowers).
- Cost: never run anything that creates, changes or deletes AWS resources, or that costs money, without explicit approval from the owner (and the instructor for new spend). Default to `DRY_RUN=1`.
- Deploy scripts: every script in `deploy/` sources `lib.sh` (identity guard: `EXPECTED_ACCOUNT_ID`, `EXPECTED_USER_ARN_SUFFIX`) and supports `DRY_RUN=1`. Each new script gets a dry-run test in `deploy/tests/` and passes shellcheck.
- Public repo: no account ID, account ARN, IP, instance ID, secret, token or password in git, test fixtures, logs, CI output or PR text. Use placeholders in `*.example`.
- Logs and errors: never log credentials, tokens, passwords, patient text or names. Errors shown in the browser are fixed Hebrew messages, never raw service bodies.
- Frontend: Hebrew, `dir="rtl"`. CSS Modules with logical properties only (`margin-inline-start`, `inset-inline-end`, `text-align: start`), never `left` or `right`. The browser never gets a token or a service URL.
- Storage: DynamoDB and S3 hold all app data. The one exception is the RAG vectors (derived data, never note text): they will live in Postgres with pgvector, in a container on the instance (decision 52 in `docs/build-plan.md`). No other SQL, no ORM, no SQLite. Don't add an AWS service, a paid API or a new dependency (including `psycopg`) without approval.
- HTTP status (spec NFR1): 401 = not logged in, or missing/wrong service secret; 403 = logged in but not allowed; 409 = conflict (the second booking of a slot). Every status a route can return has a test. The spec names no other codes: use the framework defaults (422 bad input, 404 not found) and propose any other convention at the start of the milestone. Never retry a 4xx; retry a 5xx or timeout only within the limits in `config.py`.
