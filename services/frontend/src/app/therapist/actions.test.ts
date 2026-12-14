import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { createNoteAction, deleteNoteAction, editNoteAction, publishNoteAction } = await import("./actions");

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
/** The meeting every new summary belongs to (decision 49). */
const MEETING = "2026-12-07T08:00:00Z";
const NOTE = {
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "SECRET-TEXT",
  homework: null,
  s3_key: null,
  published: false,
  created_at: "2026-12-07T08:00:00+00:00",
  updated_at: "2026-12-07T08:00:00+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
};
const MESSAGES = [
  [403, "המטופל/ת לא נמצא/ה"],
  [404, "הסיכום לא נמצא. הנתונים עודכנו."],
  [409, "לא ניתן לשתף סיכום מסוג זה"],
  [422, "יש למלא את תוכן הסיכום"],
  [500, "אירעה שגיאה. נסו שוב."],
] as const;
let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse(NOTE, 201));
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("writing a note", () => {
  it("posts the text and the trimmed homework with the therapist's token, and returns no note text", async () => {
    const result = await createNoteAction("patient-1", { text: "  SECRET-TEXT \n", homework: "  לתרגל  ", appointmentId: MEETING });
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients/patient-1/notes");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(sent()).toEqual({ text: "SECRET-TEXT", homework: "לתרגל", appointment_id: MEETING });
  });

  it("test_create_note_action_sends_a_valid_appointment_id", async () => {
    await createNoteAction("patient-1", { text: "x", homework: "", appointmentId: "2026-12-07T08:00:00Z" });
    expect(sent()).toEqual({ text: "x", homework: null, appointment_id: "2026-12-07T08:00:00Z" });
  });

  it.each([undefined, ""])("test_create_note_action_without_a_meeting_says_to_choose_one_and_calls_nothing (%j)", async (appointmentId) => {
    const result = await createNoteAction("patient-1", { text: "x", homework: "", appointmentId: appointmentId as never });
    expect(result).toEqual({ ok: false, message: "יש לבחור את הפגישה שהסיכום שייך אליה." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["tomorrow", "2026-12-07", "../x", 5, null])("test_create_note_action_refuses_a_bad_appointment_id_%j_without_calling_the_service", async (appointmentId) => {
    const result = await createNoteAction("patient-1", { text: "x", homework: "", appointmentId: appointmentId as never });
    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("test_create_note_action_says_the_meeting_was_not_recognized_for_a_bad_appointment_id", async () => {
    const result = await createNoteAction("patient-1", { text: "x", homework: "", appointmentId: "2026-02-30T08:00:00Z" });
    expect(result).toEqual({ ok: false, message: "הפגישה שנבחרה לא זוהתה. הסיכום לא נשמר." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["", "   \n "])("sends null for empty homework (%j)", async (homework) => {
    await createNoteAction("patient-1", { text: "x", homework, appointmentId: MEETING });
    expect(sent().homework).toBeNull();
  });

  it.each(["", "  \n", undefined])("refuses empty text (%j) without calling the service", async (text) => {
    const result = await createNoteAction("patient-1", { text: text as string, homework: "", appointmentId: MEETING });
    expect(result).toEqual({ ok: false, message: "יש למלא את תוכן הסיכום" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a bad patient id without calling the service", async () => {
    const result = await createNoteAction("../patient-2", { text: "x", homework: "", appointmentId: MEETING });
    expect(result).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Named: the patient id comes only from the validated route param, never from the form's data.
  it("takes the patient id from the route param only", async () => {
    await createNoteAction("patient-1", { text: "x", homework: "", appointmentId: MEETING, patient_id: "patient-2" } as never);
    expect(fetchMock.mock.calls[0][0]).toBe("http://records.test:8002/patients/patient-1/notes");
    expect(Object.keys(sent())).toEqual(["text", "homework", "appointment_id"]);
  });

  it("401 goes to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(createNoteAction("patient-1", { text: "x", homework: "", appointmentId: MEETING })).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each(MESSAGES)("%i maps to a fixed Hebrew message, never the service's body", async (status, message) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY SECRET-TEXT" }, status));
    expect(await createNoteAction("patient-1", { text: "SECRET-TEXT", homework: "", appointmentId: MEETING })).toEqual({ ok: false, message });
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("sharing a note", () => {
  it.each([true, false])("puts published=%s on that note", async (published) => {
    expect(await publishNoteAction("patient-1", NOTE_ID, published)).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://records.test:8002/patients/patient-1/notes/${NOTE_ID}/publish`);
    expect(init.method).toBe("PUT");
    expect(sent()).toEqual({ published });
  });

  it("refuses a bad patient or note id, or a non-boolean, without calling the service", async () => {
    expect(await publishNoteAction("a/b", NOTE_ID, true)).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(await publishNoteAction("patient-1", "../x", true)).toEqual({ ok: false, message: "הסיכום לא נמצא. הנתונים עודכנו." });
    expect(await publishNoteAction("patient-1", NOTE_ID, "yes" as never)).toEqual({ ok: false, message: "אירעה שגיאה. נסו שוב." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 goes to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(publishNoteAction("patient-1", NOTE_ID, true)).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each(MESSAGES)("%i maps to a fixed Hebrew message, never the service's body", async (status, message) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, status));
    expect(await publishNoteAction("patient-1", NOTE_ID, true)).toEqual({ ok: false, message });
  });

  it("never uses the console", () => {
    expect(readFileSync(new URL("./actions.ts", import.meta.url), "utf8")).not.toContain("console.");
  });
});

describe("editing a note", () => {
  const url = `http://records.test:8002/patients/patient-1/notes/${NOTE_ID}`;

  it("sends the trimmed text and the trimmed homework, both every time, with PATCH", async () => {
    expect(await editNoteAction("patient-1", NOTE_ID, { text: "  נוסח חדש \n", homework: "  לתרגל  " })).toEqual({ ok: true });
    const [sentUrl, init] = fetchMock.mock.calls[0];
    expect(sentUrl).toBe(url);
    expect(init.method).toBe("PATCH");
    expect(sent()).toEqual({ text: "נוסח חדש", homework: "לתרגל" });
  });

  it("clears the homework by sending null, not by leaving it out", async () => {
    await editNoteAction("patient-1", NOTE_ID, { text: "x", homework: "   " });
    expect(sent()).toEqual({ text: "x", homework: null });
    expect(Object.keys(sent())).toEqual(["text", "homework"]);
  });

  it.each(["", "  \n", undefined])("refuses empty text (%j) without calling the service", async (text) => {
    const result = await editNoteAction("patient-1", NOTE_ID, { text: text as string, homework: "" });
    expect(result).toEqual({ ok: false, message: "יש למלא את תוכן הסיכום" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a malformed note id without calling the service", async () => {
    expect(await editNoteAction("patient-1", "not-a-note", { text: "x", homework: "" })).toEqual({
      ok: false,
      message: "הסיכום לא נמצא. הנתונים עודכנו.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [404, "הסיכום לא נמצא. הנתונים עודכנו."],
    [409, "לא ניתן לשנות את הסיכום כרגע: הוא עדיין מעובד, או שמצבו השתנה. הנתונים עודכנו."],
    [422, "הסיכום לא נשמר: בדקו את התוכן ואת אורכו."],
    [403, "המטופל/ת לא נמצא/ה"],
    [500, "אירעה שגיאה. נסו שוב."],
  ])("%i is a fixed Hebrew message, and no response body is logged or shown", async (status, message) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY SECRET-TEXT" }, status));
    expect(await editNoteAction("patient-1", NOTE_ID, { text: "SECRET-TEXT", homework: "" })).toEqual({ ok: false, message });
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("401 goes to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(editNoteAction("patient-1", NOTE_ID, { text: "x", homework: "" })).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});

describe("deleting a note", () => {
  const url = `http://records.test:8002/patients/patient-1/notes/${NOTE_ID}`;
  const DELETED = { note_id: NOTE_ID, deleted: true };

  it("sends DELETE for that note and returns no note text", async () => {
    fetchMock.mockResolvedValue(jsonResponse(DELETED));
    expect(await deleteNoteAction("patient-1", NOTE_ID)).toEqual({ ok: true });
    const [sentUrl, init] = fetchMock.mock.calls[0];
    expect(sentUrl).toBe(url);
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("refuses a malformed patient id without calling the service", async () => {
    expect(await deleteNoteAction("../patient-2", NOTE_ID)).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("409 while the note is being processed is a fixed message that says the data was refreshed", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, 409));
    expect(await deleteNoteAction("patient-1", NOTE_ID)).toEqual({
      ok: false,
      message: "לא ניתן לשנות את הסיכום כרגע: הוא עדיין מעובד, או שמצבו השתנה. הנתונים עודכנו.",
    });
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("404 is a fixed message that says the data was refreshed", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, 404));
    expect(await deleteNoteAction("patient-1", NOTE_ID)).toEqual({ ok: false, message: "הסיכום לא נמצא. הנתונים עודכנו." });
  });

  it("401 goes to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(deleteNoteAction("patient-1", NOTE_ID)).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});
