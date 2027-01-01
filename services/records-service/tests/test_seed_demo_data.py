"""The demo-data script, against moto and a stand-in for appointments-service (its contract, not its code)."""

import json
import re
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import boto3
import botocore.client
import botocore.exceptions
import httpx
import jwt
import pytest
from conftest import AWS_ENV, DEV_ENV, stored_notes, therapist

import seed_demo_data
from demo_summaries import SUMMARIES
from notes import NOTE_ID
from seed_demo_data import SeedError, run

THERAPIST = "therapist-demo"
ISRAEL = ZoneInfo("Asia/Jerusalem")
NOW = datetime(2026, 12, 28, 10, 30, tzinfo=ISRAEL)  # a Monday
TODAY = NOW.date()
NAMES = list(SUMMARIES)
PATIENT_IDS = {name: f"patient-{number}" for number, name in enumerate(NAMES, 1)}
READS = {"GetItem", "Query"}


def utc(day: date, hour: int, minute: int = 0) -> str:
    moment = datetime(day.year, day.month, day.day, hour, minute, tzinfo=ISRAEL)
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def local(slot_id: str) -> datetime:
    return datetime.fromisoformat(slot_id).astimezone(ISRAEL)


class FakeAppointments(httpx.BaseTransport):
    """appointments-service over the same table: GET and POST /slots, POST /slots/{id}/booking."""

    def __init__(self, table):
        self.table = table
        self.now = NOW
        self.calls: list[tuple[str, str]] = []
        self.fail_after: int | None = None  # writes that still succeed before a 500
        self.answer_409: set[str] = set()  # slots taken by someone else after the script's read
        self.publish_409: set[str] = set()  # times where someone else published a slot after it

    def slots(self) -> dict[str, dict]:
        return {item["start_time"]: item for item in self.table.scan()["Items"]}

    def slot(self, start: str) -> dict | None:
        return self.table.get_item(Key={"therapist_id": THERAPIST, "start_time": start}).get("Item")

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        self.calls.append((request.method, request.url.path))
        claims = jwt.decode(
            request.headers["Authorization"].removeprefix("Bearer "),
            DEV_ENV["DEV_JWT_SECRET"],
            algorithms=["HS256"],
            audience=DEV_ENV["AUTH_AUDIENCE"],
        )
        role = claims["cognito:groups"][0]
        if request.method == "GET":
            assert (role, claims["sub"], request.url.path) == ("therapist", THERAPIST, "/slots")
            first, last = request.url.params["from"], request.url.params["to"]
            found = [
                {"slot_id": start, "patient_id": None, **item}
                for start, item in sorted(self.slots().items())
                if first <= start <= last
            ]
            return httpx.Response(200, json=found)
        if self.fail_after is not None:
            if self.fail_after == 0:
                return httpx.Response(500, json={"detail": "synthetic-body-never-shown"})
            self.fail_after -= 1
        now = self.now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        if request.url.path == "/slots":
            assert (role, claims["sub"]) == ("therapist", THERAPIST)
            body = json.loads(request.content)
            assert body["published"] is True
            start = body["start_time"]
            assert start > now
            if start in self.publish_409:
                return httpx.Response(409, json={"detail": "The slot overlaps another slot"})
            # The real service would overwrite a cancelled slot here: the script must never ask it to.
            assert self.slot(start) is None
            self.add(start, "free")
            return httpx.Response(201, json={"slot_id": start})
        start = re.fullmatch(r"/slots/(.+)/booking", request.url.path)[1]
        assert (role, claims["custom:therapist_id"]) == ("patient", THERAPIST)
        slot = self.slot(start)
        if not slot["published"]:
            return httpx.Response(404, json={"detail": "Slot not found"})
        if start in self.answer_409 or slot["status"] != "free" or start <= now:
            return httpx.Response(409, json={"detail": "The slot is not available"})
        self.table.put_item(Item={**slot, "status": "booked", "patient_id": claims["custom:patient_id"]})
        return httpx.Response(201, json={"slot_id": start})

    def add(self, start: str, status: str, patient_id: str | None = None, published: bool = True) -> dict:
        end = datetime.fromisoformat(start) + timedelta(minutes=50)
        item = {
            "therapist_id": THERAPIST,
            "start_time": start,
            "end_time": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "status": status,
            "published": published,
            "created_at": "2026-12-01T00:00:00Z",
            "updated_at": "2026-12-01T00:00:00Z",
        }
        if patient_id:
            item["patient_id"] = patient_id
        self.table.put_item(Item=item)
        return item


@pytest.fixture
def appointments(aws, monkeypatch) -> FakeAppointments:
    monkeypatch.setenv("APPOINTMENTS_URL", "http://appointments:8001")
    monkeypatch.setenv("APPOINTMENTS_TABLE", "test-appointments")
    table = boto3.resource("dynamodb", region_name=AWS_ENV["AWS_REGION"]).create_table(
        TableName="test-appointments",
        KeySchema=[
            {"AttributeName": "therapist_id", "KeyType": "HASH"},
            {"AttributeName": "start_time", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "therapist_id", "AttributeType": "S"},
            {"AttributeName": "start_time", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    for name in NAMES:
        add_patient(aws, name, PATIENT_IDS[name])
    return FakeAppointments(table)


def add_patient(aws, name: str, patient_id: str) -> None:
    aws.patients.put_item(
        Item={
            "therapist_id": THERAPIST,
            "patient_id": patient_id,
            "display_name": name,
            "gender": "female",
            "treatment_approaches": [],
            "focus_topics": [],
            "index_event": None,
        }
    )


def seed(appointments: FakeAppointments, *args: str, now: datetime = NOW) -> str:
    appointments.now = now
    lines: list[str] = []
    run(list(args), now=now, transport=appointments, write=lines.append)
    return "\n".join(lines)


def summary_line(output: str) -> str:
    """The counts, without the dry-run or done word before them."""
    return next(line for line in output.splitlines() if "counts:" in line).split("counts:")[1]


def past(slots: dict) -> dict:
    return {start: item for start, item in slots.items() if local(start).date() < TODAY}


def future(slots: dict) -> dict:
    return {start: item for start, item in slots.items() if local(start).date() >= TODAY}


# --- dry run ----------------------------------------------------------------------------


def test_dry_run_is_the_default_and_no_write_call_is_reachable(appointments, aws, monkeypatch):
    real = botocore.client.BaseClient._make_api_call

    def reads_only(self, operation, kwargs):
        assert operation in READS | {"Scan"}, operation
        return real(self, operation, kwargs)

    monkeypatch.setattr(botocore.client.BaseClient, "_make_api_call", reads_only)

    output = seed(appointments)

    assert "DRY RUN" in output
    assert {method for method, _ in appointments.calls} == {"GET"}
    assert appointments.slots() == {}
    assert stored_notes(aws) == []


def test_dry_run_and_apply_report_the_same_counts_and_ids(appointments, aws):
    planned = seed(appointments)
    done = seed(appointments, "--apply")

    assert summary_line(planned) == summary_line(done)
    ids = re.compile(r"\d{4}-\d\d-\d\dT[\d:]+Z|" + NOTE_ID.pattern)
    assert Counter(ids.findall(planned)) == Counter(ids.findall(done))
    for note in stored_notes(aws):
        assert note["note_id"] in done


# --- what it adds -----------------------------------------------------------------------


def test_future_hours_are_booked_except_one_free_slot_a_day(appointments):
    seed(appointments, "--apply")

    by_day: dict[date, Counter] = {}
    for start, item in future(appointments.slots()).items():
        assert item["published"] is True
        by_day.setdefault(local(start).date(), Counter())[item["status"]] += 1
    assert len(by_day) == 10
    assert by_day.pop(TODAY) == {"booked": 5, "free": 1}  # 11:00 to 16:00
    assert all(counts == {"booked": 8, "free": 1} for counts in by_day.values())
    free = [local(s).hour for s, i in future(appointments.slots()).items() if i["status"] == "free"]
    assert len(set(free)) > 2  # not the same hour every day


def test_every_demo_patient_gets_future_and_past_meetings(appointments):
    seed(appointments, "--apply")
    slots = appointments.slots()

    for part in (past(slots), future(slots)):
        counts = Counter(item["patient_id"] for item in part.values() if item["status"] == "booked")
        assert set(counts) == set(PATIENT_IDS.values())
        assert max(counts.values()) - min(counts.values()) <= 3


def test_past_days_get_four_meetings_with_a_patient_at_most_once_a_day(appointments):
    seed(appointments, "--apply")

    days: dict[date, list[str]] = {}
    for start, item in past(appointments.slots()).items():
        assert item["status"] == "booked"
        days.setdefault(local(start).date(), []).append(item["patient_id"])
    assert len(days) == 10
    assert min(days) == TODAY - timedelta(days=14)
    assert max(days) == TODAY - timedelta(days=1)
    assert all(len(ids) == len(set(ids)) == 4 for ids in days.values())


def test_a_past_meeting_has_the_shape_that_publishing_and_booking_leave(appointments):
    seed(appointments, "--apply")

    stamp = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")
    for start, item in past(appointments.slots()).items():
        assert set(item) == {
            "therapist_id", "start_time", "end_time", "status", "published",
            "created_at", "updated_at", "patient_id",
        }  # fmt: skip
        assert item["therapist_id"] == THERAPIST and item["published"] is True
        assert datetime.fromisoformat(item["end_time"]) - datetime.fromisoformat(start) == timedelta(minutes=50)
        assert stamp.fullmatch(item["created_at"]) and stamp.fullmatch(item["updated_at"])
        assert item["created_at"] <= item["updated_at"] < start


def test_most_past_meetings_have_a_summary_and_a_few_have_none(appointments, aws):
    seed(appointments, "--apply")

    meetings = past(appointments.slots())
    noted = {note["appointment_id"]: note for note in stored_notes(aws)}
    assert set(noted) < set(meetings)
    assert 0.65 <= len(noted) / len(meetings) <= 0.95
    for start, note in noted.items():
        assert note["patient_id"] == meetings[start]["patient_id"]
        end = datetime.fromisoformat(meetings[start]["end_time"])
        assert end < datetime.fromisoformat(note["created_at"]) <= end + timedelta(hours=1)
        assert note["updated_at"] == note["created_at"]
        assert len(note["homework"].splitlines()) in (2, 3)


def test_no_text_repeats_within_a_patient(appointments, aws):
    seed(appointments, "--apply")

    texts = Counter((note["patient_id"], note["text"]) for note in stored_notes(aws))
    assert set(texts.values()) == {1}


def test_only_sunday_to_thursday(appointments):
    for days in range(7):  # whatever weekday it runs on
        seed(appointments, "--apply", now=NOW + timedelta(days=days))

    assert {local(start).weekday() for start in appointments.slots()} == {6, 0, 1, 2, 3}


@pytest.mark.parametrize("now", [datetime(2026, 3, 22, 7, tzinfo=ISRAEL), datetime(2026, 10, 25, 7, tzinfo=ISRAEL)])
def test_local_hours_stay_on_the_grid_across_a_clock_change(appointments, now):
    seed(appointments, "--apply", now=now)

    moments = [local(start) for start in appointments.slots()]
    assert len({moment.utcoffset() for moment in moments}) == 2  # the window does cross the change
    assert {moment.hour for moment in moments} == set(range(8, 17))
    assert {moment.minute for moment in moments} == {0}


def test_no_audio_consent_draft_or_published_note_is_ever_made(appointments, aws):
    before = aws.patients.scan()["Items"]

    seed(appointments, "--apply")

    notes = stored_notes(aws)
    assert {(n["type"], n["status"], n["published"], n["from_brief"]) for n in notes} == {
        ("written", "approved", False, False)
    }
    assert all(note["s3_key"] is None and note["attempt"] is None for note in notes)
    assert aws.patients.scan()["Items"] == before  # no consents, no patient changed or added
    assert "Contents" not in aws.s3.list_objects_v2(Bucket=aws.bucket)


# --- running again ----------------------------------------------------------------------


def test_running_twice_adds_nothing(appointments, aws):
    seed(appointments, "--apply")
    slots, notes = appointments.slots(), stored_notes(aws)
    appointments.calls.clear()

    seed(appointments, "--apply")

    assert (appointments.slots(), stored_notes(aws)) == (slots, notes)
    assert {method for method, _ in appointments.calls} == {"GET"}


def test_running_later_the_same_day_adds_nothing(appointments):
    seed(appointments, "--apply")
    slots = appointments.slots()

    for hours in range(1, 8):
        seed(appointments, "--apply", now=NOW + timedelta(hours=hours))

    assert appointments.slots() == slots


def test_running_the_next_day_adds_only_the_new_day(appointments, aws):
    seed(appointments, "--apply")
    slots, notes = appointments.slots(), {n["note_id"]: n for n in stored_notes(aws)}

    seed(appointments, "--apply", now=NOW + timedelta(days=1))

    after = appointments.slots()
    assert {start: after[start] for start in slots} == slots
    assert {local(start).date() for start in set(after) - set(slots)} == {TODAY + timedelta(days=14)}
    later = {n["note_id"]: n for n in stored_notes(aws)}
    assert {note_id: later[note_id] for note_id in notes} == notes
    new = [note for note_id, note in later.items() if note_id not in notes]
    assert new and {local(note["appointment_id"]).date() for note in new} == {TODAY}


@pytest.mark.parametrize("writes", [0, 1, 40, 158])
def test_a_failure_in_the_middle_is_finished_by_a_second_run(appointments, aws, writes):
    appointments.fail_after = writes
    with pytest.raises(SeedError, match="HTTP 500"):
        seed(appointments, "--apply")
    appointments.fail_after = None

    seed(appointments, "--apply")

    statuses = Counter(item["status"] for item in future(appointments.slots()).values())
    assert statuses == {"booked": 77, "free": 10}
    assert len(past(appointments.slots())) == 40
    assert len({n["appointment_id"] for n in stored_notes(aws)}) == len(stored_notes(aws)) > 0


@pytest.mark.parametrize("table, writes", [("test-appointments", 7), ("test-notes", 5)])
def test_a_table_failure_in_the_past_part_is_finished_by_a_second_run(
    appointments, aws, monkeypatch, table, writes
):
    real = botocore.client.BaseClient._make_api_call
    left = {"writes": writes}

    def flaky(self, operation, kwargs):
        # The stand-in service writes with a resource and no condition: only the script's own puts count.
        if operation == "PutItem" and kwargs["TableName"] == table and "ConditionExpression" in kwargs:
            if left["writes"] == 0:
                raise botocore.exceptions.ClientError({"Error": {"Code": "Throttled"}}, operation)
            left["writes"] -= 1
        return real(self, operation, kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(botocore.client.BaseClient, "_make_api_call", flaky)
        with pytest.raises(botocore.exceptions.ClientError):
            seed(appointments, "--apply")

    seed(appointments, "--apply")

    assert len(past(appointments.slots())) == 40
    slots, notes = appointments.slots(), stored_notes(aws)
    assert len({note["appointment_id"] for note in notes}) == len(notes) > 20
    seed(appointments, "--apply")
    assert (appointments.slots(), stored_notes(aws)) == (slots, notes)


# --- existing records -------------------------------------------------------------------


def test_no_existing_slot_is_overwritten_or_reused(appointments):
    tomorrow, last_week = TODAY + timedelta(days=1), TODAY - timedelta(days=7)
    kept = [
        appointments.add(utc(tomorrow, 8), "booked", "someone-else"),
        appointments.add(utc(tomorrow, 9), "cancelled"),
        appointments.add(utc(tomorrow, 10), "cancelled", PATIENT_IDS[NAMES[0]]),
        appointments.add(utc(tomorrow, 11), "free", published=False),
        appointments.add(utc(last_week, 8), "booked", "someone-else"),
        appointments.add(utc(last_week, 9), "cancelled"),
        appointments.add(utc(last_week, 10), "free"),
        appointments.add(utc(last_week, 11), "free", published=False),
    ]

    output = seed(appointments, "--apply")

    assert output.endswith("left alone: 0")  # none of them was even tried
    slots = appointments.slots()
    assert [slots[item["start_time"]] for item in kept] == kept
    day = [item for start, item in slots.items() if local(start).date() == tomorrow and item not in kept]
    assert Counter(item["status"] for item in day) == {"booked": 4, "free": 1}  # 12:00 to 16:00


def test_an_existing_free_slot_is_booked_or_is_the_one_left_free(appointments):
    tomorrow = TODAY + timedelta(days=1)
    for hour in range(8, 17):
        appointments.add(utc(tomorrow, hour), "free")

    seed(appointments, "--apply")

    day = [item for start, item in appointments.slots().items() if local(start).date() == tomorrow]
    assert Counter(item["status"] for item in day) == {"booked": 8, "free": 1}


def test_a_grid_hour_that_overlaps_another_slot_is_left_alone(appointments):
    tomorrow, last_week = TODAY + timedelta(days=1), TODAY - timedelta(days=7)
    for day in (tomorrow, last_week):
        for hour in range(8, 17):
            appointments.add(utc(day, hour, 30), "booked", "someone-else")
    before = appointments.slots()

    seed(appointments, "--apply")

    new = set(appointments.slots()) - set(before)
    assert not {start for start in new if local(start).date() in (tomorrow, last_week)}


def test_an_existing_booked_past_slot_of_a_demo_patient_is_used_as_the_meeting(appointments, aws):
    days = [TODAY - timedelta(days=back) for back in (14, 13, 12, 11, 8, 7, 6, 5, 4)]
    kept = [
        appointments.add(utc(day, hour), "booked", PATIENT_IDS[NAMES[number]])
        for day in days
        for number, hour in enumerate((9, 13))
    ]

    seed(appointments, "--apply")

    slots = appointments.slots()
    assert [slots[item["start_time"]] for item in kept] == kept
    assert len(past(slots)) == 40  # they count among the day's four
    noted = {note["appointment_id"] for note in stored_notes(aws)}
    assert len(noted & {item["start_time"] for item in kept}) >= len(kept) / 2


@pytest.mark.parametrize("fields", [{"type": "written", "status": "approved"}, {"type": "audio", "status": "draft"}])
def test_a_meeting_that_already_has_a_note_gets_no_other(appointments, aws, fields):
    seed(appointments, "--apply")
    generated = stored_notes(aws)[0]
    aws.notes.delete_item(Key={"patient_id": generated["patient_id"], "sk": generated["sk"]})
    own = {**generated, "sk": "20261201T000000000000Z#aaaaaaaaaaaaaaaa", "text": "own text", **fields}
    aws.notes.put_item(Item=own)

    seed(appointments, "--apply")

    linked = [n for n in stored_notes(aws) if n["appointment_id"] == generated["appointment_id"]]
    assert linked == [own]


def test_a_note_written_between_the_read_and_the_write_is_kept(appointments, aws, monkeypatch):
    seed(appointments, "--apply")
    mine = {**stored_notes(aws)[0], "text": "changed meanwhile"}
    aws.notes.put_item(Item=mine)
    monkeypatch.setattr(seed_demo_data.Database, "list_notes", lambda self, patient_id: [])  # a stale read

    seed(appointments, "--apply")

    assert mine in stored_notes(aws)


def test_a_past_slot_written_between_the_read_and_the_write_is_kept(appointments, monkeypatch):
    seed(appointments, "--apply")
    slots = appointments.slots()
    monkeypatch.setattr(seed_demo_data, "read_slots", lambda *args: {})  # a stale read
    monkeypatch.setattr(seed_demo_data, "write_future", lambda *args: 0)

    seed(appointments, "--apply")

    assert appointments.slots() == slots


def test_a_409_is_left_alone_and_the_run_goes_on(appointments):
    taken = utc(TODAY + timedelta(days=1), 8), utc(TODAY + timedelta(days=1), 9)
    appointments.answer_409 = set(taken)

    output = seed(appointments, "--apply")

    statuses = Counter(item["status"] for item in future(appointments.slots()).values())
    assert statuses["booked"] in (75, 76)
    assert re.search(r"left alone: [12]$", output)  # one of the two may be the day's free slot


def test_a_time_published_by_someone_else_meanwhile_is_not_booked(appointments):
    taken = {utc(TODAY + timedelta(days=1), hour) for hour in range(8, 17)}
    appointments.publish_409 = taken

    output = seed(appointments, "--apply")

    assert output.endswith("left alone: 9")
    assert not [path for _, path in appointments.calls if any(start in path for start in taken)]


def test_a_slot_unpublished_meanwhile_is_left_alone_and_the_run_goes_on(appointments, monkeypatch):
    tomorrow = TODAY + timedelta(days=1)
    for hour in range(8, 17):
        appointments.add(utc(tomorrow, hour), "free")
    read = seed_demo_data.read_slots

    def read_then_unpublish(*args):
        slots = read(*args)
        for hour in range(8, 17):
            appointments.add(utc(tomorrow, hour), "free", published=False)
        return slots

    monkeypatch.setattr(seed_demo_data, "read_slots", read_then_unpublish)

    output = seed(appointments, "--apply")

    assert output.endswith("left alone: 8")
    assert len(past(appointments.slots())) == 40


def test_a_refused_past_meeting_gets_no_summary(appointments, aws, monkeypatch):
    hours = [utc(TODAY - timedelta(days=back), hour) for back in range(1, 15) for hour in range(8, 17)]
    for start in hours:
        appointments.add(start, "booked", "someone-else")
    monkeypatch.setattr(seed_demo_data, "read_slots", lambda *args: {})  # a stale read
    monkeypatch.setattr(seed_demo_data, "write_future", lambda *args: 0)

    seed(appointments, "--apply")

    assert stored_notes(aws) == []


def test_every_past_meeting_without_a_summary_is_counted(appointments, aws):
    yesterday = TODAY - timedelta(days=1)
    for number, hour in enumerate(range(8, 17)):  # as a day that an earlier run had booked
        appointments.add(utc(yesterday, hour), "booked", PATIENT_IDS[NAMES[number % 5]])

    output = seed(appointments, "--apply")

    without = len(past(appointments.slots())) - len(stored_notes(aws))
    assert without > 5
    assert f"past meetings without a summary after this: {without}" in output


def test_a_patient_with_no_unused_summary_left_gets_no_repeat(appointments, aws, monkeypatch):
    few = {name: entries[:2] for name, entries in SUMMARIES.items()}
    monkeypatch.setattr(seed_demo_data, "SUMMARIES", few)

    output = seed(appointments, "--apply")

    assert len(stored_notes(aws)) == 10
    assert "no unused summary text left" in output


# --- the real records API ---------------------------------------------------------------


def test_the_records_api_accepts_the_seeded_notes(appointments, aws, client):
    seed(appointments, "--apply")

    total = 0
    for patient_id in PATIENT_IDS.values():
        listed = client.get(f"/patients/{patient_id}/notes", headers=therapist(THERAPIST))
        assert listed.status_code == 200
        notes = listed.json()
        total += len(notes)
        note = notes[0]
        path = f"/patients/{patient_id}/notes/{note['note_id']}"
        assert client.get(path, headers=therapist(THERAPIST)).json() == note
        assert client.post(f"{path}/approve", headers=therapist(THERAPIST)).json() == note
        brief = {
            "status": "ok",
            "generated_at": "2026-12-28T08:00:00Z",
            "prompt_version": "brief-v1",
            "record_sentences": [
                {"text": "synthetic", "sources": [{"note_id": note["note_id"], "note_date": note["created_at"][:10]}]}
            ],
            "suggestions": [],
        }
        saved = client.put(f"/patients/{patient_id}/brief", json=brief, headers=therapist(THERAPIST))
        assert saved.status_code == 200
        edited = client.patch(path, json={"text": "edited"}, headers=therapist(THERAPIST))
        assert edited.status_code == 200
        assert client.delete(path, headers=therapist(THERAPIST)).status_code == 200
    assert total > 20


def test_the_output_holds_no_name_and_no_text(appointments, aws):
    output = seed(appointments) + seed(appointments, "--apply")

    assert not re.search("[\u0590-\u05ff]", output)
    assert not any(patient_id in output for patient_id in PATIENT_IDS.values())


# --- guards -----------------------------------------------------------------------------


def test_in_cognito_mode_it_says_what_to_do_instead(appointments, aws, monkeypatch, capsys):
    monkeypatch.setenv("AUTH_MODE", "cognito")
    monkeypatch.setenv("AUTH_ISSUER", "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST")
    monkeypatch.setenv("COGNITO_ACCESS_KEY_ID", "test-id")
    monkeypatch.setenv("COGNITO_SECRET_ACCESS_KEY", "test-secret")
    code = seed_demo_data.main(["--apply"], transport=appointments)
    assert code == 1 and "AUTH_MODE is cognito" in capsys.readouterr().err
    assert appointments.calls == []


@pytest.mark.parametrize(
    "key, value",
    [
        ("APP_ENV", "production"),
        ("AUTH_MODE", "cognito"),
        ("DEV_JWT_SECRET", "short"),
        ("DEV_JWT_SECRET", None),
        ("APPOINTMENTS_TABLE", None),
        ("APPOINTMENTS_URL", None),
        ("APPOINTMENTS_URL", "https://appointments:8001"),
        ("APPOINTMENTS_URL", "http://example.com:8001"),
        ("APPOINTMENTS_URL", "http://user:synthetic-password@appointments:8001"),
        ("APPOINTMENTS_URL", "http://appointments.example.com"),
        ("APPOINTMENTS_URL", "http://localhost:8001"),  # local services with the real AWS behind them
    ],
)
def test_it_refuses_outside_the_dev_stack(appointments, aws, monkeypatch, capsys, key, value):
    if value is None:
        monkeypatch.delenv(key)
    else:
        monkeypatch.setenv(key, value)
    if key == "AUTH_MODE":
        monkeypatch.delenv("DEV_JWT_SECRET")
        monkeypatch.setenv("AUTH_ISSUER", "https://issuer.example")

    assert seed_demo_data.main(["--apply"], transport=appointments) == 1

    captured = capsys.readouterr()
    assert captured.err.startswith("seed-demo-data: ")
    assert "synthetic-password" not in captured.err
    assert appointments.calls == [] and stored_notes(aws) == []


@pytest.mark.parametrize("endpoint, allowed", [("http://127.0.0.1:5000", True), ("https://dynamodb.example.com", False)])
def test_local_services_are_allowed_only_with_a_local_aws(appointments, monkeypatch, endpoint, allowed):
    monkeypatch.setenv("APPOINTMENTS_URL", "http://localhost:8001")
    monkeypatch.setenv("AWS_ENDPOINT_URL", endpoint)

    if allowed:
        seed_demo_data.load_settings()
    else:
        with pytest.raises(SeedError):
            seed_demo_data.load_settings()


def test_a_missing_demo_patient_stops_it_before_any_write(appointments, aws, capsys):
    key = {"therapist_id": THERAPIST, "patient_id": PATIENT_IDS[NAMES[2]]}
    aws.patients.delete_item(Key=key)
    add_patient(aws, "Private Name", "other-patient")

    assert seed_demo_data.main(["--apply"], transport=appointments) == 1

    captured = capsys.readouterr()
    assert "seed-demo" in captured.err and "1 of the 5" in captured.err
    assert "Private Name" not in captured.out + captured.err
    assert appointments.calls == [] and stored_notes(aws) == []


def test_two_patients_with_one_demo_name_stop_it_before_any_write(appointments, aws, capsys):
    add_patient(aws, NAMES[0], "same-name")

    assert seed_demo_data.main(["--apply"], transport=appointments) == 1

    captured = capsys.readouterr()
    assert "more than one patient" in captured.err and NAMES[0] not in captured.out + captured.err
    assert appointments.calls == [] and stored_notes(aws) == []


def test_other_patients_of_the_therapist_are_left_out(appointments, aws):
    add_patient(aws, "Private Name", "other-patient")

    seed(appointments, "--apply")

    assert "other-patient" not in {item.get("patient_id") for item in appointments.slots().values()}


def test_a_service_error_shows_the_status_and_never_the_body(appointments, capsys):
    appointments.fail_after = 0
    appointments.now = datetime(2000, 1, 1, tzinfo=UTC)

    assert seed_demo_data.main(["--apply"], transport=appointments) == 1

    error = capsys.readouterr().err
    assert "HTTP 500" in error and "synthetic-body-never-shown" not in error


def test_an_unreachable_service_is_a_short_message(appointments, capsys):
    def refuse(request):
        raise httpx.ConnectError("synthetic-detail-never-shown")

    assert seed_demo_data.main([], transport=httpx.MockTransport(refuse)) == 1

    assert "synthetic-detail" not in capsys.readouterr().err


# --- the content ------------------------------------------------------------------------


def test_the_summaries_are_varied_hebrew_with_two_or_three_tasks_and_no_names():
    texts = [text for entries in SUMMARIES.values() for text, _ in entries]
    assert len(set(texts)) == len(texts) == 50
    parts = [part for name in NAMES for part in name.split()]
    for entries in SUMMARIES.values():
        for text, homework in entries:
            assert len(homework.splitlines()) in (2, 3)
            words = re.findall("[\u0590-\u05ff]+", f"{text} {homework}")
            assert not set(words) & set(parts)


def test_the_names_are_those_of_the_seed_demo_script():
    script = Path(__file__).parents[2] / "frontend" / "scripts" / "demo-data.mjs"
    assert re.findall(r'display_name: "([^"]+)"', script.read_text(encoding="utf-8")) == NAMES
