// ai-service endpoints used by the screens. Server-side only, with the therapist's own token.
import { callService } from "./client";
import { Brief } from "./schemas";

/** Writes a new brief and saves it. It can take long, and it is never retried here. */
export const createBrief = (token: string, patientId: string) =>
  callService("ai", `/patients/${encodeURIComponent(patientId)}/brief`, { token, method: "POST", schema: Brief });
