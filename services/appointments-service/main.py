from fastapi import Depends, FastAPI

import slots
from auth import Principal, make_jwks_client, require_role
from config import get_settings
from db import Database

SERVICE_NAME = "appointments-service"


def create_app() -> FastAPI:
    app = FastAPI(title=SERVICE_NAME)
    app.state.settings = get_settings()
    app.state.jwks_client = make_jwks_client(app.state.settings)
    app.state.db = Database(app.state.settings)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.get("/me")
    def me(principal: Principal = Depends(require_role("therapist", "patient"))) -> Principal:
        return principal

    slots.register(app)
    return app


app = create_app()
