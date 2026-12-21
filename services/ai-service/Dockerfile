FROM python:3.12-slim AS build
# The same uv version as CI.
COPY --from=ghcr.io/astral-sh/uv:0.13.6 /uv /bin/uv
WORKDIR /app
ENV UV_PYTHON_DOWNLOADS=never UV_NO_CACHE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev

FROM python:3.12-slim
RUN useradd --system --uid 10001 --no-create-home app
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY --from=build /app/.venv ./.venv
COPY *.py ./
COPY handbook ./handbook
COPY migrations ./migrations
USER app
EXPOSE 8003
# One worker. 0.0.0.0 is inside the container's own network; docker-compose.yml publishes no port for it.
CMD ["/app/.venv/bin/uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8003"]
