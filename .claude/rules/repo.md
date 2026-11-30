# Repository rules

- Each Python project under `services/` is its own uv project. Run `uv` commands (`uv sync`, `uv run pytest`, `uv run uvicorn ...`) from the folder of the project you are working on, never from the repo root.
- Services never import each other's code. They talk over HTTP only. A small `auth.py` is copied into each service that needs it, not shared as a package.
- All settings come from each service's `config.py` (pydantic-settings), read from `.env`. Never hardcode URLs, ports, timeouts, secrets, model IDs or table names. Add every new key to `.env.example`.
- Don't commit `.env` files (except `.env.example`), coverage output, or anything with secrets. They are in `.gitignore`.
- Synthetic data only. Never log or trace a real name, and never put patient text in log lines.
- Don't edit `docs/spec.md` in a feature PR. Spec changes go in their own PR. Approved decisions that change the spec are listed in `docs/build-plan.md`.
- Tests never call AWS, an LLM, or any external API. Use fakes and moto. Every safety or permission rule gets its own named test, on top of the 85% coverage gate.
