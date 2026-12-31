// The session cookie (M4.1 "Dev login"): set by the login actions, read by layouts and screens.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ApiError } from "./api/client";
import { getConfig } from "./config";
import { readSession, sessionCookie } from "./read-session";
import { SESSION_COOKIE, settingsFrom, signToken, type Identity, type Profile, type Role, type Session } from "./tokens";

export async function startSession(identity: Identity & Profile): Promise<void> {
  const config = getConfig();
  const jar = await cookies();
  jar.set({
    name: SESSION_COOKIE,
    value: signToken(identity, settingsFrom(config)),
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: config.DEV_TOKEN_TTL_MINUTES * 60,
    secure: config.COOKIE_SECURE,
  });
}

/** After the whole Cognito sign-in: the ID token itself is the session, until it expires. */
export async function startCognitoSession({ token, expiresAt }: Session): Promise<void> {
  (await cookies()).set({
    name: sessionCookie(getConfig()),
    value: token,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(expiresAt - Date.now() / 1000),
    secure: getConfig().COOKIE_SECURE,
  });
}

export async function endSession(): Promise<void> {
  const config = getConfig();
  const jar = await cookies();
  if (config.AUTH_MODE === "dev") jar.delete(SESSION_COOKIE);
  else jar.delete({ name: sessionCookie(config), path: "/", secure: true }); // browsers ignore it without these
}

/** A short therapist token for the login screen's patient list. Never stored. */
export function therapistToken(therapistId: string): string {
  return signToken({ role: "therapist", therapistId }, settingsFrom(getConfig()));
}

/** The signed-in user of this role, or a redirect to /login. */
export async function requireSession<R extends Role>(role: R): Promise<Session & { role: R }> {
  // The cookies first: they make the page per-request, and the build, which renders the others, has no settings.
  const jar = await cookies();
  const config = getConfig();
  const session = await readSession(jar.get(sessionCookie(config))?.value, config);
  if (!session || session.role !== role) redirect("/login");
  return session as Session & { role: R };
}

/** Runs service calls with the user's token. A 401 from a service returns the user to /login. */
export async function withSession<R extends Role, T>(role: R, work: (session: Session & { role: R }) => Promise<T>): Promise<T> {
  const session = await requireSession(role);
  try {
    return await work(session);
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") redirect("/login?error=expired");
    throw error;
  }
}
