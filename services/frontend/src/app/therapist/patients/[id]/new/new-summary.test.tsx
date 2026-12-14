// R6: the two ways to make a summary for one meeting, one at a time, and where the user goes after an upload.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetBackStack, hasPreviousPage, recordPath } from "../../../../../lib/back-stack";
import { signToken } from "../../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../../test/env";
import { mount, textOf } from "../../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
const replace = vi.fn();
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../../test/mini-react")).hooks,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace }), redirect: () => {} }));
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const { NewSummary } = await import("./NewSummary");

const SLOT = "2026-12-01T08:00:00Z";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const S3 = "https://bucket.s3.test/";
const TITLE = "פגישה: יום שלישי, 1 בדצמבר, 10:00";
const UPLOAD = `העלאת ההקלטה: ${TITLE}`;
const BOTH = { patient: true, therapist: true, locked: false };
const NOTE = {
  note_id: NOTE_ID, patient_id: "patient-1", type: "audio", status: "uploaded", text: null, homework: null, s3_key: "audio/K", published: false,
  created_at: "2026-12-01T09:00:00+00:00", updated_at: "2026-12-01T09:00:00+00:00", appointment_id: SLOT, attempt: 1, failed_stage: null,
  error_code: null, files_deleted_at: null, edited_at: null,
};

type Screen = ReturnType<typeof mount>;
const open = (consent = BOTH) => mount(<NewSummary patientId="patient-1" appointmentId={SLOT} title={TITLE} consent={consent} />);
const has = (screen: Screen, type: string) => screen.nodes().some((n) => n.type === type);
const dialogOf = (screen: Screen) => screen.nodes().find((n) => n.type === "dialog");
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async (url: string) =>
    url === S3 ? new Response(null, { status: 204 }) : url.endsWith("/notes/upload") ? jsonResponse({ note: NOTE, upload: { url: S3, fields: { key: "k" } } }, 201) : jsonResponse({ ...NOTE, status: "transcribing" }),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("document", { getElementById: () => null });
  refresh.mockClear();
  replace.mockClear();
  resetBackStack();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the two ways", () => {
  it("test_R6_starts_with_writing_and_offers_both_ways_as_buttons", () => {
    const screen = open();
    expect(screen.find("כתיבת סיכום")!.props["aria-pressed"]).toBe(true);
    expect(screen.find("העלאת הקלטה")!.props["aria-pressed"]).toBe(false);
    expect(has(screen, "textarea")).toBe(true);
    expect(has(screen, "input")).toBe(false);
  });

  it("test_R6_either_or_per_meeting_the_upload_replaces_the_form_and_back", () => {
    const screen = open();
    screen.click("העלאת הקלטה");
    expect(has(screen, "textarea")).toBe(false);
    expect(has(screen, "input")).toBe(true); // the file field
    expect(screen.find(UPLOAD)).toBeDefined();
    expect(screen.find("העלאת הקלטה")!.props["aria-pressed"]).toBe(true);
    screen.click("כתיבת סיכום");
    expect(has(screen, "textarea")).toBe(true);
    expect(screen.find(UPLOAD)).toBeUndefined();
  });

  it("test_R6_the_upload_keeps_its_consent_from_both_sides", () => {
    const screen = open({ patient: true, therapist: false, locked: false });
    screen.click("העלאת הקלטה");
    expect(screen.find(`אני מסכים/ה להקלטה: ${TITLE}`)).toBeDefined();
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.text()).toContain("נדרשת הסכמה להקלטה משני הצדדים.");
  });

  it("test_R6_after_an_upload_the_user_goes_to_the_patient_page_and_the_back_button_does_not_return_here", async () => {
    const screen = open();
    screen.click("העלאת הקלטה");
    const input = screen.nodes().find((n) => n.type === "input")!;
    (input.props.onChange as (event: object) => void)({ target: { files: [new File(["x"], "a.m4a")] } });
    screen.click(UPLOAD);
    await vi.waitFor(() => expect(dialogOf(screen)).toBeDefined());
    expect(textOf(dialogOf(screen)!)).toBe("הועלה בהצלחהאישור");
    expect(replace).not.toHaveBeenCalled();
    // The patient page, then this form: the replace takes the form's place in the back button's memory.
    recordPath("/therapist/patients/patient-1", false);
    recordPath("/therapist/patients/patient-1/new", false);
    (dialogOf(screen)!.props.onClose as () => void)();
    expect(replace).toHaveBeenCalledWith("/therapist/patients/patient-1");
    recordPath("/therapist/patients/patient-1", false); // the replace lands
    expect(hasPreviousPage()).toBe(false);
  });

  // Once the upload finishes the server would report the meeting as "processing" and the page would swap this component
  // for a message. So nothing may refresh the page between the upload and the redirect.
  it("test_the_upload_never_refreshes_the_page_so_the_dialog_and_the_redirect_still_happen", async () => {
    const screen = open();
    screen.click("העלאת הקלטה");
    const input = screen.nodes().find((n) => n.type === "input")!;
    (input.props.onChange as (event: object) => void)({ target: { files: [new File(["x"], "a.m4a")] } });
    screen.click(UPLOAD);
    await vi.waitFor(() => expect(dialogOf(screen)).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0)); // the upload's finally block has run
    expect(refresh).not.toHaveBeenCalled();
    expect(dialogOf(screen)).toBeDefined();
    (dialogOf(screen)!.props.onClose as () => void)();
    expect(replace).toHaveBeenCalledWith("/therapist/patients/patient-1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("test_R6_the_ways_are_disabled_once_the_file_is_up", async () => {
    const screen = open();
    screen.click("העלאת הקלטה");
    const input = screen.nodes().find((n) => n.type === "input")!;
    (input.props.onChange as (event: object) => void)({ target: { files: [new File(["x"], "a.mp3")] } });
    screen.click(UPLOAD);
    await vi.waitFor(() => expect(dialogOf(screen)).toBeDefined());
    expect(screen.find("כתיבת סיכום")!.props.disabled).toBe(true);
    expect(screen.find("העלאת הקלטה")!.props.disabled).toBe(true);
  });

  it("test_R6_the_upload_checks_are_the_old_ones_in_one_component", () => {
    const source = readFileSync(new URL("../RecordingUpload.tsx", import.meta.url), "utf8");
    for (const needle of ["RECORDING_MESSAGES.noFile", "RECORDING_MESSAGES.badType", "RECORDING_MESSAGES.emptyFile", "audioContentType", "createRecordingUploadAction", "finishRecordingUploadAction", "consent.patient && consent.therapist"]) {
      expect(source).toContain(needle);
    }
    expect(readFileSync(new URL("../Recordings.tsx", import.meta.url), "utf8")).not.toContain("createRecordingUploadAction");
  });
});
