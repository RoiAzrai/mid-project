"""The brief's number check: a number in a record sentence is written as in a source it cites.
All content is fictional."""

import pytest
from botocore.exceptions import ClientError
from brief_fakes import BRIEF_ENV, Setup, draft, sentence
from rag_fakes import SLEEP, note

# The case seen on the real model: the note has 6, and also a 4 that is about something else.
NOTE_TEXT = f"{SLEEP}: ישנ/ה כ-6 שעות בלילה, והתעוררויות ב-4 מתוך 7 לילות."
WRONG = "המטופל/ת ישנ/ה כ-ארבע שעות בלילה."
RIGHT = "המטופל/ת ישנ/ה כ-6 שעות בלילה."


@pytest.fixture(autouse=True)
def brief_env(monkeypatch):
    for key, value in BRIEF_ENV.items():
        monkeypatch.setenv(key, value)


def answer(*texts: str) -> dict:
    return draft([sentence(text, "r1") for text in texts])


def kept(tmp_path, note_text: str, text: str) -> bool:
    """True when the check keeps a sentence citing a note with this text."""
    brief = Setup(tmp_path, [note(text=f"{SLEEP} {note_text}")], answers=(answer(text),)).run()
    return [item.text for item in brief.record_sentences] == [text]


def retry_text(setup: Setup) -> str:
    return setup.model.calls[1]["messages"][-1]["content"][0]["toolResult"]["content"][0]["text"]


def test_a_number_word_that_is_not_in_the_cited_note_is_retried_then_dropped(tmp_path):
    setup = Setup(tmp_path, [note(text=NOTE_TEXT)], answers=(answer(WRONG, RIGHT),))

    brief = setup.run()

    assert [item.text for item in brief.record_sentences] == [RIGHT]
    assert setup.records.saved == [brief.model_dump()]
    assert len(setup.model.calls) == 2
    assert "record_sentences, משפט 1: מספרים שלא כתובים כך במקורות שצוינו: ארבע" in retry_text(setup)
    assert "משפט 2" not in retry_text(setup)


def test_a_corrected_retry_is_saved(tmp_path):
    setup = Setup(tmp_path, [note(text=NOTE_TEXT)], answers=(answer(WRONG), answer(RIGHT)))

    assert [item.text for item in setup.run().record_sentences] == [RIGHT]


def test_with_every_sentence_wrong_there_is_not_enough_information(tmp_path):
    setup = Setup(tmp_path, [note(text=NOTE_TEXT)], answers=(answer(WRONG),))

    brief = setup.run()

    assert (brief.status, brief.record_sentences) == ("not_enough_information", [])


@pytest.mark.parametrize(
    "in_note,in_sentence",
    [
        ("כ-6 שעות", "כ-6 שעות"),
        ("6 שעות", "כ-6 שעות"),
        ("ארבע פעמים", "כ-ארבע פעמים"),
        ("כ-ארבע פעמים", "ארבע פעמים"),
        ("בארבע לפנות בוקר", "וארבע לפנות בוקר"),
        ("שלוש פעמים", "ושלוש פעמים"),
        ("משש בבוקר", "שש בבוקר"),
        ("חמש-שש שעות", "בין חמש לשש שעות"),
        ("שתי שיחות", "בשתי שיחות"),
        ("עשרים דקות", "כעשרים דקות"),
        ("4.5 שעות", "4.5 שעות"),
        ("בשעה 23:30", "בשעה 23:30"),
        ("אין", "ב-2026-12-01 נרשם קושי"),  # the note's own date
        ("אין", "פעם אחת, יום אחד"),  # אחד and אחת are not checked
        ("אין", "שנים רבות, שבוע, חמישי, רביעית ושעתיים"),  # not number words
    ],
)
def test_a_number_written_as_in_the_note_is_kept(tmp_path, in_note, in_sentence):
    assert kept(tmp_path, in_note, in_sentence)


@pytest.mark.parametrize(
    "in_note,in_sentence",
    [
        ("6 שעות", "4 שעות"),
        ("6 שעות", "שש שעות"),  # right value, another written form
        ("שש שעות", "6 שעות"),
        ("ארבעה לילות", "ארבע לילות"),
        ("16 דקות", "6 דקות"),
        ("4.5 שעות", "5 שעות"),
        ("אין", "ישנ/ה ארבע שעות"),
        ("אין", "כארבע שעות"),
        ("אין", "מ-ארבע"),
        ("אין", "וכשלוש פעמים"),
        ("אין", "עשרים דקות"),
        ("אין", "שתים עשרה פעמים"),
        ("ארבע פעמים", "ארבע עד חמש פעמים"),  # every number, not one of them
        ("אין", "ב-8.12 נרשם קושי"),
    ],
)
def test_a_number_not_written_so_in_the_note_is_dropped(tmp_path, in_note, in_sentence):
    assert not kept(tmp_path, in_note, in_sentence)


def test_only_the_cited_notes_count(tmp_path):
    notes = [note(1, f"{SLEEP} 6 שעות"), note(2, f"{SLEEP} 4 שעות")]
    answers = draft(
        [
            sentence("ישנ/ה 4 שעות.", "r1"),  # 4 is only in r2
            sentence("ישנ/ה 6 שעות.", "r1"),
            sentence("בין 4 ל-6 שעות.", "r1", "r2"),  # each in one of the two
        ]
    )

    brief = Setup(tmp_path, notes, answers=(answers,)).run()

    assert [item.text for item in brief.record_sentences] == ["ישנ/ה 6 שעות.", "בין 4 ל-6 שעות."]


def test_suggestions_are_not_checked(tmp_path):
    suggestion = sentence("לפי הנוהל, אפשר לשאול על שלוש הפגישות.", "h1")
    answers = draft(suggestions=[suggestion])

    brief = Setup(tmp_path, [note()], answers=(answers,)).run()

    assert [item.text for item in brief.suggestions] == [suggestion["text"]]


# The fallback paths: a first draft is saved instead of the retry only if its numbers are right too.

NOTES = [note(1, f"{SLEEP} 6 שעות"), note(2, f"{SLEEP} רגוע")]
MODEL_ERROR = ClientError({"Error": {"Code": "ModelErrorException", "Message": "x"}}, "Converse")


def test_a_first_draft_with_a_wrong_number_is_not_the_fallback_when_the_retry_fails(tmp_path):
    first = draft([sentence("ישנ/ה ארבע שעות.", "r1")])  # also misses the second note
    setup = Setup(tmp_path, NOTES, answers=(first, MODEL_ERROR))

    with pytest.raises(ClientError):
        setup.run()

    assert setup.records.saved == []


def test_a_first_draft_with_a_wrong_number_is_not_kept_over_a_weaker_retry(tmp_path):
    first = draft([sentence("ישנ/ה ארבע שעות.", "r1"), sentence("רגוע.", "r2")])
    retry = draft([sentence("רגוע.", "r2")])

    brief = Setup(tmp_path, NOTES, answers=(first, retry)).run()

    assert [item.text for item in brief.record_sentences] == ["רגוע."]


def test_a_wrong_number_in_the_retry_is_not_saved(tmp_path):
    first = draft([sentence("רגוע.", "r2")])  # valid, but misses the first note
    retry = draft([sentence("רגוע.", "r2"), sentence("ישנ/ה ארבע שעות.", "r1")])

    brief = Setup(tmp_path, NOTES, answers=(first, retry)).run()

    assert [item.text for item in brief.record_sentences] == ["רגוע."]
