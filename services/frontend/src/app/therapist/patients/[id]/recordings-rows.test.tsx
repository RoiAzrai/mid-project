// The closed rows of the appointments and what they show when opened, as markup. The click behaviour is in recordings.test.tsx.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { appointmentsLabel, CONSENT_LABEL, type RecordingView, type SessionView } from "../../../../lib/recordings";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: () => {} }));

const { Recordings } = await import("./Recordings");

const SLOT_ID = "2026-12-01T08:00:00Z";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const BOTH = { patient: true, therapist: true, locked: false };
const NONE = { patient: false, therapist: false, locked: false };
const THERAPIST_ONLY = { patient: false, therapist: true, locked: false };
const PATIENT_ONLY = { patient: true, therapist: false, locked: false };

const recording = (over: Partial<RecordingView> = {}): RecordingView => ({
  noteId: NOTE_ID,
  status: "draft",
  errorCode: null,
  published: false,
  text: "SUMMARY-TEXT",
  homework: null,
  hasAudio: true,
  hasTranscript: true,
  filesDeleted: false,
  removable: true,
  ...over,
});
const session = (over: Partial<SessionView> = {}): SessionView => ({
  key: SLOT_ID,
  appointmentId: SLOT_ID,
  day: "פגישה א",
  time: "10:00",
  recording: null,
  canUpload: true,
  consent: NONE,
  ...over,
});

const render = (sessions: SessionView[]) => renderToStaticMarkup(<Recordings patientId="patient-1" sessions={sessions} refreshMs={5000} />);
/** The part of each row the closed row shows: its summary, nothing of what opens. */
const summaries = (html: string) => html.match(/<summary>[\s\S]*?<\/summary>/g) ?? [];
/** What is inside each row once opened: the rest of its details element. */
const bodies = (html: string) => html.match(/<\/summary>[\s\S]*?<\/details>/g) ?? [];

describe("the closed appointment rows", () => {
  it("are closed by default, one details element per appointment", () => {
    const html = render([session(), session({ key: "b", appointmentId: "b", time: "11:00" })]);
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("show the date and time, and no status text, in the closed row", () => {
    const html = render([session({ recording: recording({ status: "failed", errorCode: "no_speech" }) })]);
    const [summary] = summaries(html);
    expect(summary).toContain("פגישה א, ");
    expect(summary).toContain(">10:00<");
    expect(summary).not.toContain("העיבוד נכשל");
  });

  it.each([
    ["no consent", NONE, CONSENT_LABEL.none],
    ["the therapist only", THERAPIST_ONLY, CONSENT_LABEL.therapist],
    ["the patient only", PATIENT_ONLY, CONSENT_LABEL.patient],
    ["both sides", BOTH, CONSENT_LABEL.both],
  ])("name the consent state for %s, in the icon's label", (_, consent, label) => {
    const [summary] = summaries(render([session({ consent })]));
    expect(summary).toContain(`aria-label="${label}"`);
    expect(summary).toContain(`<title>${label}</title>`);
  });

  it("say which side only consented, and never the other side's", () => {
    const [therapist] = summaries(render([session({ consent: THERAPIST_ONLY })]));
    const [patient] = summaries(render([session({ consent: PATIENT_ONLY })]));
    expect(therapist).toContain("הסכמת המטפל/ת בלבד");
    expect(therapist).not.toContain("הסכמת המטופל/ת בלבד");
    expect(patient).toContain("הסכמת המטופל/ת בלבד");
    expect(patient).not.toContain("הסכמת המטפל/ת בלבד");
  });

  it("draw the three consent states with three different shapes", () => {
    const [none] = summaries(render([session({ consent: NONE })]));
    const [partial] = summaries(render([session({ consent: THERAPIST_ONLY })]));
    const [both] = summaries(render([session({ consent: BOTH })]));
    // Outline: the circle is not filled and no half is drawn.
    expect(none).toContain('fill="none" stroke="currentColor"');
    expect(none).not.toContain("M12 4a8 8 0 0 1 0 16z");
    // Half filled: the right half is drawn on top of the outline.
    expect(partial).toContain("M12 4a8 8 0 0 1 0 16z");
    expect(partial).not.toContain("M8 12.5l2.5 2.5L16 9.5");
    // Filled, with a check mark.
    expect(both).toContain('fill="currentColor" stroke="currentColor"');
    expect(both).toContain("M8 12.5l2.5 2.5L16 9.5");
  });

  it("show a recording icon filled with a recording, and crossed out without one", () => {
    const [with_] = summaries(render([session({ recording: recording() })]));
    const [without] = summaries(render([session()]));
    expect(with_).toContain('aria-label="יש הקלטה"');
    expect(with_).not.toContain("M4 4l16 16");
    expect(without).toContain('aria-label="אין הקלטה"');
    expect(without).toContain("M4 4l16 16");
  });

  it("count an upload with no audio yet as no recording", () => {
    const [summary] = summaries(render([session({ recording: recording({ status: "uploaded", hasAudio: false, hasTranscript: false, text: null }) })]));
    expect(summary).toContain('aria-label="אין הקלטה"');
  });
});

describe("an opened appointment row", () => {
  it("still holds the consent control and the upload form", () => {
    const [body] = bodies(render([session({ consent: NONE })]));
    expect(body).toContain("אני מסכים/ה להקלטה: פגישה א, 10:00");
    expect(body).toContain('type="file"');
    expect(body).toContain("העלאת ההקלטה: פגישה א, 10:00");
  });

  it("still holds the withdrawal, not the give, once the side has consented", () => {
    const [body] = bodies(render([session({ consent: BOTH })]));
    expect(body).toContain("ביטול ההסכמה שלי: פגישה א, 10:00");
    expect(body).not.toContain("אני מסכים/ה להקלטה");
  });

  it("still holds the approval of a draft summary", () => {
    const [body] = bodies(render([session({ consent: BOTH, canUpload: false, recording: recording({ status: "draft" }) })]));
    expect(body).toContain("SUMMARY-TEXT");
    expect(body).toContain("אישור הסיכום: פגישה א, 10:00");
  });

  it("has no body of a withdrawn recording but still the consent", () => {
    const [body] = bodies(render([session({ consent: BOTH, canUpload: false, recording: recording({ status: "withdrawn", hasAudio: false, hasTranscript: false, text: null }) })]));
    expect(body).toContain("ביטול ההסכמה שלי");
    expect(body).not.toContain("אישור הסיכום");
  });
});

describe("the count of appointments", () => {
  it.each([
    [0, "0 פגישות"],
    [1, "פגישה אחת"],
    [3, "3 פגישות"],
  ])("reads %i appointments as %s", (count, words) => {
    expect(appointmentsLabel(count)).toBe(words);
  });
});

describe("deleting a recording", () => {
  const DELETE = 'aria-label="מחיקת ההקלטה: פגישה א, 10:00"';

  it.each(["draft", "approved", "failed", "withdrawn"] as const)("is offered in the open part for a %s recording", (status) => {
    const html = render([session({ recording: recording({ status, removable: true }) })]);
    expect(bodies(html)[0]).toContain(DELETE);
    expect(summaries(html)[0]).not.toContain(DELETE);
  });

  it.each(["uploaded", "transcribing", "summarizing"] as const)("is not offered while the recording is %s", (status) => {
    const html = render([session({ recording: recording({ status, removable: false }) })]);
    expect(html).not.toContain(DELETE);
  });
});
