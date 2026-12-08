// Next.js runs register() once when the server starts, not during `next build`.
export async function register(): Promise<void> {
  // The Node server only. The import stays inside the check so the edge build never sees process.exit.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { guardStartup } = await import("./lib/startup");
    guardStartup();
  }
}
