// Chooses screens by role. It does not grant access to data: the services check every
// request themselves (NFR1).
import { NextResponse, type NextRequest } from "next/server";

import { KeysUnavailableError } from "./lib/cognito-token";
import { getConfig } from "./lib/config";
import { readSession, sessionCookie } from "./lib/read-session";
import { HOME } from "./lib/routes";
import type { Role, Session } from "./lib/tokens";

function areaOf(path: string): Role | null {
  for (const role of ["therapist", "patient"] as const) {
    if (path === `/${role}` || path.startsWith(`/${role}/`)) return role;
  }
  return null;
}

/** A session that cannot be checked now (cognito mode) opens no screen. */
async function sessionOf(request: NextRequest): Promise<Session | null> {
  try {
    const config = getConfig();
    return await readSession(request.cookies.get(sessionCookie(config))?.value, config);
  } catch (error) {
    if (!(error instanceof KeysUnavailableError)) throw error;
    console.error(`login: ${error.message}`);
    return null;
  }
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (request.nextUrl.pathname === "/") {
    const visitor = await sessionOf(request);
    return NextResponse.redirect(new URL(visitor ? HOME[visitor.role] : "/login", request.url));
  }
  const area = areaOf(request.nextUrl.pathname);
  if (!area) return NextResponse.next();

  const session = await sessionOf(request);
  if (!session) return NextResponse.redirect(new URL("/login", request.url));
  if (session.role !== area) return NextResponse.redirect(new URL(HOME[session.role], request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/therapist/:path*", "/patient/:path*"],
};
