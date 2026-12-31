import threading
from contextlib import asynccontextmanager

import boto3
from fastapi import Depends, FastAPI

import brief
import clinic
import notes
import patient_logins
import patients
import recordings
from auth import Principal, make_jwks_client, require_role
from config import get_settings
from db import Database
from handbook_client import HandbookIndexClient
from poller import Poller, run_forever
from storage import Storage
from summaries import SummaryClient

SERVICE_NAME = "records-service"


@asynccontextmanager
async def run_poller(app: FastAPI):
    """One background thread, so the service must run with a single worker."""
    settings = app.state.settings
    poller = Poller(
        settings,
        app.state.db,
        app.state.storage,
        boto3.client("transcribe", region_name=settings.aws_region),
        SummaryClient(settings),
    )
    stop = threading.Event()
    # A daemon: a pass cut off by shutdown is continued from DynamoDB after the restart.
    threading.Thread(
        target=run_forever,
        args=(poller, settings.poll_interval_seconds, stop),
        name="poller",
        daemon=True,
    ).start()
    yield
    stop.set()


def create_app(handbook_transport=None) -> FastAPI:
    app = FastAPI(title=SERVICE_NAME, lifespan=run_poller)
    app.state.settings = get_settings()
    app.state.jwks_client = make_jwks_client(app.state.settings)
    app.state.db = Database(app.state.settings)
    app.state.storage = Storage(app.state.settings)
    app.state.handbook = HandbookIndexClient(app.state.settings, handbook_transport)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.get("/me")
    def me(principal: Principal = Depends(require_role("therapist", "patient"))) -> Principal:
        return principal

    patients.register(app)
    if app.state.settings.auth_mode == "cognito":
        patient_logins.register(app)
    notes.register(app)
    recordings.register(app)
    brief.register(app)
    clinic.add_clinic_routes(app)
    return app


app = create_app()
