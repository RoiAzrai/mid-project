// Whose session this browser holds, for the chat to ask: whether it is still the conversation's therapist. A
// plain request, so it does not wait behind a server action, and outside the proxy's matcher, so it answers
// without a session. A status and nothing else: 204 that therapist, 401 no therapist session, 403 another one.
// 503: the session cannot be checked now (cognito mode).
import { cookies } from "next/headers";

import { KeysUnavailableError } from "../../lib/cognito-token";
import { getConfig } from "../../lib/config";
import { readSession, sessionCookie } from "../../lib/read-session";
import { SESSION_OWNER_HEADER } from "../../lib/routes";
import type { Session } from "../../lib/tokens";

export async function GET(request: Request): Promise<Response> {
  const jar = await cookies();
  const config = getConfig();
  const token = jar.get(sessionCookie(config))?.value;
  const headers = { "Cache-Control": "no-store" };
  let session: Session | null;
  try {
    session = await readSession(token, config);
  } catch (error) {
    if (!(error instanceof KeysUnavailableError)) throw error;
    return new Response(null, { status: 503, headers });
  }
  const status =
    session?.role !== "therapist" ? 401 : request.headers.get(SESSION_OWNER_HEADER) === encodeURIComponent(session.therapistId) ? 204 : 403;
  return new Response(null, { status, headers });
}
