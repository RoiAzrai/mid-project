"""The assistant's proposals: one DynamoDB row each, from "pending" until the therapist presses a button.

The model never confirms anything. A proposal is written by code from validated parameters, and it
runs only through POST /assistant/actions/{proposal_id}/confirm, which has no model in it.

The row holds the text to be saved, which is clinical: never log it. The row holds no patient name.
The text (`params`) is removed in the same UpdateItem that moves the row to a final status
(executed, failed, unknown, cancelled, replaced); the hash and the other metadata stay. A row that
expires untouched keeps its text until DynamoDB's TTL deletes it, which can lag by up to about 48 hours.
The instance role may Get, Put, Update and Query this table: nothing here deletes or scans. Every read
checks `expires_at` itself, because the TTL deletion lags.

Statuses: pending -> confirmed -> executed | failed | unknown; pending -> cancelled | replaced.
"failed" means records-service definitely refused (nothing was saved); "unknown" means the request
may have been received (timeout, lost connection, 5xx server error): the note may exist. An
"unknown" row is never confirmed again.
"""

import hashlib
import json
import logging
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal

import boto3
from boto3.dynamodb.conditions import Attr, Key
from botocore.exceptions import BotoCoreError, ClientError
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from config import Settings
from records_client import PATIENT_ID

ACTION_SAVE_SUMMARY = "save_summary"

# The same limits as records-service's written note, so a confirmed save is never refused for length.
MAX_SUMMARY_CHARS = 20_000
MAX_HOMEWORK_CHARS = 20_000

# What the browser sends back with a button: a random id it made for this conversation.
SESSION_ID = re.compile(r"[0-9A-Za-z_-]{8,64}")

Status = Literal["pending", "confirmed", "executed", "failed", "unknown", "replaced", "cancelled", "expired"]

# replace_pending reads a therapist's rows page by page. The page size counts rows read, before the
# status filter. The cap stops a runaway loop: a therapist has a handful of rows in 15 minutes.
REPLACE_PAGE_SIZE = 100
REPLACE_MAX_PAGES = 50

logger = logging.getLogger(__name__)


class SaveSummaryParams(BaseModel):
    """A general summary of one patient, saved as an approved written note. Nothing else is saved."""

    model_config = ConfigDict(extra="forbid", strict=True)

    patient_id: str = Field(pattern=f"^{PATIENT_ID.pattern}$")
    text: str = Field(min_length=1, max_length=MAX_SUMMARY_CHARS, repr=False)
    homework: str | None = Field(None, min_length=1, max_length=MAX_HOMEWORK_CHARS, repr=False)


def params_hash(params: dict) -> str:
    """SHA-256 of the canonical JSON of the parameters: sorted keys, no spaces, UTF-8."""
    canonical = json.dumps(params, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


class ActionsError(Exception):
    """DynamoDB failed. No message: botocore's can quote the item."""


class NotFound(Exception):
    """No such proposal under this therapist, or it belongs to another session."""


class Conflict(Exception):
    """Not pending any more, expired, replaced or its parameters do not match their hash."""


@dataclass(frozen=True)
class Proposal:
    therapist_id: str
    proposal_id: str
    action: str
    params: dict | None = field(repr=False)  # None once the row reached a final status
    params_hash: str
    status: Status
    session_id: str
    expires_at: int


def _plain(value):
    """DynamoDB numbers come back as Decimal."""
    if isinstance(value, Decimal):
        return int(value)
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    return value


def _view(item: dict, now: int) -> Proposal:
    status = item["status"]
    # "expired" is only a label made here: the stored status of a lapsed proposal stays "pending".
    if status == "pending" and int(item["expires_at"]) <= now:
        status = "expired"
    return Proposal(
        therapist_id=item["therapist_id"],
        proposal_id=item["proposal_id"],
        action=item["action"],
        params=_plain(item["params"]) if "params" in item else None,
        params_hash=item["params_hash"],
        status=status,
        session_id=item["session_id"],
        expires_at=int(item["expires_at"]),
    )


class ActionStore:
    def __init__(
        self,
        settings: Settings,
        table=None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        page_size: int = REPLACE_PAGE_SIZE,
        max_pages: int = REPLACE_MAX_PAGES,
    ):
        self._clock = clock
        self._page_size = page_size
        self._max_pages = max_pages
        self._ttl = settings.assistant_proposal_ttl_seconds
        self.table = table
        if table is None and settings.assistant_actions_table and settings.aws_region:
            self.table = boto3.resource("dynamodb", region_name=settings.aws_region).Table(
                settings.assistant_actions_table
            )

    @property
    def configured(self) -> bool:
        return self.table is not None

    def _now(self) -> int:
        return int(self._clock().timestamp())

    def _key(self, therapist_id: str, proposal_id: str) -> dict:
        return {"therapist_id": therapist_id, "proposal_id": proposal_id}

    def propose(self, therapist_id: str, session_id: str, action: str, params: dict) -> Proposal:
        """Writes a pending proposal. `params` is already validated."""
        now = self._now()
        item = {
            **self._key(therapist_id, str(uuid.uuid4())),
            "action": action,
            "params": params,
            "params_hash": params_hash(params),
            "status": "pending",
            "created_at": self._clock().strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expires_at": now + self._ttl,
            "session_id": session_id,
        }
        try:
            self.table.put_item(Item=item, ConditionExpression=Attr("proposal_id").not_exists())
        except (ClientError, BotoCoreError):
            raise ActionsError from None
        return _view(item, now)

    def get(self, therapist_id: str, proposal_id: str, session_id: str) -> Proposal:
        """The proposal under this therapist. Another therapist's, an unknown one and one of
        another session are all NotFound. A lapsed pending one is read as "expired"."""
        try:
            item = self.table.get_item(Key=self._key(therapist_id, proposal_id), ConsistentRead=True).get("Item")
        except (ClientError, BotoCoreError):
            raise ActionsError from None
        if item is None or item["session_id"] != session_id:
            raise NotFound
        return _view(item, self._now())

    def confirm(self, proposal: Proposal) -> None:
        """pending -> confirmed in one UpdateItem. It holds only while the proposal is pending, not
        past its time, and its stored hash is the hash of the parameters that are about to run.
        Whoever loses a race, or presses twice, gets Conflict and runs nothing."""
        now = self._now()
        self._update(
            proposal,
            "SET #s = :new, confirmed_at = :at",
            "attribute_exists(proposal_id) AND #s = :pending AND expires_at > :now AND params_hash = :hash",
            {
                ":new": "confirmed",
                ":at": self._clock().strftime("%Y-%m-%dT%H:%M:%SZ"),
                ":pending": "pending",
                ":now": now,
                ":hash": params_hash(proposal.params),
            },
        )

    def cancel(self, proposal: Proposal) -> None:
        self._update(
            proposal,
            "SET #s = :new REMOVE params",
            "attribute_exists(proposal_id) AND #s = :pending AND expires_at > :now",
            {":new": "cancelled", ":pending": "pending", ":now": self._now()},
        )

    def finish(self, proposal: Proposal, status: Literal["executed", "failed", "unknown"]) -> None:
        """Records how the save went, and removes the text. A failure here leaves "confirmed": the
        save is never run again."""
        self._update(
            proposal,
            "SET #s = :new REMOVE params",
            "attribute_exists(proposal_id) AND #s = :confirmed",
            {":new": status, ":confirmed": "confirmed"},
        )

    def replace_pending(self, therapist_id: str) -> int:
        """A new message from the therapist: every pending proposal of theirs is replaced.
        Follows every page of the partition, up to a cap."""
        replaced = 0
        start = None
        for _ in range(self._max_pages):
            query = {
                "KeyConditionExpression": Key("therapist_id").eq(therapist_id),
                "FilterExpression": Attr("status").eq("pending"),
                "ConsistentRead": True,
                "Limit": self._page_size,
            }
            if start:
                query["ExclusiveStartKey"] = start
            try:
                found = self.table.query(**query)
            except (ClientError, BotoCoreError):
                raise ActionsError from None
            for item in found.get("Items", []):
                try:
                    self._update(
                        _view(item, self._now()),
                        "SET #s = :new REMOVE params",
                        "attribute_exists(proposal_id) AND #s = :pending",
                        {":new": "replaced", ":pending": "pending"},
                    )
                    replaced += 1
                except Conflict:
                    pass  # confirmed or cancelled meanwhile
            start = found.get("LastEvaluatedKey")
            if not start:
                return replaced
        logger.warning("Assistant proposals: the page cap was reached while replacing")
        return replaced

    def _update(self, proposal: Proposal, expression: str, condition: str, values: dict) -> None:
        try:
            self.table.update_item(
                Key=self._key(proposal.therapist_id, proposal.proposal_id),
                UpdateExpression=expression,
                ConditionExpression=condition,
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues=values,
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                raise Conflict from None
            raise ActionsError from None
        except BotoCoreError:
            raise ActionsError from None


def valid_save_summary(params: dict) -> SaveSummaryParams | None:
    try:
        return SaveSummaryParams.model_validate(params)
    except ValidationError:
        return None  # the error can quote the text
