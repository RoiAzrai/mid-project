// Every message the user sees about a failure, in one place. Screens pass their own text for
// the cases that need it (for example a 409 when a slot was just taken).
import type { ApiErrorKind } from "./api/client";

export const LOGIN_ERRORS = [
  "missing-credentials",
  "invalid-credentials",
  "locked",
  "login-unavailable",
  // The steps after the password (AUTH_MODE=cognito).
  "passwords-differ",
  "weak-password",
  "password-used",
  "missing-code",
  "wrong-code",
  "step-expired",
] as const;
export type LoginError = (typeof LOGIN_ERRORS)[number];
export type MessageKey = ApiErrorKind | LoginError | "expired";

const MESSAGES: Record<MessageKey, string> = {
  unauthorized: "פג תוקף הכניסה. יש להיכנס שוב.",
  expired: "פג תוקף הכניסה. יש להיכנס שוב.",
  forbidden: "אין לך הרשאה לפעולה הזו.",
  "not-found": "הפריט המבוקש לא נמצא.",
  conflict: "הפעולה מתנגשת עם מצב קיים. רעננו את הדף ונסו שוב.",
  "invalid-input": "חלק מהפרטים שהוזנו אינם תקינים.",
  failed: "השירות נכשל בטיפול בבקשה. נסו שוב.",
  timeout: "השירות לא הגיב בזמן. נסו שוב.",
  unavailable: "השירות אינו זמין כרגע. נסו שוב בעוד רגע.",
  "bad-response": "התקבלה תשובה לא צפויה מהשירות.",
  "missing-credentials": "יש למלא שם משתמש וסיסמה.",
  // The same text for a wrong password and an unknown user: it never tells which.
  "invalid-credentials": "שם המשתמש או הסיסמה שגויים.",
  locked: "יותר מדי ניסיונות כניסה. המתינו כמה דקות ונסו שוב.",
  "login-unavailable": "הכניסה אינה זמינה כרגע. נסו שוב בעוד רגע.",
  "passwords-differ": "שתי הסיסמאות אינן זהות.",
  "weak-password": "הסיסמה אינה עומדת בכל הכללים. בחרו סיסמה אחרת.",
  "password-used": "כבר השתמשת בסיסמה הזו. בחרו סיסמה אחרת.",
  "missing-code": "יש להזין קוד בן 6 ספרות.",
  "wrong-code": "הקוד שגוי או שכבר התחלף. הזינו את הקוד שמוצג עכשיו באפליקציה.",
  "step-expired": "הכניסה הקודמת לא הושלמה וכבר אינה פעילה. יש להיכנס שוב.",
};

const GENERIC = "אירעה שגיאה. נסו שוב.";

export function messageFor(key: string | undefined, overrides: Partial<Record<MessageKey, string>> = {}): string {
  if (key === undefined || !Object.hasOwn(MESSAGES, key)) return GENERIC;
  return overrides[key as MessageKey] ?? MESSAGES[key as MessageKey];
}
