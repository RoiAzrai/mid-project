"""Titan Text Embeddings V2 through Bedrock. Nothing here logs, and no error carries the text."""

import json

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from pydantic import BaseModel, Field, ValidationError

from config import Settings


class EmbeddingError(Exception):
    """Not configured, the Bedrock call failed, or its answer has no vector."""


class _Answer(BaseModel):
    embedding: list[float] = Field(min_length=1)


class Embedder:
    def __init__(self, settings: Settings, client=None):
        self.model_id = settings.bedrock_embedding_model_id
        self.dimensions = settings.embedding_dimensions
        self.client = None
        if settings.aws_region and self.model_id:
            self.client = client or boto3.client(
                "bedrock-runtime",
                region_name=settings.aws_region,
                config=Config(
                    connect_timeout=settings.bedrock_timeout_seconds,
                    read_timeout=settings.bedrock_timeout_seconds,
                    retries={"total_max_attempts": 1},
                ),
            )

    def embed(self, text: str) -> list[float]:
        if self.client is None:
            raise EmbeddingError("AWS_REGION or BEDROCK_EMBEDDING_MODEL_ID is not set")
        try:
            response = self.client.invoke_model(
                modelId=self.model_id, body=json.dumps({"inputText": text})
            )
            embedding = _Answer.model_validate_json(response["body"].read()).embedding
        except (BotoCoreError, ClientError, ValidationError) as exc:
            # The original can quote the request or the answer, so only its type goes on.
            raise EmbeddingError(type(exc).__name__) from None
        if len(embedding) != self.dimensions:
            raise EmbeddingError("DimensionMismatch")
        return embedding
