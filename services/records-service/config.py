from pathlib import Path
from typing import Literal

from pydantic import ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="forbid")

    app_env: Literal["dev", "production"] = "dev"


def get_settings() -> Settings:
    try:
        return Settings(_env_file=ENV_FILE)
    except ValidationError as exc:
        problems = "; ".join(
            f"{str(err['loc'][0]).upper()}: {err['msg']}" for err in exc.errors() if err["loc"]
        )
        raise RuntimeError(f"Invalid settings. {problems}") from None
