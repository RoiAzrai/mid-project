// R5: the meeting rows of the patient page, as the browser runs them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeetingView } from "../../../../lib/meetings";
import { mount } from "../../../../test/mini-react";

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
const meeting = (state: MeetingView["state"], status: "transcribing" | "draft" | null = null): MeetingView => ({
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
      noteId: "20261201T090000000000Z-0123456789abcdef",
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
