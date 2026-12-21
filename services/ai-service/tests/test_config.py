from pathlib import Path

import pytest
from conftest import DEV_ENV, DEV_SECRET, clear_settings_env
from fastapi.testclient import TestClient

import config
from main import create_app


def set_env(monkeypatch, **values):
    for key, value in values.items():
        monkeypatch.setenv(key, value)


def startup_error(match: str):
    return pytest.raises(RuntimeError, match=rf"^Invalid settings\..*{match}")


def test_dev_settings_start():
    settings = create_app().state.settings
    assert (settings.app_env, settings.auth_mode) == ("dev", "dev")
    assert settings.dev_token_ttl_minutes == 60
    assert settings.auth_leeway_seconds == 30
    assert settings.auth_jwks_timeout_seconds == 5
    assert settings.jwks_url == "therabrief-dev/.well-known/jwks.json"


def test_env_file_is_read(tmp_path, monkeypatch):
    clear_settings_env(monkeypatch)
    env_file = tmp_path / ".env"
    env_file.write_text("".join(f"{k}={v}\n" for k, v in DEV_ENV.items()))
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    assert create_app().state.settings.auth_issuer == "therabrief-dev"


def test_missing_app_env_stops_startup(monkeypatch):
    monkeypatch.delenv("APP_ENV")
    with startup_error("APP_ENV: Field required"):
        create_app()


def test_missing_auth_mode_stops_startup(monkeypatch):
    monkeypatch.delenv("AUTH_MODE")
    with startup_error("AUTH_MODE: Field required"):
        create_app()


def test_missing_issuer_and_audience_stop_startup(monkeypatch):
    monkeypatch.delenv("AUTH_ISSUER")
    monkeypatch.delenv("AUTH_AUDIENCE")
    with startup_error("AUTH_ISSUER: Field required; AUTH_AUDIENCE: Field required"):
        create_app()


@pytest.mark.parametrize("value", ["staging", "Production", "prod", ""])
def test_misspelled_app_env_value_stops_startup(monkeypatch, value):
    monkeypatch.setenv("APP_ENV", value)
    with startup_error("APP_ENV"):
        create_app()


@pytest.mark.parametrize("value", ["Dev", "cognitoo", "none", ""])
def test_misspelled_auth_mode_value_stops_startup(monkeypatch, value):
    monkeypatch.setenv("AUTH_MODE", value)
    with startup_error("AUTH_MODE"):
        create_app()


def test_misspelled_env_var_counts_as_missing(monkeypatch):
    # The environment holds many unrelated variables, so a typo there cannot be
    # rejected by name; the real key is then missing, and that stops startup.
    monkeypatch.delenv("APP_ENV")
    monkeypatch.setenv("APP_ENVV", "production")
    with startup_error("APP_ENV: Field required"):
        create_app()


def test_misspelled_auth_key_in_env_file_stops_startup(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("AUTH_MOD=cognito\n")
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    with startup_error("AUTH_MOD: Extra inputs are not permitted"):
        create_app()


def test_production_with_dev_auth_mode_refuses_to_start(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("DEV_JWT_SECRET")
    with startup_error("APP_ENV=production does not allow AUTH_MODE=dev"):
        create_app()


@pytest.mark.parametrize("secret", [DEV_SECRET, ""])
def test_production_with_dev_secret_set_refuses_to_start(cognito_env, monkeypatch, secret):
    monkeypatch.setenv("DEV_JWT_SECRET", secret)
    with startup_error("DEV_JWT_SECRET must not be set when APP_ENV=production"):
        create_app()


def test_dev_mode_requires_dev_secret(monkeypatch):
    monkeypatch.delenv("DEV_JWT_SECRET")
    with startup_error("DEV_JWT_SECRET is required when AUTH_MODE=dev"):
        create_app()


def test_dev_secret_too_short_stops_startup(monkeypatch):
    monkeypatch.setenv("DEV_JWT_SECRET", "x" * 31)
    with startup_error("DEV_JWT_SECRET must be at least 32 characters"):
        create_app()


def test_cognito_mode_requires_https_issuer(cognito_env, monkeypatch):
    monkeypatch.setenv("AUTH_ISSUER", "http://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST")
    with startup_error("AUTH_ISSUER must start with https://"):
        create_app()


def test_production_with_cognito_starts(cognito_env):
    app = create_app()
    assert app.state.settings.app_env == "production"
    assert app.state.settings.dev_jwt_secret is None
    assert app.state.jwks_client is not None


def test_dev_env_with_cognito_starts_and_keeps_dev_secret_unused(cognito_env, monkeypatch):
    set_env(monkeypatch, APP_ENV="dev", DEV_JWT_SECRET=DEV_SECRET)
    assert create_app().state.settings.auth_mode == "cognito"


@pytest.mark.parametrize(
    "env",
    [
        {"APP_ENV": "production", "AUTH_MODE": "cognito"},  # secret forbidden in production
        {"APP_ENV": "dev", "AUTH_MODE": "dev"},  # secret too short (value below)
        {"APP_ENV": "dev", "AUTH_MODE": "dev", "DEV_TOKEN_TTL_MINUTES": "soon"},  # other error
    ],
)
def test_settings_error_never_contains_secret(monkeypatch, env, capsys):
    clear_settings_env(monkeypatch)
    secret = "Sup3r-S3cret-Value"  # below 32 characters
    if env["APP_ENV"] == "production":
        secret = secret * 3
    set_env(monkeypatch, AUTH_ISSUER="https://issuer.example", AUTH_AUDIENCE="aud", **env)
    monkeypatch.setenv("DEV_JWT_SECRET", secret)
    with pytest.raises(RuntimeError) as excinfo:
        create_app()
    assert "Sup3r" not in str(excinfo.value)
    assert excinfo.value.__cause__ is None and excinfo.value.__suppress_context__
    assert "Sup3r" not in capsys.readouterr().err


def test_settings_error_never_contains_secret_from_env_file_typo(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("DEV_JWT_SECRETT=Sup3r-S3cret-Value-0123456789abcdef\n")
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    with startup_error("DEV_JWT_SECRETT: Extra inputs are not permitted") as excinfo:
        create_app()
    assert "Sup3r" not in str(excinfo.value)


def test_summary_settings_have_the_approved_defaults():
    settings = create_app().state.settings
    assert settings.summary_service_secret is None
    assert settings.bedrock_timeout_seconds == 45
    assert settings.summary_max_tokens == 4000
    assert settings.summary_temperature == 0.2
    assert settings.summary_max_transcript_chars == 150_000
    assert settings.langfuse_log_content is False


def test_brief_and_assistant_settings_are_optional_with_the_approved_defaults():
    # None of these is set here: a CD deploy must pass before they are.
    settings = create_app().state.settings
    assert settings.records_url is None
    assert settings.appointments_url is None
    assert settings.bedrock_embedding_model_id is None
    assert settings.app_time_zone == "Asia/Jerusalem"
    assert (settings.service_timeout_seconds, settings.service_max_tries) == (10, 2)
    assert (settings.rag_chunk_chars, settings.rag_chunk_overlap_chars) == (800, 100)
    assert (settings.rag_records_top_k, settings.rag_handbook_top_k) == (8, 3)
    assert settings.rag_min_similarity == 0.30
    assert (settings.brief_max_tokens, settings.brief_temperature) == (5000, 0.2)
    assert not hasattr(settings, "brief_top_k")
    assert (settings.brief_records_max_chars, settings.brief_newest_notes) == (60_000, 3)
    assert (settings.assistant_max_tokens, settings.assistant_temperature) == (2500, 0.1)
    assert (settings.assistant_max_tool_rounds, settings.assistant_max_messages) == (4, 12)


@pytest.mark.parametrize(
    "key,value",
    [
        ("SERVICE_TIMEOUT_SECONDS", "0"),
        ("SERVICE_MAX_TRIES", "0"),
        ("RAG_CHUNK_CHARS", "0"),
        ("RAG_CHUNK_OVERLAP_CHARS", "-1"),
        ("RAG_RECORDS_TOP_K", "0"),
        ("RAG_HANDBOOK_TOP_K", "0"),
        ("RAG_MIN_SIMILARITY", "-0.1"),
        ("RAG_MIN_SIMILARITY", "1.1"),
        ("BRIEF_MAX_TOKENS", "0"),
        ("BRIEF_TEMPERATURE", "1.1"),
        ("BRIEF_RECORDS_MAX_CHARS", "0"),
        ("BRIEF_NEWEST_NOTES", "0"),
        ("ASSISTANT_MAX_TOKENS", "0"),
        ("ASSISTANT_TEMPERATURE", "-0.1"),
        ("ASSISTANT_MAX_TOOL_ROUNDS", "0"),
        ("ASSISTANT_MAX_MESSAGES", "0"),
    ],
)
def test_out_of_range_brief_or_assistant_setting_stops_startup(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with startup_error(key):
        create_app()


@pytest.mark.parametrize(
    "name", ["Mars/Olympus-Mons", "Asia", "../Asia/Jerusalem", "/etc/localtime", " "]
)
def test_unknown_time_zone_stops_startup(monkeypatch, name):
    monkeypatch.setenv("APP_TIME_ZONE", name)
    with startup_error("APP_TIME_ZONE: .*not a time zone name") as excinfo:
        create_app()
    if name.strip():
        # A setting's value is never quoted. The message has its own example name.
        assert name not in str(excinfo.value).replace("Asia/Jerusalem", "")


def test_env_example_starts_the_service(tmp_path, monkeypatch):
    # Every key in .env.example is a real setting, commented ones too.
    clear_settings_env(monkeypatch)
    source = Path(config.__file__).parent / ".env.example"
    lines = source.read_text().splitlines()
    keys = [line.lstrip("# ").split("=")[0] for line in lines if "=" in line]
    keys = {key.lower() for key in keys if key.replace("_", "").isalpha() and key.isupper()}
    assert keys == set(config.Settings.model_fields)
    env_file = tmp_path / ".env"
    env_file.write_text(source.read_text().replace("DEV_JWT_SECRET=", f"DEV_JWT_SECRET={DEV_SECRET}"))
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    with TestClient(create_app()) as client:
        assert client.get("/health").status_code == 200


@pytest.mark.parametrize("overlap", ["800", "801"])
def test_chunk_overlap_not_smaller_than_chunk_size_stops_startup(monkeypatch, overlap):
    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", overlap)
    with startup_error("RAG_CHUNK_OVERLAP_CHARS must be smaller than RAG_CHUNK_CHARS"):
        create_app()


def test_chunk_overlap_just_below_chunk_size_starts(monkeypatch):
    set_env(monkeypatch, RAG_CHUNK_CHARS="50", RAG_CHUNK_OVERLAP_CHARS="49")
    assert create_app().state.settings.rag_chunk_overlap_chars == 49


# RAG store and embedding size


def test_missing_rag_store_stops_startup(monkeypatch):
    monkeypatch.delenv("RAG_STORE")
    with startup_error("RAG_STORE: Field required"):
        create_app()


@pytest.mark.parametrize("value", ["", "Memory", "sqlite", "dynamodb"])
def test_unknown_rag_store_stops_startup(monkeypatch, value):
    monkeypatch.setenv("RAG_STORE", value)
    with startup_error("RAG_STORE"):
        create_app()


def test_rag_store_postgres_builds_the_app_without_connecting(monkeypatch):
    # Stage C: the store is built; nothing connects until the lifespan (test_pg_startup.py).
    set_env(monkeypatch, RAG_STORE="postgres", DATABASE_URL="postgresql://u:p@db/x")
    assert create_app().state.settings.rag_store == "postgres"


def test_embedding_dimensions_default_to_titan_v2(monkeypatch):
    monkeypatch.delenv("EMBEDDING_DIMENSIONS")
    assert create_app().state.settings.embedding_dimensions == 1024


@pytest.mark.parametrize("value", ["0", "-1", "abc"])
def test_a_bad_embedding_dimension_stops_startup(monkeypatch, value):
    monkeypatch.setenv("EMBEDDING_DIMENSIONS", value)
    with startup_error("EMBEDDING_DIMENSIONS"):
        create_app()


def test_titan_v2_with_another_dimension_stops_startup(monkeypatch):
    set_env(monkeypatch, BEDROCK_EMBEDDING_MODEL_ID="amazon.titan-embed-text-v2:0", EMBEDDING_DIMENSIONS="512")
    with startup_error("EMBEDDING_DIMENSIONS must be 1024 for Titan"):
        create_app()


def test_titan_v2_with_its_own_dimension_starts(monkeypatch):
    set_env(monkeypatch, BEDROCK_EMBEDDING_MODEL_ID="amazon.titan-embed-text-v2:0", EMBEDDING_DIMENSIONS="1024")
    assert create_app().state.settings.embedding_dimensions == 1024


def test_rag_store_postgres_needs_a_database_url_and_a_hash_key(monkeypatch):
    monkeypatch.setenv("RAG_STORE", "postgres")
    with startup_error("DATABASE_URL"):
        create_app()
    set_env(monkeypatch, DATABASE_URL="postgresql://u:p@db/x")
    monkeypatch.delenv("RAG_HASH_KEY")
    with startup_error("RAG_HASH_KEY"):
        create_app()


def test_a_short_hash_key_stops_startup(monkeypatch):
    monkeypatch.setenv("RAG_HASH_KEY", "too-short")
    with startup_error("RAG_HASH_KEY"):
        create_app()


@pytest.mark.parametrize("value", ["0", "-1", "-10000", "1.5", "abc"])
def test_the_statement_timeout_must_be_a_positive_integer(monkeypatch, value):
    monkeypatch.setenv("DATABASE_STATEMENT_TIMEOUT_MS", value)
    with startup_error("DATABASE_STATEMENT_TIMEOUT_MS"):
        create_app()


def test_the_statement_timeout_has_a_default_and_can_be_set(monkeypatch):
    assert create_app().state.settings.database_statement_timeout_ms == 10000
    set_env(monkeypatch, DATABASE_STATEMENT_TIMEOUT_MS="2500")
    assert create_app().state.settings.database_statement_timeout_ms == 2500


def test_the_database_url_and_the_hash_key_are_not_in_a_repr(monkeypatch):
    set_env(monkeypatch, DATABASE_URL="postgresql://u:password-xyz@db/x")
    text = repr(create_app().state.settings)
    assert "password-xyz" not in text and DEV_ENV["RAG_HASH_KEY"] not in text


@pytest.mark.parametrize(
    "model_id",
    [
        "amazon.titan-embed-text-v2:0",
        "us.amazon.titan-embed-text-v2:0",
        "arn:aws:bedrock:us-east-1::foundation-model/amazon.titan-embed-text-v2:0",
        "arn:aws:bedrock:us-east-1:000000000000:inference-profile/us.amazon.titan-embed-text-v2:0",
    ],
)
def test_titan_v2_with_another_dimension_stops_startup_in_every_form_of_its_id(monkeypatch, model_id):
    set_env(monkeypatch, BEDROCK_EMBEDDING_MODEL_ID=model_id, EMBEDDING_DIMENSIONS="512")
    with startup_error("EMBEDDING_DIMENSIONS must be 1024 for Titan"):
        create_app()


def test_another_embedding_model_may_have_another_dimension(monkeypatch):
    set_env(monkeypatch, BEDROCK_EMBEDDING_MODEL_ID="arn:aws:bedrock:us-east-1::foundation-model/cohere.embed-v4", EMBEDDING_DIMENSIONS="512")
    assert create_app().state.settings.embedding_dimensions == 512
