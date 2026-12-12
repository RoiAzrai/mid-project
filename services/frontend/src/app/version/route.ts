// The build of the running server, for an open tab to notice a deploy (components/VersionWatch.tsx).
// Outside the proxy's matcher, so it answers without a session. It says nothing but the version.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json({ v: process.env.NEXT_PUBLIC_BUILD_SHA ?? null }, { headers: { "Cache-Control": "no-store" } });
}
