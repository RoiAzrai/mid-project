import threading
from contextlib import asynccontextmanager

import boto3
from fastapi import Depends, FastAPI

import brief
import notes
import patients
import recordings
from auth import Principal, make_jwks_client, require_role
from config import get_settings
from db import Database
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


def create_app() -> FastAPI:
    app = FastAPI(title=SERVICE_NAME, lifespan=run_poller)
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
    brief.register(app)
    return app


app = create_app()
