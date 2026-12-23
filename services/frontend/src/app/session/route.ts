// Whether this browser still holds a therapist session, for the chat to ask after a failed request: the
// proxy refuses a server action before it runs, so the failure itself does not say. Outside the proxy's
// matcher, so it answers without a session. A status and nothing else.
import { cookies } from "next/headers";

import { getConfig } from "../../lib/config";
import { SESSION_COOKIE, settingsFrom, verifyToken } from "../../lib/tokens";

export async function GET(): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const therapist = verifyToken(token, settingsFrom(getConfig()))?.role === "therapist";
  return new Response(null, { status: therapist ? 204 : 401, headers: { "Cache-Control": "no-store" } });
}
