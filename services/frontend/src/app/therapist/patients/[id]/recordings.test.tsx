// The recording screens, click by click. The real actions run; only fetch is fake (services and S3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECORDING_MESSAGES, type RecordingView, type SessionView } from "../../../../lib/recordings";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, settle, textOf } from "../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
let effects: (() => void | (() => void))[] = [];
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
  useEffect: (effect: () => void) => effects.push(effect),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const { Recordings } = await import("./Recordings");
const { CONSENT_NOTICE } = await import("../../../../lib/recordings");

const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const SLOT_ID = "2026-12-01T08:00:00Z";
const S3 = "https://bucket.s3.test/";
const RECORDS = `http://records.test:8002/patients/patient-1/notes`;
const TITLE = "פגישה א, 10:00";
const UPLOAD = `העלאת ההקלטה: ${TITLE}`;
const APPROVE = `אישור הסיכום: ${TITLE}`;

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
const CONSENT_URL = `http://records.test:8002/patients/patient-1/consents/${encodeURIComponent(SLOT_ID)}`;
const GRANT = `אני מסכים/ה להקלטה: ${TITLE}`;
const WITHDRAW = `ביטול ההסכמה שלי: ${TITLE}`;
const recording = (over: Partial<RecordingView> = {}): RecordingView => ({
  noteId: NOTE_ID,
  status: "draft",
  errorCode: null,
  published: false,
  text: "SUMMARY-TEXT",
  homework: "HOMEWORK-ONE\nHOMEWORK-TWO",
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
  consent: BOTH,
  ...over,
});
const ready = (over: Partial<RecordingView> = {}) => session({ recording: recording(over), canUpload: false });

type Screen = ReturnType<typeof mount>;
const open = (sessions = [session()]) => mount(<Recordings patientId="patient-1" sessions={sessions} refreshMs={5000} />);
const choose = (screen: Screen, name: string, content = "x") => {
  const input = screen.nodes().find((n) => n.type === "input")!;
  (input.props.onChange as (event: object) => void)({ target: { files: [new File([content], name)] } });
};
const alertText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("");
const audioOf = (screen: Screen) => screen.nodes().find((n) => n.type === "audio");
const dialogOf = (screen: Screen) => screen.nodes().find((n) => n.type === "dialog");
const calls = () => fetchMock.mock.calls.map(([url, init]) => [init?.method ?? "GET", url as string]);
const bodyOf = (at: number) => JSON.parse(fetchMock.mock.calls[at][1].body as string);
const upload = async (screen: Screen) => {
  screen.click(UPLOAD);
  await vi.waitFor(() => expect(screen.find(UPLOAD)!.props["aria-busy"]).toBe(false));
};
const click = async (screen: Screen, name: string) => {
  screen.click(name);
  await settle();
};
const toggle = (screen: Screen, open: boolean) => {
  const row = screen.nodes().find((n) => n.type === "details")!;
  (row.props.onToggle as (event: object) => void)({ currentTarget: { open } });
};
/** Opens the card the way the browser does. A draft starts open, so it loads on mount instead. */
const openRow = async (screen: Screen) => {
  if (screen.nodes().find((n) => n.type === "details")!.props.open) {
    effects = [];
    screen.nodes();
    for (const effect of effects) effect();
  }
  toggle(screen, true);
  await settle();
};

let fetchMock: ReturnType<typeof vi.fn>;
let s3: () => Promise<Response>;
const services = (override: (url: string) => Response | undefined = () => undefined) =>
  fetchMock.mockImplementation(async (url: string) => {
    if (url === S3) return s3();
    return (
      override(url) ??
      (url.endsWith("/notes/upload")
        ? jsonResponse({ note: NOTE, upload: FORM }, 201)
        : url.endsWith("/audio-url")
          ? jsonResponse({ url: `${S3}audio?sig=${fetchMock.mock.calls.length}`, expires_in_seconds: 300 })
          : url.endsWith("/transcript")
            ? jsonResponse({ note_id: NOTE_ID, segments: [{ speaker: 1, start_seconds: 0, text: "LINE-ONE" }, { speaker: 2, start_seconds: 75.4, text: "LINE-TWO" }] })
            : jsonResponse({ ...NOTE, status: "transcribing" }))
    );
  });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  effects = [];
  s3 = async () => new Response(null, { status: 204 });
  fetchMock = vi.fn();
  services();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("document", { getElementById: () => null });
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("uploading a recording", () => {
  it("asks for a form, posts the file straight to S3 with the file last, then reports it", async () => {
    const screen = open();
    choose(screen, "a.m4a");
    await upload(screen);
    expect(calls()).toEqual([["POST", `${RECORDS}/upload`], ["POST", S3], ["POST", `${RECORDS}/${NOTE_ID}/uploaded`]]);
    expect(bodyOf(0)).toEqual({ type: "audio", content_type: "audio/mp4", appointment_id: SLOT_ID });
    const posted = fetchMock.mock.calls[1][1];
    expect([...(posted.body as FormData).keys()]).toEqual(["key", "Content-Type", "policy", "file"]);
    expect(posted.headers).toBeUndefined(); // the user's token never goes to S3
    expect(textOf(dialogOf(screen)!)).toBe("הועלה בהצלחהאישור");
    expect(refresh).toHaveBeenCalled();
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
    expect(dialogOf(screen)).toBeUndefined();
    finish(new Response(null, { status: 204 }));
    await vi.waitFor(() => expect(dialogOf(screen)).toBeDefined());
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
    expect(dialogOf(screen)).toBeUndefined();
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
    const screen = open([session({ consent: { ...BOTH, [side]: false } })]);
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.text()).toContain("נדרשת הסכמה להקלטה משני הצדדים.");
  });

  it("can continue an upload that was not reported, without sending the file again", async () => {
    const screen = open([session({ recording: recording({ status: "uploaded", text: null, hasAudio: false, hasTranscript: false }) })]);
    await click(screen, `המשך לעיבוד: ${TITLE}`);
    expect(calls()).toEqual([["POST", `${RECORDS}/${NOTE_ID}/uploaded`]]);
    expect(textOf(dialogOf(screen)!)).toContain("ההקלטה נשלחה לעיבוד");
  });
});

describe("the status refresh", () => {
  const run = (status: RecordingView["status"]) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    effects = [];
    open([ready({ status })]).nodes();
    return effects.map((effect) => effect()).filter((stop) => typeof stop === "function");
  };

  it.each(["transcribing", "summarizing"] as const)("reloads every interval while %s, and stops when unmounted", (status) => {
    const [stop] = run(status);
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    (stop as () => void)();
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it.each(["uploaded", "draft", "approved", "failed", "withdrawn"] as const)("does not reload while %s", (status) => {
    run(status);
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("a failed or withdrawn recording", () => {
  it("shows the fixed reason and no retry button, and allows a new upload", () => {
    const screen = open([session({ recording: recording({ status: "failed", errorCode: "no_speech", text: null }) })]);
    expect(screen.text()).toContain("לא זוהה דיבור בהקלטה.");
    expect(screen.find(/ניסיון|לנסות/)).toBeUndefined();
    expect(screen.find(UPLOAD)).toBeDefined();
  });

  it("offers no playback or transcript once withdrawn", async () => {
    const screen = open([session({ recording: recording({ status: "withdrawn", text: null, hasAudio: false, hasTranscript: false }) })]);
    expect(screen.text()).toContain("ההעלאה בוטלה כי ההסכמה להקלטה בוטלה.");
    await openRow(screen);
    expect(screen.find("הצגת התמליל")).toBeUndefined();
    expect(audioOf(screen)).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the files were deleted, and keeps the approved summary", async () => {
    const screen = open([ready({ status: "approved", filesDeleted: true, hasAudio: false, hasTranscript: false })]);
    expect(screen.text()).toContain("ההקלטה והתמליל נמחקו.");
    await openRow(screen);
    expect(screen.text()).toContain("SUMMARY-TEXT");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Named: consent never hides a confirmed recording.
  it("keeps playback and transcript of a confirmed recording whatever the consent says", async () => {
    const screen = open([session({ recording: recording({ status: "approved" }), canUpload: false, consent: NONE })]);
    await openRow(screen);
    expect(audioOf(screen)).toBeDefined();
    expect(screen.find("הצגת התמליל")).toBeDefined();
    expect(screen.text()).toContain("SUMMARY-TEXT");
  });
});

describe("the consent of each appointment", () => {
  const upcoming = (consent = NONE) => session({ canUpload: true, consent });

  it("shows the notice and the control with no consent, and an upload that is disabled", () => {
    const screen = open([upcoming()]);
    expect(screen.text()).toContain(CONSENT_NOTICE);
    expect(screen.text()).toContain(RECORDING_MESSAGES.needsConsent);
    expect(screen.find(GRANT)).toBeDefined();
    expect(screen.find(UPLOAD)!.props.disabled).toBe(true);
    expect(screen.nodes().find((n) => n.type === "input")!.props.disabled).toBe(true);
  });

  // Named: the appointment's time plays no part, only the booking and both consents.
  it("enables the upload of a booked appointment once both sides consented", () => {
    const screen = open([upcoming(BOTH)]);
    expect(screen.find(UPLOAD)!.props.disabled).toBe(false);
    expect(screen.nodes().find((n) => n.type === "input")!.props.disabled).toBe(false);
    expect(screen.text()).not.toContain(RECORDING_MESSAGES.needsConsent);
  });

  // Named: the therapist changes only their own consent, of that appointment.
  it.each([true, false])("sends only the choice for this appointment (%s)", async (give) => {
    services(() => jsonResponse(NONE));
    const screen = open([upcoming({ ...NONE, therapist: !give })]);
    screen.click(give ? GRANT : WITHDRAW);
    screen.click(give ? "אישור ההסכמה" : "ביטול ההסכמה");
    await settle();
    expect(calls()).toEqual([["PUT", CONSENT_URL]]);
    expect(bodyOf(0)).toEqual({ consent: give });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    [true, "ההסכמה להקלטה נשמרה"],
    [false, "ההסכמה להקלטה בוטלה"],
  ])("confirms a saved consent in a status message (%s)", async (give, message) => {
    services(() => jsonResponse(NONE));
    const screen = open([upcoming({ ...NONE, therapist: !give })]);
    screen.click(give ? GRANT : WITHDRAW);
    screen.click(give ? "אישור ההסכמה" : "ביטול ההסכמה");
    await settle();
    const statuses = screen.nodes().filter((n) => n.props.role === "status").map(textOf);
    expect(statuses).toContain(message);
    expect(alertText(screen)).toBe("");
  });

  it("says what a withdrawal does before sending it", () => {
    const screen = open([upcoming(BOTH)]);
    screen.click(WITHDRAW);
    expect(screen.text()).toContain(
      "לא ניתן יהיה להעלות הקלטה שלה, וקובץ שההעלאה שלו לא הושלמה יימחק. פגישות אחרות לא ישתנו.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([true, false])("asks in a modal dialog first, and sends nothing on back or Escape (give: %s)", async (give) => {
    const screen = open([upcoming({ ...NONE, therapist: !give })]);
    const opened = () => screen.nodes().find((n) => n.type === "dialog");
    expect(opened()).toBeUndefined();
    screen.click(give ? GRANT : WITHDRAW);
    expect(opened()!.props).toMatchObject({ role: "dialog", "aria-modal": "true" });
    expect(textOf(opened()!)).toContain(give ? "אישור הסכמה להקלטה" : "ביטול ההסכמה להקלטה");
    screen.click("חזרה");
    expect(opened()).toBeUndefined();
    screen.click(give ? GRANT : WITHDRAW);
    (opened()!.props.onCancel as (e: object) => void)({ preventDefault() {} });
    await settle();
    expect(opened()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a locked appointment with no control", () => {
    const screen = open([ready({ status: "transcribing" })].map((s) => ({ ...s, consent: { ...BOTH, locked: true } })));
    expect(screen.text()).toContain("ההקלטה הועלתה, ולא ניתן לבטל את ההסכמה.");
    expect(screen.find(WITHDRAW)).toBeUndefined();
    expect(screen.find(GRANT)).toBeUndefined();
  });

  it("explains a refused withdrawal (409) with a fixed message", async () => {
    services(() => jsonResponse({ detail: "RAW-BODY" }, 409));
    const screen = open([upcoming(BOTH)]);
    screen.click(WITHDRAW);
    await click(screen, "ביטול ההסכמה");
    expect(alertText(screen)).toBe("ההסכמה לא שונתה: ההקלטה כבר הועלתה, או שהמצב השתנה.");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(refresh).toHaveBeenCalled();
  });
});

describe("the result view", () => {
  it("loads a draft once, when its card starts open", async () => {
    const screen = open([ready()]);
    await openRow(screen); // the mount, and the toggle event the browser fires for an open card
    expect(calls()).toEqual([["GET", `${RECORDS}/${NOTE_ID}/audio-url`]]);
    toggle(screen, false);
    toggle(screen, true);
    await settle();
    expect(calls()).toHaveLength(2); // a new link each time it is opened again
  });

  it("loads nothing until opened, then plays from the short-lived link", async () => {
    const screen = open([ready({ status: "approved" })]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(audioOf(screen)).toBeUndefined();
    await openRow(screen);
    expect(calls()).toEqual([["GET", `${RECORDS}/${NOTE_ID}/audio-url`]]);
    expect(audioOf(screen)!.props.src).toBe(`${S3}audio?sig=1`);
    expect(audioOf(screen)!.props.controls).toBe(true);
    for (const part of ["SUMMARY-TEXT", "HOMEWORK-ONE", "HOMEWORK-TWO"]) expect(screen.text()).toContain(part);
  });

  it("offers a new link when playback fails", async () => {
    const screen = open([ready()]);
    await openRow(screen);
    (audioOf(screen)!.props.onError as () => void)();
    expect(screen.text()).toContain("לא ניתן לנגן את ההקלטה.");
    await click(screen, "טעינת ההקלטה מחדש");
    expect(audioOf(screen)!.props.src).toBe(`${S3}audio?sig=2`);
    expect(screen.text()).not.toContain("לא ניתן לנגן את ההקלטה.");
  });

  it("shows the transcript by speaker and time, when asked", async () => {
    const screen = open([ready()]);
    await openRow(screen);
    expect(screen.text()).not.toContain("LINE-ONE");
    await click(screen, "הצגת התמליל");
    for (const part of ["דובר/ת 1", "דובר/ת 2", "LINE-ONE", "LINE-TWO", "1:15"]) expect(screen.text()).toContain(part);
  });

  it.each([
    [undefined, "/audio-url", "ההקלטה אינה זמינה."],
    ["הצגת התמליל", "/transcript", "אין תמליל זמין להקלטה הזו."],
  ])("shows a fixed message when the link or transcript of the open row is refused (409) %s", async (button, path, message) => {
    services((url) => (url.endsWith(path) ? jsonResponse({ detail: "RAW-BODY" }, 409) : undefined));
    const screen = open([ready()]);
    await openRow(screen);
    if (button) await click(screen, button);
    expect(alertText(screen)).toBe(message);
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  it("approves a ready summary as it is, with no editing", async () => {
    const screen = open([ready()]);
    await openRow(screen);
    expect(screen.nodes().filter((n) => n.type === "textarea")).toEqual([]);
    expect(screen.find(/שיתוף/)).toBeUndefined(); // nothing to share before approval
    await click(screen, APPROVE);
    expect(calls().at(-1)).toEqual(["POST", `${RECORDS}/${NOTE_ID}/approve`]);
    expect(textOf(dialogOf(screen)!)).toContain("הסיכום אושר");
    expect(refresh).toHaveBeenCalled();
  });

  it("offers the PDF download of an approved summary only, and no link to a page", async () => {
    const download = (screen: Screen) => screen.find(`הורדת הסיכום כ-PDF: ${TITLE}`);
    const approved = open([ready({ status: "approved" })]);
    await openRow(approved);
    expect(textOf(download(approved)!)).toBe("הורדה");
    expect(approved.nodes().some((n) => n.type === "a")).toBe(false);
    const draft = open([ready()]);
    await openRow(draft);
    expect(download(draft)).toBeUndefined();
  });

  it("approves a confirmed recording whatever the consent says", async () => {
    const screen = open([{ ...ready(), consent: NONE }]);
    await openRow(screen);
    expect(screen.find(APPROVE)!.props.disabled).toBe(false);
  });

  it("shows a fixed message when approval is refused (409)", async () => {
    services((url) => (url.endsWith("/approve") ? jsonResponse({ detail: "RAW-BODY" }, 409) : undefined));
    const screen = open([ready()]);
    await openRow(screen);
    await click(screen, APPROVE);
    expect(alertText(screen)).toBe("לא ניתן לאשר: הסיכום אינו מוכן, או שמצבו השתנה.");
    expect(dialogOf(screen)).toBeUndefined();
  });

  it.each(["transcribing", "summarizing", "draft", "failed"] as const)("offers no sharing while %s", async (status) => {
    const screen = open([ready({ status })]);
    await openRow(screen);
    expect(screen.find(/שיתוף/)).toBeUndefined();
  });

  it("publishes an approved summary only after a confirmation", async () => {
    const screen = open([ready({ status: "approved" })]);
    await openRow(screen);
    expect(screen.find(APPROVE)).toBeUndefined();
    screen.click(`שיתוף עם המטופל/ת: ${TITLE}`);
    expect(calls()).toHaveLength(1); // the audio link only
    await click(screen, "אישור");
    expect(calls().at(-1)).toEqual(["PUT", `${RECORDS}/${NOTE_ID}/publish`]);
    expect(bodyOf(fetchMock.mock.calls.length - 1)).toEqual({ published: true });
  });

  it("unshares at once", async () => {
    const screen = open([ready({ status: "approved", published: true })]);
    await openRow(screen);
    await click(screen, `ביטול השיתוף: ${TITLE}`);
    expect(bodyOf(fetchMock.mock.calls.length - 1)).toEqual({ published: false });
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

describe("a new recording on the same appointment", () => {
  it("does not keep the file of the upload that succeeded", async () => {
    const screen = open();
    choose(screen, "a.mp3");
    await upload(screen);
    fetchMock.mockClear();
    screen.click(UPLOAD);
    expect(alertText(screen)).toBe("יש לבחור קובץ הקלטה.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not play the recording it replaced, and plays the new one once it has audio", async () => {
    const sessions = [ready({ status: "failed" })];
    const screen = open(sessions);
    await openRow(screen);
    expect(audioOf(screen)).toBeDefined();
    const NEW = "20261202T090000000000Z-0123456789abcdef";
    sessions[0] = ready({ noteId: NEW, status: "uploaded", hasAudio: false, hasTranscript: false, text: null });
    expect(audioOf(screen)).toBeUndefined();
    sessions[0] = ready({ noteId: NEW, status: "transcribing", hasTranscript: false, text: null });
    effects = [];
    screen.nodes();
    for (const effect of effects) effect();
    await settle();
    expect(calls().at(-1)).toEqual(["GET", `${RECORDS}/${NEW}/audio-url`]);
  });
});

describe("a recording that is gone by the time the page refreshes", () => {
  it("still says so when its row leaves with it (the appointment is not booked)", async () => {
    const sessions = [ready({ status: "draft" })];
    refresh.mockImplementationOnce(() => sessions.splice(0));
    services(() => jsonResponse({ detail: "RAW-BODY" }, 404));
    const screen = open(sessions);
    screen.click(`מחיקת ההקלטה: ${TITLE}`);
    await click(screen, "מחיקה");
    expect(screen.find(`מחיקת ההקלטה: ${TITLE}`)).toBeUndefined();
    expect(alertText(screen)).toBe("הסיכום לא נמצא. הנתונים עודכנו.");
  });
});
