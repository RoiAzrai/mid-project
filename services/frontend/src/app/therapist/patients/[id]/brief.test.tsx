// The pre-session brief on the patient page. The real page and action run; only fetch is fake.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, settle, textOf } from "../../../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const patient = signToken(
  { role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
let token = therapist;
const refresh = vi.fn();
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
}));
// The small renderer cannot expand next/link, so it is a plain anchor here.
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { BriefSection } = await import("./BriefSection");
const { createBriefAction, deleteBriefAction } = await import("./brief-actions");
const { NoteForm } = await import("./new/NoteForm");
const { default: NewNotePage } = await import("./new/page");
const { briefView } = await import("../../../../lib/brief");
const { default: Page } = await import("./page");

const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const OTHER_ID = "20261124T090000000000Z-0123456789abcdef";
const AI = "http://ai.test:8003/patients/patient-1/brief";
const SAVED = "http://records.test:8002/patients/patient-1/brief";
const LABEL = "הצעה מתוך נוהלי המרפאה, לא אבחנה ולא המלצה טיפולית";
const CREATE = "צור תקציר";
const AGAIN = "צור מחדש";
const SHOW = /^הצג תקציר אחרון/;
const SAVE = "שמור כסיכום"; // removed in decision 49: no screen saves a brief as a summary
const CLOSE = "סגור";
const DELETE = "מחק";
const NO_NEW = "לא נוצר תקציר חדש להצגה. אפשר להציג את התקציר הקודם, לפי התאריך שלו.";
const DELETED = "התקציר נמחק";
const DELETE_FAILED = "מחיקת התקציר נכשלה. נסו שוב בעוד רגע.";
const FROM_BRIEF = "תקציר שנשמר";
const NONE_YET = "עדיין לא נוצר תקציר";
const NOT_ENOUGH = "אין מספיק מידע ברשומות";
const LOAD_FAILED = "לא הצלחנו לטעון את התקציר השמור";
const CREATE_FAILED = "לא ניתן ליצור תקציר כרגע. נסו שוב בעוד רגע.";
const DATABASE_DOWN_BODY = "השירות אינו זמין כרגע, נסו שוב בעוד מספר דקות";

const BRIEF = {
  status: "ok" as const,
  generated_at: "2026-12-08T07:30:00Z",
  prompt_version: "brief-v1",
  record_sentences: [
    { text: "SENTENCE-ONE", sources: [{ note_id: NOTE_ID, note_date: "2026-12-01" }] },
    {
      text: "SENTENCE-TWO",
      sources: [
        { note_id: NOTE_ID, note_date: "2026-12-01" },
        { note_id: OTHER_ID, note_date: "2026-11-24" },
      ],
    },
  ],
  suggestions: [{ text: "SUGGESTION-ONE", sources: [{ doc_id: "DOC-ID", title: "הכנה לפגישה", section: "לפני הפגישה", version: "1.2" }] }],
};
const EMPTY_BRIEF = { ...BRIEF, status: "not_enough_information" as const, record_sentences: [], suggestions: [] };
// What a screen reader says for a source number.
const FIRST = "מקור 1: רשומה מ-1 בדצמבר 2026";
const SECOND = "מקור 2: רשומה מ-24 בנובמבר 2026";
const view = (brief: object = BRIEF) => briefView({ ...BRIEF, ...brief }, "Asia/Jerusalem");

type Props = Parameters<typeof BriefSection>[0];
const open = (over: Partial<Props> = {}) =>
  mount(<BriefSection patientId="patient-1" saved={null} loadFailed={false} noteIds={[NOTE_ID]} {...over} />);
type Screen = ReturnType<typeof mount>;
/** The section with the saved brief shown, as after "הצג תקציר אחרון". */
const shown = (over: Partial<Props> = {}) => {
  const screen = open({ saved: view(), ...over });
  screen.click(SHOW);
  return screen;
};
const createButton = (screen: Screen) => screen.find(AGAIN) ?? screen.find(CREATE)!;
const alertText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("");
const links = (screen: Screen) => screen.nodes().filter((n) => n.type === "a");
const sourceLinks = (screen: Screen) => links(screen).filter((a) => String(a.props.href).startsWith("#note-"));
const sourceList = (screen: Screen) =>
  screen.nodes().filter((n) => n.type === "ol" && n.props["aria-label"] === "מקורות").flatMap((n) => n.children);
const done = (screen: Screen) => vi.waitFor(() => expect(createButton(screen).props["aria-busy"]).toBeFalsy());
const create = async (screen: Screen) => {
  (createButton(screen).props.onClick as () => void)();
  await done(screen);
};
const confirmDelete = async (screen: Screen) => {
  screen.click(DELETE);
  screen.click("מחיקה");
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await vi.waitFor(() => expect(screen.find(DELETE)?.props.disabled).toBeFalsy());
};

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => jsonResponse(body, status));

beforeEach(() => {
  token = therapist;
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the brief section", () => {
  it("joins the sentences into one paragraph, in order, each followed by its source numbers", () => {
    const screen = shown({ noteIds: [NOTE_ID, OTHER_ID] });
    const paragraphs = screen.nodes().filter((n) => n.type === "p" && textOf(n).includes("SENTENCE"));
    expect(paragraphs.map(textOf)).toEqual(["SENTENCE-ONE1 SENTENCE-TWO12"]);
    expect(sourceLinks(screen).slice(0, 3).map((a) => [textOf(a), a.props.href, a.props["aria-label"]])).toEqual([
      ["1", `#note-${NOTE_ID}`, FIRST],
      ["1", `#note-${NOTE_ID}`, FIRST],
      ["2", `#note-${OTHER_ID}`, SECOND],
    ]);
  });

  it("lists each source once under the paragraph, with the same numbers", () => {
    const screen = shown({ noteIds: [NOTE_ID, OTHER_ID] });
    expect(screen.text()).toContain("מקורות:");
    expect(sourceList(screen).map(textOf)).toEqual(["1. רשומה מ-1 בדצמבר 2026", "2. רשומה מ-24 בנובמבר 2026"]);
    expect(sourceLinks(screen).slice(3).map((a) => a.props.href)).toEqual([`#note-${NOTE_ID}`, `#note-${OTHER_ID}`]);
  });

  it("counts sources by note id, not by date: two notes of one day are two sources", () => {
    const sources = [NOTE_ID, OTHER_ID].map((note_id) => ({ note_id, note_date: "2026-12-01" }));
    const screen = shown({ saved: view({ record_sentences: [{ text: "SENTENCE-ONE", sources }] }) });
    expect(sourceList(screen).map(textOf)).toEqual(["1. רשומה מ-1 בדצמבר 2026", "2. רשומה מ-1 בדצמבר 2026"]);
  });

  it("has no source list without record sentences", () => {
    expect(shown({ saved: view(EMPTY_BRIEF) }).text()).not.toContain("מקורות:");
  });

  it("does not link to a note that is not on the page, and still names it to a screen reader", () => {
    const screen = shown({ noteIds: [] });
    expect(sourceLinks(screen)).toEqual([]);
    expect(screen.text()).toContain("רשומה מ-24 בנובמבר 2026");
    const hidden = screen.nodes().filter((n) => n.props.className === "visually-hidden").map(textOf);
    expect(hidden).toEqual([FIRST, FIRST, SECOND]);
  });

  // Named: a handbook suggestion is labelled and has its document and section, not its version.
  it("test_suggestion_has_section_and_label_but_no_version", () => {
    const screen = shown();
    const box = screen.nodes().find((n) => n.type === "aside")!;
    expect(textOf(box)).toContain(LABEL);
    expect(textOf(box)).toContain("SUGGESTION-ONE");
    expect(textOf(box)).toContain("הכנה לפגישה · לפני הפגישה");
    expect(textOf(box)).not.toContain("גרסה");
    expect(textOf(box)).not.toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain("DOC-ID");
  });

  it("has no suggestion box without suggestions", () => {
    const screen = shown({ saved: view({ suggestions: [] }) });
    expect(screen.nodes().some((n) => n.type === "aside")).toBe(false);
    expect(screen.text()).not.toContain(LABEL);
  });

  it("says when there is not enough information, and still offers to create", () => {
    const screen = shown({ saved: view(EMPTY_BRIEF) });
    expect(screen.text()).toContain(NOT_ENOUGH);
    expect(screen.text()).not.toContain(NONE_YET);
    expect(screen.find(AGAIN)!.props.disabled).toBe(false);
    expect(screen.text()).not.toContain(SAVE); // there is nothing to save
  });

  it("shows when the brief was created, in the app's time zone", () => {
    expect(shown().text()).toContain("נוצר ב-8 בדצמבר 2026, 09:30");
  });

  it("says when none was created yet", () => {
    expect(open().text()).toContain(NONE_YET);
  });

  it("creates a brief with the therapist's token and shows it", async () => {
    answer(BRIEF);
    const screen = open();
    await create(screen);
    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([["POST", AI]]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${therapist}`);
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(NONE_YET);
    expect(refresh).toHaveBeenCalled(); // a source may be a note the page does not have yet
  });

  // Named: while a new brief is written, the old one is not on the screen to be taken for it.
  it("hides the old brief while creating, and sends one request for a double click", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = shown();
    const onClick = screen.find(AGAIN)!.props.onClick as () => void;
    onClick();
    onClick(); // a second click before the screen renders again
    const button = screen.find(CREATE)!;
    expect(button.props.disabled).toBe(true);
    expect(button.props["aria-busy"]).toBe(true);
    expect(screen.nodes().filter((n) => n.props.role === "status").map(textOf).join("")).toContain("יוצר תקציר");
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.find(SHOW)).toBeUndefined();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse({ ...BRIEF, record_sentences: [{ ...BRIEF.record_sentences[0], text: "NEW-SENTENCE" }] }));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.find(AGAIN)!.props.disabled).toBeFalsy();
    expect(screen.text()).toContain("NEW-SENTENCE");
    expect(screen.text()).not.toContain("SENTENCE-TWO");
  });

  // Named: fixed Hebrew errors, never a service body, and no retry.
  it.each([
    [403, "המטופל/ת לא נמצא/ה"],
    [404, CREATE_FAILED],
    [422, CREATE_FAILED],
    [500, CREATE_FAILED],
    [502, CREATE_FAILED],
  ])("shows a fixed message for HTTP %i and does not show the old brief as the new one", async (status, message) => {
    answer({ detail: "RAW-BODY" }, status);
    const screen = shown();
    await create(screen);
    expect(alertText(screen)).toBe(message);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.text()).toContain(NO_NEW);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    screen.click(SHOW); // the old one is still there, when asked for by name and date
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(NO_NEW);
  });

  // Named: ai-service says "database down" with its own Hebrew text in a 502 body. The screen shows its own
  // fixed message, never that body.
  it("shows its own fixed message when ai-service answers 502 with its database-down text", async () => {
    answer({ detail: DATABASE_DOWN_BODY }, 502);
    const screen = open();
    await create(screen);
    expect(alertText(screen)).toBe(CREATE_FAILED);
    expect(screen.text()).not.toContain(DATABASE_DOWN_BODY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not offer an older brief after a failure when there is none", async () => {
    answer({}, 502);
    const screen = open();
    await create(screen);
    expect(screen.find(SHOW)).toBeUndefined();
    expect(screen.text()).not.toContain(NO_NEW);
  });

  it("says a timed-out brief may still arrive", async () => {
    fetchMock.mockRejectedValue(new DOMException("", "TimeoutError"));
    const screen = open();
    await create(screen);
    expect(alertText(screen)).toContain("ייתכן שהתקציר עדיין נוצר");
  });

  it.each([
    ["unreachable", () => fetchMock.mockRejectedValue(new TypeError("connect ECONNREFUSED http://ai.test:8003"))],
    ["not configured", () => vi.stubEnv("AI_URL", undefined)],
    ["a brief with a sentence that has no source", () => answer({ ...BRIEF, record_sentences: [{ text: "RAW-BODY", sources: [] }] })],
  ])("shows the fixed message when ai-service is %s", async (_, arrange) => {
    arrange();
    const screen = open();
    await create(screen);
    expect(alertText(screen)).toBe(CREATE_FAILED);
    expect(screen.text()).not.toContain("ai.test");
    expect(screen.text()).not.toContain("RAW-BODY");
  });
});

describe("opening, closing and deleting", () => {
  it("opens with no brief on the screen: a create button, and the last brief by its date", () => {
    const screen = open({ saved: view() });
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(LABEL);
    expect(textOf(screen.find(SHOW)!)).toBe("הצג תקציר אחרון (8 בדצמבר 2026, 09:30)");
    expect(screen.find(CREATE)).toBeDefined();
    for (const name of [AGAIN, CLOSE, DELETE]) expect(screen.find(name)).toBeUndefined();
  });

  // R8: it was a plain underlined link (the quiet variant).
  it("test_R8_create_brief_is_an_outlined_secondary_button_next_to_the_dark_show_button", () => {
    const screen = open({ saved: view() });
    const create = screen.find(CREATE)!;
    expect(create.type).toBe("button");
    expect(String(create.props.className)).toMatch(/secondary/);
    expect(String(create.props.className)).not.toMatch(/quiet/);
    expect(String(screen.find(SHOW)!.props.className)).toMatch(/primary/);
    // Same height: both use the shared button class (min-block-size: var(--tap)).
    expect(String(create.props.className).split(" ")[0]).toBe(String(screen.find(SHOW)!.props.className).split(" ")[0]);
  });

  it("offers no last brief when none was created", () => {
    expect(open().find(SHOW)).toBeUndefined();
  });

  it("shows create again, close and delete with a shown brief", () => {
    const screen = shown();
    for (const name of [AGAIN, CLOSE, DELETE]) expect(screen.find(name)).toBeDefined();
    expect(screen.find(CREATE)).toBeUndefined();
    expect(screen.find(SHOW)).toBeUndefined();
  });

  it("test_brief_shows_no_save_as_summary_button", () => {
    const screen = shown();
    expect(screen.text()).not.toContain(SAVE);
    expect(links(screen).some((a) => String(a.props.href).includes("from=brief") || String(a.props.href).includes("/new"))).toBe(false);
  });

  it("closes the brief without deleting it", () => {
    const screen = shown();
    screen.click(CLOSE);
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.find(SHOW)).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks before deleting, and חזרה sends nothing", () => {
    const screen = shown();
    screen.click(DELETE);
    expect(screen.text()).toContain("למחוק את התקציר?");
    screen.click("חזרה");
    expect(screen.text()).not.toContain("למחוק את התקציר?");
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted", 200, { patient_id: "patient-1", deleted: true }],
    ["already gone", 404, { detail: "No brief saved" }],
  ])("removes the brief once it is %s", async (_, status, body) => {
    answer(body, status);
    const screen = shown();
    await confirmDelete(screen);
    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([["DELETE", SAVED]]);
    expect(screen.text()).toContain(DELETED);
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.find(SHOW)).toBeUndefined();
    expect(refresh).toHaveBeenCalled();
  });

  it("keeps the brief and says so when the delete fails", async () => {
    answer({ detail: "RAW-BODY" }, 500);
    const screen = shown();
    await confirmDelete(screen);
    expect(alertText(screen)).toBe(DELETE_FAILED);
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(DELETED);
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  // A deleted or edited note that the brief cites removes it on the server; the page then has none.
  it("drops a shown brief that the server no longer has", () => {
    let saved: Props["saved"] = view();
    const Host = () => <BriefSection patientId="patient-1" saved={saved} loadFailed={false} noteIds={[]} />;
    const screen = mount(<Host />);
    screen.click(SHOW);
    saved = null;
    screen.text(); // the render that notices the change
    expect(screen.text()).not.toContain("SENTENCE-ONE");
    expect(screen.find(SHOW)).toBeUndefined();
  });

  it("test_delete_brief_rejects_patient_token", async () => {
    token = patient;
    await expect(deleteBriefAction("patient-1")).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not call the service to delete for a malformed id", async () => {
    expect(await deleteBriefAction("a/../b")).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the new-summary page: every summary belongs to one meeting", () => {
  const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", treatment_approaches: [], focus_topics: [], index_event: null };
  const slot = (start: string, patientId = "patient-1", status = "booked") => ({
    slot_id: start,
    start_time: start,
    end_time: start,
    status,
    published: true,
    patient_id: patientId,
  });
  const linked = (appointment: string) => ({
    note_id: NOTE_ID,
    patient_id: "patient-1",
    type: "written",
    status: "approved",
    text: "תוכן לדוגמה",
    homework: null,
    s3_key: null,
    published: false,
    from_brief: false,
    created_at: "2026-12-01T09:00:00+00:00",
    updated_at: "2026-12-01T09:00:00+00:00",
    appointment_id: appointment,
    attempt: null,
    failed_stage: null,
    error_code: null,
    files_deleted_at: null,
    edited_at: null,
  });
  // Two meetings that started (the older one has a summary), one cancelled, another patient's, and one not started yet.
  const SLOTS = [
    slot("2026-11-24T08:00:00Z"),
    slot("2026-12-01T08:00:00Z"),
    slot("2026-12-02T08:00:00Z", "patient-1", "cancelled"),
    slot("2026-12-03T08:00:00Z", "patient-2"),
    slot("2030-01-06T08:00:00Z"),
  ];
  const serve = ({ slots = SLOTS as unknown, notes = [linked("2026-11-24T08:00:00Z")] as unknown, slotsStatus = 200 } = {}) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/slots") ? jsonResponse(slots, slotsStatus) : url.endsWith("/notes") ? jsonResponse(notes) : url.endsWith("/consents") ? jsonResponse({}) : jsonResponse(PATIENT),
    );
  const render = async (query: { appointment?: string } = {}) =>
    renderToStaticMarkup(await NewNotePage({ params: Promise.resolve({ id: "patient-1" }), searchParams: Promise.resolve(query) })).replaceAll("<!-- -->", "");

  // The elements the page returns, found by their props: the form is a client component.
  const findProp = (node: unknown, name: string): unknown => {
    if (!node || typeof node !== "object") return undefined;
    const props = (node as { props?: Record<string, unknown> }).props;
    if (props && name in props) return props[name];
    for (const child of [props?.children].flat(Infinity)) {
      const found = findProp(child, name);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const tree = (query: { appointment?: string }) => NewNotePage({ params: Promise.resolve({ id: "patient-1" }), searchParams: Promise.resolve(query) });
  // Only meetings without a summary are offered (R3): the 24 November one has a summary.
  const OPTIONS = [{ slotId: "2026-12-01T08:00:00Z", label: "יום שלישי, 1 בדצמבר, 10:00" }];
  const recordingOf = (appointment: string, status: string) => ({ ...linked(appointment), type: "audio", status, text: null, attempt: 1 });
  const type = (screen: ReturnType<typeof mount>, text: string) => {
    const area = screen.nodes().find((n) => n.type === "textarea")!;
    (area.props.onChange as (event: object) => void)({ target: { value: text } });
  };
  const submit = (screen: ReturnType<typeof mount>) => {
    const form = screen.nodes().find((n) => n.type === "form")!;
    (form.props.onSubmit as (event: object) => void)({ preventDefault() {} });
  };
  const saveButton = (screen: ReturnType<typeof mount>) => screen.find("שמירת הסיכום")!;

  it("test_new_page_passes_a_valid_appointment_to_the_form_and_shows_the_meeting_line", async () => {
    serve();
    expect(findProp(await tree({ appointment: "2026-12-01T08:00:00Z" }), "appointmentId")).toBe("2026-12-01T08:00:00Z");
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).toContain("סיכום לפגישה: <bdi>יום שלישי, 1 בדצמבר, 10:00</bdi>");
    expect(html).not.toContain("<select"); // the meeting is known: no picker
  });

  // R3: one summary per meeting, enforced here only. The server still accepts a second written summary.
  it("test_R3_a_valid_appointment_whose_meeting_has_a_summary_shows_a_message_and_a_link_and_no_form", async () => {
    serve();
    const html = await render({ appointment: "2026-11-24T08:00:00Z" });
    expect(html).toContain("לפגישה הזו כבר יש סיכום");
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients\/patient-1"[^>]*>לדף המטופל\/ת<\/a>/);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("העלאת הקלטה");
    expect(findProp(await tree({ appointment: "2026-11-24T08:00:00Z" }), "appointmentId")).toBeUndefined();
  });

  it.each(["transcribing", "summarizing"])("test_R3_a_valid_appointment_whose_recording_is_%s_says_it_is_processed_and_shows_no_form", async (status) => {
    serve({ notes: [recordingOf("2026-12-01T08:00:00Z", status)] });
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).toContain("ההקלטה של הפגישה הזו בעיבוד");
    expect(html).toContain('href="/therapist/patients/patient-1"');
    expect(html).not.toContain("<form");
    expect(html).not.toContain("העלאת הקלטה");
  });

  it.each(["failed", "withdrawn"])("test_R3_a_meeting_whose_only_recording_is_%s_can_still_be_given_a_summary", async (status) => {
    serve({ notes: [linked("2026-11-24T08:00:00Z"), recordingOf("2026-12-01T08:00:00Z", status)] });
    expect(findProp(await tree({ appointment: "2026-12-01T08:00:00Z" }), "appointmentId")).toBe("2026-12-01T08:00:00Z");
    expect(findProp(await tree({}), "meetings")).toEqual(OPTIONS);
  });

  it("test_a_meeting_whose_only_recording_is_a_stale_uploaded_one_shows_the_form_with_the_upload_option", async () => {
    serve({ notes: [recordingOf("2026-12-01T08:00:00Z", "uploaded")] });
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).not.toContain("בעיבוד");
    expect(html).toContain(">העלאת הקלטה</button>");
    expect(html).toContain("<textarea");
    expect(findProp(await tree({ appointment: "2026-12-01T08:00:00Z" }), "appointmentId")).toBe("2026-12-01T08:00:00Z");
  });

  it("test_a_meeting_whose_only_recording_is_a_stale_uploaded_one_is_in_the_picker", async () => {
    serve({ notes: [recordingOf("2026-12-01T08:00:00Z", "uploaded"), linked("2026-11-24T08:00:00Z")] });
    expect(findProp(await tree({}), "meetings")).toEqual(OPTIONS);
  });

  it.each(["draft", "approved"])("test_a_%s_recording_still_counts_as_a_summary_on_the_new_page", async (status) => {
    serve({ notes: [recordingOf("2026-12-01T08:00:00Z", status), linked("2026-11-24T08:00:00Z")] });
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).toContain("לפגישה הזו כבר יש סיכום");
    expect(html).not.toContain("<form");
  });

  it("test_R3_the_picker_leaves_out_meetings_with_a_summary_or_a_recording_in_progress", async () => {
    serve({ notes: [linked("2026-11-24T08:00:00Z"), recordingOf("2026-12-01T08:00:00Z", "transcribing")] });
    const html = await render({});
    expect(html).toContain("לכל הפגישות שהתקיימו כבר יש סיכום, או שההקלטה שלהן בעיבוד");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<form");
  });

  it("test_R6_a_meeting_without_a_summary_offers_two_ways_to_make_one", async () => {
    serve();
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).toContain(">כתיבת סיכום</button>");
    expect(html).toContain(">העלאת הקלטה</button>");
    expect(html).toContain("<textarea"); // writing is the first way
    expect(findProp(await tree({ appointment: "2026-12-01T08:00:00Z" }), "consent")).toEqual({ patient: false, therapist: false, locked: false });
  });

  it("test_R6_the_upload_gets_the_consent_of_that_meeting", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/slots") ? jsonResponse(SLOTS) : url.endsWith("/notes") ? jsonResponse([]) : url.endsWith("/consents") ? jsonResponse({ "2026-12-01T08:00:00Z": { patient: true, therapist: false, locked: false } }) : jsonResponse(PATIENT),
    );
    expect(findProp(await tree({ appointment: "2026-12-01T08:00:00Z" }), "consent")).toEqual({ patient: true, therapist: false, locked: false });
  });

  it.each([
    ["another patient's meeting", "2026-12-03T08:00:00Z"],
    ["a cancelled meeting", "2026-12-02T08:00:00Z"],
    ["a meeting that has not started", "2030-01-06T08:00:00Z"],
    ["an unknown meeting", "2026-12-07T08:00:00Z"],
  ])("test_new_page_ignores_an_appointment_not_in_this_patients_meetings_and_shows_the_picker (%s)", async (_case, appointment) => {
    serve();
    expect(findProp(await tree({ appointment }), "appointmentId")).toBeUndefined();
    const html = await render({ appointment });
    expect(html).not.toContain("סיכום לפגישה");
    expect(html).toMatch(/<select[^>]*required/);
  });

  it("test_new_page_with_an_appointment_shows_no_form_when_the_meetings_cannot_be_read", async () => {
    serve({ slots: { detail: "RAW-BODY" }, slotsStatus: 500 });
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html).toContain("לא הצלחנו לטעון את הפגישות");
    expect(html).not.toContain("סיכום לפגישה");
    expect(html).not.toContain("<form");
  });

  it.each(["tomorrow", "2026-12-07", "2026-13-45T08:00:00Z", "<b>x</b>"])("test_new_page_treats_a_malformed_appointment_as_none_and_asks_for_a_meeting_%s", async (appointment) => {
    serve();
    expect(findProp(await tree({ appointment }), "appointmentId")).toBeUndefined();
    const html = await render({ appointment });
    expect(html).not.toContain("סיכום לפגישה");
    expect(html).toContain("<select");
  });

  it("test_new_page_without_the_param_lists_only_the_started_meetings_without_a_summary_newest_first", async () => {
    serve({ notes: [linked("2026-11-24T08:00:00Z")], slots: [...SLOTS, slot("2026-11-10T08:00:00Z")] });
    expect(findProp(await tree({}), "meetings")).toEqual([...OPTIONS, { slotId: "2026-11-10T08:00:00Z", label: "יום שלישי, 10 בנובמבר, 10:00" }]);
    const html = await render({});
    expect(html).toContain("הפגישה שהסיכום שייך אליה");
    expect(html).toMatch(/<select[^>]*required/);
    expect(html).not.toContain("(אין סיכום)");
    expect(html).not.toContain("2030");
    expect(html).not.toContain("24 בנובמבר"); // it has a summary
    expect(html.indexOf("1 בדצמבר")).toBeLessThan(html.indexOf("10 בנובמבר"));
  });

  it("test_new_page_without_a_meeting_that_started_shows_a_message_and_no_form", async () => {
    serve({ slots: [slot("2030-01-06T08:00:00Z")] });
    const html = await render({});
    expect(html).toContain("עדיין אין פגישה שהתקיימה עם המטופל/ת");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("שמירת הסיכום");
  });

  it("test_new_page_says_so_and_shows_no_form_when_the_meetings_cannot_be_read", async () => {
    serve({ slots: { detail: "RAW-BODY" }, slotsStatus: 500 });
    const html = await render({});
    expect(html).toContain("לא הצלחנו לטעון את הפגישות");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("RAW-BODY");
  });

  it("test_new_page_without_the_param_requires_a_choice_and_blocks_saving", async () => {
    answer({}, 500);
    const screen = mount(<NoteForm patientId="patient-1" meetings={OPTIONS} />);
    type(screen, "טקסט");
    expect(saveButton(screen).props.disabled).toBe(true);
    submit(screen); // Enter in a field still submits: the form refuses it
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alertText(screen)).toBe("יש לבחור את הפגישה שהסיכום שייך אליה.");
  });

  it("test_new_page_sends_the_chosen_meeting", async () => {
    answer({}, 500); // only what is sent matters here
    const screen = mount(<NoteForm patientId="patient-1" meetings={OPTIONS} />);
    const select = screen.nodes().find((n) => n.type === "select")!;
    (select.props.onChange as (event: object) => void)({ target: { value: "2026-12-01T08:00:00Z" } });
    type(screen, "טקסט");
    expect(saveButton(screen).props.disabled).toBe(false);
    submit(screen);
    await settle();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ text: "טקסט", homework: null, appointment_id: "2026-12-01T08:00:00Z" });
  });

  it("test_note_form_sends_the_appointment_id_it_was_given", async () => {
    answer({}, 500);
    const screen = mount(<NoteForm patientId="patient-1" appointmentId="2026-12-07T08:00:00Z" />);
    expect(screen.nodes().some((n) => n.type === "select")).toBe(false);
    type(screen, "טקסט");
    submit(screen);
    await settle();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ text: "טקסט", homework: null, appointment_id: "2026-12-07T08:00:00Z" });
  });

  it("starts empty, does not read the brief and never marks a note as from a brief", async () => {
    serve();
    const html = await render({ appointment: "2026-12-01T08:00:00Z" });
    expect(html.match(/<textarea[^>]*>([^<]*)<\/textarea>/)![1]).toBe("");
    expect(fetchMock.mock.calls.some(([url]) => url === SAVED)).toBe(false);
    expect(html).not.toContain("מולא מהתקציר");
  });
});

describe("the create action", () => {
  it("test_brief_rejects_patient_token", async () => {
    token = patient;
    await expect(createBriefAction("patient-1")).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not call the service for a malformed id", async () => {
    expect(await createBriefAction("a/../b")).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 sends the user to /login", async () => {
    answer({}, 401);
    await expect(createBriefAction("patient-1")).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  // Named: AI_URL and the token stay on the server.
  it("returns no token and no service URL, and no browser file reads the settings", async () => {
    answer(BRIEF);
    const result = JSON.stringify(await createBriefAction("patient-1"));
    expect(result).not.toContain("ai.test");
    expect(result).not.toContain(therapist);
    for (const name of ["./BriefSection.tsx", "../../../../lib/brief.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toMatch(/lib\/config|from "\.\/config"|process\.env|AI_URL|callService|api\/ai/);
    }
  });
});

describe("the saved brief on the patient page", () => {
  const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", treatment_approaches: [], focus_topics: [], index_event: null };
  const NOTE = {
    note_id: NOTE_ID,
    patient_id: "patient-1",
    type: "written",
    status: "approved",
    text: "תוכן לדוגמה",
    homework: null,
    s3_key: null,
    published: false,
    created_at: "2026-12-01T09:00:00+00:00",
    updated_at: "2026-12-01T09:00:00+00:00",
    appointment_id: null,
    attempt: null,
    failed_stage: null,
    error_code: null,
    files_deleted_at: null,
    edited_at: null,
  };
  // An approved recording summary is a source too: its row is in the recordings card.
  const RECORDING = { ...NOTE, note_id: OTHER_ID, type: "audio", appointment_id: "2026-11-24T08:00:00Z", attempt: 1 };
  const serve = (brief: () => Response) =>
    fetchMock.mockImplementation(async (url: string) =>
      url === SAVED
        ? brief()
        : jsonResponse(url.includes("/slots") ? [] : url.endsWith("/consents") ? {} : url.endsWith("/notes") ? [NOTE, RECORDING] : PATIENT),
    );
  const render = async () => renderToStaticMarkup(await Page({ params: Promise.resolve({ id: "patient-1" }) }));

  it("offers it first without showing it, has a row for each source, and does not call ai-service", async () => {
    serve(() => jsonResponse(BRIEF));
    const html = await render();
    expect(html.indexOf("תקציר לפני פגישה")).toBeLessThan(html.indexOf("פגישות וסיכומים"));
    expect(html).toContain("הצג תקציר אחרון");
    expect(html).not.toContain('class="visually-hidden">מקור');
    expect(html).not.toContain(LABEL);
    for (const id of [NOTE_ID, OTHER_ID]) expect(html).toMatch(new RegExp(`<li[^>]*id="note-${id}"`));
    expect(fetchMock.mock.calls.some(([url]) => (url as string).startsWith("http://ai.test"))).toBe(false);
    expect(html).not.toContain("ai.test");
    expect(html).not.toContain("records.test");
    expect(html).not.toContain(therapist);
  });

  it("labels a summary that was saved from a brief, and only that one", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      jsonResponse(
        url === SAVED || url.includes("/slots") ? [] : url.endsWith("/consents") ? {} : url.endsWith("/notes") ? [{ ...NOTE, from_brief: true }, { ...NOTE, note_id: OTHER_ID }] : PATIENT,
      ),
    );
    const html = await render();
    expect(html.split(FROM_BRIEF)).toHaveLength(2); // one marker, on the one note saved from a brief
    expect(html).not.toContain("נוצר מתקציר");
    expect(html).not.toContain("מקור: תקציר לפני פגישה");
  });

  it("says none was created on a 404", async () => {
    serve(() => jsonResponse({ detail: "No brief saved" }, 404));
    const html = await render();
    expect(html).toContain(NONE_YET);
    expect(html).not.toContain(LOAD_FAILED);
    expect(html).not.toContain("No brief saved");
  });

  it.each([
    ["a 500", () => jsonResponse({ detail: "RAW-BODY" }, 500)],
    ["a malformed brief", () => jsonResponse({ status: "RAW-BODY" })],
  ])("keeps the rest of the page on %s", async (_, brief) => {
    serve(brief);
    const html = await render();
    expect(html).toContain(LOAD_FAILED);
    expect(html).not.toContain(NONE_YET);
    expect(html).toContain("תוכן לדוגמה");
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 on the brief sends the user to /login", async () => {
    serve(() => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});
