import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { jsonResponse, TEST_ENV } from "../../test/env";
import { ApiError, callService } from "./client";

const Item = z.object({ id: z.string() });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function failure(call: Promise<unknown>): Promise<ApiError> {
  const error = await call.then(
    () => new Error("no error"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw error;
  return error;
}

describe("callService", () => {
  it("sends the bearer token to the right service and returns the parsed body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: "a", extra: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callService("appointments", "/slots/x", { token: "tok", schema: Item });

    expect(result).toEqual({ id: "a" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://appointments.test:8001/slots/x");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer tok" });
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends a JSON body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: "a" }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await callService("records", "/patients", { token: "tok", method: "POST", body: { a: 1 }, schema: Item });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json" });
    expect(init.body).toBe('{"a":1}');
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not-found"],
    [409, "conflict"],
    [413, "invalid-input"],
    [422, "invalid-input"],
    [500, "failed"],
    [503, "failed"],
  ])("turns HTTP %i into the error kind %s", async (status, kind) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ detail: "patient text" }, status)));
    const error = await failure(callService("records", "/patients", { token: "tok", schema: Item }));
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    // The response body may hold patient text: it is never copied into the error.
    expect(error.message).not.toContain("patient text");
  });

  it("reports a timeout", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")));
    expect((await failure(callService("records", "/patients", { token: "t", schema: Item }))).kind).toBe("timeout");
  });

  it("reports an unreachable service", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect((await failure(callService("records", "/patients", { token: "t", schema: Item }))).kind).toBe("unavailable");
  });

  it("refuses a response that does not match the schema, without a crash", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ id: 7 })));
    expect((await failure(callService("records", "/patients", { token: "t", schema: Item }))).kind).toBe("bad-response");
  });

  it("refuses a body that is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 200 })));
    expect((await failure(callService("records", "/patients", { token: "t", schema: Item }))).kind).toBe("bad-response");
  });

  it("uses SERVICE_TIMEOUT_SECONDS for the request timeout", async () => {
    vi.stubEnv("SERVICE_TIMEOUT_SECONDS", "3");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ id: "a" })));
    await callService("records", "/patients", { token: "t", schema: Item });
    expect(timeout).toHaveBeenCalledWith(3000);
    timeout.mockRestore();
  });
});

describe("calls to ai-service", () => {
  const call = () => callService("ai", "/patients/p/brief", { token: "tok", method: "POST", schema: Item });

  it("uses AI_URL and its own, longer timeout", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ id: "a" }));
    vi.stubGlobal("fetch", fetchMock);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.stubEnv("SERVICE_TIMEOUT_SECONDS", "7");
    vi.stubEnv("AI_TIMEOUT_SECONDS", "90");

    await call();
    await callService("records", "/patients", { token: "tok", schema: Item });

    expect(fetchMock.mock.calls[0][0]).toBe("http://ai.test:8003/patients/p/brief");
    expect(timeout.mock.calls).toEqual([[90_000], [7_000]]);
    timeout.mockRestore();
  });

  it("is unavailable, with no call, while AI_URL is not set", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("AI_URL", undefined);

    expect((await failure(call())).kind).toBe("unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("callService errors", () => {
  // Named: the fixed message of a 422 is kept for the screen; a body of any other error is not.
  it("keeps a 422's string detail, and nothing from another error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse({ detail: "fixed" }, 422)));
    const refused = await failure(callService("records", "/clinic/files", { token: "tok", method: "POST", schema: Item }));
    expect(refused.kind).toBe("invalid-input");
    expect(refused.detail).toBe("fixed");
    expect(refused.message).not.toContain("fixed");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse({ detail: "x" }, 409)));
    const conflict = await failure(callService("records", "/clinic/files", { token: "tok", schema: Item }));
    expect(conflict.detail).toBeUndefined();
  });

  // Named: a 413 (a PDF over its size limit) keeps its fixed message the same way a 422 does.
  it("keeps a 413's string detail for the screen", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse({ detail: "הקובץ גדול מדי. המקסימום 5 MB." }, 413)));
    const tooLarge = await failure(callService("records", "/clinic/files/a.pdf/finished", { token: "tok", method: "POST", schema: Item }));
    expect(tooLarge.kind).toBe("invalid-input");
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.detail).toBe("הקובץ גדול מדי. המקסימום 5 MB.");
  });

  it("keeps no detail when a 422 has no string detail", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("<html>", { status: 422 })));
    const refused = await failure(callService("records", "/clinic/files", { token: "tok", schema: Item }));
    expect(refused.detail).toBeUndefined();
  });
});
