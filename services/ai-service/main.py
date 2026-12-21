import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from opentelemetry.sdk.trace.export import SpanExporter

from appointments_client import AppointmentsClient
from assistant import add_assistant_routes
from assistant_graph import AssistantGraph
from assistant_model import AssistantModel
from assistant_tools import AssistantTools
from auth import Principal, make_jwks_client, require_role
from brief_graph import BriefGraph
from brief_writer import BriefWriter
from briefs import add_brief_routes
from config import get_settings
from embedder import Embedder
from handbook_routes import add_handbook_routes
from handbook_source import RecordsHandbookSource
from pg_vector_store import PgVectorStore, migrate_with_retry
from rag_index import HandbookIndex, PatientRecordsIndex
from records_client import RecordsClient
from summaries import add_summary_routes
from summarizer import Summarizer
from tracing import Tracing
from vector_store import VectorStoreError, build_vector_store

SERVICE_NAME = "ai-service"


@asynccontextmanager
async def lifespan(app: FastAPI):
    store = app.state.vector_store
    if isinstance(store, PgVectorStore):
        # Here and not at import, so importing the app opens no connection. If every attempt fails the
        # error stops startup (the service does not run without its tables).
        settings = app.state.settings
        await asyncio.to_thread(
            migrate_with_retry,
            store,
            settings.database_migrate_attempts,
            settings.database_migrate_delay_seconds,
        )
    yield
    app.state.tracing.shutdown()  # sends the traces still waiting


def create_app(
    bedrock_client=None,
    span_exporter: SpanExporter | None = None,
    records_transport: httpx.BaseTransport | None = None,
    appointments_transport: httpx.BaseTransport | None = None,
) -> FastAPI:
    """The arguments replace Bedrock, Langfuse and the two other services in tests."""
    app = FastAPI(title=SERVICE_NAME, lifespan=lifespan)
    app.state.settings = get_settings()
    app.state.jwks_client = make_jwks_client(app.state.settings)
    app.state.summarizer = Summarizer(app.state.settings, bedrock_client)
    app.state.tracing = Tracing(app.state.settings, span_exporter)
    settings = app.state.settings
    writer = BriefWriter(settings, bedrock_client)
    embedder = Embedder(settings, bedrock_client)
    app.state.brief_model_id = writer.model_id
    records = RecordsClient(settings, records_transport)
    store = build_vector_store(settings)
    app.state.vector_store = store
    handbook = HandbookIndex(
        settings, embedder, source=RecordsHandbookSource(settings, records_transport), store=store
    )
    app.state.handbook_index = handbook
    # One graph for the life of the process: it holds the in-memory index (one worker).
    app.state.brief_graph = BriefGraph(
        settings, records, PatientRecordsIndex(settings, embedder, store), handbook, writer
    )
    model = AssistantModel(settings, bedrock_client)
    app.state.assistant_model_id = model.model_id
    tools = AssistantTools(
        settings,
        records,
        AppointmentsClient(settings, appointments_transport),
        handbook,
        app.state.brief_graph,
    )
    app.state.assistant_graph = AssistantGraph(settings, tools, model)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.get("/ready")
    def ready() -> JSONResponse:
        """Whether the vector store answers. No token (like /health); the body is fixed and never says why."""
        name = settings.rag_store
        if not isinstance(store, PgVectorStore):
            return JSONResponse({"status": "ok", "store": name})
        try:
            store.ping()
        except VectorStoreError:
            return JSONResponse({"status": "unavailable", "store": name}, status_code=503)
        return JSONResponse({"status": "ok", "store": name})

    @app.get("/me")
    def me(principal: Principal = Depends(require_role("therapist", "patient"))) -> Principal:
        return principal

    add_summary_routes(app)
    add_brief_routes(app)
    add_assistant_routes(app)
    add_handbook_routes(app)
    return app


app = create_app()
