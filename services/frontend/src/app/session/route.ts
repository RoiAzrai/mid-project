// Whose session this browser holds, for the chat to ask: whether it is still the conversation's therapist. A
// plain request, so it does not wait behind a server action, and outside the proxy's matcher, so it answers
// without a session. A status and nothing else: 204 that therapist, 401 no therapist session, 403 another one.
import { cookies } from "next/headers";

import { getConfig } from "../../lib/config";
import { SESSION_OWNER_HEADER } from "../../lib/routes";
import { SESSION_COOKIE, settingsFrom, verifyToken } from "../../lib/tokens";

export async function GET(request: Request): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = verifyToken(token, settingsFrom(getConfig()));
  const status =
    session?.role !== "therapist" ? 401 : request.headers.get(SESSION_OWNER_HEADER) === encodeURIComponent(session.therapistId) ? 204 : 403;
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}
