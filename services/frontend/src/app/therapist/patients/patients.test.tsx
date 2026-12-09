import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const Page = pageModule.default;

const ERROR_TEXT = "לא הצלחנו לטעון את רשימת המטופלים. נסו שוב בעוד רגע.";
const EMPTY_TEXT = "אין מטופלים עדיין";
const render = async () => renderToStaticMarkup(await Page());

const patient = (patient_id: string, display_name: string) => ({
  patient_id,
  display_name,
  treatment_approaches: ["CBT"],
  focus_topics: ["SECRET-TOPIC"],
  index_event: "SECRET-EVENT",
});
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patients page", () => {
  it("asks for the therapist's patients with the therapist's token, on every request", async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));
    await render();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients");
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it("links each patient to their page, sorted by name", async () => {
    fetchMock.mockResolvedValue(jsonResponse([patient("id-2", "שירה דמו"), patient("id-1", "איתי דמו")]));
    const html = await render();
    expect(html).toContain(">מטופלים וסיכומים</h1>");
    expect(html).toContain('href="/therapist/patients/id-1"');
    expect(html).toContain('href="/therapist/patients/id-2"');
    expect(html.indexOf("איתי דמו")).toBeLessThan(html.indexOf("שירה דמו"));
  });

  it("shows each patient's avatar before the name, by gender", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([
        { ...patient("id-1", "איתי דמו"), gender: "male" },
        { ...patient("id-2", "שירה דמו"), gender: "female" },
        { ...patient("id-3", "נועם דמו"), gender: null },
      ]),
    );
    const html = await render();
    expect(html.match(/role="img"/g)).toHaveLength(3);
    expect(html.indexOf('aria-label="מטופל"')).toBeLessThan(html.indexOf("איתי דמו"));
    expect(html.indexOf('aria-label="מטופלת"')).toBeLessThan(html.indexOf("שירה דמו"));
    expect(html.indexOf('aria-label="מטופל/ת"')).toBeLessThan(html.indexOf("נועם דמו"));
  });

  it("shows the name only: no clinical details in the list", async () => {
    fetchMock.mockResolvedValue(jsonResponse([patient("id-1", "איתי דמו")]));
    const html = await render();
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("CBT");
  });

  it("says so when there are no patients", async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));
    const html = await render();
    expect(html).toContain(EMPTY_TEXT);
    expect(html).not.toContain("<li");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(Page()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each([403, 500])("%i: a fixed Hebrew alert, never the service's body", async (status) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain(EMPTY_TEXT);
  });

  it("shows the same alert for an unreachable service", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).not.toContain("ECONNREFUSED");
  });
});
