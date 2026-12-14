// The one way the Next server calls a service. Server-side only: it holds the user's token.
import type { z } from "zod";

import { getConfig } from "../config";

export type Service = "records" | "appointments" | "ai";

export const API_ERROR_KINDS = [
  "unauthorized",
  "forbidden",
  "not-found",
  "conflict",
  "invalid-input",
  "failed",
  "timeout",
  "unavailable",
  "bad-response",
] as const;
export type ApiErrorKind = (typeof API_ERROR_KINDS)[number];

const KIND_BY_STATUS: Record<number, ApiErrorKind> = {
  401: "unauthorized",
  403: "forbidden",
  404: "not-found",
  409: "conflict",
  413: "invalid-input",
  422: "invalid-input",
};

/** A failed service call. The message never holds a response body (it may contain patient text). */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  /** A 422's fixed message from the service, when it sent one. A screen shows it only if it knows it. */
  readonly detail?: string;
  /** A 502 of ai-service's confirm route says whether the note may exist: "unknown" or "not_saved". */
  readonly outcome?: "unknown" | "not_saved";

  constructor(kind: ApiErrorKind, message: string, status?: number, detail?: string, outcome?: "unknown" | "not_saved") {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.detail = detail;
    this.outcome = outcome;
  }
}

type Call<S extends z.ZodType> = {
  token: string;
  schema: S;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
};

export async function callService<S extends z.ZodType>(
  service: Service,
  path: string,
  { token, schema, method = "GET", body }: Call<S>,
): Promise<z.infer<S>> {
  const config = getConfig();
  const base = { records: config.RECORDS_URL, appointments: config.APPOINTMENTS_URL, ai: config.AI_URL }[service];
  const seconds = service === "ai" ? config.AI_TIMEOUT_SECONDS : config.SERVICE_TIMEOUT_SECONDS;
  const what = `${service} ${method}`;
  if (!base) throw new ApiError("unavailable", `${what}: not configured`);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(seconds * 1000),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === "TimeoutError";
    throw new ApiError(timedOut ? "timeout" : "unavailable", `${what}: ${timedOut ? "timed out" : "unreachable"}`);
  }

  if (!response.ok) {
    const kind = KIND_BY_STATUS[response.status] ?? "failed";
    const detail = response.status === 413 || response.status === 422 ? await fixedDetail(response) : undefined;
    const outcome = response.status === 502 ? await fixedOutcome(response) : undefined;
    throw new ApiError(kind, `${what}: HTTP ${response.status}`, response.status, detail, outcome);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ApiError("bad-response", `${what}: the response is not JSON`);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ApiError("bad-response", `${what}: unexpected response shape`);
  return parsed.data;
}

/** Only a string detail is kept: the services send one fixed message for a refusal, never a body. */
async function fixedDetail(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    const detail = typeof body === "object" && body !== null ? (body as { detail?: unknown }).detail : undefined;
    return typeof detail === "string" ? detail : undefined;
  } catch {
    return undefined;
  }
}

/** Only the two known words of a 502's `outcome` are kept. */
async function fixedOutcome(response: Response): Promise<"unknown" | "not_saved" | undefined> {
  try {
    const body: unknown = await response.json();
    const outcome = typeof body === "object" && body !== null ? (body as { outcome?: unknown }).outcome : undefined;
    return outcome === "unknown" || outcome === "not_saved" ? outcome : undefined;
  } catch {
    return undefined;
  }
}
