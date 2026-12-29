import { describe, expect, it } from "vitest";

import { withQuestionMark } from "./question-mark";

const OPENERS = ["האם", "מה", "מי", "מתי", "איך", "למה", "מדוע", "כמה", "איפה", "היכן", "איזה", "איזו", "אילו", "לאן", "מאיפה", "מהי", "מהו", "מיהו"];

describe("a dictated question gets a question mark", () => {
  it.each(OPENERS.flatMap((word) => [word, `ו${word}`]))("test_opener_%s", (word) => {
    expect(withQuestionMark(`${word} נקבע היום`)).toBe(`${word} נקבע היום?`);
  });

  it("also when the opener is the whole text, or a comma follows it", () => {
    expect(withQuestionMark("למה")).toBe("למה?");
    expect(withQuestionMark("למה, בעצם")).toBe("למה, בעצם?");
  });

  it.each(["מה שלומך", "מה שלום דנה", "מה שלומה היום", "מי שם", "מה שם המטופל", "כמה שעות נשארו", "כמה שיחות היו השבוע", "כמה שבועות עברו", "כמה שנים הטיפול נמשך"])(
    "test_a_word_that_only_starts_with_shin_is_still_a_question: %s",
    (text) => expect(withQuestionMark(text)).toBe(`${text}?`),
  );

  it.each([
    "מי שלח את ההודעה", "מתי שלחתי את הסיכום", "לאן שלחנו את הסיכום", "איך שולחים סיכום", "מי שילם על הפגישה", "מי שכח להגיע",
    "איפה שמרתי את הסיכום", "איפה שמור הסיכום", "מי שינה את התור", "מתי שוחחנו לאחרונה", "מה שמו של המטופל", "מה שמה של המטופלת",
    "מה שונה הפעם", "כמה שאלות נשארו", "כמה שיעורי בית נתתי", "כמה שלבים יש בטיפול", "כמה שקלים עולה פגישה", "כמה שינה חסרה לו",
  ])("test_a_common_word_with_its_own_shin_is_still_a_question: %s", (text) => expect(withQuestionMark(text)).toBe(`${text}?`));

  it.each(["למה שלא נדחה את הפגישה", "איזה שיעורי בית נתתי", "האם שלחתי סיכום"])("test_these_openers_have_no_that_form: %s", (text) =>
    expect(withQuestionMark(text)).toBe(`${text}?`),
  );
});

describe("text that is not a question stays as it is", () => {
  it.each(["מה שחשוב לי זה", "ומה שחשוב לי זה לישון", "מי שמגיע מאוחר מחכה", "כמה שזה קשה", "איך שהוא נכנס הוא התיישב", "מתי שנוח לך", "איפה שקבענו", "היכן שנפגשנו", "לאן שתרצה", "מאיפה שהפסקנו"])(
    "test_opener_with_that_is_not_a_question: %s",
    (text) => expect(withQuestionMark(text)).toBe(text),
  );

  it.each(["מהר מאוד", "מיכל ביטלה", "כמהים לשקט", "מהפגישה האחרונה", "מהירות התגובה השתפרה", "מהומה בבית", "איכשהו הסתדר", "וכמהה לשקט", "אני רוצה לקבוע פגישה", "ו", ""])("test_only_a_whole_first_word_counts: %s", (text) =>
    expect(withQuestionMark(text)).toBe(text),
  );

  it.each(["מה שלומך?", "מה קרה.", "מה קרה!", "מה קרה,", "מה קרה:", "מה קרה…", 'מה זה "חרדה"'])("test_text_that_ends_with_punctuation_is_not_changed: %s", (text) =>
    expect(withQuestionMark(text)).toBe(text),
  );
});

// Accepted misses, written down so that a change in them is seen.
describe("known misses of the rule", () => {
  it.each(["איזה יופי", "מה פתאום", "כמה ימים אחר כך הוא חזר", "אילו ידעתי הייתי בא", "מה קרה אני חושב שהוא עצוב", "איך הוא מרגיש חשוב לי"])("gets a mark it should not: %s", (text) =>
    expect(withQuestionMark(text)).toBe(`${text}?`),
  );
  it.each(["יש לי פגישה מחר", "אז מה עושים", "שלום מה שלומך", "עם מי הפגישה הבאה", "באיזה יום הפגישה", "איך שירה מרגישה", "מה שרה סיפרה", "כמה זה 20%"])("gets no mark though it may be a question: %s", (text) =>
    expect(withQuestionMark(text)).toBe(text),
  );
});
