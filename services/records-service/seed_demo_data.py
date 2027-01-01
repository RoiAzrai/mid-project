"""Fills the demo therapist (therapist-demo) around today: a booked calendar and past meetings with summaries.

Run it on the instance, after seed-demo (deploy/README.md):
    sudo docker compose exec records /app/.venv/bin/python seed_demo_data.py            dry run: reads only
    sudo docker compose exec records /app/.venv/bin/python seed_demo_data.py --apply

It only adds, and it is safe to run again: a meeting is known by its time and a summary by its meeting.
- Today and the next 13 days, Sunday to Thursday, 08:00 to 16:00: through the appointments-service API, every
  hour is published if it has no slot, and booked with the patient's own token, except one free slot a day.
  A booked, withdrawn or unpublished slot is left alone.
- The 14 days before today: 4 meetings a day, most of them with an approved written summary and homework.
- The patients are the five of seed-demo. No patient, login, recording or consent is made.

The past meetings are the only thing written to another service's table: the appointments API refuses a slot that
is not in the future, so they are conditional puts of the item that publishing and booking would have left.

No summary is left as a draft: a draft exists only for a recording, which needs an audio file and both consents.
"""

import argparse
import hashlib
import sys
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from os import environ
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
from botocore.exceptions import BotoCoreError, ClientError
from pydantic import Field, ValidationError
from pydantic_settings import BaseSettings

from auth import mint_dev_token
from config import Settings, get_settings
from db import Database
from demo_summaries import FICTION_MARK, SUMMARIES
from notes import Note, new_note, to_item

THERAPIST_ID = "therapist-demo"
DAYS = 14
HOURS = range(8, 17)  # the booking grid of the frontend (src/lib/week.ts)
WORKDAYS = (6, 0, 1, 2, 3)  # Sunday to Thursday
PAST_MEETINGS_A_DAY = 4
NO_SUMMARY_ONE_IN = 5
LOCAL_HOSTS = ("localhost", "127.0.0.1")


class SeedError(Exception):
    """A message that is safe to show: no secret, no name, no patient text."""


class SeedSettings(BaseSettings):
    """What the script reads besides the service's own settings. On the instance all containers share one env file."""

    appointments_url: str = Field(min_length=1)
    appointments_table: str = Field(min_length=1)
    slot_minutes: int = Field(50, gt=0)
    service_timeout_seconds: float = Field(10, gt=0)
    app_time_zone: str = Field("Asia/Jerusalem", min_length=1)


@dataclass
class Plan:
    publish: list[str]  # slot ids to create, the free ones included
    book: list[tuple[str, str]]  # slot id, patient id
    meetings: list[tuple[str, str]]  # past, to create: slot id, patient id
    notes: list[Note]
    no_summary: int = 0  # past meetings left without one on purpose
    no_text: int = 0  # past meetings whose patient has no unused summary left
    past: list[tuple[str, str]] = field(default_factory=list)  # every booked past meeting, old and new
    uncovered: int = 0  # how many of them still have no summary after this run


def load_settings() -> tuple[Settings, SeedSettings]:
    try:
        settings = get_settings()
        seed = SeedSettings()
    except ValidationError as exc:
        # The key names only: a value may hold a password.
        keys = ", ".join(str(error["loc"][0]).upper() for error in exc.errors())
        raise SeedError(f"missing or invalid settings: {keys}") from None
    except RuntimeError as exc:
        raise SeedError(str(exc)) from None
    if settings.auth_mode == "cognito":
        # It books with tokens it signs itself, and only Cognito can sign one now.
        raise SeedError("AUTH_MODE is cognito: this script works with the dev login only. Fill the calendar in the app")
    if settings.app_env != "dev" or settings.auth_mode != "dev":
        raise SeedError("APP_ENV and AUTH_MODE must both be dev")
    url = urlsplit(seed.appointments_url)
    if url.scheme != "http" or "@" in url.netloc or url.hostname not in ("appointments", *LOCAL_HOSTS):
        raise SeedError("APPOINTMENTS_URL must be the appointments service")
    # Local services with a real AWS account behind this script would put local demo data in the real tables.
    if url.hostname in LOCAL_HOSTS and urlsplit(environ.get("AWS_ENDPOINT_URL", "")).hostname not in LOCAL_HOSTS:
        raise SeedError("with a local APPOINTMENTS_URL, AWS_ENDPOINT_URL must be local too")
    return settings, seed


# --- times: a slot id is its UTC start, so ids sort and compare as text -------------------


def utc_text(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def workdays(first: date, count: int) -> list[date]:
    days = [first + timedelta(days=offset) for offset in range(count)]
    return [day for day in days if day.weekday() in WORKDAYS]


def grid(day: date, zone: ZoneInfo) -> list[str]:
    return [utc_text(datetime(day.year, day.month, day.day, hour, tzinfo=zone)) for hour in HOURS]


def end_of(slot_id: str, minutes: int) -> str:
    return utc_text(datetime.fromisoformat(slot_id) + timedelta(minutes=minutes))


def digest(*parts: str) -> str:
    """The same choice for the same slot on every run."""
    return hashlib.sha256("|".join(("seed-demo-data", *parts)).encode()).hexdigest()


# --- the plan: no call here writes, or can ------------------------------------------------


def is_open(slot_id: str, slots: dict[str, dict], minutes: int) -> bool:
    """No slot at this time, whatever its status, and no live one that overlaps it."""
    end = end_of(slot_id, minutes)
    return slot_id not in slots and not any(
        slot["status"] != "cancelled" and start < end and slot["end_time"] > slot_id
        for start, slot in slots.items()
    )


def plan_future(
    plan: Plan, today: date, now: str, slots: dict[str, dict], patients: list[str], zone: ZoneInfo, minutes: int
) -> None:
    for day in workdays(today, DAYS):
        offered = []
        for index, slot_id in enumerate(grid(day, zone)):
            slot = slots.get(slot_id)
            free = slot is not None and slot["status"] == "free" and slot["published"]
            if slot_id > now and (free or is_open(slot_id, slots, minutes)):
                offered.append((index, slot_id))
        if not offered:
            continue
        keep_free = min((slot_id for _, slot_id in offered), key=lambda slot_id: digest("free", slot_id))
        for index, slot_id in offered:
            if slot_id not in slots:
                plan.publish.append(slot_id)
            if slot_id != keep_free:
                plan.book.append((slot_id, patients[(day.toordinal() + index) % len(patients)]))


def past_meetings(
    plan: Plan, today: date, slots: dict[str, dict], patients: list[str], zone: ZoneInfo, minutes: int
) -> list[tuple[str, str]]:
    """The day's meetings, oldest first: those already booked by a demo patient, then new ones, up to four."""
    days = [grid(day, zone) for day in workdays(today - timedelta(days=DAYS), DAYS)]
    booked = {
        slot_id: slots[slot_id]["patient_id"]
        for day in days
        for slot_id in day
        if slot_id in slots and slots[slot_id]["status"] == "booked" and slots[slot_id]["patient_id"] in patients
    }
    totals = Counter(booked.values())
    meetings = []
    for day in days:
        ranked = sorted(day, key=lambda slot_id: digest("meeting", slot_id))
        chosen = [(slot_id, booked[slot_id]) for slot_id in ranked if slot_id in booked][:PAST_MEETINGS_A_DAY]
        room = PAST_MEETINGS_A_DAY - len(chosen)
        for slot_id in [slot_id for slot_id in ranked if is_open(slot_id, slots, minutes)][:room]:
            seen = {patient_id for _, patient_id in chosen}
            # Not twice in one day while another patient is left, then whoever has met least.
            patient_id = min(patients, key=lambda p: (p in seen, totals[p], digest(slot_id, p)))
            totals[patient_id] += 1
            chosen.append((slot_id, patient_id))
            plan.meetings.append((slot_id, patient_id))
        meetings += sorted(chosen)
    plan.past = [*booked.items(), *plan.meetings]
    return meetings


def summary_of(slot_id: str, patient_id: str, text: str, homework: str, minutes: int) -> Note:
    """The note the API would have made a few minutes after the meeting, with an id that is always the same."""
    key = digest("note", patient_id, slot_id)
    written = datetime.fromisoformat(end_of(slot_id, minutes)) + timedelta(minutes=5 + int(key[:4], 16) % 25)
    stamp = written.isoformat(timespec="microseconds")
    note = new_note(
        patient_id, "written", "approved", text=text, homework=homework, appointment_id=slot_id
    )
    return note.model_copy(
        update={
            "note_id": f"{written.strftime('%Y%m%dT%H%M%S%fZ')}-{key[-16:]}",
            "created_at": stamp,
            "updated_at": stamp,
        }
    )


def plan_notes(
    plan: Plan, meetings: list[tuple[str, str]], names: dict[str, str], notes: dict[str, list[dict]], minutes: int
) -> None:
    noted = {(patient_id, note.get("appointment_id")) for patient_id, own in notes.items() for note in own}
    used = {patient_id: {note.get("text") for note in own} for patient_id, own in notes.items()}
    for slot_id, patient_id in meetings:
        if (patient_id, slot_id) in noted:
            continue
        if int(digest("summary", slot_id), 16) % NO_SUMMARY_ONE_IN == 0:
            plan.no_summary += 1
            continue
        for story, homework in SUMMARIES[names[patient_id]]:
            text = f"{story}\n\n{FICTION_MARK}"
            if text not in used[patient_id]:
                used[patient_id].add(text)
                plan.notes.append(summary_of(slot_id, patient_id, text, homework, minutes))
                break
        else:
            plan.no_text += 1
    plan.uncovered = sum((patient_id, slot_id) not in noted for slot_id, patient_id in plan.past) - len(plan.notes)


# --- the calls ----------------------------------------------------------------------------


def call(
    client: httpx.Client, token: str, method: str, path: str, refusals: tuple[int, ...] = (409,), **kwargs
) -> httpx.Response:
    """Any answer but a success or a refusal stops the run, with the status only: a body may hold patient text."""
    try:
        response = client.request(method, path, headers={"Authorization": f"Bearer {token}"}, **kwargs)
    except httpx.HTTPError as exc:
        raise SeedError(f"appointments-service: {type(exc).__name__}") from None
    if not response.is_success and response.status_code not in refusals:
        raise SeedError(f"appointments-service, {method}: HTTP {response.status_code}")
    return response


def read_slots(client: httpx.Client, token: str, first: str, last: str) -> dict[str, dict]:
    response = call(client, token, "GET", "/slots", refusals=(), params={"from": first, "to": last})
    return {slot["slot_id"]: slot for slot in response.json()}


def write_future(client: httpx.Client, token: str, patient_token: Callable[[str], str], plan: Plan) -> int:
    """How many slots someone else changed since the plan, so they are left alone: 409, or 404 if unpublished."""
    left_alone = set()
    for slot_id in plan.publish:
        body = {"start_time": slot_id, "published": True}
        if call(client, token, "POST", "/slots", json=body).status_code == 409:
            left_alone.add(slot_id)
    for slot_id, patient_id in plan.book:
        if slot_id in left_alone:
            continue
        response = call(client, patient_token(patient_id), "POST", f"/slots/{slot_id}/booking", refusals=(404, 409))
        if not response.is_success:
            left_alone.add(slot_id)
    return len(left_alone)


def put_new(db: Database, table: str, key: str, item: dict) -> bool:
    """Writes the item only if there is none with its key. False if there is one."""
    try:
        db.client.put_item(TableName=table, Item=item, ConditionExpression=f"attribute_not_exists({key})")
    except db.client.exceptions.ConditionalCheckFailedException:
        return False
    return True


def write_past(db: Database, notes_table: str, seed: SeedSettings, plan: Plan) -> int:
    refused = set()
    for slot_id, patient_id in plan.meetings:
        start = datetime.fromisoformat(slot_id)
        item = {
            "therapist_id": THERAPIST_ID,
            "start_time": slot_id,
            "end_time": end_of(slot_id, seed.slot_minutes),
            "status": "booked",
            "published": True,
            "created_at": utc_text(start - timedelta(days=7)),
            "updated_at": utc_text(start - timedelta(days=5)),
            "patient_id": patient_id,
        }
        if not put_new(db, seed.appointments_table, "start_time", item):
            refused.add(slot_id)
    left_alone = len(refused)
    for note in plan.notes:
        if note.appointment_id not in refused:  # that time belongs to another meeting now
            left_alone += not put_new(db, notes_table, "sk", to_item(note))
    return left_alone


def report(plan: Plan, write: Callable[[str], None], word: str) -> None:
    """Ids and counts only. Keep the ids: they are what an undo by hand needs."""
    booked = {slot_id for slot_id, _ in plan.book}
    free = [slot_id for slot_id in plan.publish if slot_id not in booked]
    for label, ids in (
        ("future bookings", sorted(booked)),
        ("new free slots", free),
        ("past meetings", [slot_id for slot_id, _ in plan.meetings]),
        ("summaries", [note.note_id for note in plan.notes]),
    ):
        write(f"{label}: {' '.join(ids) or '-'}")
    write(
        f"{word}, counts: {len(plan.publish)} new slots, {len(plan.book)} future bookings,"
        f" {len(free)} new free slots, {len(plan.meetings)} past meetings, {len(plan.notes)} summaries"
    )
    write(f"past meetings without a summary after this: {plan.uncovered} (on purpose: {plan.no_summary})")
    if plan.no_text:
        write(f"past meetings with no unused summary text left: {plan.no_text}")


def run(
    argv: list[str],
    now: datetime | None = None,
    transport: httpx.BaseTransport | None = None,
    write: Callable[[str], None] = print,
) -> None:
    parser = argparse.ArgumentParser(description="Demo data for therapist-demo. A dry run unless --apply is given.")
    parser.add_argument("--apply", action="store_true", help="write; without it nothing is written")
    apply = parser.parse_args(argv).apply

    settings, seed = load_settings()
    zone, minutes = ZoneInfo(seed.app_time_zone), seed.slot_minutes
    now = now or datetime.now(UTC)
    today = now.astimezone(zone).date()

    db = Database(settings)
    found = [patient for patient in db.list_patients(THERAPIST_ID) if patient["display_name"] in SUMMARIES]
    by_name = {patient["display_name"]: patient["patient_id"] for patient in found}
    missing = [name for name in SUMMARIES if name not in by_name]
    if missing:
        raise SeedError(f"{len(missing)} of the {len(SUMMARIES)} demo patients are missing: run seed-demo first")
    if len(found) > len(by_name):
        raise SeedError("more than one patient has the same demo name: keep one of them")
    names = {by_name[name]: name for name in SUMMARIES}
    patients = list(names)
    notes = {patient_id: db.list_notes(patient_id) for patient_id in patients}

    token = mint_dev_token(settings, role="therapist", sub=THERAPIST_ID)

    def patient_token(patient_id: str) -> str:
        return mint_dev_token(
            settings,
            role="patient",
            sub=f"seed-{patient_id}",
            patient_id=patient_id,
            therapist_id=THERAPIST_ID,
        )

    with httpx.Client(
        base_url=seed.appointments_url,
        timeout=seed.service_timeout_seconds,
        transport=transport,
        trust_env=False,  # no proxy: the token goes to the service only
    ) as client:
        window = [datetime(d.year, d.month, d.day, tzinfo=zone) for d in (today - timedelta(DAYS), today + timedelta(DAYS))]
        slots = read_slots(client, token, *map(utc_text, window))
        plan = Plan([], [], [], [])
        plan_future(plan, today, utc_text(now), slots, patients, zone, minutes)
        plan_notes(plan, past_meetings(plan, today, slots, patients, zone, minutes), names, notes, minutes)
        if not apply:
            report(plan, write, "DRY RUN, nothing was written")
            return
        # Before the writes, so the ids are known even if one of them fails.
        report(plan, write, "APPLYING")
        left_alone = write_future(client, token, patient_token, plan)
    left_alone += write_past(db, settings.notes_table, seed, plan)
    write(f"done. Changed by someone else meanwhile and left alone: {left_alone}")


def main(argv: list[str] | None = None, transport: httpx.BaseTransport | None = None) -> int:
    try:
        run(sys.argv[1:] if argv is None else argv, transport=transport)
    except SeedError as exc:
        message = str(exc)
    except ClientError as exc:
        message = f"AWS refused {exc.operation_name}: {exc.response['Error']['Code']}"
    except BotoCoreError as exc:
        message = f"AWS: {type(exc).__name__}"
    else:
        return 0
    print(f"seed-demo-data: {message}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
