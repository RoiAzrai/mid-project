"""The deploy check of records-service's own Cognito key (cognito_check.py), run by deploy/instance-deploy.sh."""

import urllib.error

import pytest
from fake_cognito import FakeCognito

import cognito_check


@pytest.fixture
def pool(cognito_env, monkeypatch) -> FakeCognito:
    fake = FakeCognito()

    class Pool(cognito_check.UserPool):
        def __init__(self, settings):
            super().__init__(settings)
            fake.attach(self.client)

    monkeypatch.setattr(cognito_check, "UserPool", Pool)
    return fake


@pytest.fixture
def keys(monkeypatch) -> list:
    """The pool's public key address, answered without a network."""
    asked = []

    class Answer:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return None

    def urlopen(url, timeout):
        asked.append((url, timeout))
        return Answer()

    monkeypatch.setattr(cognito_check, "urlopen", urlopen)
    return asked


def test_it_passes_when_the_key_reaches_the_pool_and_changes_nothing(pool, keys, capsys):
    assert cognito_check.main() == 0
    assert capsys.readouterr().out == "cognito: key and pool ok\n"
    assert pool.operations() == ["AdminGetUser"]
    assert keys == [("https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST/.well-known/jwks.json", 5)]


@pytest.mark.parametrize("code, shown", [("AccessDeniedException", "AccessDeniedException"), (None, "NoAnswer")])
def test_a_refused_key_fails_with_the_error_code_only(pool, keys, capsys, code, shown):
    pool.fail("AdminGetUser", code)
    assert cognito_check.main() == 1
    assert capsys.readouterr().out == f"cognito: admin_get_user: {shown}\n"


def test_public_keys_that_cannot_be_read_fail(pool, monkeypatch, capsys):
    def urlopen(url, timeout):
        raise urllib.error.URLError("private text")

    monkeypatch.setattr(cognito_check, "urlopen", urlopen)
    assert cognito_check.main() == 1
    assert capsys.readouterr().out == "cognito: the public keys of the pool: URLError\n"
    assert pool.operations() == []


def test_it_refuses_dev_mode(monkeypatch, capsys):
    assert cognito_check.main() == 1
    assert "AUTH_MODE is not cognito" in capsys.readouterr().out
