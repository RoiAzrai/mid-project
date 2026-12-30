// A tab left open while another therapist logs in on the same browser. The real layout, provider, shell and
// session route run; only the services, the clock and the browser are fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { flushEffects, mount, strictRemount, unmount } from "../../test/mini-react";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const tokenOf = (therapistId: string, displayName: string) => signToken({ role: "therapist", therapistId, displayName }, TEST_TOKEN_SETTINGS, NOW);
const mine = tokenOf("therapist-demo", "דנה דמו");
const other = tokenOf("therapist-other", "אחר");
const patient = signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS, NOW);

let token: string | undefined;
let pathname: string;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (token ? { name: "tb_session", value: token } : undefined) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => pathname,
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Redirect) throw error;
  },
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

// The menu holds no data, and the small renderer has no useId.
vi.mock("../../components/NavLinks", () => ({ NavLinks: () => null }));

const { default: Layout } = await import("./layout");
const { GET: sessionRoute } = await import("../session/route");

const PATIENT = "מטופלת של דנה";
const TIMEOUT_MS = 10_000; // SERVICE_TIMEOUT_SECONDS, the default

type Answer = () => Promise<Response>;
/** What the session check answers instead of the real route. */
let sessionAnswer: Answer | null;
const sessionChecks = vi.fn();
const replace = vi.fn();
let page: EventTarget & { visibilityState: string };
let browser: EventTarget & { location: { pathname: string; replace: typeof replace } };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  token = mine;
  pathname = "/therapist/patients";
  sessionAnswer = null;
  sessionChecks.mockClear();
  replace.mockClear();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  browser = Object.assign(new EventTarget(), {
    location: {
      replace,
      get pathname() {
        return pathname;
      },
    },
  });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url !== "/session") return jsonResponse([]);
    sessionChecks();
    return sessionAnswer ? sessionAnswer() : sessionRoute(new Request("http://localhost/session", init));
  });
});
afterEach(async () => {
  unmount();
  await Promise.resolve();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const wait = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
};
/** דנה's screen, as the server rendered it for her. */
async function open() {
  const screen = mount(await Layout({ children: <p>{PATIENT}</p> }));
  screen.nodes();
  flushEffects();
  await wait();
  expect(screen.text()).toContain(PATIENT);
  expect(screen.text()).toContain("דנה דמו");
  return screen;
}
const show = () => page.dispatchEvent(new Event("visibilitychange"));
const focus = () => browser.dispatchEvent(new Event("focus"));
const shown = (screen: ReturnType<typeof mount>) => screen.text().includes(PATIENT) || screen.text().includes("דנה דמו");

describe("a tab of a therapist who is no longer the one logged in", () => {
  it.each([
    ["becomes visible", "another therapist is logged in", show, () => other, "/therapist"],
    ["gets the focus", "another therapist is logged in", focus, () => other, "/therapist"],
    ["becomes visible", "nobody is logged in", show, () => undefined, "/login"],
    ["gets the focus", "nobody is logged in", focus, () => undefined, "/login"],
    ["becomes visible", "a patient is logged in", show, () => patient, "/login"],
  ])("test_a_tab_that_%s_when_%s_hides_everything_and_leaves", async (_, __, back, now, to) => {
    const screen = await open();
    token = now();
    back();
    await wait();
    expect(shown(screen)).toBe(false);
    expect(replace).toHaveBeenCalledWith(to);
  });

  it("test_the_chat_screen_loads_the_chat_again_for_the_other_therapist", async () => {
    pathname = "/therapist/assistant";
    const screen = await open();
    token = other;
    show();
    await wait();
    expect(shown(screen)).toBe(false);
    expect(new Set(replace.mock.calls.flat())).toEqual(new Set(["/therapist/assistant"]));
  });

  it("test_an_old_answer_that_arrives_late_does_not_bring_the_screen_back", async () => {
    const screen = await open();
    let late!: (response: Response) => void;
    sessionAnswer = () => new Promise((resolve) => (late = resolve));
    show(); // asked while the session was still hers, and still on its way
    sessionAnswer = null;
    token = other;
    show();
    await wait();
    expect(shown(screen)).toBe(false);
    late(new Response(null, { status: 204 }));
    await wait();
    expect(shown(screen)).toBe(false);
  });

  it("test_a_tab_that_already_left_never_shows_the_old_screen_again", async () => {
    const screen = await open();
    token = other;
    show();
    await wait();
    token = mine; // the browser kept the page, and she is back on it
    replace.mockClear();
    show();
    await wait();
    expect(shown(screen)).toBe(false);
    expect(replace).toHaveBeenCalledWith("/therapist");
  });
});

describe("a tab whose therapist is still logged in", () => {
  it("test_nothing_happens_to_the_screen", async () => {
    const screen = await open();
    show();
    focus();
    await wait();
    expect(shown(screen)).toBe(true);
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("a check with no clear answer", () => {
  it.each<[string, Answer]>([
    ["a_server_error", async () => new Response(null, { status: 500 })],
    ["no_network", async () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("test_%s_does_not_reload_and_is_asked_again_later", async (_, answer) => {
    const screen = await open();
    sessionAnswer = answer;
    token = other;
    show();
    await wait();
    expect(shown(screen)).toBe(true);
    expect(replace).not.toHaveBeenCalled();
    sessionAnswer = null;
    await wait(TIMEOUT_MS);
    expect(shown(screen)).toBe(false);
    expect(replace).toHaveBeenCalledWith("/therapist");
  });

  it("test_a_hidden_tab_is_not_asked_about_until_it_is_shown", async () => {
    await open();
    sessionAnswer = async () => new Response(null, { status: 500 });
    show();
    await wait();
    page.visibilityState = "hidden";
    show();
    sessionChecks.mockClear();
    await wait(TIMEOUT_MS * 2);
    expect(sessionChecks).not.toHaveBeenCalled();
  });

  it("test_strict_mode_keeps_checking_and_an_unmounted_layout_stops", async () => {
    const screen = await open();
    strictRemount();
    sessionAnswer = async () => new Response(null, { status: 500 });
    show();
    await wait();
    unmount();
    sessionChecks.mockClear();
    show();
    focus();
    await wait(TIMEOUT_MS * 2);
    expect(sessionChecks).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(screen).toBeDefined();
  });
});
