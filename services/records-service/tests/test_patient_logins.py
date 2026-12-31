"""Patient logins in Cognito (docs/cognito-plan.md, PR 4). AUTH_MODE=cognito only."""

import logging
import re

import pytest
from conftest import PROFILE, bearer, cognito_token, therapist
from fake_cognito import FakeCognito

import patient_logins

THERAPIST_NAME = "Fake Dr. Ronit"
METHODS = (("GET", ""), ("POST", ""), ("POST", "/reset"))


@pytest.fixture
def pool(cognito_client) -> FakeCognito:
    return FakeCognito().attach(cognito_client.app.state.logins.client)


@pytest.fixture
def as_therapist(rsa_key):
    def headers(therapist_id: str = "dev-t1", **claims) -> dict[str, str]:
        base = {"sub": f"sub-{therapist_id}", "cognito:groups": ["therapist"], "custom:patient_id": None,
                "custom:therapist_id": therapist_id, "name": THERAPIST_NAME}
        return bearer(cognito_token(rsa_key, **{**base, **claims}))

    return headers


@pytest.fixture
def owner(as_therapist) -> dict[str, str]:
    return as_therapist()


@pytest.fixture
def patient_id(cognito_client, pool, owner) -> str:
    response = cognito_client.post("/patients", json=PROFILE, headers=owner)
    assert response.status_code == 201, response.text
    return response.json()["patient_id"]


@pytest.fixture
def api(cognito_client, patient_id, owner):
    """Calls of the patient's own therapist: api("GET"), api("POST"), api("POST", "/reset")."""

    def call(method: str, path: str = "", headers: dict | None = None, **options):
        url = f"/patients/{patient_id}/login{path}"
        return cognito_client.request(method, url, headers=headers or owner, **options)

    return call


@pytest.fixture
def during(cognito_client, pool, monkeypatch):
    """Runs a second request inside the first one, just before or just after one of its Cognito steps."""

    def run(step: str, before: bool, first, second) -> tuple:
        logins, answers = cognito_client.app.state.logins, []
        original = getattr(logins, step)

        def interrupted(*args, **options):
            monkeypatch.setattr(logins, step, original)
            if before:
                answers.append(second())
            result = original(*args, **options)
            if not before:
                answers.append(second())
            return result

        monkeypatch.setattr(logins, step, interrupted)
        return first(), answers[0]

    return run


def stored(aws, patient_id: str) -> dict:
    return aws.patients.get_item(Key={"therapist_id": "dev-t1", "patient_id": patient_id})["Item"]


def created(api) -> dict:
    response = api("POST")
    assert response.status_code == 201, response.text
    return response.json()


def follows_password_rules(password: str) -> bool:
    return len(password) >= 8 and all(re.search(rule, password) for rule in ("[A-Z]", "[a-z]", "[0-9]", "-"))


# --- create -----------------------------------------------------------------------------


def test_a_therapist_creates_a_login_with_ids_from_the_token_and_the_record(api, pool, patient_id):
    login = created(api)
    assert set(login) == {"username", "temporary_password"}
    assert re.fullmatch(r"p-[a-z2-9]{6}", login["username"])
    assert follows_password_rules(login["temporary_password"])
    user = pool.users[login["username"]]
    assert user["attributes"] == {
        "name": PROFILE["display_name"],
        "custom:patient_id": patient_id,
        "custom:therapist_id": "dev-t1",
        "custom:therapist_name": THERAPIST_NAME,
    }
    assert (user["groups"], user["status"]) == ({"patient"}, "FORCE_CHANGE_PASSWORD")
    assert user["password"] == login["temporary_password"]


def test_ids_in_the_request_body_or_query_change_nothing(api, pool, patient_id):
    evil = {"username": "admin", "patient_id": "P9", "therapist_id": "dev-t2", "group": "therapist"}
    response = api("POST", json=evil, params=evil)
    [(username, user)] = pool.users.items()
    assert response.json()["username"] == username != "admin"
    assert user["groups"] == {"patient"}
    assert user["attributes"]["custom:patient_id"] == patient_id
    assert user["attributes"]["custom:therapist_id"] == "dev-t1"


def test_cognito_is_told_to_send_no_message(api, pool):
    created(api)
    [body] = [body for operation, body in pool.calls if operation == "AdminCreateUser"]
    assert body["MessageAction"] == "SUPPRESS"
    assert "DesiredDeliveryMediums" not in body
    assert body["UserPoolId"] == "us-east-1_TEST"


def test_the_username_is_stored_on_the_record_and_the_password_is_not(api, aws, patient_id):
    login = created(api)
    item = stored(aws, patient_id)
    assert item["login_username"] == login["username"]
    assert login["temporary_password"] not in str(item)


def test_the_patient_answer_does_not_change_when_there_is_a_login(cognito_client, api, owner, patient_id):
    created(api)
    answer = cognito_client.get(f"/patients/{patient_id}", headers=owner).json()
    assert answer == {"patient_id": patient_id, **PROFILE}


def test_a_second_create_is_refused_and_leaves_the_login_as_it_was(api, pool):
    login = created(api)
    assert api("POST").status_code == 409
    assert pool.users[login["username"]]["password"] == login["temporary_password"]
    assert len(pool.users) == 1


@pytest.mark.parametrize("name", [None, "", "  "])
def test_a_therapist_token_without_a_name_creates_nothing(api, pool, aws, as_therapist, patient_id, name):
    assert api("POST", headers=as_therapist(name=name)).status_code == 403
    assert pool.calls == []
    assert "login_username" not in stored(aws, patient_id)


# --- who may call -----------------------------------------------------------------------


@pytest.mark.parametrize(("method", "path"), METHODS)
def test_another_therapists_patient_is_refused(api, pool, as_therapist, method, path):
    created(api)
    before = len(pool.calls)
    assert api(method, path, headers=as_therapist("dev-t2")).status_code == 403
    assert len(pool.calls) == before


@pytest.mark.parametrize(("method", "path"), METHODS)
def test_a_patient_cannot_call_the_login_routes_even_for_themselves(api, pool, rsa_key, patient_id, method, path):
    headers = bearer(cognito_token(rsa_key, **{"custom:patient_id": patient_id, "name": "Fake Dana"}))
    assert api(method, path, headers=headers).status_code == 403
    assert pool.calls == []


@pytest.mark.parametrize(("method", "path"), METHODS)
def test_no_token_is_401(cognito_client, pool, patient_id, method, path):
    assert cognito_client.request(method, f"/patients/{patient_id}/login{path}").status_code == 401
    assert pool.calls == []


@pytest.mark.parametrize(("method", "path"), METHODS)
def test_an_unknown_patient_is_refused(cognito_client, pool, owner, method, path):
    assert cognito_client.request(method, f"/patients/nobody/login{path}", headers=owner).status_code == 403


# --- half-finished creation and retry ---------------------------------------------------


@pytest.mark.parametrize(
    ("operation", "after"),
    [("AdminCreateUser", False), ("AdminCreateUser", True), ("AdminAddUserToGroup", False), ("AdminAddUserToGroup", True)],
)
def test_a_half_finished_login_shows_none_and_the_retry_makes_no_second_user(
    cognito_client, api, pool, owner, patient_id, operation, after
):
    pool.fail(operation, after=after)
    assert api("POST").status_code == 503
    assert cognito_client.get(f"/patients/{patient_id}", headers=owner).status_code == 200
    assert api("GET").json() == {"status": "none", "username": None}

    login = created(api)
    [(username, user)] = pool.users.items()
    assert (login["username"], login["temporary_password"]) == (username, user["password"])
    assert user["groups"] == {"patient"}
    assert api("GET").json() == {"status": "pending", "username": username}


def test_a_failure_to_save_the_finished_login_is_repaired_by_a_retry(api, pool, cognito_client, monkeypatch):
    db = cognito_client.app.state.db
    with monkeypatch.context() as broken:
        broken.setattr(db, "finish_login_change", lambda *_: False)
        assert api("POST").status_code == 409
    assert api("GET").json()["status"] == "none"
    login = created(api)
    assert {name: user["password"] for name, user in pool.users.items()} == {
        login["username"]: login["temporary_password"]
    }


@pytest.mark.parametrize("step", ["create", "add_to_patients"])
@pytest.mark.parametrize("before", [True, False])
def test_a_create_during_another_is_refused_and_the_returned_password_works(api, pool, during, step, before):
    first, second = during(step, before, lambda: api("POST"), lambda: api("POST"))
    assert (first.status_code, second.status_code) == (201, 409)
    [(username, user)] = pool.users.items()
    assert (first.json()["username"], first.json()["temporary_password"]) == (username, user["password"])


@pytest.mark.parametrize("step", ["set_password", "disconnect_authenticator", "sign_out"])
def test_a_reset_during_another_is_refused_and_the_returned_password_works(api, pool, during, step):
    username = created(api)["username"]
    first, second = during(step, True, lambda: api("POST", "/reset"), lambda: api("POST", "/reset"))
    assert (first.status_code, second.status_code) == (200, 409)
    assert first.json()["temporary_password"] == pool.users[username]["password"]


def test_a_request_that_read_the_record_before_another_finished_is_refused(api, pool, during):
    # The first status check answers "no user", then a whole create runs, then the first goes on.
    created(api)
    pool.users.clear()
    first, second = during("find", False, lambda: api("POST"), lambda: api("POST"))
    assert (first.status_code, second.status_code) == (409, 201)
    assert second.json()["temporary_password"] == next(iter(pool.users.values()))["password"]


def test_a_request_that_died_blocks_the_next_one_only_until_its_lease_ends(api, aws, patient_id):
    def busy_until(value: str) -> None:
        aws.patients.update_item(
            Key={"therapist_id": "dev-t1", "patient_id": patient_id},
            UpdateExpression="SET login_busy_until = :until",
            ExpressionAttributeValues={":until": value},
        )

    busy_until("2999-01-01T00:00:00.000000+00:00")
    assert api("POST").status_code == 409
    busy_until("2020-01-01T00:00:00.000000+00:00")
    created(api)
    assert "login_busy_until" not in stored(aws, patient_id)


# --- a username that is taken -----------------------------------------------------------


def test_a_username_of_someone_else_is_never_touched_and_another_is_picked(api, pool, aws, patient_id, monkeypatch):
    names = iter(["p-taken2", "p-free22"])
    monkeypatch.setattr(patient_logins, "new_username", lambda: next(names))
    other = pool.add("p-taken2", **{"custom:patient_id": "P9", "custom:therapist_id": "dev-t1"})
    before = {**other, "groups": set(other["groups"])}
    assert created(api)["username"] == "p-free22"
    assert pool.users["p-taken2"] == before
    assert stored(aws, patient_id)["login_username"] == "p-free22"


def test_a_user_with_the_same_patient_id_under_another_therapist_is_someone_else(api, pool, patient_id, monkeypatch):
    names = iter(["p-taken2", "p-free22"])
    monkeypatch.setattr(patient_logins, "new_username", lambda: next(names))
    pool.add("p-taken2", **{"custom:patient_id": patient_id, "custom:therapist_id": "dev-t2"})
    assert created(api)["username"] == "p-free22"
    assert pool.users["p-taken2"]["password"] == "Old-passw0rd"


def test_when_every_username_is_taken_nothing_is_created(api, pool, monkeypatch):
    monkeypatch.setattr(patient_logins, "new_username", lambda: "p-taken2")
    pool.add("p-taken2")
    assert api("POST").status_code == 503
    assert list(pool.users) == ["p-taken2"]
    assert api("GET").json()["status"] == "none"


# --- status -----------------------------------------------------------------------------


def test_status_without_a_login_is_none_and_asks_cognito_nothing(api, pool):
    assert api("GET").json() == {"status": "none", "username": None}
    assert pool.calls == []


def test_status_is_pending_until_the_patient_chose_a_password(api, pool):
    username = created(api)["username"]
    assert api("GET").json() == {"status": "pending", "username": username}
    pool.sign_in_once(username)
    assert api("GET").json() == {"status": "active", "username": username}


def test_a_login_deleted_in_cognito_shows_none_and_can_be_created_again(api, pool):
    created(api)
    pool.users.clear()
    assert api("GET").json() == {"status": "none", "username": None}
    assert api("POST", "/reset").status_code == 404
    login = created(api)
    assert pool.users[login["username"]]["password"] == login["temporary_password"]
    assert api("GET").json()["status"] == "pending"


# --- reset ------------------------------------------------------------------------------


def test_reset_replaces_the_password_disconnects_the_app_and_signs_out(api, pool):
    first = created(api)
    pool.sign_in_once(first["username"])
    response = api("POST", "/reset")
    assert response.status_code == 200
    again = response.json()
    user = pool.users[first["username"]]
    assert again["username"] == first["username"]
    assert again["temporary_password"] == user["password"] != first["temporary_password"]
    assert follows_password_rules(again["temporary_password"])
    assert (user["status"], user["totp"], user["signed_out"]) == ("FORCE_CHANGE_PASSWORD", False, True)
    assert api("GET").json()["status"] == "pending"


def test_reset_changes_the_password_before_it_disconnects_the_app(api, pool):
    # The other way round, a failure in between would leave the old password as the only protection.
    pool.sign_in_once(created(api)["username"])
    pool.calls.clear()
    pool.fail("AdminDeleteSoftwareToken")
    assert api("POST", "/reset").status_code == 503
    assert pool.operations() == ["AdminGetUser", "AdminSetUserPassword", "AdminDeleteSoftwareToken"]
    [user] = pool.users.values()
    assert user["password"] != "Chosen-by-user-1"
    assert api("POST", "/reset").status_code == 200


def test_the_password_between_the_steps_of_a_reset_is_never_the_returned_one(api, pool):
    pool.sign_in_once(created(api)["username"])
    returned = api("POST", "/reset").json()["temporary_password"]
    passwords = [(body["Password"], body["Permanent"]) for op, body in pool.calls if op == "AdminSetUserPassword"]
    assert [permanent for _, permanent in passwords] == [True, False]
    assert passwords[0][0] != passwords[1][0] == returned


def test_reset_of_a_patient_who_never_connected_an_app_works(api):
    created(api)
    assert api("POST", "/reset").status_code == 200


def test_reset_without_a_login_is_404(api, pool):
    assert api("POST", "/reset").status_code == 404
    assert pool.users == {}


def test_reset_never_touches_a_user_that_is_not_this_patients(api, pool, aws, patient_id):
    created(api)
    pool.add("therapist-b", **{"custom:therapist_id": "dev-t2"})
    aws.patients.update_item(
        Key={"therapist_id": "dev-t1", "patient_id": patient_id},
        UpdateExpression="SET login_username = :u",
        ExpressionAttributeValues={":u": "therapist-b"},
    )
    assert api("POST", "/reset").status_code == 404
    assert api("GET").json()["status"] == "none"
    assert pool.users["therapist-b"]["password"] == "Old-passw0rd"


# --- Cognito unavailable, and what is logged ---------------------------------------------

ERRORS = [None, "InternalErrorException", "TooManyRequestsException", "AccessDeniedException", "ResourceNotFoundException"]


@pytest.mark.parametrize("code", ERRORS)
def test_cognito_unavailable_is_503_with_a_fixed_text(api, pool, caplog, code):
    pool.fail("AdminCreateUser", code)
    response = api("POST")
    assert (response.status_code, response.json()) == (503, {"detail": "Service Unavailable"})
    username = created(api)["username"]
    for method, path in (("GET", ""), ("POST", "/reset")):
        pool.fail("AdminGetUser", code)
        response = api(method, path)
        assert (response.status_code, response.json()) == (503, {"detail": "Service Unavailable"})
    assert "private Cognito text" not in caplog.text
    assert username not in caplog.text


def test_a_temporary_password_is_never_logged_not_even_at_debug_level(api, pool, caplog, capfd):
    caplog.set_level(logging.DEBUG)
    passwords = []
    pool.fail("AdminAddUserToGroup", "InternalErrorException")
    api("POST")
    passwords.append(next(iter(pool.users.values()))["password"])
    passwords.append(created(api)["temporary_password"])
    pool.fail("AdminSetUserPassword", "InvalidPasswordException")
    api("POST", "/reset")
    passwords += [body["Password"] for operation, body in pool.calls if operation == "AdminSetUserPassword"]
    passwords.append(api("POST", "/reset").json()["temporary_password"])
    output = caplog.text + "".join(capfd.readouterr())
    assert "admin_add_user_to_group" in output  # the failure itself is logged
    assert not [password for password in passwords if password in output]
    # botocore's own debug lines hold whole request bodies.
    assert not logging.getLogger("botocore.endpoint").isEnabledFor(logging.DEBUG)


# --- dev mode ---------------------------------------------------------------------------


@pytest.mark.parametrize(("method", "path"), METHODS)
def test_dev_mode_has_no_login_routes(client, method, path):
    created = client.post("/patients", json=PROFILE, headers=therapist()).json()
    response = client.request(method, f"/patients/{created['patient_id']}/login{path}", headers=therapist())
    assert response.status_code == 404
    assert not hasattr(client.app.state, "logins")


def test_generated_passwords_always_follow_the_pools_rules():
    passwords = {patient_logins.new_password() for _ in range(500)}
    assert len(passwords) == 500
    assert all(follows_password_rules(password) for password in passwords)
