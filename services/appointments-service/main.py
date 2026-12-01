from fastapi import FastAPI

from config import get_settings

SERVICE_NAME = "appointments-service"


def create_app() -> FastAPI:
    app = FastAPI(title=SERVICE_NAME)
    app.state.settings = get_settings()

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    return app


app = create_app()
