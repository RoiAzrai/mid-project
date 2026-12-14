// The upload of a recording and the consent it needs, on the new-summary page (decision 50; it was on the patient page).
// The real actions run; only fetch is fake (services and S3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONSENT_NOTICE, RECORDING_MESSAGES } from "../../../../lib/recordings";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, settle, textOf } from "../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));

const { RecordingUpload } = await import("./RecordingUpload");

const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const SLOT_ID = "2026-12-01T08:00:00Z";
const S3 = "https://bucket.s3.test/";
const RECORDS = `http://records.test:8002/patients/patient-1/notes`;
const TITLE = "פגישה א, 10:00";
const UPLOAD = `העלאת ההקלטה: ${TITLE}`;
const GRANT = `אני מסכים/ה להקלטה: ${TITLE}`;
const NOTE = {
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "audio",
  status: "uploaded",
  text: null,
  homework: null,
  s3_key: "audio/SECRET-KEY.m4a",
  published: false,
  created_at: "2026-12-01T09:00:00+00:00",
  updated_at: "2026-12-01T09:00:00+00:00",
  appointment_id: SLOT_ID,
  attempt: 1,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
};
const FORM = { url: S3, fields: { key: "k", "Content-Type": "audio/mp4", policy: "p" } };
const BOTH = { patient: true, therapist: true, locked: false };
const NONE = { patient: false, therapist: false, locked: false };

type Screen = ReturnType<typeof mount>;
const onUploaded = vi.fn();
const open = (consent: { patient: boolean; therapist: boolean; locked: boolean } = BOTH) =>
  mount(<RecordingUpload patientId="patient-1" appointmentId={SLOT_ID} title={TITLE} consent={consent} onUploaded={onUploaded} />);
const choose = (screen: Screen, name: string, content = "x") => {
  const input = screen.nodes().find((n) => n.type === "input")!;
  (input.props.onChange as (event: object) => void)({ target: { files: [new File([content], name)] } });
};
const alertText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("");
const calls = () => fetchMock.mock.calls.map(([url, init]) => [init?.method ?? "GET", url as string]);
const bodyOf = (at: number) => JSON.parse(fetchMock.mock.calls[at][1].body as string);
const upload = async (screen: Screen) => {
  screen.click(UPLOAD);
  await vi.waitFor(() => expect(screen.find(UPLOAD)!.props["aria-busy"]).toBe(false));
};

let fetchMock: ReturnType<typeof vi.fn>;
let s3: () => Promise<Response>;
const services = (override: (url: string) => Response | undefined = () => undefined) =>
  fetchMock.mockImplementation(async (url: string) => {
    if (url === S3) return s3();
    return override(url) ?? (url.endsWith("/notes/upload") ? jsonResponse({ note: NOTE, upload: FORM }, 201) : jsonResponse({ ...NOTE, status: "transcribing" }));
  });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  s3 = async () => new Response(null, { status: 204 });
  fetchMock = vi.fn();
  services();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("document", { getElementById: () => null });
  refresh.mockClear();
  onUploaded.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("uploading a recording (R6)", () => {
  it("asks for a form, posts the file straight to S3 with the file last, then reports it", async () => {
    const screen = open();
    choose(screen, "a.m4a");
    await upload(screen);
    expect(calls()).toEqual([["POST", `${RECORDS}/upload`], ["POST", S3], ["POST", `${RECORDS}/${NOTE_ID}/uploaded`]]);
    expect(bodyOf(0)).toEqual({ type: "audio", content_type: "audio/mp4", appointment_id: SLOT_ID });
    const posted = fetchMock.mock.calls[1][1];
    expect([...(posted.body as FormData).keys()]).toEqual(["key", "Content-Type", "policy", "file"]);
    expect(posted.headers).toBeUndefined(); // the user's token never goes to S3
    expect(onUploaded).toHaveBeenCalledTimes(1);
    // The page is not refreshed: on /new that would flip the meeting to "processing" and unmount the success dialog.
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps the button and the file field disabled while uploading", async () => {
    let finish!: (response: Response) => void;
    s3 = () => new Promise((resolve) => (finish = resolve));
    const screen = open();
    choose(screen, "a.mp3");
    screen.click(UPLOAD);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.nodes().find((n) => n.type === "input")!.props.disabled).toBe(true);
    expect(onUploaded).not.toHaveBeenCalled();
    finish(new Response(null, { status: 204 }));
    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(1));
  });

  it.each([
    [null, "x", "יש לבחור קובץ הקלטה."],
    ["a.txt", "x", "אפשר להעלות רק קובצי mp3, m4a, wav, webm, ogg או amr."],
    ["a.mp3", "", "הקובץ ריק."],
  ])("sends nothing for the file %j (%j)", async (name, content, message) => {
    const screen = open();
    if (name) choose(screen, name, content);
    screen.click(UPLOAD);
    await settle();
    expect(alertText(screen)).toBe(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["S3 refuses the size", async () => new Response("<Error><Code>EntityTooLarge</Code></Error>", { status: 400 }), "הקובץ גדול מדי."],
    ["S3 refuses", async () => new Response("<Error>RAW-BODY</Error>", { status: 403 }), "ההעלאה נכשלה. אפשר לנסות שוב בעוד כמה דקות."],
    ["the connection drops", async () => Promise.reject(new TypeError("RAW-BODY")), "ההעלאה נכשלה. אפשר לנסות שוב בעוד כמה דקות."],
  ])("shows a fixed message when %s, and does not report the upload", async (_, answer, message) => {
    s3 = answer;
    const screen = open();
    choose(screen, "a.mp3");
    await upload(screen);
    expect(alertText(screen)).toBe(message);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(calls()).toHaveLength(2); // never retried
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it("stops at a refused form (409) with a fixed message", async () => {
    services(() => jsonResponse({ detail: "RAW-BODY" }, 409));
    const screen = open();
    choose(screen, "a.mp3");
    await upload(screen);
    expect(alertText(screen)).toBe("לא ניתן להעלות: חסרה הסכמה של אחד הצדדים לפגישה זו, או שלפגישה כבר יש הקלטה.");
    expect(calls()).toHaveLength(1);
  });

  it.each(["patient", "therapist"])("is disabled while the %s has not consented to this appointment", (side) => {
    const screen = open({ ...BOTH, [side]: false });
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.text()).toContain("נדרשת הסכמה להקלטה משני הצדדים.");
  });
});

describe("the consent on the upload card", () => {
  it("shows the notice and the control with no consent, and an upload that is disabled", () => {
    const screen = open(NONE);
    expect(screen.text()).toContain(CONSENT_NOTICE);
    expect(screen.text()).toContain(RECORDING_MESSAGES.needsConsent);
    expect(screen.find(GRANT)).toBeDefined();
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.nodes().find((n) => n.type === "input")!.props.disabled).toBe(true);
  });

  // Named: the appointment's time plays no part, only the booking and both consents.
  it("enables the upload once both sides consented", () => {
    const screen = open(BOTH);
    expect(screen.find(UPLOAD)!.props.disabled).toBe(false);
    expect(screen.nodes().find((n) => n.type === "input")!.props.disabled).toBe(false);
    expect(screen.text()).not.toContain(RECORDING_MESSAGES.needsConsent);
  });
});

describe("the file messages", () => {
  const REMOVE = "הסרת הקובץ";

  it("test_no_file_message_is_cleared_when_a_file_is_chosen", () => {
    const screen = open();
    screen.click(UPLOAD);
    expect(alertText(screen)).toBe("יש לבחור קובץ הקלטה.");
    choose(screen, "a.mp3");
    expect(alertText(screen)).toBe("");
  });

  it("test_wrong_type_message_is_cleared_when_the_file_is_removed", () => {
    const screen = open();
    choose(screen, "a.exe");
    screen.click(UPLOAD);
    expect(alertText(screen)).toBe(RECORDING_MESSAGES.badType);
    screen.click(REMOVE);
    expect(alertText(screen)).toBe("");
    expect(screen.find(REMOVE)).toBeUndefined();
  });

  it("shows the empty-file message under the card and clears it with the next file", () => {
    const screen = open();
    choose(screen, "a.mp3", "");
    screen.click(UPLOAD);
    expect(alertText(screen)).toBe(RECORDING_MESSAGES.emptyFile);
    choose(screen, "b.mp3");
    expect(alertText(screen)).toBe("");
  });

  it("keeps the chosen file when the upload fails, so it can be sent again", async () => {
    services();
    s3 = async () => new Response("", { status: 500 });
    const screen = open();
    choose(screen, "a.mp3");
    await upload(screen);
    expect(alertText(screen)).toBe(RECORDING_MESSAGES.uploadFailed);
    expect(screen.find(REMOVE)).toBeDefined();
  });
});

describe("after an upload that succeeded", () => {
  it("does not keep the file of the upload that succeeded", async () => {
    const screen = open();
    choose(screen, "a.mp3");
    await upload(screen);
    fetchMock.mockClear();
    screen.click(UPLOAD);
    expect(alertText(screen)).toBe("יש לבחור קובץ הקלטה.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
