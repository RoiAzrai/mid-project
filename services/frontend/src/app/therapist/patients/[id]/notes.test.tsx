// Writing and sharing, click by click. The real actions run; only fetch is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NoteView } from "../../../../lib/therapist-text";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, settle, textOf } from "../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));

const { PatientNotes } = await import("./TherapistNoteList");

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
const RECORD = {
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "x",
  homework: null,
  s3_key: null,
  published: true,
  created_at: "2026-12-07T08:00:00+00:00",
  updated_at: "2026-12-07T08:00:00+00:00",
};
const view = (over: Partial<NoteView> = {}): NoteView => ({
  noteId: NOTE_ID,
  title: "סיכום א",
  kind: "כתוב · מאושר",
  written: true,
  published: false,
  text: "x",
  homework: null,
  ...over,
});
const SHARE = "שיתוף עם המטופל/ת: סיכום א";
const UNSHARE = "ביטול השיתוף: סיכום א";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse(RECORD));
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the new note form", () => {
  const form = () => mount(<PatientNotes patientId="patient-1" notes={[]} />);
  type Form = ReturnType<typeof form>;
  const areas = (screen: Form) => screen.nodes().filter((n) => n.type === "textarea");
  const type = (screen: Form, at: number, value: string) =>
    (areas(screen)[at].props.onChange as (event: object) => void)({ target: { value } });
  const submit = async (screen: Form) => {
    const element = screen.nodes().find((n) => n.type === "form")!;
    (element.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
    await settle();
  };

  it("blocks empty text with a message and sends nothing", async () => {
    const screen = form();
    type(screen, 0, "   ");
    await submit(screen);
    expect(screen.text()).toContain("יש למלא את תוכן הסיכום");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saves, clears both fields and reloads the list", async () => {
    const screen = form();
    type(screen, 0, "תוכן");
    type(screen, 1, "משימה");
    await submit(screen);
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ text: "תוכן", homework: "משימה" });
    expect(areas(screen).map((area) => area.props.value)).toEqual(["", ""]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("keeps the typed text when saving fails", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    const screen = form();
    type(screen, 0, "תוכן");
    await submit(screen);
    expect(screen.text()).toContain("אירעה שגיאה. נסו שוב.");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(areas(screen)[0].props.value).toBe("תוכן");
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("sharing from the list", () => {
  const list = (note = view()) => mount(<PatientNotes patientId="patient-1" notes={[note]} />);

  it("asks first, and cancelling sends nothing", () => {
    const screen = list();
    screen.click(SHARE);
    expect(screen.text()).toContain("לשתף עם המטופל/ת?");
    expect(fetchMock).not.toHaveBeenCalled();
    screen.click("ביטול");
    expect(screen.text()).not.toContain("לשתף עם המטופל/ת?");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("אישור publishes and reloads", async () => {
    const screen = list();
    screen.click(SHARE);
    screen.click("אישור");
    await settle();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toContain(`/patients/patient-1/notes/${NOTE_ID}/publish`);
    expect(JSON.parse(init.body)).toEqual({ published: true });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("unshares at once, with no confirm step", async () => {
    const screen = list(view({ published: true }));
    screen.click(UNSHARE);
    await settle();
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ published: false });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("shows the fixed message when the service refuses, and reloads", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 409));
    const screen = list();
    screen.click(SHARE);
    screen.click("אישור");
    await settle();
    const alert = screen.nodes().find((n) => n.props.role === "alert")!;
    expect(textOf(alert)).toBe("לא ניתן לשתף סיכום מסוג זה");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("gives a file note no sharing control at all", () => {
    const screen = list(view({ written: false, kind: "PDF · הועלה", text: null }));
    expect(screen.find(/שיתוף/)).toBeUndefined();
  });
});

describe("the success banner", () => {
  const SAVED = "הסיכום נשמר בהצלחה";
  const SHARED = "הסיכום שותף עם המטופל/ת";
  const UNSHARED = "השיתוף בוטל";

  const page = (note = view()) => mount(<PatientNotes patientId="patient-1" notes={[note]} />);
  type Screen = ReturnType<typeof page>;
  /** The text of the polite live region: always in the page, empty until an action succeeds. */
  const banner = (screen: Screen) => textOf(screen.nodes().find((n) => n.props["aria-live"] === "polite")!);
  const submit = async (screen: Screen, text = "SECRET-TEXT") => {
    const area = screen.nodes().find((n) => n.type === "textarea")!;
    (area.props.onChange as (event: object) => void)({ target: { value: text } });
    const form = screen.nodes().find((n) => n.type === "form")!;
    (form.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
    await settle();
  };
  const share = async (screen: Screen) => {
    screen.click(SHARE);
    screen.click("אישור");
    await settle();
  };
  const unshare = async (screen: Screen) => {
    screen.click(UNSHARE);
    await settle();
  };

  it("is empty before any action", () => {
    expect(banner(page())).toBe("");
  });

  it("says the note was saved, as a status and without the note's text", async () => {
    const screen = page();
    await submit(screen);
    expect(banner(screen)).toBe(SAVED);
    expect(textOf(screen.nodes().find((n) => n.props.role === "status")!)).toBe(SAVED);
  });

  it("says the note was shared", async () => {
    const screen = page();
    await share(screen);
    expect(banner(screen)).toBe(SHARED);
  });

  it("says the sharing was cancelled", async () => {
    const screen = page(view({ published: true }));
    await unshare(screen);
    expect(banner(screen)).toBe(UNSHARED);
  });

  it.each([
    ["save", false, (screen: Screen) => submit(screen)],
    ["share", false, share],
    ["unshare", true, unshare],
  ] as const)("shows no success banner after a failed %s", async (_, published, act) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    const screen = page(view({ published }));
    await act(screen);
    expect(banner(screen)).toBe("");
    expect(screen.nodes().some((n) => n.props.role === "status")).toBe(false);
    expect(screen.text()).toContain("אירעה שגיאה. נסו שוב.");
  });

  it("is cleared by the next submit, also a blocked one", async () => {
    const screen = page();
    await submit(screen);
    await submit(screen, "  ");
    expect(banner(screen)).toBe("");
  });

  it("is cleared as soon as sharing starts", async () => {
    const screen = page();
    await submit(screen);
    screen.click(SHARE);
    expect(banner(screen)).toBe("");
  });

  it("is cleared by the next unshare, and a failure leaves it empty", async () => {
    const screen = page(view({ published: true }));
    await submit(screen);
    fetchMock.mockImplementation(async () => jsonResponse({}, 500));
    await unshare(screen);
    expect(banner(screen)).toBe("");
  });
});
