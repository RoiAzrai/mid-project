"""A made-up user pool behind a real boto3 client: botocore still checks every parameter against AWS's
own model, and nothing reaches the network."""

import json
from types import SimpleNamespace

from botocore.exceptions import EndpointConnectionError

NOT_FOUND = "UserNotFoundException"


class FakeCognito:
    def __init__(self):
        self.users: dict[str, dict] = {}
        self.calls: list[tuple[str, dict]] = []
        self._failures: list[tuple[str, str | None, bool]] = []

    def attach(self, client) -> "FakeCognito":
        client.meta.events.register("before-call.cognito-idp", self._answer)
        return self

    def fail(self, operation: str, code: str | None = None, after: bool = False) -> None:
        """The next call of this operation fails: with an error code, or None for no connection.
        `after`: the pool did the work and only the answer was lost."""
        self._failures.append((operation, code, after))

    def operations(self) -> list[str]:
        return [operation for operation, _ in self.calls]

    def add(self, username: str, **attributes: str) -> dict:
        user = {"attributes": attributes, "status": "CONFIRMED", "groups": set(), "totp": False,
                "password": "Old-passw0rd", "signed_out": False}
        self.users[username] = user
        return user

    def sign_in_once(self, username: str) -> None:
        """The user chose a password and connected an authenticator app."""
        self.users[username].update(status="CONFIRMED", password="Chosen-by-user-1", totp=True, signed_out=False)

    def _answer(self, model, params, **_):
        body = json.loads(params["body"])
        self.calls.append((model.name, body))
        failure = next((f for f in self._failures if f[0] == model.name), None)
        if failure is None or failure[2]:
            code, answer = self._run(model.name, body)
        if failure is not None:
            self._failures.remove(failure)
            if failure[1] is None:
                raise EndpointConnectionError(endpoint_url="https://cognito.test")
            code, answer = failure[1], {}
        if code is None:
            return SimpleNamespace(status_code=200), answer
        error = {"Code": code, "Message": f"private Cognito text {body.get('Username')}"}
        return SimpleNamespace(status_code=400), {"Error": error, "ResponseMetadata": {}}

    def _run(self, operation: str, body: dict) -> tuple[str | None, dict]:
        name = body["Username"]
        user = self.users.get(name)
        if operation == "AdminCreateUser":
            if user is not None:
                return "UsernameExistsException", {}
            user = self.add(name, **{a["Name"]: a["Value"] for a in body["UserAttributes"]})
            user.update(status="FORCE_CHANGE_PASSWORD", password=body["TemporaryPassword"])
            return None, {}
        if user is None:
            return NOT_FOUND, {}
        if operation == "AdminGetUser":
            attributes = [{"Name": k, "Value": v} for k, v in user["attributes"].items()]
            return None, {"Username": name, "UserStatus": user["status"], "UserAttributes": attributes}
        if operation == "AdminAddUserToGroup":
            user["groups"].add(body["GroupName"])
        elif operation == "AdminSetUserPassword":
            user["password"] = body["Password"]
            user["status"] = "CONFIRMED" if body["Permanent"] else "FORCE_CHANGE_PASSWORD"
        elif operation == "AdminDeleteSoftwareToken":
            # AWS lists this error and does not say which states cause it: the strictest reading.
            if user["status"] != "CONFIRMED":
                return "UserNotConfirmedException", {}
            if not user["totp"]:
                return "ResourceNotFoundException", {}
            user["totp"] = False
        elif operation == "AdminUserGlobalSignOut":
            user["signed_out"] = True
        else:
            raise AssertionError(f"unexpected call {operation}")
        return None, {}
