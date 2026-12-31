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
# A note in one of these is still being handled: it cannot be deleted until it has moved on.
IN_FLIGHT = ("uploaded", "transcribing", "summarizing")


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

    def set_brief(self, therapist_id: str, patient_id: str, brief: dict) -> None:
        self.client.update_item(
            TableName=self._patients,
            Key={"therapist_id": therapist_id, "patient_id": patient_id},
            UpdateExpression="SET brief = :brief",
            ExpressionAttributeValues={":brief": brief},
        )

    def remove_brief(self, therapist_id: str, patient_id: str, brief: dict) -> bool:
        """Removes the saved brief only if it is still `brief`. False if it was saved again."""
        try:
            self.client.update_item(
                TableName=self._patients,
                Key={"therapist_id": therapist_id, "patient_id": patient_id},
                UpdateExpression="REMOVE #brief",
                ConditionExpression="#brief = :brief",
                ExpressionAttributeNames={"#brief": "brief"},
                ExpressionAttributeValues={":brief": brief},
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def delete_brief(self, therapist_id: str, patient_id: str) -> None:
        """Removes whatever brief is saved: the therapist asked for it."""
        self.client.update_item(
            TableName=self._patients,
            Key={"therapist_id": therapist_id, "patient_id": patient_id},
            UpdateExpression="REMOVE #brief",
            ExpressionAttributeNames={"#brief": "brief"},
        )

    def set_consent(
        self, therapist_id: str, patient_id: str, slot_id: str, side: str, granted: bool
    ) -> dict:
        """Writes one side of one appointment and returns that appointment's consent.

        409 for a withdrawal from a locked appointment: its recording is already confirmed.
        """

        def update(expression: str, condition: str, names: dict, values: dict) -> dict:
            return self.client.update_item(
                TableName=self._patients,
                Key={"therapist_id": therapist_id, "patient_id": patient_id},
                UpdateExpression=expression,
                ConditionExpression=condition,
                ExpressionAttributeNames={"#consents": "consents", **names},
                ExpressionAttributeValues=values,
                ReturnValues="ALL_NEW",
            )["Attributes"]

        slot = {"#slot": slot_id}
        blank = {"patient": False, "therapist": False, "locked": False}
        try:
            # A nested value needs its maps first, and one expression cannot create and fill them.
            update(
                "SET #consents = if_not_exists(#consents, :empty)",
                "attribute_exists(patient_id)",
                {},
                {":empty": {}},
            )
            update(
                "SET #consents.#slot = if_not_exists(#consents.#slot, :blank)",
                "attribute_exists(patient_id)",
                slot,
                {":blank": blank},
            )
            condition, names, values = "attribute_exists(patient_id)", {}, {}
            if not granted:
                condition, names = "#consents.#slot.#locked = :no", {"#locked": "locked"}
                values = {":no": False}
            item = update(
                "SET #consents.#slot.#side = :value",
                condition,
                {**slot, "#side": side, **names},
                {":value": granted, **values},
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            raise HTTPException(
                409, "The recording is already uploaded, so consent cannot be withdrawn"
            ) from None
        except self.client.exceptions.TransactionConflictException:
            raise HTTPException(409, "The request collided with another change, try again") from None
        return item["consents"][slot_id]

    def begin_login_change(self, patient: dict, attempt: str, lease: timedelta) -> bool:
        """Takes the patient's login for one request, until the lease ends.

        False if another request holds it, or changed it since `patient` was read.
        """
        now, seen = datetime.now(UTC), patient.get("login_attempt")
        unchanged = "attribute_not_exists(login_attempt)" if seen is None else "login_attempt = :seen"
        return self._update_login(
            patient,
            "SET login_attempt = :attempt, login_busy_until = :until",
            f"attribute_exists(patient_id) AND {unchanged}"
            " AND (attribute_not_exists(login_busy_until) OR login_busy_until < :now)",
            {
                ":attempt": attempt,
                ":until": (now + lease).isoformat(timespec="microseconds"),
                ":now": now.isoformat(timespec="microseconds"),
                **({} if seen is None else {":seen": seen}),
            },
        )

    def save_login_username(self, patient: dict, attempt: str, username: str) -> bool:
        """The username this attempt will use. There is no login until finish_login_change."""
        return self._update_login(
            patient,
            "SET login_username = :username REMOVE login_created_at",
            "login_attempt = :attempt",
            {":username": username, ":attempt": attempt},
        )

    def finish_login_change(self, patient: dict, attempt: str) -> bool:
        """The login works from here on. False if the lease ended and another request took over."""
        return self._update_login(
            patient,
            "SET login_created_at = if_not_exists(login_created_at, :now) REMOVE login_busy_until",
            "login_attempt = :attempt",
            {":now": utc_now(), ":attempt": attempt},
        )

    def abandon_login_change(self, patient: dict, attempt: str) -> None:
        """This request failed and does nothing more, so the next one need not wait for the lease."""
        self._update_login(
            patient, "REMOVE login_busy_until", "login_attempt = :attempt", {":attempt": attempt}
        )

    def _update_login(self, patient: dict, expression: str, condition: str, values: dict) -> bool:
        try:
            self.client.update_item(
                TableName=self._patients,
                Key={key: patient[key] for key in ("therapist_id", "patient_id")},
                UpdateExpression=expression,
                ConditionExpression=condition,
                ExpressionAttributeValues=values,
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    # --- notes: PK patient_id, SK created_at#note_id (attribute "sk") --------------------

    def put_note(self, item: dict) -> None:
        self.client.put_item(TableName=self._notes, Item=item)

    def put_audio_note(self, therapist_id: str, item: dict) -> None:
        """Writes the note only if both sides consent to its appointment at that moment."""
        put = {"Put": {"TableName": self._notes, "Item": item}}
        self._write_if_consented(therapist_id, item["patient_id"], item["appointment_id"], put)

    def confirm_recording(self, therapist_id: str, note: dict, changes: dict) -> bool:
        """Moves an uploaded recording on and locks its appointment, in one transaction.

        409 without both consents. False if the note is no longer `uploaded`.
        """
        update = {"Update": self._note_update(note, "uploaded", changes, None, ())}
        try:
            self._write_if_consented(
                therapist_id, note["patient_id"], note["appointment_id"], update, lock=True
            )
        except self.client.exceptions.TransactionCanceledException as exc:
            codes = [reason["Code"] for reason in exc.response["CancellationReasons"]]
            if codes != ["None", "ConditionalCheckFailed"]:
                raise
            return False
        return True

    def update_recording(
        self,
        note: dict,
        changes: dict,
        match: dict | None = None,
        remove: tuple | list = (),
        absent: tuple | list = (),
    ) -> bool:
        """Every move after the upload is confirmed, and the move to withdrawn.

        False if the note is no longer in the status it was read in, or no longer has `match`,
        or has any attribute named in `absent`.
        """
        update = self._note_update(note, note["status"], changes, match, remove, absent)
        try:
            self.client.update_item(**update)
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def mark_for_cleanup(self, note: dict) -> bool:
        """Withdraws an unconfirmed recording and hands its file to the poller to delete.

        False if the note is no longer in the status it was read in.
        """
        changes = {"status": "withdrawn", "cleanup_pending": True, "processing": PROCESSING}
        return self.update_recording(note, changes)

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
        self,
        note: dict,
        status: str,
        changes: dict,
        match: dict | None,
        remove: tuple | list,
        absent: tuple | list = (),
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
                [
                    "#status = :from",
                    *(f"#{name} = :match_{name}" for name in match),
                    *(f"attribute_not_exists(#{name})" for name in absent),
                ]
            ),
            "ExpressionAttributeNames": {
                f"#{name}": name for name in ["status", *changes, *match, *remove, *absent]
            },
            "ExpressionAttributeValues": {
                ":from": status,
                **{f":{name}": value for name, value in changes.items()},
                **{f":match_{name}": value for name, value in match.items()},
            },
        }

    def _write_if_consented(
        self, therapist_id: str, patient_id: str, slot_id: str, write: dict, lock: bool = False
    ) -> None:
        """One write in a transaction that requires both consents to the appointment.

        With `lock`, the same transaction locks the appointment's consents.
        """
        gate = {
            "TableName": self._patients,
            "Key": {"therapist_id": therapist_id, "patient_id": patient_id},
            "ConditionExpression": "#consents.#slot.#patient = :yes"
            " AND #consents.#slot.#therapist = :yes",
            "ExpressionAttributeNames": {
                "#consents": "consents",
                "#slot": slot_id,
                "#patient": "patient",
                "#therapist": "therapist",
            },
            "ExpressionAttributeValues": {":yes": True},
        }
        kind = "ConditionCheck"
        if lock:
            kind = "Update"
            gate["UpdateExpression"] = "SET #consents.#slot.#locked = :yes"
            gate["ExpressionAttributeNames"]["#locked"] = "locked"
        try:
            self.client.transact_write_items(TransactItems=[{kind: gate}, write])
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
        """Every note of the patient that has not been deleted, whatever its status."""
        items = self._query(self._notes, "patient_id", patient_id)
        return [item for item in items if "deleted_at" not in item]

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

    def edit_written_note(self, note: dict, changes: dict) -> dict | None:
        """Changes the text and homework of an approved written note. None if it is not one now."""
        now = utc_now()
        try:
            response = self.client.update_item(
                TableName=self._notes,
                Key={"patient_id": note["patient_id"], "sk": note["sk"]},
                UpdateExpression="SET #text = :text, #homework = :homework, #edited_at = :now,"
                " #updated_at = :now",
                ConditionExpression="#type = :written AND #status = :approved"
                " AND attribute_not_exists(#deleted_at)",
                ExpressionAttributeNames={
                    "#text": "text",
                    "#homework": "homework",
                    "#edited_at": "edited_at",
                    "#updated_at": "updated_at",
                    "#type": "type",
                    "#status": "status",
                    "#deleted_at": "deleted_at",
                },
                ExpressionAttributeValues={
                    ":text": changes["text"],
                    ":homework": changes["homework"],
                    ":now": now,
                    ":written": "written",
                    ":approved": "approved",
                },
                ReturnValues="ALL_NEW",
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return None
        return response["Attributes"]

    def delete_written(self, note: dict) -> bool:
        """Deletes a written note, which has no files. False if it is no longer deletable."""
        try:
            self.client.delete_item(
                TableName=self._notes,
                Key={"patient_id": note["patient_id"], "sk": note["sk"]},
                ConditionExpression="attribute_exists(sk) AND NOT (#status IN (:u, :t, :s))",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={
                    ":u": "uploaded",
                    ":t": "transcribing",
                    ":s": "summarizing",
                },
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def mark_deleted(self, note: dict) -> bool:
        """Hides a note with files and hands it to the poller, which deletes the files and the row.

        False if it is in progress, or already marked, or gone.
        """
        try:
            self.client.update_item(
                TableName=self._notes,
                Key={"patient_id": note["patient_id"], "sk": note["sk"]},
                UpdateExpression="SET #deleted_at = :now, #updated_at = :now,"
                " #cleanup_pending = :yes, #processing = :processing",
                ConditionExpression="attribute_exists(sk) AND attribute_not_exists(#deleted_at)"
                " AND NOT (#status IN (:u, :t, :s))",
                ExpressionAttributeNames={
                    "#deleted_at": "deleted_at",
                    "#updated_at": "updated_at",
                    "#cleanup_pending": "cleanup_pending",
                    "#processing": "processing",
                    "#status": "status",
                },
                ExpressionAttributeValues={
                    ":now": utc_now(),
                    ":yes": True,
                    ":processing": PROCESSING,
                    ":u": "uploaded",
                    ":t": "transcribing",
                    ":s": "summarizing",
                },
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def remove_deleted(self, note: dict) -> None:
        """The last step of a deletion, once the files are gone. Only the poller calls it, for a
        note it read as marked deleted; that mark is never removed."""
        self.client.delete_item(
            TableName=self._notes, Key={"patient_id": note["patient_id"], "sk": note["sk"]}
        )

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
