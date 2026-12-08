from fastapi import Depends, FastAPI

import notes
import patients
import recordings
from auth import Principal, make_jwks_client, require_role
from config import get_settings
from db import Database
from storage import Storage

SERVICE_NAME = "records-service"


def create_app() -> FastAPI:
    app = FastAPI(title=SERVICE_NAME)
    app.state.settings = get_settings()
    app.state.jwks_client = make_jwks_client(app.state.settings)
    app.state.db = Database(app.state.settings)
    app.state.storage = Storage(app.state.settings)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.get("/me")
    def me(principal: Principal = Depends(require_role("therapist", "patient"))) -> Principal:
        return principal

    patients.register(app)
    notes.register(app)
    recordings.register(app)
    return app


app = create_app()
