// Writing and sharing, click by click. The real actions run; only fetch is fake.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NoteView } from "../../../../lib/therapist-text";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, settle, textOf, type Node } from "../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace }), redirect: () => {} }));
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const { PatientNotes } = await import("./TherapistNoteList");
const { NoteForm } = await import("./new/NoteForm");
const { PatientTitle } = await import("./PatientTitle");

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
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
};
const view = (over: Partial<NoteView> = {}): NoteView => ({
  noteId: NOTE_ID,
  appointmentId: null,
  fromBrief: false,
  title: "סיכום א",
  day: "סיכום מ",
  time: "10:00",
  kind: "כתוב · מאושר",
  written: true,
  published: false,
  printable: false,
  editable: false,
  removable: false,
  text: "x",
  homework: null,
  ...over,
});
const SHARE = "שיתוף עם המטופל/ת: סיכום א";
const EDIT = "עריכת הסיכום: סיכום א";
const DELETE = "מחיקת הסיכום: סיכום א";
const DELETED_TEXT = "הסיכום נמחק";
const EDIT_NOTICE = "הסיכום משותף עם המטופל/ת. אחרי השמירה המטופל/ת יראה את הטקסט החדש.";
const CONFLICT = "לא ניתן לשנות את הסיכום כרגע: הוא עדיין מעובד, או שמצבו השתנה. הנתונים עודכנו.";
const NOT_FOUND = "הסיכום לא נמצא. הנתונים עודכנו.";
const UNSHARE = "ביטול השיתוף: סיכום א";

const SAVED = "הסיכום נשמר בהצלחה";
const SHARED = "הסיכום שותף עם המטופל/ת";
const UNSHARED = "השיתוף בוטל";
const EXPAND = "תוכן הסיכום: סיכום א";

type Screen = ReturnType<typeof mount>;
const list = (note = view()) => mount(<PatientNotes patientId="patient-1" notes={[note]} />);
// The meeting the summary is for, as the page gives it from ?appointment= (decision 49: every summary has one).
const MEETING = "2026-12-07T08:00:00Z";
const form = () => mount(<NoteForm patientId="patient-1" appointmentId={MEETING} />);
const areas = (screen: Screen) => screen.nodes().filter((n) => n.type === "textarea");
const type = (screen: Screen, at: number, value: string) =>
  (areas(screen)[at].props.onChange as (event: object) => void)({ target: { value } });
const submit = async (screen: Screen, text = "SECRET-TEXT") => {
  type(screen, 0, text);
  const element = screen.nodes().find((n) => n.type === "form")!;
  (element.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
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

const heading = { focus: vi.fn() };
const dialogOf = (screen: Screen): Node | undefined => screen.nodes().find((n) => n.type === "dialog");
/** Plays the browser's part: hands the <dialog> element to React's ref. close() fires the close event. */
function attach(screen: Screen) {
  const button = { focus: vi.fn() };
  const element = {
    open: false,
    showModal: vi.fn(() => {
      element.open = true;
    }),
    close: vi.fn(() => {
      element.open = false;
      (dialogOf(screen)!.props.onClose as () => void)();
    }),
    querySelector: (selector: string) => (selector === "button" ? button : null),
  };
  const ref = () => dialogOf(screen)!.props.ref as (node: typeof element | null) => void;
  ref()(element);
  return { element, button, ref };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse(RECORD));
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
  replace.mockClear();
  heading.focus.mockClear();
  vi.stubGlobal("document", { getElementById: (id: string) => (id === "patient-title" ? heading : null) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the new note screen", () => {
  it("blocks empty content with a message and sends nothing", async () => {
    const screen = form();
    await submit(screen, "   ");
    expect(screen.text()).toContain("יש למלא את תוכן הסיכום");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dialogOf(screen)).toBeUndefined();
  });

  it("sends the text and the homework", async () => {
    const screen = form();
    type(screen, 1, "משימה");
    await submit(screen, "תוכן");
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ text: "תוכן", homework: "משימה", appointment_id: MEETING });
  });

  it("limits both fields to 20,000 characters, in the writer's direction", () => {
    expect(areas(form()).map((area) => [area.props.maxLength, area.props.dir])).toEqual([[20_000, "auto"], [20_000, "auto"]]);
  });

  it("has a cancel link back to the patient page", () => {
    const link = form().nodes().find((n) => n.type === "a")!;
    expect([textOf(link), link.props.href]).toEqual(["ביטול", "/therapist/patients/patient-1"]);
  });

  it("cannot be sent a second time while the success dialog is open", async () => {
    const screen = form();
    await submit(screen);
    expect(screen.find("שמירת הסיכום")!.props.disabled).toBe(true);
  });

  it("does not navigate before אישור is clicked", async () => {
    const screen = form();
    await submit(screen);
    attach(screen);
    expect(replace).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("save then אישור navigates back to the patient page and focuses its heading", async () => {
    const screen = form();
    await submit(screen);
    attach(screen);
    screen.click("אישור");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/therapist/patients/patient-1");
    // The heading of the patient page takes the focus when it arrives, and only that time.
    const h1 = () => mount(<PatientTitle name="נועה דמו" gender={null} />).nodes().find((n) => n.type === "h1")!;
    const arrived = { focus: vi.fn() };
    (h1().props.ref as (node: object) => void)(arrived);
    (h1().props.ref as (node: object) => void)(arrived);
    expect(arrived.focus).toHaveBeenCalledOnce();
  });

  it("keeps the typed text when saving fails", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    const screen = form();
    await submit(screen, "תוכן");
    expect(screen.text()).toContain("אירעה שגיאה. נסו שוב.");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(areas(screen)[0].props.value).toBe("תוכן");
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the fixed message for an unknown patient on save (403)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "Forbidden" }, 403));
    const screen = form();
    await submit(screen);
    expect(screen.text()).toContain("המטופל/ת לא נמצא/ה");
    expect(screen.text()).not.toContain("Forbidden");
    expect(dialogOf(screen)).toBeUndefined();
  });
});

describe("a note row", () => {
  const bodyOf = (screen: Screen) => screen.nodes().find((n) => n.props.id === screen.find(EXPAND)!.props["aria-controls"])!;

  it("is collapsed by default, and expands and collapses on click", () => {
    const screen = list(view({ homework: "משימה" }));
    expect(screen.find(EXPAND)!.props["aria-expanded"]).toBe(false);
    expect(bodyOf(screen).props.hidden).toBe(true);
    screen.click(EXPAND);
    expect(screen.find(EXPAND)!.props["aria-expanded"]).toBe(true);
    expect(bodyOf(screen).props.hidden).toBe(false);
    expect(textOf(bodyOf(screen))).toContain("משימה");
    screen.click(EXPAND);
    expect(bodyOf(screen).props.hidden).toBe(true);
  });

  it("toggles with an icon-only secondary button: a name, a title, and aria-expanded that follows the state", () => {
    const screen = list();
    const toggle = () => screen.find(EXPAND)!;
    expect(toggle().props["aria-label"]).toBe("תוכן הסיכום: סיכום א");
    expect(toggle().props.title).toBe("תוכן הסיכום");
    expect(textOf(toggle())).toBe(""); // no visible text: only the chevron
    expect(toggle().props["aria-controls"]).toBe(bodyOf(screen).props.id);
    expect(String(toggle().props.className)).toMatch(/secondary/);
    expect(String(toggle().props.className)).not.toMatch(/quiet/);
    expect(toggle().props["aria-expanded"]).toBe(false);
    screen.click(EXPAND);
    expect(toggle().props["aria-expanded"]).toBe(true);
    screen.click(EXPAND);
    expect(toggle().props["aria-expanded"]).toBe(false);
  });

  it("puts every action of an open summary in one row: file, share, edit, delete", () => {
    const screen = list(view({ printable: true, editable: true, removable: true }));
    screen.click(EXPAND);
    const row = screen.nodes().filter((n) => n.type === "div" && /noteActions/.test(String(n.props.className)));
    expect(row).toHaveLength(1);
    const within = (node: { type: string; children: unknown[] }): { type: string; props: Record<string, unknown> }[] =>
      node.children.flatMap((child) =>
        typeof child === "string" ? [] : [child as never, ...within(child as never)],
      ) as never;
    const labels = (within(row[0] as never) as { type: string }[])
      .filter((n) => n.type === "button")
      .map((n) => textOf(n as never));
    expect(labels).toEqual(["הורדה", "שיתוף עם המטופל/ת", "ערוך", "מחק"]);
    // No action button is left outside the row (the toggle is above the body).
    const body = bodyOf(screen);
    const inBody = (within(body as never) as { type: string }[]).filter((n) => n.type === "button");
    expect(inBody).toHaveLength(4);
    // Delete keeps its danger-outline variant; the others are secondary.
    const cls = (label: string) => String(screen.find(new RegExp(label))!.props.className);
    expect(cls("^מחיקת")).toMatch(/danger/);
    expect(cls("^עריכת")).toMatch(/secondary/);
  });

  it("keeps the share confirmation as it was: אישור and an outlined ביטול", () => {
    const screen = list();
    screen.click(EXPAND);
    screen.click(SHARE);
    expect(String(screen.find("אישור")!.props.className)).toMatch(/primary/);
    expect(String(screen.find("ביטול")!.props.className)).toMatch(/secondary/);
  });

  it("keeps the text, the homework and the share control inside the collapsed part", () => {
    const screen = list(view({ text: "BODY-TEXT", homework: "HOMEWORK" }));
    const body = textOf(bodyOf(screen));
    for (const part of ["BODY-TEXT", "HOMEWORK", "שיתוף עם המטופל/ת"]) expect(body).toContain(part);
  });

  it("shows the time left to right", () => {
    const time = list().nodes().find((n) => n.type === "bdi")!;
    expect([textOf(time), time.props.dir]).toEqual(["10:00", "ltr"]);
  });

  it("offers the PDF download of an approved written note only, and no link to a page", () => {
    const download = (screen: Screen) => screen.find("הורדת הסיכום כ-PDF: סיכום א");
    const approved = list(view({ printable: true }));
    expect(textOf(download(approved)!)).toBe("הורדה");
    expect(download(list(view({ printable: false })))).toBeUndefined();
    expect(approved.nodes().some((n) => n.type === "a")).toBe(false);
  });
});

describe("sharing from the list", () => {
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
    await share(screen);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toContain(`/patients/patient-1/notes/${NOTE_ID}/publish`);
    expect(JSON.parse(init.body)).toEqual({ published: true });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("unshares at once, with no confirm step", async () => {
    const screen = list(view({ published: true }));
    await unshare(screen);
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ published: false });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("shows the fixed message when the service refuses, and reloads", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 409));
    const screen = list();
    await share(screen);
    const alert = screen.nodes().find((n) => n.props.role === "alert")!;
    expect(textOf(alert)).toBe("לא ניתן לשתף סיכום מסוג זה");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(refresh).toHaveBeenCalledOnce();
  });

  // Named: a PDF or audio row never shows a share button, also when expanded.
  it.each([["PDF · הועלה", false], ["PDF · הועלה", true], ["הקלטה · הועלה", false], ["הקלטה · הועלה", true]] as const)(
    "a PDF or audio row never shows a share button (%s, published: %s)",
    (kind, published) => {
      const screen = list(view({ written: false, kind, text: null, published }));
      screen.click(EXPAND);
      expect(screen.find(/שיתוף/)).toBeUndefined();
    },
  );
});

describe("the success dialog", () => {
  const actions = [
    ["save", SAVED, () => form(), (screen: Screen) => submit(screen)],
    ["share", SHARED, () => list(), share],
    ["unshare", UNSHARED, () => list(view({ published: true })), unshare],
  ] as const;

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(actions)("after a successful %s says exactly the fixed text", async (_, message, open, act) => {
    const screen = open();
    expect(dialogOf(screen)).toBeUndefined();
    await act(screen);
    const dialog = dialogOf(screen)!;
    const title = screen.nodes().find((n) => n.props.id === dialog.props["aria-labelledby"])!;
    expect(textOf(title)).toBe(message);
    expect(textOf(dialog)).toBe(`${message}אישור`); // never any note text
  });

  it.each(actions)("no dialog appears after a failed %s", async (_, __, open, act) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    const screen = open();
    await act(screen);
    expect(dialogOf(screen)).toBeUndefined();
    expect(screen.text()).toContain("אירעה שגיאה. נסו שוב.");
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  it.each(actions)("after a %s does NOT close without a click on אישור", async (name, message, open, act) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    const screen = open();
    await act(screen);
    const { element } = attach(screen);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(element.close).not.toHaveBeenCalled();
    expect(textOf(dialogOf(screen)!)).toContain(message);
    expect(replace).not.toHaveBeenCalled();
    screen.click("אישור");
    expect(element.close).toHaveBeenCalledOnce();
    expect(element.open).toBe(false);
    // After a save the whole screen is left; after a share or unshare the dialog is removed.
    if (name === "save") expect(replace).toHaveBeenCalledOnce();
    else expect(dialogOf(screen)).toBeUndefined();
  });

  it("opens as a modal once, with the focus on אישור", async () => {
    const screen = list();
    await share(screen);
    const { element, button, ref } = attach(screen);
    ref()(null); // React detaches and attaches an inline ref again on every render
    ref()(element);
    expect(element.showModal).toHaveBeenCalledOnce();
    expect(button.focus).toHaveBeenCalledOnce();
  });

  // Escape is the browser's: it closes a modal dialog and fires "close". Nothing may block it.
  it("is closed by Escape, and never by a click outside", async () => {
    const screen = list();
    await share(screen);
    const props = dialogOf(screen)!.props;
    expect([props.onClick, props.onCancel, props.onKeyDown, props.closedby, props.open]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    (props.onClose as () => void)();
    expect(dialogOf(screen)).toBeUndefined();
  });

  it.each(actions.slice(1))("returns the focus to the page heading after a %s", async (_, __, open, act) => {
    const screen = open();
    await act(screen);
    attach(screen);
    expect(heading.focus).not.toHaveBeenCalled();
    screen.click("אישור");
    expect(heading.focus).toHaveBeenCalledOnce();
  });

  it("uses no timer and no effect", () => {
    const source = readFileSync(new URL("./SuccessDialog.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|useEffect|useLayoutEffect/);
  });
});

describe("changing a note from the list", () => {
  const findLabel = (screen: Screen, label: string) => screen.find(label);
  const sentTo = (call: number) => fetchMock.mock.calls[call] as unknown as [string, { method: string; body?: string }];

  it("offers ערוך on a written note and מחק on any note that is not being processed", () => {
    const screen = list(view({ editable: true, removable: true }));
    expect(findLabel(screen, EDIT)).toBeDefined();
    expect(findLabel(screen, DELETE)).toBeDefined();
  });

  it("offers no ערוך on a PDF, and neither control while the note is uploading", () => {
    const pdf = list(view({ written: false, editable: false, removable: true }));
    expect(findLabel(pdf, EDIT)).toBeUndefined();
    expect(findLabel(pdf, DELETE)).toBeDefined();
    const uploading = list(view({ written: false, editable: false, removable: false }));
    expect(findLabel(uploading, EDIT)).toBeUndefined();
    expect(findLabel(uploading, DELETE)).toBeUndefined();
  });

  it("asks before deleting, says the deletion is permanent and cancelling sends nothing", () => {
    const screen = list(view({ editable: true, removable: true }));
    screen.click(DELETE);
    attach(screen);
    const text = textOf(dialogOf(screen)!);
    expect(text).toContain("למחוק את הסיכום?");
    expect(text).toContain("המחיקה סופית");
    expect(text).toContain("התקציר יימחק");
    screen.click("חזרה");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes on מחיקה, then says so and refreshes the page", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ note_id: NOTE_ID, deleted: true }));
    const screen = list(view({ editable: true, removable: true }));
    screen.click(DELETE);
    attach(screen);
    screen.click("מחיקה");
    await settle();
    expect(sentTo(0)[1].method).toBe("DELETE");
    expect(sentTo(0)[0]).toContain(`/notes/${NOTE_ID}`);
    expect(screen.text()).toContain(DELETED_TEXT);
    expect(refresh).toHaveBeenCalled();
  });

  it.each([
    [404, NOT_FOUND],
    [409, CONFLICT],
  ])("a %i on delete shows the fixed message and leaves the note", async (status, message) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const screen = list(view({ editable: true, removable: true }));
    screen.click(DELETE);
    attach(screen);
    screen.click("מחיקה");
    await settle();
    expect(screen.text()).toContain(message);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(screen.text()).not.toContain(DELETED_TEXT);
  });

  it("starts the edit with the text and the homework, and says so when the note is shared", () => {
    const screen = list(view({ editable: true, published: true, text: "טקסט ישן", homework: "משימה" }));
    screen.click(EDIT);
    expect(areas(screen).map((area) => area.props.value)).toEqual(["טקסט ישן", "משימה"]);
    expect(screen.text()).toContain(EDIT_NOTICE);
  });

  it("does not say the patient will see a change of a note that is not shared", () => {
    const screen = list(view({ editable: true, published: false }));
    screen.click(EDIT);
    expect(screen.text()).not.toContain(EDIT_NOTICE);
  });

  it("saves both fields, with the homework cleared when it is emptied, and says so", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ...RECORD, text: "חדש" }));
    const screen = list(view({ editable: true, published: true, text: "ישן", homework: "משימה" }));
    screen.click(EDIT);
    type(screen, 0, "חדש");
    type(screen, 1, "");
    (screen.nodes().find((n) => n.type === "form")!.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
    await settle();
    expect(sentTo(0)[1].method).toBe("PATCH");
    expect(JSON.parse(sentTo(0)[1].body!)).toEqual({ text: "חדש", homework: null });
    expect(screen.text()).toContain("הסיכום נשמר. המטופל/ת יראה את הטקסט החדש.");
    expect(refresh).toHaveBeenCalled();
  });

  it("a 409 on edit keeps the typed text and shows the fixed message", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 409));
    const screen = list(view({ editable: true, text: "ישן" }));
    screen.click(EDIT);
    type(screen, 0, "תוכן שנכתב");
    (screen.nodes().find((n) => n.type === "form")!.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
    await settle();
    expect(screen.text()).toContain(CONFLICT);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(areas(screen)[0].props.value).toBe("תוכן שנכתב");
  });

  it("ביטול leaves the edit without sending anything", () => {
    const screen = list(view({ editable: true, text: "ישן" }));
    screen.click(EDIT);
    screen.click("ביטול");
    expect(areas(screen)).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a note that is gone by the time the page refreshes", () => {
  /** The list as the page holds it: the refresh after the 404 no longer has the note. */
  const gone = () => {
    const notes = [view({ editable: true, removable: true })];
    refresh.mockImplementationOnce(() => notes.splice(0));
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 404));
    return mount(<PatientNotes patientId="patient-1" notes={notes} />);
  };

  it("still says so after a delete", async () => {
    const screen = gone();
    screen.click(DELETE);
    attach(screen);
    screen.click("מחיקה");
    await settle();
    expect(screen.find(DELETE)).toBeUndefined();
    expect(screen.text()).toContain(NOT_FOUND);
  });

  it("still says so after an edit", async () => {
    const screen = gone();
    screen.click(EDIT);
    (screen.nodes().find((n) => n.type === "form")!.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
    await settle();
    expect(areas(screen)).toHaveLength(0);
    expect(screen.text()).toContain(NOT_FOUND);
  });
});
