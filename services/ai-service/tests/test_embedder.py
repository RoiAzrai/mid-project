import io
import json

import pytest
from botocore.exceptions import ClientError

from config import get_settings
from embedder import Embedder, EmbeddingError

MODEL_ID = "test.embedding-model-v2:0"


class FakeRuntime:
    """Stands in for the bedrock-runtime client. `answer` is a body, or an exception to raise."""

    def __init__(self, answer):
        self.answer = answer
        self.calls: list[dict] = []

    def invoke_model(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.answer, Exception):
            raise self.answer
        return {"body": io.BytesIO(self.answer)}


@pytest.fixture(autouse=True)
def embedding_env(monkeypatch):
    monkeypatch.setenv("AWS_REGION", "us-east-1")
    monkeypatch.setenv("BEDROCK_EMBEDDING_MODEL_ID", MODEL_ID)
    monkeypatch.setenv("EMBEDDING_DIMENSIONS", "2")


def test_embed_calls_the_configured_model():
    runtime = FakeRuntime(b'{"embedding": [0.5, -0.25], "inputTextTokenCount": 3}')

    assert Embedder(get_settings(), runtime).embed("טקסט") == [0.5, -0.25]

    [call] = runtime.calls
    assert call["modelId"] == MODEL_ID
    assert json.loads(call["body"]) == {"inputText": "טקסט"}


@pytest.mark.parametrize(
    "answer",
    [
        ClientError({"Error": {"Code": "ThrottlingException", "Message": "x"}}, "InvokeModel"),
        b"not json",
        b"{}",
        b'{"embedding": []}',
        b'{"embedding": ["a"]}',
    ],
)
def test_a_failed_or_unusable_answer_is_an_embedding_error(answer):
    with pytest.raises(EmbeddingError):
        Embedder(get_settings(), FakeRuntime(answer)).embed("טקסט")


@pytest.mark.parametrize("answer", [b'{"embedding": [1]}', b'{"embedding": [1, 2, 3]}'])
def test_a_vector_of_another_length_is_an_embedding_error(answer):
    with pytest.raises(EmbeddingError, match="DimensionMismatch"):
        Embedder(get_settings(), FakeRuntime(answer)).embed("טקסט")


@pytest.mark.parametrize("missing", ["AWS_REGION", "BEDROCK_EMBEDDING_MODEL_ID"])
def test_missing_setting_fails_the_call_not_the_start(monkeypatch, missing):
    monkeypatch.delenv(missing)
    runtime = FakeRuntime(b'{"embedding": [1]}')
    embedder = Embedder(get_settings(), runtime)

    with pytest.raises(EmbeddingError):
        embedder.embed("טקסט")
    assert runtime.calls == []


def test_the_real_client_uses_the_bedrock_timeout_and_one_attempt(monkeypatch):
    monkeypatch.setenv("BEDROCK_TIMEOUT_SECONDS", "7")

    config = Embedder(get_settings()).client.meta.config

    assert (config.connect_timeout, config.read_timeout) == (7, 7)
    assert config.retries["total_max_attempts"] == 1
