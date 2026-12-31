// The patient's login in Cognito mode: fixed Hebrew texts. No message holds a username, a password or a response body.
import type { ApiErrorKind } from "./api/client";
import type { PatientLogin } from "./api/schemas";
import type { BadgeTone } from "../components/Badge";
import { messageFor } from "./messages.he";
import { THERAPIST_MESSAGES } from "./therapist-text";

/** What the browser gets once, and forgets when the dialog closes. */
export type ShownLogin = { username: string; password: string };

export const LOGIN_STATUS: Record<PatientLogin["status"], { text: string; tone: BadgeTone }> = {
  none: { text: "אין כניסה", tone: "neutral" },
  pending: { text: "ממתינה לכניסה ראשונה", tone: "pending" },
  active: { text: "פעילה", tone: "success" },
};

const RETRY = "הכניסה לא נוצרה. נסו שוב בעוד רגע.";

export function createLoginErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: THERAPIST_MESSAGES.patientMissing,
    conflict: "כבר יש כניסה, או שהיא נוצרת עכשיו בבקשה אחרת. הנתונים עודכנו.",
    failed: RETRY,
    timeout: RETRY,
    unavailable: RETRY,
    "bad-response": RETRY,
  });
}

// The password is changed first, so after a failure the old one may already be off.
const RESET_UNKNOWN = "האיפוס לא הושלם. ייתכן שהסיסמה הקודמת כבר אינה פועלת. אפסו שוב כדי לקבל סיסמה חדשה.";

export function resetLoginErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: THERAPIST_MESSAGES.patientMissing,
    "not-found": "אין כניסה לאיפוס. הנתונים עודכנו.",
    conflict: "הכניסה משתנה עכשיו בבקשה אחרת. נסו שוב בעוד דקה.",
    failed: RESET_UNKNOWN,
    timeout: RESET_UNKNOWN,
    unavailable: RESET_UNKNOWN,
    "bad-response": RESET_UNKNOWN,
  });
}

// Sending again could add the same patient twice.
const ADD_UNKNOWN = "לא קיבלנו אישור שהמטופל/ת נוסף/ה. רעננו את הדף ובדקו ברשימה לפני שמוסיפים שוב.";

export function addPatientErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, { failed: ADD_UNKNOWN, timeout: ADD_UNKNOWN, unavailable: ADD_UNKNOWN, "bad-response": ADD_UNKNOWN });
}
