import pytest

import config
from config import get_settings


def test_default_env_is_dev():
    assert get_settings().app_env == "dev"


def test_env_file_is_read(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("APP_ENV=production\n")
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    assert get_settings().app_env == "production"


def test_unknown_env_file_key_stops_startup(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("APP_ENVV=dev\n")
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    with pytest.raises(RuntimeError, match=r"^Invalid settings\. APP_ENVV"):
        get_settings()


def test_invalid_app_env_stops_startup(monkeypatch):
    monkeypatch.setenv("APP_ENV", "staging")
    with pytest.raises(RuntimeError, match=r"^Invalid settings\. APP_ENV"):
        get_settings()
