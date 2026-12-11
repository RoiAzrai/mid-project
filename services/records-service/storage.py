"""S3 access. records-service is the only service that manages S3 files."""

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from config import Settings


class Storage:
    def __init__(self, settings: Settings):
        self.client = boto3.client(
            "s3", region_name=settings.aws_region, config=Config(signature_version="s3v4")
        )
        self.bucket = settings.files_bucket
        self._ttl = settings.upload_url_ttl_seconds
        self._download_ttl = settings.download_url_ttl_seconds

    def upload_form(
        self,
        key: str,
        content_type: str,
        max_bytes: int,
        metadata: dict[str, str] | None = None,
        disposition: str | None = None,
    ) -> dict:
        """A presigned POST that accepts only this key, this content type, these metadata values and
        1..max_bytes. The metadata is part of the signed policy: the browser cannot change it. A given
        disposition is stored with the object, so a download is an attachment."""
        fields = {"Content-Type": content_type, **{f"x-amz-meta-{k}": v for k, v in (metadata or {}).items()}}
        if disposition is not None:
            fields["Content-Disposition"] = disposition
        return self.client.generate_presigned_post(
            self.bucket,
            key,
            Fields=fields,
            Conditions=[
                *({k: v} for k, v in fields.items()),
                ["content-length-range", 1, max_bytes],
            ],
            ExpiresIn=self._ttl,
        )

    def list_keys(self, prefix: str) -> list[str]:
        keys: list[str] = []
        for page in self.client.get_paginator("list_objects_v2").paginate(
            Bucket=self.bucket, Prefix=prefix
        ):
            keys += [item["Key"] for item in page.get("Contents", [])]
        return keys

    def head(self, key: str) -> dict | None:
        """Size, time, content type and the user metadata of one object, or None when it is not there."""
        try:
            found = self.client.head_object(Bucket=self.bucket, Key=key)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "404":
                raise
            return None
        return {
            "size": found["ContentLength"],
            "modified": found["LastModified"],
            "content_type": found.get("ContentType", ""),
            "metadata": found.get("Metadata", {}),
        }

    def download_url(
        self,
        key: str,
        *,
        content_type: str | None = None,
        disposition: str | None = None,
    ) -> str:
        """A presigned GET for this one object. The response headers are set only when given."""
        params: dict[str, str] = {"Bucket": self.bucket, "Key": key}
        if content_type is not None:
            params["ResponseContentType"] = content_type
        if disposition is not None:
            params["ResponseContentDisposition"] = disposition
        return self.client.generate_presigned_url(
            "get_object",
            Params=params,
            ExpiresIn=self._download_ttl,
        )

    def read(self, key: str) -> bytes | None:
        try:
            return self.client.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        except self.client.exceptions.NoSuchKey:
            return None

    def write(self, key: str, data: bytes, content_type: str) -> None:
        """Stores a file that this service made (the extracted text of a PDF)."""
        self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type)

    def delete(self, key: str) -> None:
        """Succeeds also when there is no such object."""
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "404":
                raise
            return False
        return True
