"""The fixed Hebrew messages the browser can see. Nothing here is a service body."""

# ai-service's rejections (422), copied from its handbook_loader.py and handbook_routes.py. A
# message there that is not in this list is shown as GENERIC_REFUSAL, so a change in ai-service
# needs the same change here (tests/test_clinic_messages.py reads both files and checks it).
AI_NO_DOCUMENTS = 'אין מסמכים בנוהלי המרפאה.'
AI_TOO_MANY_FILES = 'יש יותר מסמכים ממה שמותר.'
AI_TOO_MANY_CHUNKS = 'יש יותר סעיפים ממה שמותר בכל הנוהלים יחד.'
AI_FILE_TOO_LARGE = 'המסמך גדול מדי.'
AI_BAD_HEADER = 'הכותרת של המסמך לא תקינה: נדרשים מזהה, כותרת וגרסה.'
AI_NO_HEADER_FIELDS = 'מסמך בלי כותרת חייב לכלול שם, כותרת וגרסה.'
AI_NO_SECTION = 'המסמך חייב להכיל לפחות סעיף אחד. כל סעיף מתחיל בשורה שמתחילה ב-"## " ואחריה שם הסעיף.'
AI_TEXT_OUTSIDE_SECTIONS = 'יש טקסט לפני הסעיף הראשון. כל התוכן צריך להיות בתוך סעיף.'
AI_EMPTY_SECTION = 'יש סעיף בלי שם או בלי תוכן.'
AI_SECTION_TOO_LONG = 'סעיף ארוך מדי. אפשר לפצל אותו לכמה סעיפים.'
AI_SECTION_NAME_TOO_LONG = 'שם הסעיף ארוך מדי.'
AI_DUPLICATE_DOC_ID = 'שני מסמכים נושאים את אותו מזהה.'
AI_INVALID = 'הבקשה לא תקינה.'
AI_REJECTIONS = (
    AI_NO_DOCUMENTS,
    AI_TOO_MANY_FILES,
    AI_TOO_MANY_CHUNKS,
    AI_FILE_TOO_LARGE,
    AI_BAD_HEADER,
    AI_NO_HEADER_FIELDS,
    AI_NO_SECTION,
    AI_TEXT_OUTSIDE_SECTIONS,
    AI_EMPTY_SECTION,
    AI_SECTION_TOO_LONG,
    AI_SECTION_NAME_TOO_LONG,
    AI_DUPLICATE_DOC_ID,
    AI_INVALID,
)

# Records' own messages.
GENERIC_REFUSAL = "המסמך לא נשמר: התוכן שלו לא תקין."
NOT_FOUND = "לא נמצא מסמך כזה."
UPLOAD_NOT_DONE = "ההעלאה לא הושלמה. העלו את הקובץ שוב."
NAME_TAKEN = "כבר יש מסמך בשם הזה."
TOO_MANY_FILES_HERE = "יש כבר מספר המסמכים המרבי. מחקו מסמך לפני שמעלים מסמך חדש."
BAD_NAME = "שם הקובץ חייב להסתיים ב-.md או ב-.txt, בלי / או \\ בשם."
TYPE_MISMATCH = "סוג הקובץ לא מתאים לסיומת שלו."
NOT_TEXT = "הקובץ אינו טקסט בקידוד UTF-8."
FILE_TOO_LARGE_HERE = "המסמך גדול מדי."
NOT_PDF = "הקובץ אינו PDF תקין."
PDF_TOO_LARGE_PREFIX = "הקובץ גדול מדי. המקסימום "
LAST_FILE = "אי אפשר למחוק את המסמך האחרון: צריך להשאיר מסמך אחד לפחות."
INDEX_UNAVAILABLE = "לא הצלחנו לעדכן את מאגר הנוהלים כרגע. נסו שוב מאוחר יותר."
INDEX_STATUS_UNAVAILABLE = "לא הצלחנו לקרוא את מצב מאגר הנוהלים כרגע."


def pdf_too_large(limit_bytes: int) -> str:
    """The 413 text for a PDF over the limit, with the limit in MB (5 for 5 MB, 1.5 for 1.5 MB)."""
    return f"{PDF_TOO_LARGE_PREFIX}{round(limit_bytes / (1024 * 1024), 2):g} MB."
