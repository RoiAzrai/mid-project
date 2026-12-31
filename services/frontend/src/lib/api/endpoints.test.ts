// Each endpoint function sends the method, path and body of the M2/M3 contracts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsonResponse, TEST_ENV } from "../../test/env";
import * as appointments from "./appointments";
import * as records from "./records";

const P = "p-1";
const N = "20261201T080000123456Z-0123456789abcdef";
const S = "2026-12-10T07:00:00Z";
const SE = encodeURIComponent(S);
const R = "http://records.test:8002";
const A = "http://appointments.test:8001";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  // The body is not checked here (schemas.test covers parsing): every call fails on purpose after sending.
  fetchMock = vi.fn().mockResolvedValue(jsonResponse(null, 500));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const CASES: [string, () => Promise<unknown>, string, string, unknown][] = [
  ["listPatients", () => records.listPatients("t"), "GET", `${R}/patients`, undefined],
  [
    "createPatient",
    () => records.createPatient("t", { display_name: "x", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null }),
    "POST",
    `${R}/patients`,
    { display_name: "x", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null },
  ],
  ["getPatient", () => records.getPatient("t", P), "GET", `${R}/patients/${P}`, undefined],
  ["getPatientLogin", () => records.getPatientLogin("t", P), "GET", `${R}/patients/${P}/login`, undefined],
  ["createPatientLogin", () => records.createPatientLogin("t", P), "POST", `${R}/patients/${P}/login`, undefined],
  ["resetPatientLogin", () => records.resetPatientLogin("t", P), "POST", `${R}/patients/${P}/login/reset`, undefined],
  ["getConsents", () => records.getConsents("t", P), "GET", `${R}/patients/${P}/consents`, undefined],
  [
    "setConsent",
    () => records.setConsent("t", P, "2026-12-10T07:00:00Z", true),
    "PUT",
    `${R}/patients/${P}/consents/2026-12-10T07%3A00%3A00Z`,
    { consent: true },
  ],
  ["listNotes", () => records.listNotes("t", P), "GET", `${R}/patients/${P}/notes`, undefined],
  ["getNote", () => records.getNote("t", P, N), "GET", `${R}/patients/${P}/notes/${N}`, undefined],
  ["listPublishedNotes", () => records.listPublishedNotes("t", P), "GET", `${R}/patients/${P}/notes`, undefined],
  [
    "createNote",
    () => records.createNote("t", P, { text: "a", homework: null, appointment_id: "2026-12-07T08:00:00Z" }),
    "POST",
    `${R}/patients/${P}/notes`,
    { text: "a", homework: null, appointment_id: "2026-12-07T08:00:00Z" },
  ],
  [
    "updateNote",
    () => records.updateNote("t", P, N, { text: "a", homework: null }),
    "PATCH",
    `${R}/patients/${P}/notes/${N}`,
    { text: "a", homework: null },
  ],
  ["deleteNote", () => records.deleteNote("t", P, N), "DELETE", `${R}/patients/${P}/notes/${N}`, undefined],
  [
    "publishNote",
    () => records.publishNote("t", P, N, true),
    "PUT",
    `${R}/patients/${P}/notes/${N}/publish`,
    { published: true },
  ],
  [
    "createPdfUpload",
    () => records.createPdfUpload("t", P),
    "POST",
    `${R}/patients/${P}/notes/upload`,
    { type: "pdf", content_type: "application/pdf" },
  ],
  ["approveNote", () => records.approveNote("t", P, N), "POST", `${R}/patients/${P}/notes/${N}/approve`, undefined],
  [
    "createRecordingUpload",
    () => records.createRecordingUpload("t", P, "2026-12-01T07:00:00Z", "audio/mp4"),
    "POST",
    `${R}/patients/${P}/notes/upload`,
    { type: "audio", content_type: "audio/mp4", appointment_id: "2026-12-01T07:00:00Z" },
  ],
  ["finishUpload", () => records.finishUpload("t", P, N), "POST", `${R}/patients/${P}/notes/${N}/uploaded`, undefined],
  ["getTranscript", () => records.getTranscript("t", P, N), "GET", `${R}/patients/${P}/notes/${N}/transcript`, undefined],
  ["getAudioUrl", () => records.getAudioUrl("t", P, N), "GET", `${R}/patients/${P}/notes/${N}/audio-url`, undefined],
  ["listSlots (no from)", () => appointments.listSlots("t", { to: "2026-12-11T10:00:00Z" }), "GET", `${A}/slots?to=2026-12-11T10%3A00%3A00Z`, undefined],
  [
    "listSlots",
    () => appointments.listSlots("t", { from: "2026-12-04T10:00:00Z", to: "2026-12-11T10:00:00Z" }),
    "GET",
    `${A}/slots?from=2026-12-04T10%3A00%3A00Z&to=2026-12-11T10%3A00%3A00Z`,
    undefined,
  ],
  ["listSlots (all)", () => appointments.listSlots("t"), "GET", `${A}/slots`, undefined],
  ["listOpenSlots", () => appointments.listOpenSlots("t"), "GET", `${A}/slots`, undefined],
  [
    "publishSlot",
    () => appointments.publishSlot("t", "2026-12-10T09:00:00+02:00", false),
    "POST",
    `${A}/slots`,
    { start_time: "2026-12-10T09:00:00+02:00", published: false },
  ],
  ["setSlotPublished", () => appointments.setSlotPublished("t", S, true), "PUT", `${A}/slots/${SE}/publish`, { published: true }],
  ["withdrawSlot", () => appointments.withdrawSlot("t", S), "POST", `${A}/slots/${SE}/cancel`, undefined],
  ["bookSlot", () => appointments.bookSlot("t", S), "POST", `${A}/slots/${SE}/booking`, undefined],
  ["cancelBooking", () => appointments.cancelBooking("t", S), "DELETE", `${A}/slots/${SE}/booking`, undefined],
  ["listAppointments", () => appointments.listAppointments("t", P), "GET", `${A}/patients/${P}/appointments`, undefined],
];

describe("endpoint functions", () => {
  it.each(CASES)("%s sends the contract request", async (_name, call, method, url, body) => {
    await call().catch(() => undefined);
    const [sentUrl, init] = fetchMock.mock.calls[0];
    expect(sentUrl).toBe(url);
    expect(init.method).toBe(method);
    expect(init.body === undefined ? undefined : JSON.parse(init.body)).toEqual(body);
    expect(init.headers.Authorization).toBe("Bearer t");
  });

  it("encodes ids in the path", async () => {
    await records.getPatient("t", "a/b").catch(() => undefined);
    expect(fetchMock.mock.calls[0][0]).toBe(`${R}/patients/a%2Fb`);
  });
});
