"""The saved pre-session brief: owner-only access and the limits of the Brief contract."""

import copy

import pytest
from conftest import NOTE_APPOINTMENT, bearer, cognito_token, create_patient, patient, publish, therapist

NOTE_ID = "20261201T070000000000Z-0123456789abcdef"
RECORD_SOURCE = {"note_id": NOTE_ID, "note_date": "2026-12-01"}
HANDBOOK_SOURCE = {"doc_id": "prep", "title": "synthetic title", "section": "start", "version": "1"}
BRIEF = {
    "status": "ok",
    "generated_at": "2026-12-08T07:00:00Z",
    "prompt_version": "brief-v1",
    "record_sentences": [{"text": "synthetic sentence", "sources": [RECORD_SOURCE]}],
    "suggestions": [{"text": "synthetic suggestion", "sources": [HANDBOOK_SOURCE]}],
}
EMPTY = {**BRIEF, "status": "not_enough_information", "record_sentences": [], "suggestions": []}
LISTS = ("record_sentences", "suggestions")


def read(client, patient_id: str, headers: dict | None = None):
    return client.get(f"/patients/{patient_id}/brief", headers=headers or therapist())


def save(client, patient_id: str, body: dict = BRIEF, headers: dict | None = None):
    return client.put(f"/patients/{patient_id}/brief", json=body, headers=headers or therapist())


def stored(aws, patient_id: str) -> dict:
    return aws.patients.get_item(Key={"therapist_id": "dev-t1", "patient_id": patient_id})["Item"]


def changed(path: tuple, value) -> dict:
    """BRIEF with one value replaced (or added) at `path`."""
    body = copy.deepcopy(BRIEF)
    target = body
    for step in path[:-1]:
        target = target[step]
    target[path[-1]] = value
    return body


# --- saving and reading -----------------------------------------------------------------


def test_owner_saves_and_reads_the_brief(client, aws):
    patient_id = create_patient(client)
    response = save(client, patient_id)
    assert (response.status_code, response.json()) == (200, BRIEF)
    response = read(client, patient_id)
    assert (response.status_code, response.json()) == (200, BRIEF)
    assert stored(aws, patient_id)["brief"] == BRIEF


def test_a_new_brief_replaces_the_saved_one(client):
    patient_id = create_patient(client)
    save(client, patient_id)
    assert save(client, patient_id, EMPTY).status_code == 200
    assert read(client, patient_id).json() == EMPTY


def test_no_brief_saved_is_404(client):
    assert read(client, create_patient(client)).status_code == 404


def test_saving_a_brief_keeps_the_rest_of_the_patient(client, aws):
    patient_id = create_patient(client)
    before = stored(aws, patient_id)
    save(client, patient_id)
    assert stored(aws, patient_id) == {**before, "brief": BRIEF}


def test_patient_profile_and_list_do_not_return_the_brief(client):
    patient_id = create_patient(client)
    save(client, patient_id)
    assert "brief" not in client.get(f"/patients/{patient_id}", headers=therapist()).json()
    assert "brief" not in client.get("/patients", headers=therapist()).json()[0]


# --- access -----------------------------------------------------------------------------


def assert_forbidden(client, aws, patient_id: str, headers: dict) -> None:
    save(client, patient_id)
    before = stored(aws, patient_id)
    for response in (read(client, patient_id, headers), save(client, patient_id, EMPTY, headers)):
        assert (response.status_code, response.json()) == (403, {"detail": "Forbidden"})
    assert stored(aws, patient_id) == before


def test_patient_cannot_read_or_write_brief(client, aws):
    patient_id = create_patient(client)
    assert_forbidden(client, aws, patient_id, patient(patient_id))


def test_other_therapist_cannot_read_or_write_brief(client, aws):
    assert_forbidden(client, aws, create_patient(client), therapist("dev-t2"))


@pytest.mark.parametrize("method", ["GET", "PUT"])
def test_brief_without_a_token_is_401(client, method):
    assert client.request(method, "/patients/p/brief", json=BRIEF).status_code == 401


@pytest.mark.parametrize("method", ["GET", "PUT"])
def test_brief_with_unreachable_jwks_is_503(cognito_client, rsa_key, fake_jwks, method):
    fake_jwks.jwks = None
    headers = bearer(cognito_token(rsa_key))
    response = cognito_client.request(method, "/patients/p/brief", json=BRIEF, headers=headers)
    assert response.status_code == 503


# --- limits -----------------------------------------------------------------------------

RECORD = ("record_sentences", 0)
SUGGESTION = ("suggestions", 0)

INVALID = {
    "unknown field": changed(("note",), "x"),
    "unknown sentence field": changed((*RECORD, "note"), "x"),
    "unknown record source field": changed((*RECORD, "sources", 0, "title"), "x"),
    "unknown handbook source field": changed((*SUGGESTION, "sources", 0, "note_id"), NOTE_ID),
    "unknown status": changed(("status",), "draft"),
    "not enough information with record sentences": {**BRIEF, "status": "not_enough_information", "suggestions": []},
    "not enough information with suggestions": {**BRIEF, "status": "not_enough_information", "record_sentences": []},
    "other prompt version": changed(("prompt_version",), "brief-v2"),
    "generated_at with an offset": changed(("generated_at",), "2026-12-08T07:00:00+00:00"),
    "generated_at with fractions": changed(("generated_at",), "2026-12-08T07:00:00.5Z"),
    "generated_at not a real time": changed(("generated_at",), "2026-13-08T07:00:00Z"),
    "13 record sentences": changed(("record_sentences",), BRIEF["record_sentences"] * 13),
    "4 suggestions": changed(("suggestions",), BRIEF["suggestions"] * 4),
    "empty text": changed((*RECORD, "text"), ""),
    "501 character text": changed((*SUGGESTION, "text"), "x" * 501),
    "no record source": changed((*RECORD, "sources"), []),
    "no handbook source": changed((*SUGGESTION, "sources"), []),
    "11 record sources": changed((*RECORD, "sources"), [RECORD_SOURCE] * 11),
    "11 handbook sources": changed((*SUGGESTION, "sources"), [HANDBOOK_SOURCE] * 11),
    "handbook source on a record sentence": changed((*RECORD, "sources"), [HANDBOOK_SOURCE]),
    "record source on a suggestion": changed((*SUGGESTION, "sources"), [RECORD_SOURCE]),
    "bad note_id": changed((*RECORD, "sources", 0, "note_id"), "n1"),
    "note_date with a time": changed((*RECORD, "sources", 0, "note_date"), "2026-12-01T07:00:00Z"),
    "note_date without dashes": changed((*RECORD, "sources", 0, "note_date"), "20261201"),
    "note_date not a real day": changed((*RECORD, "sources", 0, "note_date"), "2026-02-30"),
    **{
        f"empty {field}": changed((*SUGGESTION, "sources", 0, field), "")
        for field in HANDBOOK_SOURCE
    },
    **{
        f"too long {field}": changed((*SUGGESTION, "sources", 0, field), "x" * (limit + 1))
        for field, limit in (("doc_id", 200), ("title", 200), ("section", 200), ("version", 20))
    },
    "version as a number": changed((*SUGGESTION, "sources", 0, "version"), 1),
    **{f"missing {field}": {k: v for k, v in BRIEF.items() if k != field} for field in BRIEF},
}


@pytest.mark.parametrize("body", INVALID.values(), ids=INVALID.keys())
def test_invalid_brief_is_422_and_keeps_the_saved_one(client, aws, body):
    patient_id = create_patient(client)
    save(client, patient_id, EMPTY)
    assert save(client, patient_id, body).status_code == 422
    assert stored(aws, patient_id)["brief"] == EMPTY


def test_brief_at_every_limit_is_accepted(client):
    # Hebrew is two bytes a character: the largest brief still fits in the DynamoDB item.
    record = {"text": "א" * 500, "sources": [RECORD_SOURCE] * 10}
    source = {"doc_id": "א" * 200, "title": "א" * 200, "section": "א" * 200, "version": "א" * 20}
    suggestion = {"text": "א" * 500, "sources": [source] * 10}
    body = {**BRIEF, "record_sentences": [record] * 12, "suggestions": [suggestion] * 3}
    patient_id = create_patient(client)
    assert save(client, patient_id, body).status_code == 200
    assert read(client, patient_id).json() == body


@pytest.mark.parametrize("field", LISTS)
def test_ok_brief_may_have_an_empty_list(client, field):
    assert save(client, create_patient(client), {**BRIEF, field: []}).status_code == 200


def test_ok_brief_may_have_both_lists_empty(client):
    body = {**BRIEF, "record_sentences": [], "suggestions": []}
    assert save(client, create_patient(client), body).status_code == 200


# --- deleting ---------------------------------------------------------------------------


def delete_brief(client, patient_id: str, headers: dict | None = None):
    return client.delete(f"/patients/{patient_id}/brief", headers=headers or therapist())


def test_owner_deletes_the_brief_and_keeps_the_rest_of_the_patient(client, aws):
    patient_id = create_patient(client)
    before = stored(aws, patient_id)
    save(client, patient_id)

    response = delete_brief(client, patient_id)

    assert (response.status_code, response.json()) == (200, {"patient_id": patient_id, "deleted": True})
    assert stored(aws, patient_id) == before
    assert read(client, patient_id).status_code == 404


def test_deleting_when_no_brief_is_saved_is_404(client):
    assert delete_brief(client, create_patient(client)).status_code == 404


def test_delete_brief_without_a_token_is_401(client):
    assert client.delete("/patients/p/brief").status_code == 401


@pytest.mark.parametrize("who", ["patient", "other therapist"])
def test_only_the_owning_therapist_deletes_the_brief(client, aws, who):
    patient_id = create_patient(client)
    save(client, patient_id)
    before = stored(aws, patient_id)
    headers = patient(patient_id) if who == "patient" else therapist("dev-t2")

    response = delete_brief(client, patient_id, headers)

    assert (response.status_code, response.json()) == (403, {"detail": "Forbidden"})
    assert stored(aws, patient_id) == before


def test_delete_brief_with_unreachable_jwks_is_503(cognito_client, rsa_key, fake_jwks):
    fake_jwks.jwks = None
    headers = bearer(cognito_token(rsa_key))
    assert cognito_client.delete("/patients/p/brief", headers=headers).status_code == 503


# --- notes saved from a brief ------------------------------------------------------------


def create_note(client, patient_id: str, **fields):
    body = {"text": "synthetic summary", "appointment_id": NOTE_APPOINTMENT, **fields}
    return client.post(f"/patients/{patient_id}/notes", json=body, headers=therapist())


def notes_of(client, patient_id: str, headers: dict | None = None) -> list[dict]:
    return client.get(f"/patients/{patient_id}/notes", headers=headers or therapist()).json()


def legacy_brief_note(client, aws, patient_id: str) -> str:
    """A note saved from a brief before decision 49: the mark can no longer be sent, so it is set in the table."""
    note_id = create_note(client, patient_id).json()["note_id"]
    aws.notes.update_item(
        Key={"patient_id": patient_id, "sk": note_id.replace("-", "#")},
        UpdateExpression="SET from_brief = :marked",
        ExpressionAttributeValues={":marked": True},
    )
    return note_id


@pytest.mark.parametrize("mark", [True, False, "yes"])
def test_post_note_with_from_brief_is_422(client, aws, mark):
    patient_id = create_patient(client)

    assert create_note(client, patient_id, from_brief=mark).status_code == 422
    assert aws.notes.scan()["Items"] == []


def test_a_legacy_note_saved_from_a_brief_is_still_read_as_marked(client, aws):
    patient_id = create_patient(client)
    legacy_brief_note(client, aws, patient_id)

    assert (notes_of(client, patient_id)[0]["from_brief"], notes_of(client, patient_id)[0]["published"]) == (True, False)


def test_a_typed_note_is_not_marked(client):
    patient_id = create_patient(client)
    assert create_note(client, patient_id).json()["from_brief"] is False


def test_the_mark_stays_after_an_edit_and_an_edit_cannot_change_it(client, aws):
    patient_id = create_patient(client)
    note_id = legacy_brief_note(client, aws, patient_id)
    url = f"/patients/{patient_id}/notes/{note_id}"

    edited = client.patch(url, json={"text": "synthetic new text"}, headers=therapist())
    refused = client.patch(url, json={"text": "x", "from_brief": False}, headers=therapist())

    assert (edited.status_code, edited.json()["from_brief"]) == (200, True)
    assert refused.status_code == 422
    assert notes_of(client, patient_id)[0]["from_brief"] is True


def test_the_patient_view_does_not_carry_the_mark(client, aws):
    patient_id = create_patient(client)
    note_id = legacy_brief_note(client, aws, patient_id)
    publish(client, patient_id, note_id)

    assert "from_brief" not in notes_of(client, patient_id, patient(patient_id))[0]
