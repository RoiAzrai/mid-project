"""DynamoDB access for the Appointments table: PK therapist_id, SK start_time.

The index on patient_id (SK start_time) holds only slots that have a patient_id.
"""

import logging
from datetime import UTC, datetime

import boto3
from fastapi import HTTPException

from config import Settings

# botocore's DEBUG log prints request and response bodies, which hold patient ids.
logging.getLogger("botocore").setLevel(logging.INFO)


def utc_text(moment: datetime) -> str:
    """The one stored time format, YYYY-MM-DDTHH:MM:SSZ. It sorts and compares as text."""
    return moment.astimezone(UTC).replace(tzinfo=None).isoformat(timespec="seconds") + "Z"


def utc_now() -> str:
    return utc_text(datetime.now(UTC))


class Database:
    def __init__(self, settings: Settings):
        # The resource's client takes plain Python values and, unlike a Table, is thread-safe.
        self.client = boto3.resource("dynamodb", region_name=settings.aws_region).meta.client
        self._table = settings.appointments_table
        self._patient_index = settings.appointments_patient_index

    # --- reads --------------------------------------------------------------------------

    def get_slot(self, therapist_id: str, start_time: str) -> dict | None:
        key = {"therapist_id": therapist_id, "start_time": start_time}
        return self.client.get_item(TableName=self._table, Key=key, ConsistentRead=True).get("Item")

    def list_slots(self, therapist_id: str, first: str, last: str) -> list[dict]:
        """The therapist's slots that start between first and last, both included."""
        return self._query(
            KeyConditionExpression="therapist_id = :id AND start_time BETWEEN :first AND :last",
            ExpressionAttributeValues={":id": therapist_id, ":first": first, ":last": last},
            ConsistentRead=True,
        )

    def list_patient_slots(self, patient_id: str) -> list[dict]:
        # An index read is eventually consistent; booking and cancelling check the table itself.
        return self._query(
            IndexName=self._patient_index,
            KeyConditionExpression="patient_id = :id",
            ExpressionAttributeValues={":id": patient_id},
        )

    def _query(self, **query) -> list[dict]:
        items: list[dict] = []
        while True:
            page = self.client.query(TableName=self._table, **query)
            items += page["Items"]
            if "LastEvaluatedKey" not in page:
                return items
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    # --- writes: each one is a single conditional write ---------------------------------

    def put_slot(self, item: dict) -> None:
        """Writes a new slot. Only a cancelled slot at the same time may be overwritten."""
        try:
            self.client.put_item(
                TableName=self._table,
                Item=item,
                ConditionExpression="attribute_not_exists(start_time) OR #status = :cancelled",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={":cancelled": "cancelled"},
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            raise HTTPException(409, "A slot already exists at this time") from None

    def set_published(self, therapist_id: str, start_time: str, published: bool) -> dict | None:
        return self._update(
            therapist_id,
            start_time,
            "SET published = :published, updated_at = :now",
            "#status = :free AND start_time > :now",
            {":published": published, ":free": "free"},
        )

    def book(self, therapist_id: str, start_time: str, patient_id: str) -> dict | None:
        return self._update(
            therapist_id,
            start_time,
            "SET #status = :booked, patient_id = :patient, updated_at = :now",
            "#status = :free AND published = :yes AND start_time > :now",
            {":booked": "booked", ":patient": patient_id, ":free": "free", ":yes": True},
        )

    def unbook(self, therapist_id: str, start_time: str, patient_id: str) -> dict | None:
        return self._update(
            therapist_id,
            start_time,
            "SET #status = :free, updated_at = :now REMOVE patient_id",
            "#status = :booked AND patient_id = :patient AND start_time > :now",
            {":free": "free", ":booked": "booked", ":patient": patient_id},
        )

    def withdraw(self, therapist_id: str, start_time: str) -> dict | None:
        # patient_id stays, so a booked patient still sees the appointment, as cancelled.
        return self._update(
            therapist_id,
            start_time,
            "SET #status = :cancelled, updated_at = :now",
            "#status <> :cancelled AND start_time > :now",
            {":cancelled": "cancelled"},
        )

    def _update(
        self, therapist_id: str, start_time: str, update: str, condition: str, values: dict
    ) -> dict | None:
        """The new item, or None if the slot is missing or the condition does not hold."""
        try:
            response = self.client.update_item(
                TableName=self._table,
                Key={"therapist_id": therapist_id, "start_time": start_time},
                UpdateExpression=update,
                # Without the existence check an update would create the item.
                ConditionExpression=f"attribute_exists(start_time) AND {condition}",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={**values, ":now": utc_now()},
                ReturnValues="ALL_NEW",
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return None
        return response["Attributes"]
