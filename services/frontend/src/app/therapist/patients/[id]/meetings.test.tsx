// R5: the meeting rows of the patient page, as the browser runs them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeetingView } from "../../../../lib/meetings";
import { mount, textOf, type Node } from "../../../../test/mini-react";

const refresh = vi.fn();
let effects: (() => void | (() => void))[] = [];
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
  useEffect: (effect: () => void) => effects.push(effect),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const { Meetings, addSummaryHref } = await import("./Meetings");

const SLOT = "2026-12-01T08:00:00Z";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const meeting = (state: MeetingView["state"], status: "transcribing" | "draft" | "approved" | null = null): MeetingView => ({
  slotId: SLOT,
  when: "יום שלישי, 1 בדצמבר, 10:00",
  state,
  notes: [],
  session: {
    key: SLOT,
    appointmentId: SLOT,
    day: "פגישה מתאריך 1 בדצמבר 2026",
    time: "10:00",
    consent: { patient: true, therapist: true, locked: false },
    recording: status && {
      noteId: NOTE_ID,
      status,
      errorCode: null,
      published: false,
      text: null,
      homework: null,
      hasAudio: true,
      hasTranscript: false,
      filesDeleted: false,
      removable: false,
    },
  },
});
const run = (meetings: MeetingView[]) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  effects = [];
  mount(<Meetings patientId="patient-1" meetings={meetings} refreshMs={5000} />).nodes();
  return effects.map((effect) => effect()).filter((stop) => typeof stop === "function");
};

beforeEach(() => {
  effects = [];
  refresh.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("the meeting rows", () => {
  it("test_R5_reloads_while_a_recording_is_processed_so_the_status_changes_by_itself", () => {
    const [stop] = run([meeting("processing", "transcribing")]);
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    (stop as () => void)();
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("test_R5_does_not_reload_when_nothing_is_processed", () => {
    run([meeting("none"), meeting("summary", "draft")]);
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("test_R5_the_add_summary_link_is_to_new_with_the_slot_id_only_when_there_is_no_summary", () => {
    expect(addSummaryHref("patient-1", SLOT)).toBe(`/therapist/patients/patient-1/new?appointment=${SLOT}`);
    const none = mount(<Meetings patientId="patient-1" meetings={[meeting("none")]} refreshMs={5000} />);
    expect(none.nodes().find((n) => n.type === "a")!.props.href).toBe(addSummaryHref("patient-1", SLOT));
    for (const state of ["summary", "processing"] as const) {
      const other = mount(<Meetings patientId="patient-1" meetings={[meeting(state)]} refreshMs={5000} />);
      expect(other.nodes().some((n) => n.type === "a")).toBe(false);
    }
  });
});

// Decision 51: one compact row per meeting; everything else is in details that a chevron opens.
const WHEN = "פגישה מתאריך 1 בדצמבר 2026, 10:00";
const classed = (nodes: Node[], name: string) => nodes.find((n) => String(n.props.className ?? "").includes(name));
const show = (meetings: MeetingView[]) => {
  effects = [];
  return mount(<Meetings patientId="patient-1" meetings={meetings} refreshMs={5000} />);
};
// A badge draws a mark (✓ !) before its words, hidden from assistive technology: the row is read without it.
const rowText = (nodes: Node[]) => textOf(classed(nodes, "meetingHead")!).replace(/[✓!✕]/g, "");
const toggleOf = (screen: ReturnType<typeof show>) => screen.find(new RegExp(`^פרטי הפגישה: ${WHEN}`))!;

describe("the compact meeting row (decision 51)", () => {
  it("test_D1_the_compact_row_shows_only_date_time_and_the_status_chip_and_the_add_button_when_there_is_no_summary", () => {
    const head = classed(show([meeting("none")]).nodes(), "meetingHead")!;
    expect(textOf(head)).toBe(`${WHEN}אין סיכוםהוסף סיכום`);
  });

  it("test_D1_a_meeting_with_a_summary_has_no_add_button_in_its_row", () => {
    expect(rowText(show([meeting("summary", "approved")]).nodes())).toBe(`${WHEN}יש סיכום`);
  });

  it("test_D1_a_recording_in_processing_keeps_the_בעיבוד_status_in_the_row", () => {
    const head = classed(show([meeting("processing", "transcribing")]).nodes(), "meetingHead")!;
    expect(textOf(head)).toBe(`${WHEN}בעיבוד`);
  });

  it("test_D1_a_draft_waiting_for_approval_shows_the_ממתין_לאישור_badge_in_the_row_and_no_other_state_does", () => {
    expect(rowText(show([meeting("summary", "draft")]).nodes())).toBe(`${WHEN}יש סיכוםממתין לאישור`);
    for (const one of [meeting("summary", "approved"), meeting("processing", "transcribing"), meeting("none")]) {
      expect(rowText(show([one]).nodes())).not.toContain("ממתין לאישור");
    }
  });

  it("test_D1_the_recording_and_consent_block_is_in_the_details_and_not_in_the_row", () => {
    const nodes = show([meeting("summary", "draft")]).nodes();
    const head = textOf(classed(nodes, "meetingHead")!);
    const details = nodes.find((n) => n.props.id === `meeting-details-${SLOT}`)!;
    for (const text of ["ביטול ההסכמה שלי", "הסכמת המטופל/ת", "אישור הסיכום", "הצגת התמליל"]) expect(head).not.toContain(text);
    for (const text of ["ביטול ההסכמה שלי", "הסכמת המטופל/ת", "אישור הסיכום"]) expect(textOf(details)).toContain(text);
  });

  it("test_D1_the_details_toggle_is_a_labelled_button_with_aria_expanded_closed_by_default_that_opens_and_closes", () => {
    const screen = show([meeting("summary", "draft")]);
    const toggle = toggleOf(screen);
    expect(toggle.type).toBe("button");
    expect(toggle.props["aria-label"]).toBe(`פרטי הפגישה: ${WHEN}`);
    expect(toggle.props["aria-expanded"]).toBe(false);
    const region = () => screen.nodes().find((n) => n.props.id === toggleOf(screen).props["aria-controls"])!;
    expect(region().props.hidden).toBe(true);
    screen.click(`פרטי הפגישה: ${WHEN}`);
    expect(toggleOf(screen).props["aria-expanded"]).toBe(true);
    expect(region().props.hidden).toBe(false);
    screen.click(`פרטי הפגישה: ${WHEN}`);
    expect(toggleOf(screen).props["aria-expanded"]).toBe(false);
  });

  it("test_D1_every_row_opens_by_itself_so_one_open_row_does_not_open_another", () => {
    const other = { ...meeting("summary", "draft"), slotId: "2026-11-24T08:00:00Z" };
    const screen = show([meeting("summary", "draft"), other]);
    screen.click(new RegExp(`^פרטי הפגישה: ${WHEN}`));
    const toggles = screen.nodes().filter((n) => String(n.props["aria-label"] ?? "").startsWith("פרטי הפגישה"));
    expect(toggles.map((n) => n.props["aria-expanded"])).toEqual([true, false]);
  });

  it("test_D1_a_meeting_with_nothing_to_show_has_no_chevron_and_no_details", () => {
    const empty = meeting("none");
    empty.session.consent = { patient: false, therapist: false, locked: false };
    const screen = show([empty]);
    expect(toggleOf(screen)).toBeUndefined();
    expect(screen.nodes().some((n) => String(n.props.id ?? "").startsWith("meeting-details-"))).toBe(false);
  });

  it("test_D1_a_link_to_a_recording_from_the_brief_opens_the_row_that_holds_it", () => {
    const scrolled = vi.fn();
    vi.stubGlobal("window", { location: { hash: `#note-${NOTE_ID}` }, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
    vi.stubGlobal("document", { getElementById: () => ({ scrollIntoView: scrolled }) });
    try {
      const screen = show([meeting("summary", "draft")]);
      screen.nodes(); // the render leaves its effects
      for (const effect of effects) effect();
      expect(toggleOf(screen).props["aria-expanded"]).toBe(true);
      expect(scrolled).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
