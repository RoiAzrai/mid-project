import logging
import time

import jwt
import pytest
from conftest import (
    COGNITO_ISSUER,
    DEV_ENV,
    DEV_SECRET,
    KID,
    bearer,
    claims,
    cognito_claims,
    cognito_token,
    dev_token,
    hand_made_token,
)
from cryptography.hazmat.primitives import serialization

import auth
import main
from config import get_settings

ME = "/me"
THERAPIST_ONLY = "/_test/therapist-only"
NOT_AUTHENTICATED = {"detail": "Not authenticated"}
FORBIDDEN = {"detail": "Forbidden"}


def mint(role: str, sub: str, patient_id: str | None = None, therapist_id: str | None = None) -> str:
    return auth.mint_dev_token(
        get_settings(), role=role, sub=sub, patient_id=patient_id, therapist_id=therapist_id
    )


def patient_p1() -> str:
    return mint("patient", "dev-p1", patient_id="P1", therapist_id="dev-t1")


def therapist_t1() -> str:
    return mint("therapist", "dev-t1")


def assert_401(response) -> None:
    assert response.status_code == 401
    assert response.json() == NOT_AUTHENTICATED
    assert response.headers["WWW-Authenticate"] == "Bearer"


def assert_403(response) -> None:
    assert response.status_code == 403
    assert response.json() == FORBIDDEN


# --- 401: not authenticated -------------------------------------------------------------


def test_no_token_returns_401(client):
    assert_401(client.get(ME))


@pytest.mark.parametrize("header", ["Basic dXNlcjpwYXNz", "Token abc", "abc"])
def test_non_bearer_scheme_returns_401(client, header):
    assert_401(client.get(ME, headers={"Authorization": header}))


@pytest.mark.parametrize("token", ["", "   ", "abc", "a.b.c", "a.b", "e30.e30.", "Bearer x"])
def test_malformed_token_returns_401(client, token):
    assert_401(client.get(ME, headers={"Authorization": f"Bearer {token}"}))


def test_non_object_payload_returns_401(client):
    token = hand_made_token({"alg": "HS256", "typ": "JWT"}, ["not", "an", "object"], DEV_SECRET.encode())
    assert_401(client.get(ME, headers=bearer(token)))


def test_wrong_signature_returns_401(client):
    token = jwt.encode(claims(), "another-secret-of-at-least-32-chars!!", algorithm="HS256")
    assert_401(client.get(ME, headers=bearer(token)))


def test_expired_token_returns_401(client):
    now = int(time.time())
    assert_401(client.get(ME, headers=bearer(dev_token(iat=now - 600, exp=now - 60))))


def test_expired_token_within_leeway_is_accepted(client):
    now = int(time.time())
    assert client.get(ME, headers=bearer(dev_token(iat=now - 600, exp=now - 10))).status_code == 200


def test_alg_none_returns_401(client):
    for alg in ("none", "None", "NONE"):
        token = hand_made_token({"alg": alg, "typ": "JWT"}, claims(), signing_key=None)
        assert_401(client.get(ME, headers=bearer(token)))


@pytest.mark.filterwarnings("ignore::jwt.warnings.InsecureKeyLengthWarning")
@pytest.mark.parametrize("alg", ["HS384", "HS512"])
def test_other_hmac_algorithm_returns_401(client, alg):
    token = jwt.encode(claims(), DEV_SECRET, algorithm=alg)
    assert_401(client.get(ME, headers=bearer(token)))


def test_rs256_token_in_dev_mode_returns_401(client, rsa_key):
    token = jwt.encode(claims(), rsa_key, algorithm="RS256", headers={"kid": KID})
    assert_401(client.get(ME, headers=bearer(token)))


def test_wrong_issuer_returns_401(client):
    assert_401(client.get(ME, headers=bearer(dev_token(iss="someone-else"))))
    assert_401(client.get(ME, headers=bearer(dev_token(iss=None))))


def test_wrong_audience_returns_401(client):
    assert_401(client.get(ME, headers=bearer(dev_token(aud="other-client"))))
    assert_401(client.get(ME, headers=bearer(dev_token(aud=None))))


@pytest.mark.parametrize("token_use", ["access", "ID", "", None])
def test_token_use_not_id_returns_401(client, token_use):
    assert_401(client.get(ME, headers=bearer(dev_token(token_use=token_use))))


@pytest.mark.parametrize("sub", [None, "", 123])
def test_missing_sub_returns_401(client, sub):
    assert_401(client.get(ME, headers=bearer(dev_token(sub=sub))))


def test_missing_exp_returns_401(client):
    assert_401(client.get(ME, headers=bearer(dev_token(exp=None))))


def test_missing_iat_returns_401(client):
    assert_401(client.get(ME, headers=bearer(dev_token(iat=None))))


def test_iat_in_future_returns_401(client):
    now = int(time.time())
    assert_401(client.get(ME, headers=bearer(dev_token(iat=now + 120, exp=now + 900))))
    # Inside the 30 s leeway, clock skew is tolerated.
    assert client.get(ME, headers=bearer(dev_token(iat=now + 10))).status_code == 200


def test_nbf_in_future_returns_401(client):
    now = int(time.time())
    assert_401(client.get(ME, headers=bearer(dev_token(nbf=now + 120))))
    assert client.get(ME, headers=bearer(dev_token(nbf=now + 10))).status_code == 200


def test_401_body_is_generic_with_www_authenticate(client):
    now = int(time.time())
    bad_tokens = [
        None,
        "garbage",
        dev_token(exp=now - 600),
        dev_token(iss="x"),
        jwt.encode(claims(), "another-secret-of-at-least-32-chars!!", algorithm="HS256"),
    ]
    for token in bad_tokens:
        response = client.get(ME, headers=bearer(token) if token else {})
        assert_401(response)
        assert response.text == '{"detail":"Not authenticated"}'


def test_auth_runs_before_validation(client):
    # n must be an int. Without a valid token the caller learns nothing about validation.
    assert_401(client.get(f"{THERAPIST_ONLY}?n=not-a-number"))
    assert_401(client.get(f"{THERAPIST_ONLY}?n=not-a-number", headers=bearer("garbage")))
    # With a token of the wrong role it is 403, still before validation.
    assert_403(client.get(f"{THERAPIST_ONLY}?n=not-a-number", headers=bearer(patient_p1())))
    # Only an allowed caller reaches validation.
    response = client.get(f"{THERAPIST_ONLY}?n=not-a-number", headers=bearer(therapist_t1()))
    assert response.status_code == 422


# --- 403 and allow --------------------------------------------------------------------


def test_patient_on_therapist_route_returns_403(client):
    assert_403(client.get(THERAPIST_ONLY, headers=bearer(patient_p1())))


def test_therapist_on_therapist_route_returns_200(client):
    response = client.get(THERAPIST_ONLY, headers=bearer(therapist_t1()))
    assert response.status_code == 200
    assert response.json() == {"ok": True, "n": None}


def test_patient_reading_another_patients_data_returns_403(client):
    assert_403(client.get("/_test/patients/P2", headers=bearer(patient_p1())))


def test_patient_reading_own_data_returns_200(client):
    response = client.get("/_test/patients/P1", headers=bearer(patient_p1()))
    assert response.status_code == 200
    assert response.json() == {"patient_id": "P1"}


def test_therapist_reading_patient_data_returns_200(client):
    # Therapist-owns-patient is checked from M2 on; M1 only separates the roles.
    assert client.get("/_test/patients/P2", headers=bearer(therapist_t1())).status_code == 200


@pytest.mark.parametrize("groups", [None, [], ["admins"], "patient", [["patient"]]])
def test_token_without_role_returns_403(client, groups):
    assert_403(client.get(ME, headers=bearer(dev_token(**{"cognito:groups": groups}))))


def test_token_with_both_roles_returns_403(client):
    token = dev_token(**{"cognito:groups": ["therapist", "patient"]})
    assert_403(client.get(ME, headers=bearer(token)))
    assert_403(client.get(THERAPIST_ONLY, headers=bearer(token)))


def test_extra_groups_beside_one_role_are_ignored(client):
    token = dev_token(**{"cognito:groups": ["beta-testers", "patient"]})
    assert client.get(ME, headers=bearer(token)).json()["role"] == "patient"


@pytest.mark.parametrize("patient_id", [None, "", 7])
def test_patient_token_without_patient_id_returns_403(client, patient_id):
    token = dev_token(**{"custom:patient_id": patient_id})
    assert_403(client.get(ME, headers=bearer(token)))
    assert_403(client.get("/_test/patients/P1", headers=bearer(token)))


@pytest.mark.parametrize("therapist_id", [None, ""])
def test_patient_token_without_therapist_id_returns_403(client, therapist_id):
    token = dev_token(**{"custom:therapist_id": therapist_id})
    assert_403(client.get(ME, headers=bearer(token)))


def test_patient_id_comes_from_token_not_request(client):
    headers = {**bearer(patient_p1()), "X-Patient-Id": "P2"}
    response = client.get(ME, params={"patient_id": "P2", "therapist_id": "dev-t2"}, headers=headers)
    assert response.json()["patient_id"] == "P1"
    assert response.json()["therapist_id"] == "dev-t1"
    assert_403(client.get("/_test/patients/P2", params={"patient_id": "P1"}, headers=headers))


def test_therapist_id_is_sub_even_if_token_claims_otherwise(client):
    token = dev_token(
        sub="dev-t1", **{"cognito:groups": ["therapist"], "custom:therapist_id": "dev-t9"}
    )
    body = client.get(ME, headers=bearer(token)).json()
    assert body == {"user_id": "dev-t1", "role": "therapist", "therapist_id": "dev-t1", "patient_id": None}


# --- Cognito mode (local RSA key, fake JWKS, no network) ------------------------------


def test_cognito_id_token_accepted(cognito_client, rsa_key, fake_jwks):
    response = cognito_client.get(ME, headers=bearer(cognito_token(rsa_key)))
    assert response.status_code == 200
    assert response.json() == {
        "user_id": "dev-p1",
        "role": "patient",
        "therapist_id": "dev-t1",
        "patient_id": "P1",
    }
    assert fake_jwks.requests == [(f"{COGNITO_ISSUER}/.well-known/jwks.json", 5.0)]


def test_cognito_access_token_returns_401(cognito_client, rsa_key):
    # A real Cognito access token has client_id and no aud.
    access = cognito_token(rsa_key, aud=None, token_use="access", client_id="test-app-client-id")
    assert_401(cognito_client.get(ME, headers=bearer(access)))
    # Even with a matching aud, token_use must be "id".
    assert_401(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key, token_use="access"))))


def test_cognito_unknown_kid_returns_401(cognito_client, rsa_key):
    assert_401(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key, kid="unknown-kid"))))
    token = jwt.encode(cognito_claims(), rsa_key, algorithm="RS256")  # no kid at all
    assert_401(cognito_client.get(ME, headers=bearer(token)))


def test_cognito_token_signed_by_other_key_returns_401(cognito_client):
    from cryptography.hazmat.primitives.asymmetric import rsa

    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    assert_401(cognito_client.get(ME, headers=bearer(cognito_token(other))))


def test_cognito_hs256_signed_with_public_key_returns_401(cognito_client, rsa_key):
    public_pem = rsa_key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    header = {"alg": "HS256", "typ": "JWT", "kid": KID}
    token = hand_made_token(header, cognito_claims(), signing_key=public_pem)
    assert_401(cognito_client.get(ME, headers=bearer(token)))


def test_cognito_dev_token_returns_401(cognito_client):
    token = jwt.encode(cognito_claims(), DEV_SECRET, algorithm="HS256", headers={"kid": KID})
    assert_401(cognito_client.get(ME, headers=bearer(token)))


def assert_503(response) -> None:
    assert response.status_code == 503
    assert response.json() == {"detail": "Service Unavailable"}


def test_cognito_jwks_unreachable_returns_503(cognito_client, rsa_key, fake_jwks):
    fake_jwks.jwks = None
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


def test_cognito_jwks_http_500_returns_503(cognito_client, rsa_key, fake_jwks):
    fake_jwks.jwks = 500
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


@pytest.mark.parametrize("body", [b"<html>oops</html>", b"", b"\xff\xfe\x00garbage"])
def test_cognito_jwks_non_json_returns_503(cognito_client, rsa_key, fake_jwks, body):
    fake_jwks.jwks = body
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


@pytest.mark.parametrize("jwks", [{}, {"other": []}, [1, 2], "keys", None])
def test_cognito_jwks_without_keys_returns_503(cognito_client, rsa_key, fake_jwks, jwks):
    # None here is the JSON value null, not an unreachable endpoint.
    fake_jwks.jwks = b"null" if jwks is None else jwks
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


@pytest.mark.parametrize("keys", ["abc", {"kid": KID}, None, 7])
def test_cognito_jwks_keys_of_wrong_type_returns_503(cognito_client, rsa_key, fake_jwks, keys):
    fake_jwks.jwks = {"keys": keys}
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


@pytest.mark.parametrize(
    "keys",
    [
        [],
        [1, "x"],
        [{"kty": "XYZ", "kid": KID}],
        [{"kty": "RSA", "kid": KID, "n": "!!", "e": "AQAB"}],
        "enc-only",
        "no-kid",
    ],
)
def test_cognito_jwks_without_usable_keys_returns_503(cognito_client, rsa_key, fake_jwks, keys):
    if keys == "enc-only":
        keys = [{**fake_jwks.public_jwk, "kid": KID, "use": "enc"}]
    elif keys == "no-kid":
        keys = [fake_jwks.public_jwk]
    fake_jwks.jwks = {"keys": keys}
    assert_503(cognito_client.get(ME, headers=bearer(cognito_token(rsa_key))))


def test_cognito_broken_jwks_never_accepts_a_token(cognito_client, fake_jwks):
    # A broken JWKS must not turn a forged token into a success: 503, never 200.
    fake_jwks.jwks = {"keys": []}
    forged = jwt.encode(cognito_claims(), DEV_SECRET, algorithm="HS256", headers={"kid": KID})
    assert_503(cognito_client.get(ME, headers=bearer(forged)))


def test_cognito_malformed_token_returns_401_without_fetching_jwks(cognito_client, fake_jwks):
    # A token that cannot be parsed is a 401 even while the JWKS is down.
    fake_jwks.jwks = None
    assert_401(cognito_client.get(ME, headers=bearer("garbage")))
    assert fake_jwks.requests == []


def test_cognito_unknown_kid_with_valid_jwks_stays_401(cognito_client, rsa_key, fake_jwks):
    response = cognito_client.get(ME, headers=bearer(cognito_token(rsa_key, kid="rotated-away")))
    assert_401(response)
    assert len(fake_jwks.requests) == 1


# --- the therapist's identity: custom:therapist_id in cognito mode, sub in dev mode ------

COGNITO_SUB = "0a1b2c3d-0000-4000-8000-000000000001"


def therapist_claims(therapist_id: object) -> dict:
    return {
        "sub": COGNITO_SUB,
        "cognito:groups": ["therapist"],
        "custom:patient_id": None,
        "custom:therapist_id": therapist_id,
    }


def test_cognito_therapist_id_comes_from_the_claim_not_sub(cognito_client, rsa_key):
    token = cognito_token(rsa_key, **therapist_claims("dev-t1"))
    response = cognito_client.get(ME, headers=bearer(token))
    assert response.status_code == 200
    assert response.json() == {
        "user_id": COGNITO_SUB,
        "role": "therapist",
        "therapist_id": "dev-t1",
        "patient_id": None,
    }


@pytest.mark.parametrize("therapist_id", [None, "", 7, ["dev-t1"]])
def test_cognito_therapist_without_therapist_id_returns_403(cognito_client, rsa_key, therapist_id):
    headers = bearer(cognito_token(rsa_key, **therapist_claims(therapist_id)))
    assert_403(cognito_client.get(ME, headers=headers))
    assert_403(cognito_client.get(THERAPIST_ONLY, headers=headers))


@pytest.mark.parametrize("therapist_id", [None, "", "dev-t9"])
def test_dev_therapist_id_stays_sub_whatever_the_claim(client, therapist_id):
    token = dev_token(**therapist_claims(therapist_id))
    assert client.get(ME, headers=bearer(token)).json()["therapist_id"] == COGNITO_SUB


# --- Other ----------------------------------------------------------------------------


def test_me_returns_principal(client):
    assert client.get(ME, headers=bearer(patient_p1())).json() == {
        "user_id": "dev-p1",
        "role": "patient",
        "therapist_id": "dev-t1",
        "patient_id": "P1",
    }
    assert client.get(ME, headers=bearer(therapist_t1())).json() == {
        "user_id": "dev-t1",
        "role": "therapist",
        "therapist_id": "dev-t1",
        "patient_id": None,
    }


def test_health_stays_public(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_running_app_has_no_test_routes():
    paths = {route.path for route in main.app.routes}
    assert {"/health", "/me"} <= paths
    assert not [path for path in paths if path.startswith("/_test")]


def test_token_never_logged(client, caplog, capsys):
    good = patient_p1()
    expired = dev_token(exp=int(time.time()) - 600)
    forged = jwt.encode(claims(), "another-secret-of-at-least-32-chars!!", algorithm="HS256")
    with caplog.at_level(logging.DEBUG):
        for token in (good, expired, forged, "garbage-token-value"):
            client.get(ME, headers=bearer(token))
            client.get("/_test/patients/P2", headers=bearer(token))
    output = caplog.text + "".join(capsys.readouterr())
    for token in (good, expired, forged, "garbage-token-value"):
        assert token not in output
        assert token.split(".")[0] not in output
    for reason in ("expired", "Signature", "signature", "Invalid", "decode"):
        assert reason not in output


def test_mint_refuses_outside_dev(cognito_env, monkeypatch):
    production_cognito = get_settings()
    with pytest.raises(RuntimeError, match="APP_ENV=dev and AUTH_MODE=dev"):
        auth.mint_dev_token(production_cognito, role="therapist", sub="dev-t1")

    monkeypatch.setenv("APP_ENV", "dev")
    dev_cognito = get_settings()
    with pytest.raises(RuntimeError, match="APP_ENV=dev and AUTH_MODE=dev"):
        auth.mint_dev_token(dev_cognito, role="therapist", sub="dev-t1")

    # The CLI refuses too, with a non-zero exit code and no token on stdout.
    assert auth.main(["--role", "therapist", "--sub", "dev-t1"]) == 1


def test_mint_cli_prints_verifiable_token(client, capsys):
    argv = ["--role", "patient", "--sub", "dev-p1", "--patient-id", "P1", "--therapist-id", "dev-t1"]
    assert auth.main(argv) == 0
    token = capsys.readouterr().out.strip()
    response = client.get(ME, headers=bearer(token))
    assert response.status_code == 200
    assert response.json()["patient_id"] == "P1"

    decoded = jwt.decode(
        token, DEV_SECRET, algorithms=["HS256"], audience=DEV_ENV["AUTH_AUDIENCE"]
    )
    assert decoded["exp"] - decoded["iat"] == 60 * 60
    assert decoded["token_use"] == "id"
    assert decoded["cognito:groups"] == ["patient"]


def test_mint_cli_rejects_unknown_role():
    with pytest.raises(SystemExit):
        auth.main(["--role", "admin", "--sub", "x"])


# --- ids: a value of spaces, or with spaces around it, is nobody's id (cognito mode) ------

BLANK_OR_PADDED = [" ", "\t", "\u00a0", " dev-t1", "dev-t1 ", "dev-t1\n"]
COGNITO_THERAPIST = {"cognito:groups": ["therapist"], "custom:patient_id": None}


@pytest.mark.parametrize("bad", BLANK_OR_PADDED)
def test_a_cognito_therapist_with_a_blank_or_padded_id_gets_403(cognito_client, rsa_key, bad):
    token = cognito_token(rsa_key, **COGNITO_THERAPIST, **{"custom:therapist_id": bad})
    assert cognito_client.get("/me", headers=bearer(token)).status_code == 403


@pytest.mark.parametrize("claim", ["custom:patient_id", "custom:therapist_id"])
@pytest.mark.parametrize("bad", BLANK_OR_PADDED)
def test_a_cognito_patient_with_a_blank_or_padded_id_gets_403(cognito_client, rsa_key, claim, bad):
    token = cognito_token(rsa_key, **{claim: bad})
    assert cognito_client.get("/me", headers=bearer(token)).status_code == 403


def test_a_dev_token_with_padded_ids_works_as_before(client):
    token = dev_token(**{"custom:patient_id": " P1", "custom:therapist_id": "dev-t1 "})
    response = client.get("/me", headers=bearer(token))
    assert response.status_code == 200
    assert (response.json()["patient_id"], response.json()["therapist_id"]) == (" P1", "dev-t1 ")


def test_the_name_in_the_token_is_not_part_of_the_me_answer(client):
    response = client.get("/me", headers=bearer(dev_token(name="Fake Dana")))
    assert set(response.json()) == {"user_id", "role", "therapist_id", "patient_id"}
