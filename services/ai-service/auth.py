"""Login check shared by the services. Keep this file identical in every service (CI compares them).

Tokens have the shape of a Cognito ID token. AUTH_MODE=dev verifies HS256 tokens signed with
DEV_JWT_SECRET; AUTH_MODE=cognito verifies RS256 tokens against the issuer's JWKS. Both modes run
the same claim checks. Identity comes only from the token, never from the request.

Dev token CLI (APP_ENV=dev and AUTH_MODE=dev only):
    uv run python auth.py --role patient --sub dev-p1 --patient-id P1 --therapist-id dev-t1
"""

import argparse
import json
import sys
import time
from typing import Literal

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from config import Settings, get_settings

Role = Literal["therapist", "patient"]
ROLES: tuple[Role, ...] = ("therapist", "patient")
ALGORITHMS = {"dev": ["HS256"], "cognito": ["RS256"]}
REQUIRED_CLAIMS = ["iss", "aud", "sub", "exp", "iat"]

_bearer = HTTPBearer(auto_error=False)


class Principal(BaseModel, frozen=True):
    user_id: str
    role: Role
    therapist_id: str
    patient_id: str | None
    # The token's display name. Excluded: never part of an answer such as GET /me.
    name: str | None = Field(None, exclude=True, repr=False)


# Generic errors only: the reason a token failed is never sent back or logged.
def _unauthorized() -> HTTPException:
    return HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})


def _forbidden() -> HTTPException:
    return HTTPException(403, "Forbidden")


def make_jwks_client(settings: Settings) -> jwt.PyJWKClient | None:
    if settings.auth_mode != "cognito":
        return None
    return jwt.PyJWKClient(settings.jwks_url, timeout=settings.auth_jwks_timeout_seconds)


class _JwksUnavailable(Exception):
    """The issuer's key set cannot be fetched or used. Answered with 503."""


def _cognito_key(token: str, jwks_client: jwt.PyJWKClient):
    # Read the kid first: a token that cannot be parsed is a 401, whatever the JWKS state.
    kid = jwt.get_unverified_header(token).get("kid")
    # Loading the key set does not depend on the token, so a bad token never becomes a 503.
    try:
        signing_keys = jwks_client.get_signing_keys()
    except (jwt.PyJWKClientError, jwt.PyJWKSetError, json.JSONDecodeError):
        raise _JwksUnavailable() from None
    # The key set is fine; a kid it does not hold is the token's fault (401).
    signing_key = jwks_client.match_kid(signing_keys, kid)
    if signing_key is None:
        raise jwt.InvalidTokenError()
    return signing_key.key


def _decode(token: str, settings: Settings, jwks_client: jwt.PyJWKClient | None) -> dict:
    if settings.auth_mode == "cognito":
        key = _cognito_key(token, jwks_client)
    else:
        key = settings.dev_jwt_secret.get_secret_value()
    claims = jwt.decode(
        token,
        key,
        algorithms=ALGORITHMS[settings.auth_mode],
        issuer=settings.auth_issuer,
        audience=settings.auth_audience,
        leeway=settings.auth_leeway_seconds,
        options={"require": REQUIRED_CLAIMS},
    )
    if claims.get("token_use") != "id" or not claims["sub"]:
        raise jwt.InvalidTokenError()
    return claims


def _non_empty_str(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _claim_id(claims: dict, claim: str, auth_mode: str) -> str | None:
    value = _non_empty_str(claims.get(claim))
    # An admin typed the ids of a Cognito user: one of spaces, or with spaces around it, matches nobody.
    if value is not None and auth_mode == "cognito" and value != value.strip():
        return None
    return value


def _principal_from_claims(claims: dict, auth_mode: str) -> Principal:
    groups = claims.get("cognito:groups")
    groups = groups if isinstance(groups, list) else []
    roles = [role for role in ROLES if role in groups]
    if len(roles) != 1:
        raise _forbidden()
    role = roles[0]
    sub = claims["sub"]
    name = _non_empty_str(claims.get("name"))
    if role == "therapist":
        # Cognito picks sub itself, so there the data is keyed by a claim that only an admin sets.
        therapist_id = sub if auth_mode == "dev" else _claim_id(claims, "custom:therapist_id", auth_mode)
        if therapist_id is None:
            raise _forbidden()
        return Principal(user_id=sub, role=role, therapist_id=therapist_id, patient_id=None, name=name)
    patient_id = _claim_id(claims, "custom:patient_id", auth_mode)
    therapist_id = _claim_id(claims, "custom:therapist_id", auth_mode)
    if patient_id is None or therapist_id is None:
        raise _forbidden()
    return Principal(
        user_id=sub, role=role, therapist_id=therapist_id, patient_id=patient_id, name=name
    )


def get_principal(
    request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)
) -> Principal:
    if credentials is None:
        raise _unauthorized()
    settings = request.app.state.settings
    try:
        claims = _decode(credentials.credentials, settings, request.app.state.jwks_client)
    except _JwksUnavailable:
        raise HTTPException(503, "Service Unavailable") from None
    except jwt.InvalidTokenError:
        raise _unauthorized() from None
    return _principal_from_claims(claims, settings.auth_mode)


def require_role(*roles: Role):
    def dependency(principal: Principal = Depends(get_principal)) -> Principal:
        if principal.role not in roles:
            raise _forbidden()
        return principal

    return dependency


def require_patient_access(patient_id: str, principal: Principal = Depends(get_principal)) -> Principal:
    """A patient may only reach their own patient_id. Therapist ownership is checked from M2 on."""
    if principal.role == "patient" and principal.patient_id != patient_id:
        raise _forbidden()
    return principal


def mint_dev_token(
    settings: Settings,
    *,
    role: Role,
    sub: str,
    patient_id: str | None = None,
    therapist_id: str | None = None,
) -> str:
    if settings.app_env != "dev" or settings.auth_mode != "dev":
        raise RuntimeError("Dev tokens can only be minted with APP_ENV=dev and AUTH_MODE=dev")
    now = int(time.time())
    claims = {
        "iss": settings.auth_issuer,
        "aud": settings.auth_audience,
        "sub": sub,
        "iat": now,
        "exp": now + settings.dev_token_ttl_minutes * 60,
        "token_use": "id",
        "cognito:groups": [role],
    }
    if patient_id is not None:
        claims["custom:patient_id"] = patient_id
    if therapist_id is not None:
        claims["custom:therapist_id"] = therapist_id
    return jwt.encode(claims, settings.dev_jwt_secret.get_secret_value(), algorithm="HS256")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Print a dev ID token (APP_ENV=dev, AUTH_MODE=dev).")
    parser.add_argument("--role", required=True, choices=ROLES)
    parser.add_argument("--sub", required=True)
    parser.add_argument("--patient-id")
    parser.add_argument("--therapist-id")
    args = parser.parse_args(argv)
    try:
        token = mint_dev_token(
            get_settings(),
            role=args.role,
            sub=args.sub,
            patient_id=args.patient_id,
            therapist_id=args.therapist_id,
        )
    except RuntimeError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(token)
    return 0


if __name__ == "__main__":
    sys.exit(main())
