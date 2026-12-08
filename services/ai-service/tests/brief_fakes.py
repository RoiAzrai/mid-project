"""A fake model and records client for the brief graph tests. All content is fictional."""

import copy
from pathlib import Path

from rag_fakes import FakeEmbedder

from brief_graph import BriefGraph
from brief_writer import BriefWriter
from config import get_settings
from rag_index import HandbookIndex, PatientRecordsIndex
from records_client import Note, Patient

TOKEN = "caller-token-never-log"
BRIEF_ENV = {"AWS_REGION": "us-east-1", "BEDROCK_CHAT_MODEL_ID": "test.chat-model-v1:0"}
HANDBOOK = (
    "---\ndoc_id: sample\ntitle: נוהל לדוגמה\nversion: 2.1\n---\n"
    "## לפני הפגישה\nקוראים את הסיכום האחרון.\n"
)


def sentence(text: str = "המטופל/ת דיווח/ה על שינה קצרה.", *source_ids: str) -> dict:
    return {"text": text, "source_ids": list(source_ids)}


def draft(record_sentences: list | None = None, suggestions: list | None = None) -> dict:
    return {
        "record_sentences": [sentence("משפט מהרשומה", "r1")]
        if record_sentences is None
        else record_sentences,
        "suggestions": suggestions or [],
    }


def tool_response(tool_input, *, stop_reason="tool_use", name="record_brief") -> dict:
    return {
        "output": {
            "message": {
                "role": "assistant",
                "content": [
                    {"toolUse": {"toolUseId": "t1", "name": name, "input": copy.deepcopy(tool_input)}}
                ],
            }
        },
        "stopReason": stop_reason,
        "usage": {"inputTokens": 10, "outputTokens": 5, "totalTokens": 15},
    }


class FakeModel:
    """The bedrock-runtime client. Answers in order, then repeats the last answer.

    An answer is a draft (the tool input), a whole response, or an exception to raise.
    """

    def __init__(self, *answers):
        self.answers = list(answers) or [draft()]
        self.calls: list[dict] = []

    def converse(self, **kwargs):
        self.calls.append(copy.deepcopy(kwargs))
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer if "stopReason" in answer else tool_response(answer)

    def prompt(self, call: int = 0) -> str:
        """The text of the first user message."""
        return self.calls[call]["messages"][0]["content"][0]["text"]


class FakeRecords:
    def __init__(self, notes: list[Note], focus_topics: list[str] | None = None):
        self.notes = notes
        self.focus_topics = focus_topics or []
        self.error: Exception | None = None
        self.calls: list[tuple[str, str, str]] = []
        self.saved: list[dict] = []

    def _call(self, method: str, token: str, patient_id: str) -> None:
        self.calls.append((method, token, patient_id))
        if self.error:
            raise self.error

    def get_patient(self, token: str, patient_id: str) -> Patient:
        self._call("get_patient", token, patient_id)
        return Patient(patient_id=patient_id, focus_topics=self.focus_topics)

    def list_notes(self, token: str, patient_id: str) -> list[Note]:
        self._call("list_notes", token, patient_id)
        return self.notes

    def save_brief(self, token: str, patient_id: str, brief: dict) -> None:
        self._call("save_brief", token, patient_id)
        self.saved.append(brief)


class Setup:
    """A brief graph with the real index and writer around the three fakes."""

    def __init__(
        self,
        directory: Path,
        notes: list[Note],
        *,
        answers: tuple = (),
        handbook: str = HANDBOOK,
        focus_topics: list[str] | None = None,
        embedder: FakeEmbedder | None = None,
    ):
        (directory / "sample.md").write_text(handbook, encoding="utf-8")
        settings = get_settings()
        self.model = FakeModel(*answers)
        self.embedder = embedder or FakeEmbedder()
        self.records = FakeRecords(notes, focus_topics)
        self.graph = BriefGraph(
            settings,
            self.records,
            PatientRecordsIndex(settings, self.embedder),
            HandbookIndex(settings, self.embedder, directory),
            BriefWriter(settings, self.model),
        )

    def run(self, patient_id: str = "P1", token: str = TOKEN):
        return self.graph.run(token, patient_id)
