// Chooses screens by role. It does not grant access to data: the services check every
// request themselves (NFR1).
import { NextResponse, type NextRequest } from "next/server";

import { getConfig } from "./lib/config";
import { HOME } from "./lib/routes";
import { SESSION_COOKIE, settingsFrom, verifyToken, type Role } from "./lib/tokens";

function areaOf(path: string): Role | null {
  for (const role of ["therapist", "patient"] as const) {
    if (path === `/${role}` || path.startsWith(`/${role}/`)) return role;
  }
  return null;
}

export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname === "/") {
    const visitor = verifyToken(request.cookies.get(SESSION_COOKIE)?.value, settingsFrom(getConfig()));
    return NextResponse.redirect(new URL(visitor ? HOME[visitor.role] : "/login", request.url));
  }
  const area = areaOf(request.nextUrl.pathname);
  if (!area) return NextResponse.next();

  const session = verifyToken(request.cookies.get(SESSION_COOKIE)?.value, settingsFrom(getConfig()));
  if (!session) return NextResponse.redirect(new URL("/login", request.url));
  if (session.role !== area) return NextResponse.redirect(new URL(HOME[session.role], request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/therapist/:path*", "/patient/:path*"],
};
