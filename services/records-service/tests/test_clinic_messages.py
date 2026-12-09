"""The ai-service refusal messages are copied here (services never import each other). This test
fails when one side changes and the other does not: every copy must still appear in ai-service."""

import ast
from pathlib import Path

import clinic_messages as messages

AI_SOURCE = Path(__file__).resolve().parents[2] / "ai-service"


def ai_strings() -> set[str]:
    """Every string literal in ai-service's code, decoded (so escaped quotes compare equal)."""
    found: set[str] = set()
    for path in AI_SOURCE.rglob("*.py"):
        if "tests" in path.parts or ".venv" in path.parts:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                found.add(node.value)
    return found


def test_every_copied_ai_message_still_appears_in_ai_service():
    missing = [text for text in messages.AI_REJECTIONS if text not in ai_strings()]
    assert missing == []
