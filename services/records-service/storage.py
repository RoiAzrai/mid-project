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

    def upload_form(self, key: str, content_type: str, max_bytes: int) -> dict:
        """A presigned POST that accepts only this key, this content type and 1..max_bytes."""
        return self.client.generate_presigned_post(
            self.bucket,
            key,
            Fields={"Content-Type": content_type},
            Conditions=[{"Content-Type": content_type}, ["content-length-range", 1, max_bytes]],
            ExpiresIn=self._ttl,
        )

    def exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "404":
                raise
            return False
        return True
