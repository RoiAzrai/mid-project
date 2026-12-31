// The rules of a new password in Cognito mode, for the screen and for a check before Cognito's own. They are
// Cognito's default policy; the user pool (docs/cognito-plan.md, PR 6) must be created with the same one.
const SYMBOLS = "^$*.[]{}()?\"!@#%&/\\,><':;|_~`=+-";

export const PASSWORD_RULES = ["8 תווים לפחות", "אות גדולה באנגלית (A-Z)", "אות קטנה באנגלית (a-z)", "ספרה", "סימן, למשל ! או ?"];

export function followsPasswordRules(password: string): boolean {
  return (
    password.length >= 8 &&
    password.length <= 256 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /[0-9]/.test(password) &&
    [...password].some((char) => SYMBOLS.includes(char)) &&
    password === password.trim()
  );
}
