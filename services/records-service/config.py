import re
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, ValidationError, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).parent / ".env"

DEV_SECRET_MIN_LENGTH = 32
# The pool id is the last part of its issuer address, so it is not a setting of its own.
COGNITO_ISSUER = re.compile(r"https://cognito-idp\.([a-z0-9-]+)\.amazonaws\.com/(\1_[0-9A-Za-z]+)")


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
    # AUTH_MODE=cognito only: the longest wait for one Cognito call (patient logins).
    cognito_timeout_seconds: float = Field(3, gt=0)
    # AUTH_MODE=cognito only: the access key of the IAM user therabrief-records-cognito, for the Cognito calls and
    # nothing else. Not named AWS_*, or every AWS client here would use it.
    cognito_access_key_id: str | None = Field(None, repr=False)
    cognito_secret_access_key: SecretStr | None = None
    # No other AWS credentials are settings: they come from the environment or the EC2 role.
    aws_region: str = Field(min_length=1)
    patients_table: str = Field(min_length=1)
    notes_table: str = Field(min_length=1)
    files_bucket: str = Field(min_length=1)
    upload_url_ttl_seconds: int = Field(300, gt=0)
    max_pdf_bytes: int = Field(10 * 1024 * 1024, gt=0)
    max_audio_bytes: int = Field(100 * 1024 * 1024, gt=0)
    download_url_ttl_seconds: int = Field(300, gt=0)
    # The recording poller. All have defaults, so a local run starts without them.
    processing_index: str = Field("processing-index", min_length=1)
    poll_interval_seconds: float = Field(15, gt=0)
    transcribe_language_code: str = Field("he-IL", min_length=1)
    # A transcript and a summary request know speakers 1 and 2 only.
    transcribe_max_speakers: int = Field(2, ge=2, le=2)
    # Must match the IAM resource pattern of the Transcribe jobs.
    transcribe_job_prefix: str = Field("therabrief-", pattern=r"^[0-9A-Za-z._-]+$")
    transcribe_timeout_minutes: int = Field(60, gt=0)
    ai_url: str = Field("http://localhost:8003", min_length=1)
    # Without it no summary is asked for: a transcribed recording waits.
    summary_service_secret: SecretStr | None = None
    summary_timeout_seconds: float = Field(60, gt=0)
    summary_max_tries: int = Field(3, gt=0)
    summary_lease_seconds: int = Field(240, gt=0)
    # The clinic handbook: one secret both ways with ai-service, and the limits mirrored from it.
    handbook_service_secret: SecretStr | None = None
    handbook_timeout_seconds: float = Field(60, gt=0)
    handbook_max_file_bytes: int = Field(200 * 1024, gt=0)
    handbook_max_files: int = Field(20, gt=0)
    # A clinic PDF is kept as the original and read here for its text: its own limits, not the md/txt ones.
    clinic_pdf_max_bytes: int = Field(5 * 1024 * 1024, gt=0)
    clinic_pdf_max_pages: int = Field(30, gt=0)

    @model_validator(mode="after")
    def check_lease(self) -> "Settings":
        if self.summary_lease_seconds <= self.summary_timeout_seconds * self.summary_max_tries:
            raise ValueError(
                "SUMMARY_LEASE_SECONDS must be longer than all the tries together"
                " (SUMMARY_TIMEOUT_SECONDS x SUMMARY_MAX_TRIES)"
            )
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
        if self.auth_mode == "cognito" and not COGNITO_ISSUER.fullmatch(self.auth_issuer):
            raise ValueError(
                "AUTH_ISSUER must be https://cognito-idp.<region>.amazonaws.com/<pool id> when AUTH_MODE=cognito"
            )
        # Without it boto3 would silently use the role that every container shares.
        if self.auth_mode == "cognito" and not (
            self.cognito_access_key_id
            and self.cognito_secret_access_key
            and self.cognito_secret_access_key.get_secret_value()
        ):
            raise ValueError("COGNITO_ACCESS_KEY_ID and COGNITO_SECRET_ACCESS_KEY are required when AUTH_MODE=cognito")
        return self

    @property
    def user_pool_id(self) -> str:
        """AUTH_MODE=cognito only."""
        return COGNITO_ISSUER.fullmatch(self.auth_issuer)[2]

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
