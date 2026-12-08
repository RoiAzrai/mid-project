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
  422: "invalid-input",
};

/** A failed service call. The message never holds a response body (it may contain patient text). */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

type Call<S extends z.ZodType> = {
  token: string;
  schema: S;
  method?: "GET" | "POST" | "PUT" | "DELETE";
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
    throw new ApiError(kind, `${what}: HTTP ${response.status}`, response.status);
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
