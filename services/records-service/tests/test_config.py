import pytest
from conftest import AWS_ENV, DEV_ENV, DEV_SECRET, clear_settings_env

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


@pytest.mark.parametrize(
    "issuer",
    [
        "https://issuer.example",
        "https://cognito-idp.us-east-1.amazonaws.com",
        "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST/",
        "https://cognito-idp.us-east-1.amazonaws.com.evil.example/us-east-1_TEST",
        "https://cognito-idp.us-east-1.amazonaws.com/eu-west-1_TEST",  # another region's pool
    ],
)
def test_cognito_mode_requires_the_address_of_a_user_pool(cognito_env, monkeypatch, issuer):
    monkeypatch.setenv("AUTH_ISSUER", issuer)
    with startup_error("AUTH_ISSUER must be https://cognito-idp"):
        create_app()


def test_the_user_pool_comes_from_the_issuer_and_calls_have_a_time_limit(cognito_env, monkeypatch):
    settings = create_app().state.settings
    assert (settings.user_pool_id, settings.cognito_timeout_seconds) == ("us-east-1_TEST", 3)
    monkeypatch.setenv("COGNITO_TIMEOUT_SECONDS", "0")
    with startup_error("COGNITO_TIMEOUT_SECONDS"):
        create_app()


@pytest.mark.parametrize("value", [None, ""])
@pytest.mark.parametrize("key", ["COGNITO_ACCESS_KEY_ID", "COGNITO_SECRET_ACCESS_KEY"])
def test_cognito_mode_never_starts_without_its_own_access_key(cognito_env, monkeypatch, key, value):
    """Otherwise the calls would silently use the role that every container shares."""
    if value is None:
        monkeypatch.delenv(key)
    else:
        monkeypatch.setenv(key, value)
    with startup_error(key):
        create_app()


def test_the_cognito_access_key_is_used_for_cognito_calls_only(cognito_env):
    state = create_app().state
    credentials = state.logins.client._request_signer._credentials
    assert (credentials.access_key, credentials.secret_key, credentials.token) == (
        "test-cognito-key-id", "test-cognito-key-secret", None,
    )
    for client in (state.db.client, state.storage.client):
        assert client._request_signer._credentials.access_key != "test-cognito-key-id"


def test_the_cognito_secret_key_is_not_in_the_settings_text(cognito_env):
    assert "test-cognito-key-secret" not in repr(create_app().state.settings)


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
    set_env(monkeypatch, AUTH_ISSUER="https://issuer.example", AUTH_AUDIENCE="aud", **AWS_ENV, **env)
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


def test_records_settings_defaults():
    settings = create_app().state.settings
    assert (settings.aws_region, settings.files_bucket) == ("us-east-1", "test-files")
    assert (settings.patients_table, settings.notes_table) == ("test-patients", "test-notes")
    assert settings.upload_url_ttl_seconds == 300
    assert settings.max_pdf_bytes == 10 * 1024 * 1024
    assert settings.max_audio_bytes == 100 * 1024 * 1024
    assert settings.download_url_ttl_seconds == 300
    assert settings.clinic_pdf_max_bytes == 5 * 1024 * 1024
    assert settings.clinic_pdf_max_pages == 30


def test_poller_settings_defaults():
    settings = create_app().state.settings
    assert (settings.ai_url, settings.summary_service_secret) == ("http://localhost:8003", None)
    assert (settings.processing_index, settings.poll_interval_seconds) == ("processing-index", 15)
    assert (settings.transcribe_language_code, settings.transcribe_max_speakers) == ("he-IL", 2)
    assert (settings.transcribe_job_prefix, settings.transcribe_timeout_minutes) == ("therabrief-", 60)
    assert (settings.summary_timeout_seconds, settings.summary_max_tries) == (60, 3)
    assert settings.summary_lease_seconds == 240


@pytest.mark.parametrize(
    "key",
    [
        "POLL_INTERVAL_SECONDS",
        "TRANSCRIBE_TIMEOUT_MINUTES",
        "SUMMARY_TIMEOUT_SECONDS",
        "SUMMARY_MAX_TRIES",
        "SUMMARY_LEASE_SECONDS",
    ],
)
def test_non_positive_poller_setting_stops_startup(monkeypatch, key):
    monkeypatch.setenv(key, "0")
    with startup_error(key):
        create_app()


@pytest.mark.parametrize(
    "key, value",
    [
        ("AI_URL", ""),
        ("PROCESSING_INDEX", ""),
        ("TRANSCRIBE_LANGUAGE_CODE", ""),
        ("TRANSCRIBE_MAX_SPEAKERS", "3"),  # a transcript and a summary know speakers 1 and 2
        ("TRANSCRIBE_JOB_PREFIX", "has space"),
    ],
)
def test_bad_poller_setting_stops_startup(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with startup_error(key):
        create_app()


@pytest.mark.parametrize("lease", ["180", "100"])
def test_lease_that_does_not_outlast_the_tries_stops_startup(monkeypatch, lease):
    monkeypatch.setenv("SUMMARY_LEASE_SECONDS", lease)  # 3 tries of 60 s
    with startup_error("SUMMARY_LEASE_SECONDS must be longer"):
        create_app()


@pytest.mark.parametrize("key", sorted(AWS_ENV))
@pytest.mark.parametrize("value", [None, ""])
def test_missing_or_empty_aws_setting_stops_startup(monkeypatch, key, value):
    if value is None:
        monkeypatch.delenv(key)
    else:
        monkeypatch.setenv(key, value)
    with startup_error(key):
        create_app()


@pytest.mark.parametrize(
    "key", ["UPLOAD_URL_TTL_SECONDS", "MAX_PDF_BYTES", "MAX_AUDIO_BYTES", "DOWNLOAD_URL_TTL_SECONDS"]
)
def test_non_positive_upload_limit_stops_startup(monkeypatch, key):
    monkeypatch.setenv(key, "0")
    with startup_error(key):
        create_app()
