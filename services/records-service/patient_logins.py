"""A patient's login: create, reset and status. Registered only when AUTH_MODE=cognito.

The record holds login_username (saved before Cognito is called, so a retry uses the same name) and
login_created_at (set last: without it there is no login). One request at a time changes a login:
login_attempt names it and login_busy_until is its lease. A temporary password is returned once and
never stored or logged.
"""

import secrets
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from access import THERAPIST_ONLY, require_patient
from auth import Principal, require_role
from cognito import CognitoError, PoolUser, UserPool, answer_failures_with_503

# As in the frontend's lib/passwords.ts: no 0/o and no 1/l/i, easy to read aloud and to type from a note.
LOWER, UPPER, DIGITS = "abcdefghjkmnpqrstuvwxyz", "ABCDEFGHJKMNPQRSTUVWXYZ", "23456789"
USERNAME_TRIES = 3
# The most calls one request makes while it holds the lease: 2 per username, then the password and the group.
MAX_CALLS = 2 * USERNAME_TRIES + 2


class LoginStatus(BaseModel):
    status: Literal["none", "pending", "active"]  # pending: the temporary password was not replaced yet
    username: str | None


class NewLogin(BaseModel):
    username: str
    temporary_password: str = Field(repr=False)


def _pick(alphabet: str, length: int) -> str:
    return "".join(secrets.choice(alphabet) for _ in range(length))


def new_username() -> str:
    """Like "p-k7m2qx": no name in it."""
    return f"p-{_pick(LOWER + DIGITS, 6)}"


def new_password() -> str:
    """Like "Kq7m-2xPt-9hvR". The pool asks for a capital, a small letter, a digit and a symbol."""
    while True:
        password = "-".join(_pick(LOWER + UPPER + DIGITS, 4) for _ in range(3))
        if all(set(password) & set(kind) for kind in (LOWER, UPPER, DIGITS)):
            return password


def _own_user(pool: UserPool, patient: dict, username: str) -> PoolUser | None:
    """The user of this name, only if it is this patient's."""
    user = pool.find(username)
    if user and (user.patient_id, user.therapist_id) == (patient["patient_id"], patient["therapist_id"]):
        return user
    return None


def _finished_login(pool: UserPool, patient: dict) -> PoolUser | None:
    if "login_created_at" not in patient:
        return None
    return _own_user(pool, patient, patient["login_username"])


def _conflict() -> HTTPException:
    return HTTPException(409, "The patient already has a login, or another request is changing it")


@contextmanager
def _login_change(request: Request, patient: dict) -> Iterator[str]:
    """Holds the patient's login while Cognito is called, so no other request can replace a password
    that this one is about to return. Every call may wait once to connect and once to read."""
    db, attempt = request.app.state.db, str(uuid.uuid4())
    timeout = request.app.state.settings.cognito_timeout_seconds
    if not db.begin_login_change(patient, attempt, timedelta(seconds=2 * timeout * MAX_CALLS)):
        raise _conflict()
    try:
        yield attempt
        if not db.finish_login_change(patient, attempt):
            raise _conflict()
    except Exception:
        db.abandon_login_change(patient, attempt)
        raise


def register(app: FastAPI) -> None:
    app.state.logins = UserPool(app.state.settings)
    answer_failures_with_503(app)

    @app.get("/patients/{patient_id}/login", dependencies=THERAPIST_ONLY)
    def read_login(request: Request, patient: dict = Depends(require_patient)) -> LoginStatus:
        user = _finished_login(request.app.state.logins, patient)
        if user is None:
            return LoginStatus(status="none", username=None)
        status = "active" if user.status == "CONFIRMED" else "pending"
        return LoginStatus(status=status, username=patient["login_username"])

    @app.post("/patients/{patient_id}/login", status_code=201, dependencies=THERAPIST_ONLY)
    def create_login(
        request: Request,
        patient: dict = Depends(require_patient),
        principal: Principal = Depends(require_role("therapist")),
    ) -> NewLogin:
        """Also the retry of a creation that stopped half way: it continues with the same user."""
        db, pool = request.app.state.db, request.app.state.logins
        therapist_name = (principal.name or "").strip()
        if not therapist_name:  # the patient could not sign in without it
            raise HTTPException(403, "Forbidden")
        if _finished_login(pool, patient):
            raise _conflict()

        attributes = {
            "name": patient["display_name"],
            "custom:patient_id": patient["patient_id"],
            "custom:therapist_id": patient["therapist_id"],
            "custom:therapist_name": therapist_name,
        }
        with _login_change(request, patient) as attempt:
            username, password = patient.get("login_username"), new_password()
            for _ in range(USERNAME_TRIES):
                username = username or new_username()
                if not db.save_login_username(patient, attempt, username):
                    raise _conflict()
                if pool.create(username, password, attributes):
                    break
                if _own_user(pool, patient, username):  # left by a creation that stopped half way
                    pool.set_password(username, password, temporary=True)
                    break
                username = None  # someone else's: never touched
            else:
                raise CognitoError("admin_create_user", "UsernameExistsException")
            pool.add_to_patients(username)
        return NewLogin(username=username, temporary_password=password)

    @app.post("/patients/{patient_id}/login/reset", dependencies=THERAPIST_ONLY)
    def reset_login(request: Request, patient: dict = Depends(require_patient)) -> NewLogin:
        """For a forgotten password or a lost phone. After a 503 it can simply be sent again."""
        pool = request.app.state.logins
        if not _finished_login(pool, patient):
            raise HTTPException(404, "Not Found")
        username, password = patient["login_username"], new_password()
        with _login_change(request, patient):
            # First a password that nobody gets: from here on the old one is off, so it is never the only
            # protection. Not the temporary one yet: AWS does not say that an app can be disconnected in
            # the state FORCE_CHANGE_PASSWORD.
            pool.set_password(username, new_password(), temporary=False)
            pool.disconnect_authenticator(username)
            pool.set_password(username, password, temporary=True)
            pool.sign_out(username)
        return NewLogin(username=username, temporary_password=password)
