// The floating Togepy: bubble, badge, window and patient name. The real layout pieces, actions and session route
// run; only fetch, the clock and the browser are fake. The reminder card has its own file (reminder.test.tsx).
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MESSAGE_MAX_CHARS } from "../../lib/assistant";
import { patientQuestions, READY_QUESTIONS } from "../../lib/ready-questions";
import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { FakeRecognition } from "../../test/fake-recognition";
import { flushEffects, mount, textOf, unmount, type Node } from "../../test/mini-react";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const MINUTE = 60_000;
const tokenOf = (therapistId: string) => signToken({ role: "therapist", therapistId, displayName: therapistId }, TEST_TOKEN_SETTINGS, NOW);
const A = "therapist-a";
const B = "therapist-b";
const NAME = "נועה דמו לוי";
const OTHER = "איתי דמו כהן";

let token: string | undefined;
let pathname: string;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (token ? { name: "tb_session", value: token } : undefined) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => pathname,
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Redirect) throw error;
  },
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { TogepyBubble } = await import("./TogepyBubble");
const { CurrentPatient, CurrentPatientProvider } = await import("./CurrentPatient");
const { ConversationProvider, useConversation } = await import("./assistant/ConversationProvider");
const { GET: sessionRoute } = await import("../session/route");

type Conversation = ReturnType<typeof useConversation>;
let conversation: Conversation;
function Probe() {
  conversation = useConversation();
  return null;
}

let slots: object[];
let page: EventTarget & { visibilityState: string; querySelector: ReturnType<typeof vi.fn>; documentElement: object };
let answers: ((response: Response) => void)[];
/** What was sent to the assistant: the last message of each request. */
let asked: string[];
/** The patient whose page is open. */
let here: { id: string; name: string; owner: string } | null;
function PatientPage() {
  return here && <CurrentPatient key={here.id} owner={here.owner} name={here.name} />;
}
const reply = (text: string) => jsonResponse({ reply: text, patient_id: null, brief: null, handbook_sources: [] });
const slot = (minutes: number, over: object = {}) => ({
  slot_id: `slot-${minutes}`,
  start_time: new Date(NOW + minutes * MINUTE).toISOString(),
  end_time: new Date(NOW + (minutes + 50) * MINUTE).toISOString(),
  status: "booked",
  published: true,
  patient_id: "patient-1",
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  token = tokenOf(A);
  pathname = "/therapist";
  slots = [];
  answers = [];
  asked = [];
  here = null;
  FakeRecognition.instances = [];
  page = Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: vi.fn(() => null), documentElement: {} });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { replace: vi.fn(), get pathname() { return pathname; } } }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/session") return sessionRoute(new Request("http://localhost/session", init));
    if (url.includes("/slots")) return jsonResponse(slots);
    if (url.includes("/assistant/messages")) {
      asked.push(JSON.parse(String(init?.body)).messages.at(-1).content);
      return new Promise<Response>((resolve) => answers.push(resolve));
    }
    if (url.endsWith("/patients/patient-1")) return jsonResponse({ patient_id: "patient-1", display_name: NAME, treatment_approaches: [], focus_topics: [], index_event: null });
    return jsonResponse({}, 404);
  });
});
afterEach(async () => {
  unmount();
  await Promise.resolve();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const wait = async (minutes = 0) => {
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
  await vi.dynamicImportSettled();
};
type Screen = ReturnType<typeof mount>;
async function open(patient?: { owner?: string }) {
  if (patient) here = { id: "patient-1", name: NAME, owner: patient.owner ?? A };
  const screen = mount(
    <ConversationProvider owner={A} checkTimeoutMs={1000}>
      <CurrentPatientProvider>
        <Probe />
        <PatientPage />
        <TogepyBubble owner={A} maxMessages={12} />
      </CurrentPatientProvider>
    </ConversationProvider>,
  );
  await run(screen);
  return screen;
}
/** Render, and run what the render left. */
async function run(screen: Screen) {
  screen.nodes();
  flushEffects();
  await wait();
}
const bubble = (screen: Screen) => screen.nodes().find((n) => n.props["data-togepy-bubble"] !== undefined);
const win = (screen: Screen) => screen.nodes().find((n) => n.props.role === "dialog");
const badge = (screen: Screen) => screen.nodes().some((n) => n.props["data-badge"] !== undefined);
const input = (screen: Screen) => screen.nodes().find((n) => n.type === "textarea");
const press = async (screen: Screen) => {
  (bubble(screen)!.props.onClick as () => void)();
  await run(screen);
};
const escape = (over: object = {}) => page.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape", ...over }));
/** The full question of a chip: its tooltip where the label on it is shorter. */
const questionOf = (chip: Node | string) => String((chip as Node).props.title ?? textOf(chip));
const css = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the bubble", () => {
  it("is a real button with a label that says whether the window is open", async () => {
    const screen = await open();
    expect(bubble(screen)).toMatchObject({ type: "button", props: { "aria-label": "פתיחת הצ'אט עם Togepy", "aria-expanded": false } });
    await press(screen);
    expect(bubble(screen)!.props).toMatchObject({ "aria-label": "סגירת הצ'אט עם Togepy", "aria-expanded": true });
  });

  it("is hidden on the full chat page, and the window does not come back after it", async () => {
    const screen = await open();
    await press(screen);
    pathname = "/therapist/assistant";
    expect(bubble(screen)).toBeUndefined();
    expect(win(screen)).toBeUndefined();
    pathname = "/therapist";
    expect(bubble(screen)).toBeDefined();
    expect(win(screen)).toBeUndefined();
  });

  it("test_is_only_in_the_therapist_layout_never_in_the_patient_area_or_on_login", () => {
    expect(css("./layout.tsx")).toContain("<TogepyBubble");
    for (const file of ["../layout.tsx", "../patient/layout.tsx", "../login/page.tsx", "../../components/AppShell.tsx"]) expect(css(file)).not.toContain("Togepy");
  });

  it("leaves room at the end of the page and at its side", () => {
    const shell = css("../../components/Shell.module.css");
    expect(shell).toMatch(/\.page:has\(\[data-togepy-bubble\]\) \.main \{[^}]*padding-block-end: var\(--bubble-room\)/);
    expect(shell).toMatch(/\.page:has\(\[data-togepy-bubble\]\) \.main \{[^}]*padding-inline-end: var\(--bubble-room\)/);
  });
});

describe("opening and closing", () => {
  it.each([
    ["the bubble again", async (screen: Screen) => press(screen)],
    ["the down arrow", async (screen: Screen) => screen.click("סגירת הצ'אט")],
    ["Escape", async () => void escape()],
    ["a tap outside it", async (screen: Screen) => (screen.nodes().find((n) => n.props["data-backdrop"] !== undefined)!.props.onClick as () => void)()],
  ])("closes with %s", async (_, close) => {
    const screen = await open();
    await press(screen);
    expect(win(screen)).toBeDefined();
    await close(screen);
    expect(win(screen)).toBeUndefined();
  });

  it("leaves Escape to a dialog that is open over it, and to a word being composed", async () => {
    const screen = await open();
    await press(screen);
    page.querySelector.mockReturnValue({});
    escape();
    expect(win(screen)).toBeDefined();
    page.querySelector.mockReturnValue(null);
    escape({ isComposing: true });
    expect(win(screen)).toBeDefined();
  });

  it("does not take the page away: no modal, and the outside layer is for phones only", async () => {
    const screen = await open();
    await press(screen);
    expect(win(screen)!.props["aria-modal"]).toBeUndefined();
    const style = css("./bubble.module.css");
    expect(style).toMatch(/\.backdrop \{\s*display: none;/);
    expect(style.slice(style.indexOf("@media (max-width: 40rem)"))).toMatch(/\.backdrop \{[^}]*display: block;/);
  });

  it("the window and the reminder end in the tail: an open path, 36px wide, with no line across its mouth", async () => {
    slots = [slot(30)];
    const screen = await open();
    const tails = () => screen.nodes().filter((n) => n.props["data-tail"] !== undefined);
    expect(tails()).toHaveLength(1); // the reminder's
    expect(tails()[0].props.viewBox).toBe("0 0 140 70");
    await press(screen);
    expect(tails()).toHaveLength(1); // the window's; the reminder inside it has none
    const source = css("./TogepyBubble.tsx");
    // The line: open, so the mouth has none. It runs a little along the panel's on each side, for a whole corner.
    expect(source).toContain('d="M-3 0H0L61 61Q70 70 79 61L140 0H143"');
    expect(source).toContain('vectorEffect="non-scaling-stroke"');
    const style = css("./bubble.module.css");
    expect(style).toContain("--tail-width: 36px;");
    expect(style).toContain("inline-size: var(--tail-width);");
    expect(style).toContain("block-size: calc(var(--tail-width) / 2);"); // 70 / 140
  });

  it("draws the tail's line as the panel's own: the same color and width", () => {
    const style = css("./bubble.module.css");
    expect(style).toMatch(/\.tail \{[^}]*stroke-width: 1px;/);
    expect(style).toMatch(/\.window > \.tail \{[^}]*stroke: var\(--rule\);/);
    expect(style).toMatch(/\.panel \{[^}]*border: 1px solid var\(--rule\);/);
    expect(style).toMatch(/\.beside > \.tail \{[^}]*stroke: var\(--peach\);/);
    expect(css("./reminder.module.css")).toMatch(/\.card \{[^}]*border: 1px solid var\(--peach\);/);
    expect(style).toMatch(/\.tail \{[^}]*inset-block-start: calc\(100% - 1px\);/); // on a whole pixel, as the browser draws the box
    expect(css("./TogepyBubble.tsx")).toContain('<g transform="translate(0 1.944)">'); // 0.5px down: the middle of the line
  });

  it("starts the tail where the 12px corner ends, so its tip is over the button's middle and 4px above it", () => {
    const style = css("./bubble.module.css");
    expect(style).toContain("--tail-corner: 12px;"); // 12 + 36 / 2 = 60 / 2
    expect(style).toContain("inset-inline-end: var(--tail-corner);");
    expect(style).toContain("border-end-end-radius: var(--tail-corner);");
    expect(style).toContain("--panel-room: calc(var(--edge-below) + var(--d) + var(--tail-width) / 2 + 3px);");
  });

  it("is 60px with a 16px margin on every screen, and the page keeps the same room for it", () => {
    const style = css("./bubble.module.css");
    const phone = style.slice(style.indexOf("@media (max-width: 40rem)"));
    expect(style).toContain("--d: 60px;");
    expect(style).toContain("--edge: var(--s4);");
    expect(phone).not.toMatch(/--d:|--edge:/);
    expect(phone).toContain("inline-size: calc(100vw - 2 * var(--edge) - var(--safe-end));");
    expect(css("../globals.css")).toContain("--bubble-room: 5.5rem;");
    expect(css("../globals.css").match(/--bubble-room:/g)).toHaveLength(1);
  });

  it("the avatar on the bubble blinks as the one in the chat does", async () => {
    const screen = await open();
    const avatar = screen.nodes().find((n) => n.type === "svg" && n.props.width === 56);
    expect(String(avatar!.props.className)).toMatch(/blink/);
  });

  it("uses logical CSS properties only, and names motion only where it is wanted", () => {
    const style = css("./bubble.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(style).not.toMatch(/\b(left|right)\b/);
    expect(style.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "")).not.toMatch(/animation|transition/);
  });
});

describe("one conversation", () => {
  it("test_draft_question_and_pending_reply_survive_closing_and_moving", async () => {
    const screen = await open();
    await press(screen);
    conversation.send("שאלה", 12);
    conversation.setDraft("טיוטה");
    await press(screen);
    pathname = "/therapist/patients";
    await wait();
    answers[0](reply("תשובה"));
    await wait();
    await press(screen);
    expect(win(screen) && textOf(win(screen)!)).toContain("שאלה");
    expect(textOf(win(screen)!)).toContain("תשובה");
    expect(input(screen)!.props.value).toBe("טיוטה");
  });

  it("test_the_bubble_keeps_nothing_in_browser_storage", () => {
    for (const file of ["./TogepyBubble.tsx", "./CurrentPatient.tsx"]) expect(css(file)).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  });

  it("does not mark itself as the chat page, whose styles fix the whole screen", async () => {
    const screen = await open();
    await press(screen);
    expect(screen.nodes().some((n) => n.props["data-chat-screen"])).toBe(false);
  });

  it("test_closing_during_dictation_stops_the_microphone", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const screen = await open();
    await press(screen);
    screen.click("הכתבה בקול");
    const recognition = FakeRecognition.last();
    expect([recognition.started, recognition.aborted]).toEqual([1, 0]);
    escape();
    unmount(); // the small renderer has no unmount of one part: the cleanups run here
    expect(win(screen)).toBeUndefined();
    expect(recognition.aborted).toBe(1);
  });
});

describe("the badge", () => {
  it("shows for a reply that came while the window was closed, and clears when it opens", async () => {
    const screen = await open();
    conversation.send("שאלה", 12);
    await wait();
    expect(badge(screen)).toBe(false);
    answers[0](reply("תשובה"));
    await wait();
    expect(badge(screen)).toBe(true);
    expect(bubble(screen)!.props["aria-label"]).toBe("פתיחת הצ'אט עם Togepy, יש עדכון חדש");
    await press(screen);
    expect(badge(screen)).toBe(false);
  });

  it("shows for a waiting reminder, and stays off once the window was opened", async () => {
    slots = [slot(30)];
    const screen = await open();
    expect(badge(screen)).toBe(true);
    await press(screen);
    await press(screen);
    expect(badge(screen)).toBe(false);
    await wait(1);
    expect(badge(screen)).toBe(false);
  });
});

describe("on a patient page", () => {
  it("shows the full name at the top and asks about that patient by name", async () => {
    const screen = await open({});
    await press(screen);
    expect(textOf(win(screen)!)).toContain(`המטופל/ת בדף: ${NAME}`);
    const chips = screen.nodes().filter((n) => n.props["aria-label"] === "שאלות מוכנות").flatMap((n) => n.children).map(questionOf);
    expect(chips).toEqual(patientQuestions(NAME));
    expect(chips.every((question) => question.includes(NAME))).toBe(true);
  });

  it("elsewhere shows no name and the usual questions", async () => {
    const screen = await open();
    await press(screen);
    expect(textOf(win(screen)!)).not.toContain("המטופל/ת בדף");
    expect(textOf(win(screen)!)).toContain(READY_QUESTIONS[0]);
  });

  it("is named by both patient screens", () => {
    for (const file of ["./patients/[id]/page.tsx", "./patients/[id]/new/page.tsx"]) expect(css(file)).toContain("<CurrentPatient key={id} owner={loaded.owner} name={loaded.name} />");
  });
});

describe("the patient chip above the input", () => {
  const REMOVE = `הסרת ${NAME} מהשאלה`;
  const HEADER = "המטופל/ת בדף";
  const chip = (screen: Screen) => {
    const found = screen.nodes().find((n) => n.props["data-about"] !== undefined);
    return found ? textOf(found) : null;
  };
  const type = async (screen: Screen, text: string) => {
    (input(screen)!.props.onChange as (event: object) => void)({ target: { value: text } });
    screen.click("שליחת ההודעה");
    await wait();
  };
  const goTo = async (screen: Screen, next: typeof here) => {
    here = next;
    await run(screen);
  };
  const SECOND = { id: "patient-2", name: OTHER, owner: A };

  it("adds the name to a typed question, and the therapist sees it in the message", async () => {
    const screen = await open({});
    await press(screen);
    expect(chip(screen)).toBe(`על: ${NAME}`);
    await type(screen, "מה עלה בפגישה האחרונה?");
    expect(asked).toEqual([`על ${NAME}: מה עלה בפגישה האחרונה?`]);
    expect(conversation.getState().turns[0].content).toBe(asked[0]);
    expect(textOf(win(screen)!)).toContain(asked[0]);
  });

  it("does not add it twice, and not to a ready question", async () => {
    const screen = await open({});
    await press(screen);
    screen.click("סיכומים חסרים");
    await wait();
    answers[0](reply("בסדר"));
    await wait();
    await type(screen, `מה שלום ${NAME}?`);
    expect(asked).toEqual([patientQuestions(NAME)[2], `מה שלום ${NAME}?`]);
  });

  it("the X takes the name off the question, the header and the ready questions, for this visit", async () => {
    const screen = await open({});
    await press(screen);
    screen.click(REMOVE);
    await run(screen);
    expect(chip(screen)).toBeNull();
    expect(textOf(win(screen)!)).not.toContain(HEADER);
    expect(textOf(win(screen)!)).not.toContain(NAME);
    expect(textOf(win(screen)!)).toContain(READY_QUESTIONS[0]);
    await type(screen, "מה היום שלי?");
    expect(asked).toEqual(["מה היום שלי?"]);
    await press(screen);
    await press(screen);
    expect(chip(screen)).toBeNull();
    // The next visit has it again.
    await goTo(screen, { id: "patient-1-again", name: NAME, owner: A });
    expect(chip(screen)).toBe(`על: ${NAME}`);
  });

  it("test_two_patients_the_name_changes_at_once_and_what_was_sent_does_not", async () => {
    const screen = await open({});
    await press(screen);
    await type(screen, "שאלה ראשונה");
    await goTo(screen, SECOND);
    expect(chip(screen)).toBe(`על: ${OTHER}`);
    expect(textOf(win(screen)!)).toContain(`${HEADER}: ${OTHER}`);
    answers[0](reply("תשובה ראשונה"));
    await wait();
    expect(conversation.getState().turns.map((turn) => turn.content)).toEqual([`על ${NAME}: שאלה ראשונה`, "תשובה ראשונה"]);
    await type(screen, "שאלה שנייה");
    expect(asked).toEqual([`על ${NAME}: שאלה ראשונה`, `על ${OTHER}: שאלה שנייה`]);
  });

  it("test_removed_for_one_patient_it_is_there_for_the_next", async () => {
    const screen = await open({});
    await press(screen);
    screen.click(REMOVE);
    await goTo(screen, SECOND);
    expect(chip(screen)).toBe(`על: ${OTHER}`);
  });

  it("goes with the patient's page", async () => {
    const screen = await open({});
    await press(screen);
    expect(chip(screen)).not.toBeNull();
    unmount(); // the small renderer has no unmount of one part: the cleanups run here
    expect(chip(screen)).toBeNull();
  });

  it("a failed question goes back to the input with its name, and is not named twice when sent again", async () => {
    const screen = await open({});
    await press(screen);
    await type(screen, "שאלה");
    answers[0](jsonResponse({}, 500));
    await wait(1);
    expect(conversation.getState().draft).toBe(`על ${NAME}: שאלה`);
    screen.click("שליחת ההודעה");
    await wait();
    expect(asked.at(-1)).toBe(`על ${NAME}: שאלה`);
  });

  it("leaves room for the name, and does not cut a draft that was already too long for it", async () => {
    const screen = await open({});
    await press(screen);
    expect(input(screen)!.props.maxLength).toBe(MESSAGE_MAX_CHARS - `על ${NAME}: `.length);
    await type(screen, "א".repeat(MESSAGE_MAX_CHARS));
    expect(asked).toEqual([]);
    expect(textOf(win(screen)!)).toContain("ארוכה מדי");
    screen.click(REMOVE);
    screen.click("שליחת ההודעה");
    await wait();
    expect(asked).toEqual(["א".repeat(MESSAGE_MAX_CHARS)]);
  });

  it.each([
    ["another therapist", () => (token = tokenOf(B))],
    ["a logout", () => (token = undefined)],
  ])("test_the_chip_and_the_name_are_gone_after_%s", async (_, change) => {
    const screen = await open({});
    await press(screen);
    expect(chip(screen)).not.toBeNull();
    change();
    window.dispatchEvent(new Event("focus"));
    await wait();
    expect(chip(screen)).toBeNull();
    expect(screen.text()).not.toContain(NAME);
  });
});

describe("two therapists on one browser", () => {
  /** Everything of A's: an open window on a patient page, a draft, an answer and a reminder. */
  async function busy() {
    slots = [slot(30)];
    const screen = await open({});
    await press(screen);
    conversation.send("שאלה של א", 12);
    conversation.setDraft("טיוטה של א");
    await wait();
    return screen;
  }
  const nothing = (screen: Screen) => {
    expect(screen.text()).toBe("");
    expect(bubble(screen)).toBeUndefined();
    expect(conversation.getState()).toMatchObject({ turns: [], draft: "" });
    expect(conversation.unread()).toBe(false);
  };

  it("test_another_therapist_sees_nothing_and_a_late_reply_never_appears", async () => {
    const screen = await busy();
    expect(screen.text()).toContain(NAME);
    token = tokenOf(B);
    window.dispatchEvent(new Event("focus"));
    await wait();
    nothing(screen);
    answers[0](reply("תשובה של א"));
    await wait(1);
    nothing(screen);
  });

  it("test_a_late_reply_alone_finds_the_switch_and_is_dropped_with_everything", async () => {
    const screen = await busy();
    token = tokenOf(B);
    answers[0](reply("תשובה של א"));
    await wait();
    nothing(screen);
  });

  it("test_a_name_and_no_conversation_also_go_within_a_minute", async () => {
    const screen = await open({});
    await press(screen);
    token = tokenOf(B);
    await wait(1);
    nothing(screen);
  });

  it("test_after_a_logout_no_name_card_or_text_is_left", async () => {
    const screen = await busy();
    token = undefined;
    window.dispatchEvent(new Event("focus"));
    await wait();
    expect(screen.text()).not.toContain(NAME);
    expect(screen.text()).not.toContain("של א");
    expect(screen.nodes().some((n) => n.type === "aside")).toBe(false);
    expect(badge(screen)).toBe(false);
  });

  it("test_a_patient_page_rendered_for_another_therapist_clears_at_once", async () => {
    token = tokenOf(B);
    const screen = await open({ owner: B });
    nothing(screen);
  });

  it("test_the_second_therapists_reminder_never_shows_in_the_first_ones_screens", async () => {
    const screen = await open();
    token = tokenOf(B);
    slots = [slot(30)];
    await wait(2);
    nothing(screen);
  });

  it("works again for the same therapist after they are back", async () => {
    const screen = await busy();
    token = tokenOf(B);
    await wait(1);
    nothing(screen);
    token = tokenOf(A);
    await wait(1);
    expect(bubble(screen)).toBeDefined();
    expect(win(screen)).toBeUndefined();
    expect(screen.text()).not.toContain("של א");
  });
});

describe("the ready questions in the window", () => {
  const chips = (screen: Screen) => screen.nodes().filter((n) => n.props["aria-label"] === "שאלות מוכנות").flatMap((n) => n.children).map(questionOf);
  const goTo = async (screen: Screen, next: typeof here) => {
    here = next;
    await run(screen);
  };
  const ask = async (screen: Screen, text: string) => {
    (input(screen)!.props.onChange as (event: object) => void)({ target: { value: text } });
    screen.click("שליחת ההודעה");
    await wait();
  };
  const answered = async (response = reply("תשובה")) => {
    answers.at(-1)!(response);
    await wait();
  };
  const SECOND = { id: "patient-2", name: OTHER, owner: A };

  it("test_wraps_in_the_window_and_stays_one_row_on_the_chat_page", () => {
    const style = css("./assistant/assistant.module.css");
    // Every rule that makes the sideways row is for the chat page only.
    for (const rule of style.match(/[^{}]*\.questions[^{}]*\{[^}]*(nowrap|overflow-x|flex: none|max-inline-size: none)[^}]*\}/g)!) expect(rule).toContain("[data-chat-screen]");
    const wrapped = css("../../components/ReadyQuestions.module.css");
    expect(wrapped).toMatch(/\.list \{[^}]*flex-wrap: wrap;[^}]*gap: var\(--s2\)/);
    expect(wrapped).toMatch(/\.chip \{[^}]*max-inline-size: 100%;/);
    expect(wrapped).toMatch(/\.chip \{[^}]*overflow-wrap: anywhere;/);
  });

  it("test_a_short_window_has_no_ready_questions_with_or_without_the_patient_chip", () => {
    const short = css("./assistant/assistant.module.css").split("@container (max-height: 26rem)")[1];
    expect(short).toMatch(/\.chat:not\(\[data-chat-screen\]\) \.questions[^{]*\{\s*display: none;/);
  });

  it.each([
    ["typed", async (screen: Screen) => ask(screen, "שאלה")],
    ["by chip", async (screen: Screen) => (screen.click(READY_QUESTIONS[0]), wait())],
  ])("test_hidden_after_the_first_question_%s_also_after_closing", async (_, send) => {
    const screen = await open();
    await press(screen);
    expect(chips(screen)).toEqual(READY_QUESTIONS);
    await send(screen);
    expect(chips(screen)).toEqual([]);
    await answered();
    await press(screen);
    await press(screen);
    expect(chips(screen)).toEqual([]);
  });

  it("test_back_when_the_conversation_is_empty_again", async () => {
    const screen = await open();
    await press(screen);
    await ask(screen, "שאלה");
    await answered(jsonResponse({}, 500));
    await wait(1);
    expect(chips(screen)).toEqual(READY_QUESTIONS);
    await ask(screen, "שאלה");
    await answered();
    conversation.reset();
    await run(screen);
    expect(chips(screen)).toEqual(READY_QUESTIONS);
  });

  it("test_a_later_failed_question_leaves_them_hidden", async () => {
    const screen = await open();
    await press(screen);
    await ask(screen, "שאלה");
    await answered();
    await ask(screen, "עוד שאלה");
    await answered(jsonResponse({}, 500));
    await wait(1);
    expect(chips(screen)).toEqual([]);
  });

  it("test_back_on_another_patient_page_until_the_next_question", async () => {
    const screen = await open({});
    await press(screen);
    await ask(screen, "שאלה");
    await answered();
    expect(chips(screen)).toEqual([]);
    await goTo(screen, SECOND);
    expect(chips(screen)).toEqual(patientQuestions(OTHER));
    await ask(screen, "עוד שאלה");
    expect(chips(screen)).toEqual([]);
  });

  it("test_not_back_for_the_x_the_home_page_or_the_same_patient", async () => {
    const screen = await open({});
    await press(screen);
    await ask(screen, "שאלה");
    await answered();
    screen.click(`הסרת ${NAME} מהשאלה`);
    await run(screen);
    expect(chips(screen)).toEqual([]);
    await goTo(screen, null);
    expect(chips(screen)).toEqual([]);
    await goTo(screen, { id: "patient-1-again", name: NAME, owner: A });
    expect(chips(screen)).toEqual([]);
  });

  it("test_no_empty_row_is_left_above_the_input", () => {
    expect(css("./assistant/AssistantChat.tsx")).toMatch(/\{\(chips \|\| arrow\) && \(\s*<div className=\{styles\.tray\}>/);
  });
});

describe("short labels on the ready questions", () => {
  const chips = (screen: Screen) => screen.nodes().find((n) => n.props["aria-label"] === "שאלות מוכנות")!.children as Node[];
  const PATIENT_LABELS = ["תקציר לפגישה", "סקירה כללית", "סיכומים חסרים", "מקורות תיעוד"];
  const sets = [
    ["general", false, ["מה היום שלי?", "מי המטופל הבא?", "סיכומים לאישור", "נוהל ביטול"], () => READY_QUESTIONS],
    ["patient", true, PATIENT_LABELS, () => patientQuestions(NAME)],
  ] as const;

  it.each(sets)("test_%s_chips_are_named_by_the_label_and_described_by_the_full_question", async (_, onPatient, labels, questions) => {
    const screen = await open(onPatient ? {} : undefined);
    await press(screen);
    expect(chips(screen).map(textOf)).toEqual(labels);
    // No aria-label: the accessible name is the text on the chip, and the title is then its description.
    expect(chips(screen).filter((chip) => "aria-label" in chip.props && chip.props["aria-label"] !== undefined)).toEqual([]);
    expect(chips(screen).map((chip) => chip.props.title)).toEqual(questions());
  });

  const each = sets.flatMap(([set, onPatient, labels, questions]) => labels.map((label, at) => [set, label, onPatient, at, questions] as const));
  it.each(each)("test_%s_label_%s_sends_the_full_question", async (_, label, onPatient, at, questions) => {
    const screen = await open(onPatient ? {} : undefined);
    await press(screen);
    (chips(screen).find((chip) => textOf(chip) === label)!.props.onClick as () => void)();
    await wait();
    expect(asked).toEqual([questions()[at]]);
    expect(conversation.getState().turns[0].content).toBe(questions()[at]);
  });

  it("test_the_name_that_is_sent_is_the_patient_on_screen", async () => {
    const screen = await open({});
    await press(screen);
    here = { id: "patient-2", name: OTHER, owner: A };
    await run(screen);
    (chips(screen)[1].props.onClick as () => void)();
    await wait();
    expect(asked).toEqual([patientQuestions(OTHER)[1]]);
    expect(asked[0]).not.toContain(NAME);
  });

  it("test_the_window_header_has_no_unsaved_notice", async () => {
    const screen = await open();
    await press(screen);
    screen.click(READY_QUESTIONS[0]);
    await wait();
    answers[0](reply("תשובה"));
    await wait();
    expect(textOf(win(screen)!)).not.toContain("השיחה לא נשמרת");
  });
});

describe("focus after a ready question", () => {
  it("test_a_tapped_chip_leaves_the_focus_in_the_window", async () => {
    const screen = await open();
    await press(screen);
    const section = screen.nodes().find((n) => n.type === "section" && n.props["aria-label"] === "שיחה עם Togepy")!;
    expect(section.props.tabIndex).toBe(-1); // it can take the focus, and Tab does not stop on it
    const focus = vi.fn();
    (section.props.ref as { current: unknown }).current = { focus, contains: () => true };
    screen.click(READY_QUESTIONS[0]);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
