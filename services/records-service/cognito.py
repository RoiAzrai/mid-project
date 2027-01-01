"""The admin calls to the Cognito user pool that patient logins need (AUTH_MODE=cognito only).

Reference: https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/ (read 31.12.2026).
A password is only ever an argument here: never logged, never in an error.
"""

import logging
from typing import NamedTuple

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from config import Settings

# botocore's DEBUG log prints request bodies, which hold temporary passwords here.
logging.getLogger("botocore").setLevel(logging.INFO)
log = logging.getLogger(__name__)

PATIENT_GROUP = "patient"
NO_ANSWER = "NoAnswer"


class CognitoError(Exception):
    """Cognito refused or did not answer. Holds the call and the error code, never Cognito's text."""

    def __init__(self, operation: str, code: str):
        super().__init__(f"{operation}: {code}")
        self.code = code


class PoolUser(NamedTuple):
    status: str
    patient_id: str | None
    therapist_id: str | None


class UserPool:
    def __init__(self, settings: Settings):
        self._pool_id = settings.user_pool_id
        self.client = boto3.client(
            "cognito-idp",
            region_name=self._pool_id.split("_")[0],
            # A key of its own, for these calls only: the role that every container shares may not make them.
            aws_access_key_id=settings.cognito_access_key_id,
            aws_secret_access_key=settings.cognito_secret_access_key.get_secret_value(),
            # One try: the therapist's own retry finds what a lost answer left behind.
            config=Config(
                connect_timeout=settings.cognito_timeout_seconds,
                read_timeout=settings.cognito_timeout_seconds,
                retries={"total_max_attempts": 1},
            ),
        )

    def _call(self, operation: str, username: str, **params) -> dict:
        try:
            return getattr(self.client, operation)(UserPoolId=self._pool_id, Username=username, **params)
        except ClientError as exc:
            code = exc.response["Error"]["Code"]
        except BotoCoreError:
            code = NO_ANSWER
        raise CognitoError(operation, code)

    def find(self, username: str) -> PoolUser | None:
        try:
            user = self._call("admin_get_user", username)
        except CognitoError as exc:
            if exc.code != "UserNotFoundException":
                raise
            return None
        attributes = {a["Name"]: a.get("Value") for a in user.get("UserAttributes", [])}
        return PoolUser(
            user["UserStatus"], attributes.get("custom:patient_id"), attributes.get("custom:therapist_id")
        )

    def create(self, username: str, password: str, attributes: dict[str, str]) -> bool:
        """False if the username is taken. Cognito sends no message."""
        try:
            self._call(
                "admin_create_user",
                username,
                TemporaryPassword=password,
                UserAttributes=[{"Name": name, "Value": value} for name, value in attributes.items()],
                MessageAction="SUPPRESS",
            )
        except CognitoError as exc:
            if exc.code != "UsernameExistsException":
                raise
            return False
        return True

    def add_to_patients(self, username: str) -> None:
        self._call("admin_add_user_to_group", username, GroupName=PATIENT_GROUP)

    def set_password(self, username: str, password: str, *, temporary: bool) -> None:
        """After a temporary password the next sign-in must choose a new one."""
        self._call("admin_set_user_password", username, Password=password, Permanent=not temporary)

    def disconnect_authenticator(self, username: str) -> None:
        """The pool requires MFA, so the next sign-in sets up an app again."""
        try:
            self._call("admin_delete_software_token", username)
        except CognitoError as exc:
            if exc.code != "ResourceNotFoundException":  # no app was connected
                raise

    def sign_out(self, username: str) -> None:
        """Ends the refresh tokens. An ID token already in a browser works until it expires."""
        self._call("admin_user_global_sign_out", username)


def answer_failures_with_503(app: FastAPI) -> None:
    @app.exception_handler(CognitoError)
    def unavailable(_: Request, exc: CognitoError) -> JSONResponse:
        log.error("cognito failed: %s", exc)
        return JSONResponse({"detail": "Service Unavailable"}, status_code=503)
