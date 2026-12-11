"""The numbers written in a text, for the brief's source check. Nothing here logs.

A number is a run of digits, with its decimal point, comma or colon ("4.5", "23:30"), or a
Hebrew number word. A word is taken as written: "ארבע", "ארבעה" and "4" are three different forms.
"אחד" and "אחת" are left out, and so are "שנים" (mostly "years"), ordinals ("שלישי"), fractions
("חצי") and duals ("שעתיים").
"""

import re

NUMBER_WORDS = """
אפס
שניים שתיים שתים שני שתי
שלוש שלושה שלושת
ארבע ארבעה ארבעת
חמש חמישה חמשה חמשת
שש שישה ששה ששת
שבע שבעה שבעת
שמונה שמונת
תשע תשעה תשעת
עשר עשרה עשרת
עשרים שלושים ארבעים חמישים שישים ששים שבעים שמונים תשעים
מאה מאתיים מאות
אלף אלפיים אלפים
""".split()

_DIGITS = r"\d+(?:[.,:]\d+)*"
# A whole Hebrew word, after up to three attached prefix letters ("וכשלוש"). A hyphen is not a
# letter, so "כ-ארבע" and "חמש-שש" need nothing more.
_WORD = rf"(?<![א-ת])[והלבמשכ]{{0,3}}({'|'.join(NUMBER_WORDS)})(?![א-ת])"
_NUMBER = re.compile(rf"({_DIGITS})|{_WORD}")


def numbers_in(text: str) -> list[str]:
    """Each number as written, without its prefix letters, in order and once."""
    return list(dict.fromkeys(digits or word for digits, word in _NUMBER.findall(text)))
