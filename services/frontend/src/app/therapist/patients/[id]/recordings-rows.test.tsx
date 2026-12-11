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

describe("the session cards", () => {
  it("are one details element per appointment, closed by default", () => {
    const html = render([session(), session({ key: "b", appointmentId: "b", time: "11:00" })]);
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("start open only for a draft that waits for approval", () => {
    const statuses = ["uploaded", "transcribing", "summarizing", "draft", "approved", "failed", "withdrawn"] as const;
    const html = render(statuses.map((status) => session({ key: status, appointmentId: status, recording: recording({ status }) })));
    const tags = html.match(/<details[^>]*>/g)!;
    expect(statuses.filter((_, at) => /\sopen/.test(tags[at]))).toEqual(["draft"]);
  });

  it("show the date, the time and the status in the header", () => {
    const [summary] = summaries(render([session({ recording: recording({ status: "failed", errorCode: "no_speech" }) })]));
    expect(summary).toContain("פגישה א, ");
    expect(summary).toContain(">10:00<");
    expect(summary).toContain("העיבוד נכשל");
  });

  it("say that there is no recording when there is none", () => {
    expect(summaries(render([session()]))[0]).toContain("אין הקלטה");
  });

  it.each([
    ["no consent", NONE, CONSENT_LABEL.none],
    ["the therapist only", THERAPIST_ONLY, CONSENT_LABEL.therapist],
    ["the patient only", PATIENT_ONLY, CONSENT_LABEL.patient],
    ["both sides", BOTH, CONSENT_LABEL.both],
  ])("say the consent state in words for %s", (_, consent, label) => {
    const [summary] = summaries(render([session({ consent })]));
    expect(summary).toContain(`>${label}<`);
    for (const other of Object.values(CONSENT_LABEL).filter((text) => text !== label)) expect(summary).not.toContain(other);
  });

  it.each([
    ["no consent yet", session({ consent: NONE })],
    ["both consented", session({ consent: BOTH })],
    ["a draft", session({ consent: BOTH, canUpload: false, recording: recording({ status: "draft" }) })],
    ["a draft with no consent recorded", session({ consent: NONE, canUpload: false, recording: recording({ status: "draft" }) })],
    ["approved", session({ consent: BOTH, canUpload: false, recording: recording({ status: "approved" }) })],
    ["shared", session({ consent: BOTH, canUpload: false, recording: recording({ status: "approved", published: true }) })],
  ])("have exactly one primary action: %s", (_, view) => {
    expect(render([view]).match(/<button[^>]*class="[^"]*primary[^"]*"/g)).toHaveLength(1);
  });
});

describe("an opened appointment row", () => {
  it("still holds the consent control and the upload form", () => {
    const [body] = bodies(render([session({ consent: NONE })]));
    expect(body).toContain("אני מסכים/ה להקלטה: פגישה א, 10:00");
    expect(body).toContain('type="file"');
    // The browser's own button is in English: ours is shown, and the input stays focusable.
    expect(body).toMatch(/<input type="file"[^>]*class="visually-hidden"/);
    expect(body).toContain("בחירת קובץ");
    expect(body).toContain("לא נבחר קובץ");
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
