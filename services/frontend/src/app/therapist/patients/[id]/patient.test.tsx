import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentHref, NAV } from "../../../../lib/nav";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const newModule = await import("./new/page");
const Page = pageModule.default;
const render = async (id = "patient-1") => renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }));

const MISSING = "המטופל/ת לא נמצא/ה";
const GENERIC = "אירעה שגיאה. נסו שוב.";
const EMPTY = "אין סיכומים עדיין";
const PATIENT = {
  patient_id: "patient-1",
  display_name: "נועה דמו",
  gender: "female",
  treatment_approaches: [],
  focus_topics: [],
  index_event: "SECRET-EVENT",
};
const note = (over: object = {}) => ({
  note_id: "20261207T080000000000Z-0123456789abcdef",
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "תוכן לדוגמה",
  homework: "משימה לדוגמה",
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
  ...over,
});
const file = (type: "pdf" | "audio") => note({ type, status: "uploaded", text: null, homework: null, s3_key: `${type}/SECRET-KEY` });

let fetchMock: ReturnType<typeof vi.fn>;
const noBrief = () => jsonResponse({ detail: "No brief saved" }, 404);
const serve = (notes: unknown, patient: unknown = PATIENT) =>
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith("/brief")
      ? noBrief()
      : jsonResponse(url.includes("/slots") ? [] : url.endsWith("/consents") ? {} : url.endsWith("/notes") ? notes : patient),
  );

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patient page", () => {
  it("shows the patient's avatar before the name in the header", async () => {
    serve([]);
    const html = await render();
    expect(html.indexOf('aria-label="מטופלת"')).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="מטופלת"')).toBeLessThan(html.indexOf("<bdi>נועה דמו</bdi>"));
  });

  it("reads that patient, their saved brief, consents and notes and the therapist's slots, on every request", async () => {
    serve([]);
    await render();
    const urls = fetchMock.mock.calls.map(([url]) => url as string).sort();
    expect(urls[0]).toBe("http://appointments.test:8001/slots"); // upcoming ones too
    expect(urls.slice(1)).toEqual([
      "http://records.test:8002/patients/patient-1",
      "http://records.test:8002/patients/patient-1/brief",
      "http://records.test:8002/patients/patient-1/consents",
      "http://records.test:8002/patients/patient-1/notes",
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageModule.dynamic).toBe("force-dynamic");
    expect(Object.keys(pageModule).sort()).toEqual(["default", "dynamic"]); // no note text in metadata
  });

  it("shows the name and the brief, meetings and unlinked-notes sections with no form", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toMatch(/<h1[^>]*><bdi>נועה דמו<\/bdi><\/h1>/);
    expect(html).not.toContain("חזרה לרשימת המטופלים"); // the back button in the shell replaces it
    expect(html.match(/<section/g)).toHaveLength(4); // brief, meetings to come, meetings and summaries, the unlinked note's group
    // The meetings section is a heading with the number of meetings that started (none here).
    expect(html).toMatch(/<h2[^>]*><span>פגישות וסיכומים<\/span><span[^>]*>0 פגישות<\/span><\/h2>/);
    // The old separate sections are gone.
    expect(html).not.toContain("פגישות והקלטות");
    expect(html).not.toMatch(/<h2[^>]*>סיכומים<\/h2>/);
    expect(html).not.toContain(">צור סיכום</a>");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).not.toContain(EMPTY);
  });

  it("gives each note a row: date, time, type and status, collapsed", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toMatch(/סיכום מתאריך 7 בדצמבר 2026, (<!-- -->)?<bdi dir="ltr">10:00<\/bdi>/);
    expect(html).toContain("כתוב · מאושר");
    expect(html).toMatch(/aria-expanded="false"/);
    expect(html).toMatch(/<div[^>]*hidden=""[^>]*><p dir="auto"[^>]*>תוכן לדוגמה/);
    expect(html).toContain("משימה לדוגמה");
  });

  it("lists the newest note first", async () => {
    serve([note(), note({ note_id: "20261208T080000000000Z-0123456789abcdef", created_at: "2026-12-08T08:00:00+00:00" })]);
    const html = await render();
    expect(html.indexOf("8 בדצמבר")).toBeLessThan(html.indexOf("7 בדצמבר"));
    expect(html.match(/<li/g)).toHaveLength(2);
  });

  it("says so when there are no meetings, and shows no group for unlinked notes", async () => {
    serve([]);
    const html = await render();
    expect(html).toContain("אין פגישות עתידיות");
    expect(html).toContain("עדיין אין פגישה שהתקיימה עם המטופל/ת");
    expect(html).not.toContain("שאינם משויכים לפגישה");
    expect(html).not.toContain(EMPTY);
  });

  // Named: a PDF or an unapproved recording never shows a share button.
  it.each(["pdf", "audio"] as const)("a %s upload never shows a share button", async (type) => {
    serve([file(type), { ...file(type), note_id: "20261208T080000000000Z-0123456789abcdef", published: true }]);
    const html = await render();
    expect(html).not.toContain("שיתוף");
    expect(html).not.toContain("SECRET-KEY");
  });

  it("offers sharing for a private written note, and unsharing for a shared one", async () => {
    serve([note()]);
    const unshared = await render();
    expect(unshared).toContain(">שיתוף עם המטופל/ת</button>");
    expect(unshared).toContain("פרטי");
    expect(unshared).not.toContain("שותף");
    serve([note({ published: true })]);
    const shared = await render();
    expect(shared).toContain("שותף</span>");
    expect(shared).toContain(">ביטול השיתוף</button>");
    expect(shared).not.toContain(">שיתוף עם המטופל/ת</button>");
  });

  const STARTED = {
    slot_id: "2026-12-01T08:00:00Z",
    start_time: "2026-12-01T08:00:00Z",
    end_time: "2026-12-01T08:50:00Z",
    status: "booked",
    published: true,
    patient_id: "patient-1",
  };
  const EARLIER = { ...STARTED, slot_id: "2026-11-24T08:00:00Z", start_time: "2026-11-24T08:00:00Z", end_time: "2026-11-24T08:50:00Z" };
  const NEXT = { ...STARTED, slot_id: "2099-01-05T08:00:00Z", start_time: "2099-01-05T08:00:00Z", end_time: "2099-01-05T08:50:00Z" };
  const both = { patient: true, therapist: true, locked: false };
  const serveSlots = (slots: unknown, notes: unknown, consents: unknown = { [STARTED.slot_id]: both }) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/brief")
        ? noBrief()
        : jsonResponse(url.includes("/slots") ? slots : url.endsWith("/consents") ? consents : url.endsWith("/notes") ? notes : PATIENT),
    );
  const linked = (over: object = {}) => note({ appointment_id: STARTED.slot_id, ...over });
  const recordingOf = (status: string, over: object = {}) => ({
    ...file("audio"),
    note_id: "20261201T090000000000Z-0123456789abcdef",
    status,
    appointment_id: STARTED.slot_id,
    attempt: 1,
    ...over,
  });
  /** The part of the page for one section, by its heading. */
  const sectionOf = (html: string, heading: string) => html.slice(html.indexOf(heading)).split("</section>")[0];
  const addLink = (slotId: string) => `href="/therapist/patients/patient-1/new?appointment=${slotId}"`;

  it("test_R5_the_sections_come_in_order_upcoming_meetings_then_the_unlinked_group", async () => {
    serveSlots([STARTED, NEXT], [note()]);
    const html = await render();
    const order = ["תקציר לפני פגישה", "פגישות עתידיות", "פגישות וסיכומים", "שאינם משויכים לפגישה"].map((heading) => html.indexOf(heading));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("test_R5_upcoming_meetings_list_this_patients_booked_ones_with_date_and_time_read_only", async () => {
    const OTHER = { ...NEXT, slot_id: "2099-02-05T08:00:00Z", start_time: "2099-02-05T08:00:00Z", patient_id: "patient-2" };
    const CANCELLED = { ...NEXT, slot_id: "2099-03-05T08:00:00Z", start_time: "2099-03-05T08:00:00Z", status: "cancelled" };
    serveSlots([STARTED, NEXT, OTHER, CANCELLED], []);
    const upcoming = sectionOf(await render(), "פגישות עתידיות");
    expect(upcoming.match(/<li/g)).toHaveLength(1);
    expect(upcoming).toMatch(/5 בינואר/);
    expect(upcoming).toContain("10:00"); // 08:00 UTC in Asia/Jerusalem (winter time)
    expect(upcoming).not.toMatch(/<(a|button|input)/); // read only
  });

  it("test_R5_upcoming_meetings_say_so_when_there_are_none", async () => {
    serveSlots([STARTED], []);
    expect(sectionOf(await render(), "פגישות עתידיות")).toContain("אין פגישות עתידיות");
  });

  it("test_R5_every_started_meeting_is_a_row_newest_first_and_future_ones_are_not", async () => {
    serveSlots([EARLIER, STARTED, NEXT], []);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain("2 פגישות");
    expect(meetings.indexOf("1 בדצמבר 2026")).toBeGreaterThan(-1);
    expect(meetings.indexOf("1 בדצמבר 2026")).toBeLessThan(meetings.indexOf("24 בנובמבר 2026"));
    expect(meetings).not.toContain("2099");
  });

  it("test_R5_a_meeting_without_a_summary_has_an_add_summary_button_to_new_with_its_slot_id", async () => {
    serveSlots([STARTED], []);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain("אין סיכום");
    const button = meetings.match(/<a[^>]*>הוסף סיכום<\/a>/)![0];
    expect(button).toContain(addLink(STARTED.slot_id));
    expect(button).toMatch(/secondary/);
  });

  it.each([
    ["a linked written summary", [linked()]],
    ["a draft recording", [recordingOf("draft", { text: "T" })]],
    ["an approved recording", [recordingOf("approved", { text: "T" })]],
  ])("test_R5_a_meeting_with_%s_shows_it_has_a_summary_and_no_add_button", async (_, notes) => {
    serveSlots([STARTED], notes);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain("יש סיכום");
    expect(meetings).not.toContain("הוסף סיכום");
    expect(meetings).not.toContain("אין סיכום");
  });

  it("test_R5_a_linked_written_summary_is_in_its_meeting_with_a_way_to_open_and_edit_it", async () => {
    serveSlots([STARTED], [linked({ status: "approved" })]);
    const html = await render();
    const meetings = sectionOf(html, "פגישות וסיכומים");
    expect(meetings).toContain("כתוב · מאושר");
    expect(meetings).toContain("תוכן לדוגמה");
    expect(meetings).toContain('aria-label="תוכן הסיכום:');
    expect(meetings).toContain(">ערוך</button>");
    expect(html).not.toContain("שאינם משויכים לפגישה"); // it is not a leftover
  });

  it.each(["transcribing", "summarizing"])("test_R5_a_meeting_whose_recording_is_%s_is_processing_and_has_no_add_button", async (status) => {
    serveSlots([STARTED], [recordingOf(status)]);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain("בעיבוד");
    expect(meetings).not.toContain("הוסף סיכום");
  });

  it("test_a_meeting_whose_only_recording_is_a_stale_uploaded_one_shows_add_summary_and_not_processing", async () => {
    serveSlots([STARTED], [recordingOf("uploaded")]);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain(">הוסף סיכום</a>");
    expect(meetings).toContain("אין סיכום");
    expect(meetings).not.toContain("בעיבוד");
  });

  it.each(["draft", "approved"])("test_a_meeting_whose_recording_is_%s_has_a_summary_and_no_add_button", async (status) => {
    serveSlots([STARTED], [recordingOf(status)]);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain("יש סיכום");
    expect(meetings).not.toContain("הוסף סיכום");
  });

  it.each(["failed", "withdrawn"])("test_R5_a_meeting_whose_only_recording_is_%s_has_no_summary_and_an_add_button", async (status) => {
    serveSlots([STARTED], [recordingOf(status)]);
    const meetings = sectionOf(await render(), "פגישות וסיכומים");
    expect(meetings).toContain(">הוסף סיכום</a>");
  });

  it("test_R5_the_row_keeps_the_consent_and_approval_and_has_no_upload_button_or_file_field", async () => {
    serveSlots([STARTED], [recordingOf("draft", { text: "TEXT-OF-DRAFT" })], { [STARTED.slot_id]: both });
    const html = await render();
    expect(html).toContain("הסכמה משני הצדדים");
    expect(html).toContain("ביטול ההסכמה שלי");
    expect(html).toContain("TEXT-OF-DRAFT");
    expect(html).toContain("אישור הסיכום");
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain("העלאת ההקלטה");
  });

  // Decision 51: the closed row says when, the status and (for a draft) the approval badge; the rest is in the details.
  const rowAndDetails = (html: string) => {
    const meetings = sectionOf(html, "פגישות וסיכומים");
    const at = meetings.indexOf('<div id="meeting-details-');
    return { row: at < 0 ? meetings : meetings.slice(0, at), details: at < 0 ? "" : meetings.slice(at) };
  };

  it("test_D1_a_meeting_with_no_recording_and_no_consent_has_no_chevron_and_no_details_and_no_consent_control", async () => {
    serveSlots([STARTED], [], {});
    const { row, details } = rowAndDetails(await render());
    expect(row).toContain("אין סיכום");
    expect(row).toContain(">הוסף סיכום</a>");
    expect(row).not.toContain("פרטי הפגישה");
    expect(row).not.toContain("aria-expanded");
    expect(details).toBe("");
    expect(await render()).not.toContain("אני מסכים/ה להקלטה"); // consent is given where the recording is uploaded (/new)
  });

  it("test_D1_a_consent_already_given_without_a_recording_can_still_be_withdrawn_inside_the_details", async () => {
    serveSlots([STARTED], [], { [STARTED.slot_id]: both });
    const { row, details } = rowAndDetails(await render());
    expect(row).toContain("פרטי הפגישה");
    expect(row).not.toContain("ביטול ההסכמה שלי");
    expect(details).toContain("ביטול ההסכמה שלי");
    expect(details).toContain("הסכמת המטופל/ת");
  });

  it("test_D1_the_details_are_closed_by_default_and_the_toggle_names_its_meeting_and_controls_them", async () => {
    serveSlots([STARTED], [recordingOf("draft", { text: "TEXT-OF-DRAFT" })]);
    const { row, details } = rowAndDetails(await render());
    const toggle = row.match(/<button[^>]*aria-controls="meeting-details-[^"]*"[^>]*>/)![0];
    expect(toggle).toContain('aria-expanded="false"');
    expect(toggle).toMatch(/aria-label="פרטי הפגישה: פגישה מתאריך 1 בדצמבר 2026, 10:00"/);
    expect(details).toMatch(/^<div id="meeting-details-[^"]*" class="[^"]*" hidden=""/);
  });

  it("test_D1_the_row_of_a_draft_shows_the_waiting_for_approval_badge_and_the_approval_button_is_in_the_details", async () => {
    serveSlots([STARTED], [recordingOf("draft", { text: "TEXT-OF-DRAFT" })], { [STARTED.slot_id]: both });
    const { row, details } = rowAndDetails(await render());
    expect(row).toContain("ממתין לאישור");
    expect(row).toContain("יש סיכום");
    expect(row).not.toContain("אישור הסיכום");
    expect(row).not.toContain("TEXT-OF-DRAFT");
    expect(details).toContain("אישור הסיכום");
    expect(details).toContain("TEXT-OF-DRAFT");
  });

  it("test_D1_an_approved_recording_has_no_waiting_badge", async () => {
    serveSlots([STARTED], [recordingOf("approved", { text: "T" })]);
    expect(rowAndDetails(await render()).row).not.toContain("ממתין לאישור");
  });

  // Named: nothing of the old row is lost; every action is inside the details and none is in the row.
  it.each([
    ["uploaded", ["המשך לעיבוד"]],
    ["draft", ["ביטול ההסכמה שלי", "הסכמת המטופל/ת", "מוכן לעיון", "אישור הסיכום", "הצגת התמליל", "מחיקת ההקלטה"]],
    ["approved", ["ביטול ההסכמה שלי", "מאושר", "הצגת התמליל", "הורדת הסיכום כ-PDF", "שיתוף עם המטופל/ת", "מחיקת ההקלטה"]],
    ["failed", ["העיבוד נכשל", "מחיקת ההקלטה"]],
    ["withdrawn", ["בוטל"]],
  ])("test_D1_every_action_and_status_of_a_%s_recording_is_reachable_inside_the_details_and_none_is_in_the_row", async (status, names) => {
    serveSlots([STARTED], [recordingOf(status, { text: "T", failed_stage: "summary" })], { [STARTED.slot_id]: both });
    const { row, details } = rowAndDetails(await render());
    for (const name of names) {
      expect(details).toContain(name);
      expect(row).not.toContain(name);
    }
  });

  it("test_D1_a_written_summary_is_inside_the_details_and_its_buttons_work_from_there", async () => {
    serveSlots([STARTED], [linked({ status: "approved" })]);
    const { row, details } = rowAndDetails(await render());
    expect(row).not.toContain("תוכן לדוגמה");
    for (const name of ["תוכן לדוגמה", ">ערוך</button>", "מחיקת הסיכום", "הורדת הסיכום כ-PDF", "שיתוף עם המטופל/ת"]) expect(details).toContain(name);
  });

  it("test_D1_the_upcoming_meetings_and_the_unlinked_group_are_not_collapsed_rows", async () => {
    const OLD = note({ note_id: "20261101T080000000000Z-0123456789abcdef", created_at: "2026-11-01T08:00:00+00:00", text: "OLD-NOTE" });
    serveSlots([STARTED, NEXT], [OLD]);
    const html = await render();
    expect(sectionOf(html, "פגישות עתידיות").split("</section>")[0]).not.toContain("meeting-details-");
    expect(html.slice(html.indexOf("שאינם משויכים לפגישה"))).toContain("OLD-NOTE");
  });

  it("test_R5_unlinked_notes_pdfs_and_notes_of_an_unlisted_meeting_stay_in_a_group_at_the_bottom", async () => {
    const OLD = note({ note_id: "20261101T080000000000Z-0123456789abcdef", created_at: "2026-11-01T08:00:00+00:00", text: "OLD-NOTE" });
    const PDF = { ...file("pdf"), note_id: "20261102T080000000000Z-0123456789abcdef", created_at: "2026-11-02T08:00:00+00:00" };
    const ELSEWHERE = note({ note_id: "20261103T080000000000Z-0123456789abcdef", created_at: "2026-11-03T08:00:00+00:00", appointment_id: "2026-10-01T08:00:00Z", text: "ELSEWHERE-NOTE" });
    serveSlots([STARTED], [OLD, PDF, ELSEWHERE, linked({ text: "LINKED-NOTE" })]);
    const html = await render();
    const group = html.slice(html.indexOf("שאינם משויכים לפגישה"));
    for (const text of ["OLD-NOTE", "ELSEWHERE-NOTE"]) expect(group).toContain(text);
    expect(group).toContain("PDF");
    expect(group).not.toContain("LINKED-NOTE");
    expect(html.indexOf("LINKED-NOTE")).toBeLessThan(html.indexOf("שאינם משויכים לפגישה"));
  });

  it("test_R5_a_recording_of_a_meeting_this_page_does_not_list_stays_reachable_in_the_group", async () => {
    serveSlots([], [recordingOf("draft", { text: "LOST-DRAFT", appointment_id: "2026-10-01T08:00:00Z" })]);
    const html = await render();
    expect(html.slice(html.indexOf("שאינם משויכים לפגישה"))).toContain("LOST-DRAFT");
  });

  it("test_R5_an_upcoming_meeting_has_no_consent_control_or_upload", async () => {
    serveSlots([NEXT], [], {});
    const html = await render();
    expect(html).not.toContain("אני מסכים/ה להקלטה");
    expect(html).not.toContain('type="file"');
  });

  // Named: no status of a recording breaks the page, and a written note stays readable beside it.
  it.each([
    ["uploaded", "ההעלאה לא הושלמה"],
    ["transcribing", "בתמלול"],
    ["summarizing", "בסיכום"],
    ["draft", "מוכן לעיון"],
    ["approved", "מאושר"],
    ["failed", "העיבוד נכשל"],
    ["withdrawn", "בוטל"],
  ])("shows a recording that is %s beside the written notes", async (status, words) => {
    const recording = { ...file("audio"), note_id: "20261201T090000000000Z-0123456789abcdef", status, appointment_id: STARTED.slot_id, attempt: 1 };
    serveSlots([STARTED], [note(), recording]);
    const html = await render();
    expect(html).toContain(words);
    expect(html).toContain("כתוב · מאושר");
    expect(html).not.toContain("SECRET-KEY");
    expect(html).not.toContain("<audio"); // asked for on demand
  });

  it("keeps the notes and the recordings when the appointments cannot be loaded", async () => {
    const recording = { ...file("audio"), status: "draft", appointment_id: STARTED.slot_id };
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/slots")
        ? jsonResponse({ detail: "RAW-BODY" }, 500)
        : url.endsWith("/brief")
          ? noBrief()
          : jsonResponse(url.endsWith("/consents") ? {} : url.endsWith("/notes") ? [note(), recording] : PATIENT),
    );
    const html = await render();
    expect(html).toContain("לא הצלחנו לטעון את הפגישות");
    // Named: the failed load is outside every card, so it shows without opening one.
    expect(html.indexOf("לא הצלחנו לטעון את הפגישות")).toBeLessThan(html.indexOf("<details"));
    expect(html).toContain("מוכן לעיון");
    expect(html).toContain("תוכן לדוגמה");
    expect(html).not.toContain("RAW-BODY");
  });

  it("shows the fixed text for an unknown or another therapist's patient (403)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "Forbidden" }, 403));
    const html = await render();
    expect(html).toContain(MISSING);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("צור סיכום");
    expect(html).not.toContain("Forbidden");
  });

  it("does not call the service for a malformed id", async () => {
    expect(await render("a%2Fb")).toContain(MISSING);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Named: no raw service body is ever rendered.
  it.each([404, 409, 422, 500])("never renders a raw service body (%i)", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain(EMPTY);
  });

  it("shows the load error when only the notes call fails or is malformed", async () => {
    serve([{ text: "RAW-BODY" }]);
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("keeps the patients item current in the sidebar", () => {
    expect(currentHref("/therapist/patients/patient-1", NAV.therapist)).toBe("/therapist/patients");
  });

  it("keeps line breaks and wraps long text, and never injects HTML or logs", () => {
    const css = readFileSync(new URL("./patient.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.text \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/);
    for (const name of ["./page.tsx", "./load-patient.ts", "./PatientTitle.tsx", "./SuccessDialog.tsx", "./TherapistNoteList.tsx", "./new/page.tsx", "./new/NoteForm.tsx", "./Recordings.tsx", "./Meetings.tsx", "./RecordingUpload.tsx", "./new/NewSummary.tsx", "./recording-actions.ts", "./BriefSection.tsx", "./brief-actions.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toContain("console.");
    }
  });
});

describe("the new note page", () => {
  // From a link with the meeting (the tasks card or Togepy): the meeting must be one of this patient's.
  const MEETING = "2026-12-07T08:00:00Z";
  const SLOT = { slot_id: MEETING, start_time: MEETING, end_time: MEETING, status: "booked", published: true, patient_id: "patient-1" };
  const serveNew = () =>
    fetchMock.mockImplementation(async (url: string) => (url.includes("/slots") ? jsonResponse([SLOT]) : url.endsWith("/notes") ? jsonResponse([]) : url.endsWith("/consents") ? jsonResponse({}) : jsonResponse(PATIENT)));
  const renderNew = async (id = "patient-1") =>
    renderToStaticMarkup(await newModule.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ appointment: MEETING }) }));

  it("shows the title, the patient name, both ways, both fields, save and cancel", async () => {
    serveNew();
    const html = await renderNew();
    expect(html).toMatch(/<h1[^>]*>סיכום חדש<\/h1>/);
    expect(html).toContain("<bdi>נועה דמו</bdi>");
    expect(html).toContain(">כתיבת סיכום</button>");
    expect(html).toContain(">העלאת הקלטה</button>");
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain(">שמירת הסיכום</button>");
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients\/patient-1"[^>]*>ביטול<\/a>/);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).toContain("סיכום לפגישה");
    expect(newModule.dynamic).toBe("force-dynamic");
    expect(Object.keys(newModule).sort()).toEqual(["default", "dynamic"]);
  });

  it("shows the fixed error for an unknown patient (403), and no form", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "Forbidden" }, 403));
    const html = await renderNew();
    expect(html).toContain(MISSING);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Forbidden");
  });

  it("does not call the service for a malformed id", async () => {
    expect(await renderNew("a%2Fb")).toContain(MISSING);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([404, 500])("never renders a raw service body (%i)", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await renderNew();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(renderNew()).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});

describe("the parts that reset with the patient", () => {
  type Element = { key: string | null; props: { children?: unknown } };
  /** Every list of siblings in the page's elements, as their keys. */
  const keys = (node: unknown, found: string[][] = []) => {
    if (Array.isArray(node)) {
      found.push(node.flatMap((child) => ((child as Element | null)?.key ? [(child as Element).key!] : [])));
      for (const child of node) keys(child, found);
    } else if (node && typeof node === "object" && "props" in node) keys((node as Element).props.children, found);
    return found;
  };

  it("test_siblings_have_distinct_keys_and_each_key_names_the_patient", async () => {
    serve([note(), file("audio"), file("pdf")]);
    const lists = keys(await Page({ params: Promise.resolve({ id: "patient-1" }) }));
    for (const list of lists) expect(new Set(list).size).toBe(list.length);
    const all = lists.flat();
    // CurrentPatient, BriefSection, UpcomingCard, Meetings, PatientNotes and Recordings.
    expect(all).toHaveLength(6);
    for (const key of all) expect(key).toContain("patient-1");
  });
});
