import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

const token = signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: () => {} }));

const { default: PatientHome } = await import("./page");

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", async () =>
    jsonResponse([{ slot_id: "s1", start_time: "2099-12-10T17:15:00Z", end_time: "2099-12-10T18:05:00Z", status: "booked" }]),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patient home", () => {
  it("shows a time range left to right, so the start reads first", async () => {
    expect(renderToStaticMarkup(await PatientHome())).toContain('<bdi dir="ltr">19:15–20:05</bdi>');
  });
});
