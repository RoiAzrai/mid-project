from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from opentelemetry.sdk.trace.export import SpanExporter

from auth import Principal, make_jwks_client, require_role
from config import get_settings
from summaries import add_summary_routes
from summarizer import Summarizer
from tracing import Tracing

SERVICE_NAME = "ai-service"


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    app.state.tracing.shutdown()  # sends the traces still waiting


def create_app(bedrock_client=None, span_exporter: SpanExporter | None = None) -> FastAPI:
    """The two arguments replace Bedrock and the Langfuse endpoint in tests."""
    app = FastAPI(title=SERVICE_NAME, lifespan=lifespan)
    app.state.settings = get_settings()
    app.state.jwks_client = make_jwks_client(app.state.settings)
    app.state.summarizer = Summarizer(app.state.settings, bedrock_client)
    app.state.tracing = Tracing(app.state.settings, span_exporter)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.get("/me")
    def me(principal: Principal = Depends(require_role("therapist", "patient"))) -> Principal:
        return principal

    add_summary_routes(app)
    return app


app = create_app()
