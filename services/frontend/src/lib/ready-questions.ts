/** Shown in the chat, on its own page and in the window. Each is answered by a tool the
 * assistant already has. "נוהל" makes it search the handbook. */
export const READY_QUESTIONS = [
  "מה היום שלי?",
  "מי המטופל הבא?",
  "אילו סיכומים מהשבוע מחכים לאישור?",
  "מה הנוהל לביטול פגישה?",
];

/** What the chips in the floating window show, in the order of the questions. A tap asks the full question. */
export const READY_LABELS = ["מה היום שלי?", "מי המטופל הבא?", "סיכומים לאישור", "נוהל ביטול"];
export const PATIENT_LABELS = ["תקציר לפגישה", "סקירה כללית", "סיכומים חסרים", "מקורות תיעוד"];

/** On a patient's page: about that patient, with the full name in the question, so the therapist and the assistant
 * mean the same person. Each is answered by a tool that takes a name. */
export const patientQuestions = (name: string) => [
  `תקציר לפני הפגישה עם ${name}`,
  `תן לי סקירה על ${name}`,
  `אילו סיכומים חסרים ל${name}?`,
  `אילו מקורות תיעוד יש ל${name}?`,
];

/** A question the therapist typed on a patient's page: the full name in front, unless it is in the question already.
 * A Hebrew prefix may stand before the name ("לנועה לוי"). For a name of one word only "ל" and "ו", or "שרון" would
 * count as "רון". A longer name ("נועה לוי-כהן") is someone else. */
export function withPatient(question: string, name: string): string {
  const words = name.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const prefix = words.length > 1 ? "[ולבמשהכ]{0,2}" : "[ול]?";
  const named = new RegExp(`(?:^|[^\\p{L}\\p{N}])${prefix}${words.join("\\s+")}(?![-־'׳"״]?[\\p{L}\\p{N}])`, "u");
  return named.test(question) ? question : `על ${name}: ${question}`;
}
