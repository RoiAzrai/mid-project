"""DynamoDB access for the Patients and Notes tables."""

import logging
from datetime import UTC, datetime, timedelta

import boto3
from fastapi import HTTPException

from config import Settings

# botocore's DEBUG log prints request and response bodies, which hold patient text.
logging.getLogger("botocore").setLevel(logging.INFO)


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="microseconds")


# The only value of "processing": the attribute is there while the poller has work on a note.
PROCESSING = "1"


class Database:
    def __init__(self, settings: Settings):
        # The resource's client takes plain Python values and, unlike a Table, is thread-safe.
        self.client = boto3.resource("dynamodb", region_name=settings.aws_region).meta.client
        self._patients = settings.patients_table
        self._notes = settings.notes_table
        self._processing_index = settings.processing_index

    # --- patients: PK therapist_id, SK patient_id ---------------------------------------

    def put_patient(self, item: dict) -> None:
        self.client.put_item(TableName=self._patients, Item=item)

    def get_patient(self, therapist_id: str, patient_id: str) -> dict | None:
        key = {"therapist_id": therapist_id, "patient_id": patient_id}
        return self._get(self._patients, key)

    def list_patients(self, therapist_id: str) -> list[dict]:
        return self._query(self._patients, "therapist_id", therapist_id)

    def set_consent(self, therapist_id: str, patient_id: str, side: str, granted: bool) -> dict:
        """Writes one side only and returns the whole consent."""
        response = self.client.update_item(
            TableName=self._patients,
            Key={"therapist_id": therapist_id, "patient_id": patient_id},
            UpdateExpression="SET #consent.#side = :value",
            ConditionExpression="attribute_exists(patient_id)",
            ExpressionAttributeNames={"#consent": "consent", "#side": side},
            ExpressionAttributeValues={":value": {"granted": granted, "updated_at": utc_now()}},
            ReturnValues="ALL_NEW",
        )
        return response["Attributes"]["consent"]

    # --- notes: PK patient_id, SK created_at#note_id (attribute "sk") --------------------

    def put_note(self, item: dict) -> None:
        self.client.put_item(TableName=self._notes, Item=item)

    def put_audio_note(self, therapist_id: str, item: dict) -> None:
        """Writes the note only if both sides consent at the moment of the write."""
        put = {"Put": {"TableName": self._notes, "Item": item}}
        self._write_if_consented(therapist_id, item["patient_id"], put)

    def advance_audio_note(
        self,
        therapist_id: str,
        note: dict,
        status: str,
        changes: dict,
        match: dict | None = None,
        remove: tuple | list = (),
    ) -> bool:
        """Writes to a recording, only from `status` and only with both consents.

        False if the note is no longer in `status`, or no longer has the values in `match`.
        """
        update = self._note_update(note, status, changes, match, remove)
        try:
            self._write_if_consented(therapist_id, note["patient_id"], {"Update": update})
        except self.client.exceptions.TransactionCanceledException as exc:
            codes = [reason["Code"] for reason in exc.response["CancellationReasons"]]
            if codes != ["None", "ConditionalCheckFailed"]:
                raise
            return False
        return True

    def update_recording(
        self, note: dict, changes: dict, match: dict | None = None, remove: tuple | list = ()
    ) -> bool:
        """For the moves that need no consent: to failed and to withdrawn.

        False if the note is no longer in the status it was read in.
        """
        update = self._note_update(note, note["status"], changes, match, remove)
        try:
            self.client.update_item(**update)
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def mark_for_cleanup(self, note: dict) -> bool:
        """Hands a recording to the poller to have its files deleted, after a withdrawal.

        Anything but an approved summary also becomes withdrawn and loses its draft.
        False if the note is no longer in the status it was read in.
        """
        changes = {"cleanup_pending": True, "processing": PROCESSING}
        remove: tuple = ()
        if note["status"] != "approved":
            changes["status"] = "withdrawn"
            remove = ("text", "homework", "lease_token", "lease_until")
        return self.update_recording(note, changes, remove=remove)

    def claim_summary(self, note: dict, token: str, lease: timedelta) -> dict | None:
        """Takes the note for one summarizer, unless another holds an unexpired lease.

        Returns the claimed note as it is now, or None.
        """
        try:
            response = self.client.update_item(
                TableName=self._notes,
                Key={"patient_id": note["patient_id"], "sk": note["sk"]},
                UpdateExpression="SET lease_token = :token, lease_until = :until",
                ConditionExpression="#status = :summarizing AND attempt = :attempt"
                " AND (attribute_not_exists(lease_until) OR lease_until < :now)",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={
                    ":token": token,
                    ":until": (datetime.now(UTC) + lease).isoformat(timespec="microseconds"),
                    ":summarizing": "summarizing",
                    ":attempt": note["attempt"],
                    ":now": utc_now(),
                },
                ReturnValues="ALL_NEW",
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return None
        return response["Attributes"]

    def list_processing(self) -> list[dict]:
        """The keys of the notes with work for the poller. Eventually consistent."""
        query = {
            "TableName": self._notes,
            "IndexName": self._processing_index,
            "KeyConditionExpression": "processing = :processing",
            "ExpressionAttributeValues": {":processing": PROCESSING},
        }
        items: list[dict] = []
        while True:
            page = self.client.query(**query)
            items += page["Items"]
            if "LastEvaluatedKey" not in page:
                return items
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def _note_update(
        self, note: dict, status: str, changes: dict, match: dict | None, remove: tuple | list
    ) -> dict:
        changes = {**changes, "updated_at": utc_now()}
        match = match or {}
        expression = "SET " + ", ".join(f"#{name} = :{name}" for name in changes)
        if remove:
            expression += " REMOVE " + ", ".join(f"#{name}" for name in remove)
        return {
            "TableName": self._notes,
            "Key": {"patient_id": note["patient_id"], "sk": note["sk"]},
            "UpdateExpression": expression,
            "ConditionExpression": " AND ".join(
                ["#status = :from", *(f"#{name} = :match_{name}" for name in match)]
            ),
            "ExpressionAttributeNames": {
                f"#{name}": name for name in ["status", *changes, *match, *remove]
            },
            "ExpressionAttributeValues": {
                ":from": status,
                **{f":{name}": value for name, value in changes.items()},
                **{f":match_{name}": value for name, value in match.items()},
            },
        }

    def _write_if_consented(self, therapist_id: str, patient_id: str, write: dict) -> None:
        """One write in a transaction with a check of both consents on the patient item."""
        both_consented = {
            "TableName": self._patients,
            "Key": {"therapist_id": therapist_id, "patient_id": patient_id},
            "ConditionExpression": "#consent.#patient.#granted = :yes"
            " AND #consent.#therapist.#granted = :yes",
            "ExpressionAttributeNames": {
                "#consent": "consent",
                "#patient": "patient",
                "#therapist": "therapist",
                "#granted": "granted",
            },
            "ExpressionAttributeValues": {":yes": True},
        }
        try:
            self.client.transact_write_items(
                TransactItems=[{"ConditionCheck": both_consented}, write]
            )
        except self.client.exceptions.TransactionCanceledException as exc:
            codes = [reason["Code"] for reason in exc.response["CancellationReasons"]]
            if codes[0] == "ConditionalCheckFailed":
                raise HTTPException(409, "Recording consent is required from both sides") from None
            # Only conflicts (and "None" for the untouched item): the caller can simply retry.
            if set(codes) - {"None"} == {"TransactionConflict"}:
                raise HTTPException(409, "The request collided with another change, try again") from None
            raise

    def get_note(self, patient_id: str, sk: str) -> dict | None:
        return self._get(self._notes, {"patient_id": patient_id, "sk": sk})

    def list_notes(self, patient_id: str) -> list[dict]:
        return self._query(self._notes, "patient_id", patient_id)

    def update_note(self, patient_id: str, sk: str, field: str, value: str | bool) -> dict:
        response = self.client.update_item(
            TableName=self._notes,
            Key={"patient_id": patient_id, "sk": sk},
            UpdateExpression="SET #field = :value, updated_at = :now",
            ConditionExpression="attribute_exists(sk)",
            ExpressionAttributeNames={"#field": field},
            ExpressionAttributeValues={":value": value, ":now": utc_now()},
            ReturnValues="ALL_NEW",
        )
        return response["Attributes"]

    # --- shared -------------------------------------------------------------------------

    # Reads are strongly consistent: a withdrawal or unpublish applies to the next request.
    def _get(self, table: str, key: dict) -> dict | None:
        return self.client.get_item(TableName=table, Key=key, ConsistentRead=True).get("Item")

    def _query(self, table: str, partition_key: str, value: str) -> list[dict]:
        query = {
            "TableName": table,
            "KeyConditionExpression": "#pk = :pk",
            "ExpressionAttributeNames": {"#pk": partition_key},
            "ExpressionAttributeValues": {":pk": value},
            "ConsistentRead": True,
        }
        items: list[dict] = []
        while True:
            page = self.client.query(**query)
            items += page["Items"]
            if "LastEvaluatedKey" not in page:
                return items
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]
