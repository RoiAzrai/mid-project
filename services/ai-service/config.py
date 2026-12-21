import re
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).parent / ".env"

DEV_SECRET_MIN_LENGTH = 32
# Titan Text Embeddings V2 by id, by cross-region profile id (us.amazon...), or by the ARN of either.
_TITAN_V2 = re.compile(r"(?:^|/)(?:[a-z]{2,6}\.)?amazon\.titan-embed-text-v2(?::|$)")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="forbid")

    # No defaults: a missing or misspelled key stops startup instead of falling back.
    app_env: Literal["dev", "production"]
    auth_mode: Literal["dev", "cognito"]
    auth_issuer: str = Field(min_length=1)
    auth_audience: str = Field(min_length=1)
    dev_jwt_secret: SecretStr | None = None
    dev_token_ttl_minutes: int = Field(60, gt=0)
    auth_leeway_seconds: int = Field(30, ge=0)
    auth_jwks_timeout_seconds: float = Field(5, gt=0)
    # Summaries. Nothing here is needed to start: without the secret every summary request is
    # refused, and without the region and model ID it fails.
    summary_service_secret: SecretStr | None = None
    # AWS credentials are never settings: they come from the environment or the EC2 role.
    aws_region: str | None = None
    bedrock_chat_model_id: str | None = None
    bedrock_timeout_seconds: float = Field(45, gt=0)
    summary_max_tokens: int = Field(4000, gt=0)
    summary_temperature: float = Field(0.2, ge=0, le=1)
    summary_max_transcript_chars: int = Field(150_000, gt=0)
    # Tracing is on only with all three. Content (transcript and summary text) is masked.
    langfuse_public_key: SecretStr | None = None
    langfuse_secret_key: SecretStr | None = None
    langfuse_host: str | None = None
    langfuse_log_content: bool = False
    # Brief and assistant. Nothing here is needed to start: without a URL or the embedding
    # model ID the new routes fail.
    records_url: str | None = None
    appointments_url: str | None = None
    app_time_zone: str = Field("Asia/Jerusalem", min_length=1)
    service_timeout_seconds: float = Field(10, gt=0)
    service_max_tries: int = Field(2, gt=0)
    bedrock_embedding_model_id: str | None = None
    # Where the RAG vectors are kept. No default: a missing key stops startup.
    rag_store: Literal["memory", "postgres"]
    # Postgres for RAG_STORE=postgres (decision 54): the connection URL, with its password, and the key of
    # the chunk hash. Both are secrets; both are required with postgres, and the hash key is also
    # optional for memory (then a key made for the process is used).
    database_url: SecretStr | None = None
    database_connect_timeout_seconds: int = Field(5, gt=0)
    # How long one SQL statement may run before the database cancels it, in milliseconds.
    database_statement_timeout_ms: int = Field(10000, gt=0)
    # Startup runs the migrations. The database container may still be starting, so a failed try is repeated
    # this many times, this many seconds apart; after the last the service does not start.
    database_migrate_attempts: int = Field(10, ge=1, le=100)
    database_migrate_delay_seconds: float = Field(3, ge=0, le=600)
    rag_hash_key: SecretStr | None = None
    # The length of an embedding. 1024 is what Titan V2 returns. The embedder refuses any other.
    embedding_dimensions: int = Field(1024, gt=0)
    rag_chunk_chars: int = Field(800, gt=0)
    rag_chunk_overlap_chars: int = Field(100, ge=0)
    rag_records_top_k: int = Field(8, gt=0)
    rag_handbook_top_k: int = Field(3, gt=0)
    rag_min_similarity: float = Field(0.30, ge=0, le=1)
    # Room for the whole tool call (a cut-off one is a ModelErrorException). Greedy decoding
    # (temperature 0, topK 1) garbled the Hebrew, so the brief samples at 0.2 (decision 27).
    brief_max_tokens: int = Field(5000, gt=0)
    brief_temperature: float = Field(0.2, ge=0, le=1)
    # The brief reads every approved note whole while their text fits in this many characters.
    # Over it, the newest notes still go whole and the rest of the room is filled by search.
    # BRIEF_NEWEST_NOTES is also how many of the newest notes the brief must cite.
    brief_records_max_chars: int = Field(60_000, gt=0)
    brief_newest_notes: int = Field(3, gt=0)
    assistant_max_tokens: int = Field(2500, gt=0)
    assistant_temperature: float = Field(0.1, ge=0, le=1)
    assistant_max_tool_rounds: int = Field(4, gt=0)
    assistant_max_messages: int = Field(12, gt=0)
    # week_appointments: the longest range asked for, and the appointments listed (counts are not capped).
    assistant_week_max_days: int = Field(14, gt=0)
    assistant_week_max_items: int = Field(50, gt=0)
    # list_patient_sources: the sources listed (the count is not capped), and the characters of each description.
    assistant_sources_max_items: int = Field(50, gt=0)
    assistant_source_description_chars: int = Field(150, gt=0)
    # Unused since decision 49; kept so existing .env files still load (extra="forbid").
    assistant_summary_max_chars: int = Field(30_000, gt=0)
    # next_appointment: how many days ahead it looks.
    assistant_next_appointment_days: int = Field(30, gt=0)
    # The two keys below are unused since decision 49; kept so existing .env files still load (extra="forbid").
    # The DynamoDB table of the assistant's proposals (ActionStore), and how long a proposal would wait.
    assistant_actions_table: str | None = None
    assistant_proposal_ttl_seconds: int = Field(900, gt=0)
    # The clinic handbook from records-service: the secret both ways, and the limits on a set of documents.
    handbook_service_secret: SecretStr | None = None
    handbook_fetch_timeout_seconds: float = Field(5, gt=0)
    handbook_max_file_bytes: int = Field(200 * 1024, gt=0)
    handbook_max_files: int = Field(20, gt=0)
    handbook_max_chunks: int = Field(400, gt=0)
    handbook_max_section_chars: int = Field(4000, gt=0)

    @field_validator("app_time_zone")
    @classmethod
    def check_time_zone(cls, name: str) -> str:
        try:
            ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError, OSError):  # OSError: a folder such as "Asia"
            raise ValueError("not a time zone name, for example Asia/Jerusalem") from None
        return name

    @model_validator(mode="after")
    def check_chunking(self) -> "Settings":
        if self.rag_chunk_overlap_chars >= self.rag_chunk_chars:
            raise ValueError("RAG_CHUNK_OVERLAP_CHARS must be smaller than RAG_CHUNK_CHARS")
        return self

    @model_validator(mode="after")
    def check_embedding_dimensions(self) -> "Settings":
        # The id, an inference profile id (us.amazon...), or an ARN of either.
        titan_v2 = _TITAN_V2.search(self.bedrock_embedding_model_id or "") is not None
        if titan_v2 and self.embedding_dimensions != 1024:
            raise ValueError("EMBEDDING_DIMENSIONS must be 1024 for Titan Text Embeddings V2")
        return self

    @model_validator(mode="after")
    def check_rag_store(self) -> "Settings":
        if self.rag_hash_key is not None and len(self.rag_hash_key.get_secret_value()) < 32:
            raise ValueError("RAG_HASH_KEY must be at least 32 characters")
        if self.rag_store == "postgres":
            if self.database_url is None:
                raise ValueError("RAG_STORE=postgres needs DATABASE_URL")
            if self.rag_hash_key is None:
                raise ValueError("RAG_STORE=postgres needs RAG_HASH_KEY")
        return self

    @model_validator(mode="after")
    def check_tracing(self) -> "Settings":
        if self.app_env == "production" and self.langfuse_log_content:
            raise ValueError("APP_ENV=production does not allow LANGFUSE_LOG_CONTENT")
        return self

    @model_validator(mode="after")
    def check_auth(self) -> "Settings":
        # NFR8: production never runs with the dev login or its signing key.
        if self.app_env == "production" and self.auth_mode == "dev":
            raise ValueError("APP_ENV=production does not allow AUTH_MODE=dev")
        if self.app_env == "production" and self.dev_jwt_secret is not None:
            raise ValueError("DEV_JWT_SECRET must not be set when APP_ENV=production")
        if self.auth_mode == "dev":
            if self.dev_jwt_secret is None:
                raise ValueError("DEV_JWT_SECRET is required when AUTH_MODE=dev")
            if len(self.dev_jwt_secret.get_secret_value()) < DEV_SECRET_MIN_LENGTH:
                raise ValueError(
                    f"DEV_JWT_SECRET must be at least {DEV_SECRET_MIN_LENGTH} characters"
                )
        if self.auth_mode == "cognito" and not self.auth_issuer.startswith("https://"):
            raise ValueError("AUTH_ISSUER must start with https:// when AUTH_MODE=cognito")
        return self

    @property
    def jwks_url(self) -> str:
        return f"{self.auth_issuer}/.well-known/jwks.json"


def get_settings() -> Settings:
    try:
        return Settings(_env_file=ENV_FILE)
    except ValidationError as exc:
        # Only the key name and pydantic's message, never the input value (it may be a secret).
        problems = "; ".join(
            f"{str(err['loc'][0]).upper()}: {err['msg']}" if err["loc"] else err["msg"]
            for err in exc.errors()
        )
        raise RuntimeError(f"Invalid settings. {problems}") from None
