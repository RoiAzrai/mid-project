// A question mark for dictated Hebrew questions: the browser's speech recognition gives no punctuation.
// A small rule on the first word, not grammar: its known misses are listed in question-mark.test.ts.

/** Text whose first word is a question word, also with a leading vav. */
const OPENER = /^ו?(?:האם|מה|מי|מתי|איך|למה|מדוע|כמה|איפה|היכן|איזה|איזו|אילו|לאן|מאיפה|מהי|מהו|מיהו)(?=[\s,]|$)/;

/** Common words with a shin of their own, so "מי שלח" is a question. A name ("איך שירה") is a known miss. */
const OWN_SHIN = [
  "שלום|שלומ(?:ך|ו|ה|י|כם|כן|ם|ן|נו)|שם|שמ(?:ך|ו|ה|ם)",
  "שעות|שבועות|שנה|שנים|שניות|שיחות|שאלות|שיעורים|שיעורי|שלבים|שקל|שקלים|שינה",
  "שלח(?:תי|ת|נו|ה|ו)?|שולח(?:ת|ים|ות)?|שילמ(?:תי|ת|נו|ה|ו)|שילם|שמר(?:תי|ת|נו|ה|ו)?|שמור(?:ה|ים|ות)?|שכח(?:תי|ת|נו|ה|ו)?",
  "שינ(?:יתי|ית|ינו|תה|ו)|שוחח(?:תי|ת|נו|ה|ו)?|שונה|שווה",
].join("|");

/** "מה שחשוב לי": a word with the prefix "that" after the opener, so not a question. */
const THAT = new RegExp(`^ו?(?:מה|מי|מתי|איך|כמה|איפה|היכן|לאן|מאיפה)\\s+(?!(?:${OWN_SHIN})(?:[\\s,]|$))ש`);

/** The text with "?" at its end when it reads as a question and has no punctuation there. */
export function withQuestionMark(text: string): string {
  return OPENER.test(text) && !THAT.test(text) && !/\p{P}$/u.test(text) ? `${text}?` : text;
}
