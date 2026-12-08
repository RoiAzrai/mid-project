// The availability editor: the page, and the editor click by click. The real actions run; only fetch is fake.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Slot } from "../../../lib/api/schemas";
import { buildScheduleGrid, weekDates } from "../../../lib/grid";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { mount, settle, textOf } from "../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
// The small renderer runs no effects: this file keeps them, so a test can run the last one itself.
let effects: (() => void)[] = [];
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../test/mini-react")).hooks,
  useEffect: (effect: () => void) => effects.push(effect),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
// The real Link needs React's own hooks, which the small renderer replaces.
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const { AvailabilityEditor } = await import("./AvailabilityEditor");
const Page = (await import("./page")).default;

const TZ = "Asia/Jerusalem";
const NOW = new Date("2026-12-07T09:00:00Z"); // Monday 11:00 in Israel
const slot = (start: string, over: Partial<Slot> = {}): Slot => ({
  slot_id: start,
  start_time: start,
  end_time: new Date(Date.parse(start) + 50 * 60_000).toISOString(),
  status: "free",
  published: true,
  patient_id: null,
  ...over,
});
const OPEN = "2026-12-08T07:00:00Z"; // Tuesday 09:00
const HIDDEN = "2026-12-08T08:00:00Z"; // Tuesday 10:00
const BOOKED = "2026-12-08T09:00:00Z"; // Tuesday 11:00
const SLOTS = [slot(OPEN), slot(HIDDEN, { published: false }), slot(BOOKED, { status: "booked", patient_id: "patient-1" })];
const side = { granted: false, updated_at: null };
const patient = {
  patient_id: "patient-1",
  display_name: "נועה דמו",
  treatment_approaches: [],
  focus_topics: [],
  index_event: null,
  consent: { patient: side, therapist: side },
};
const days = buildScheduleGrid({ dates: weekDates("2026-12-06"), timeZone: TZ, now: NOW, slots: SLOTS, patients: [patient] });
const tuesday = (hour: string) => `יום שלישי, 8 בדצמבר, ${hour}`;

let fetchMock: ReturnType<typeof vi.fn>;
const editor = () => mount(<AvailabilityEditor days={days} week={0} caption="c" />);
type View = ReturnType<typeof editor>;
const status = (view: View) => textOf(view.nodes().find((n) => n.props["aria-live"] === "polite")!);
const labels = (view: View) => view.nodes().filter((n) => n.type === "button").map((n) => n.props["aria-label"] as string);
const methods = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname.split("/").pop()}`);

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  refresh.mockClear();
  fetchMock = vi.fn(async () => jsonResponse(slot(OPEN)));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the availability editor", () => {
  it("names every button by its action, day, date and hour", () => {
    const all = labels(editor());
    expect(all).toContain(`הסתרה: ${tuesday("09:00")}`);
    expect(all).toContain(`ביטול השעה: ${tuesday("09:00")}`);
    expect(all).toContain(`פרסום: ${tuesday("10:00")}`);
    expect(all).toContain(`ביטול השעה: ${tuesday("10:00")}`);
    expect(all).toContain(`פתיחת שעה: ${tuesday("12:00")}`);
    expect(new Set(all).size).toBe(all.length);
  });

  it("offers no action on a booked cell", () => {
    expect(labels(editor()).filter((label) => label.includes(tuesday("11:00")))).toEqual([]);
  });

  it("offers no action on a past hour or day", () => {
    const all = labels(editor());
    expect(all.filter((label) => label.includes("יום ראשון"))).toEqual([]);
    expect(all.filter((label) => /יום שני, 7 בדצמבר, (08|09|10|11):00/.test(label))).toEqual([]);
    expect(all).toContain("פתיחת שעה: יום שני, 7 בדצמבר, 12:00");
  });

  it.each([
    ["פתיחת שעה", "12:00", "השעה נפתחה", ["POST slots"]],
    ["הסתרה", "09:00", "השעה הוסתרה", ["PUT publish"]],
    ["פרסום", "10:00", "השעה פורסמה", ["PUT publish"]],
    ["ביטול השעה", "09:00", "השעה בוטלה", ["PUT publish", "POST cancel"]],
  ])("%s: calls the service, says %s and refreshes", async (action, hour, said, sent) => {
    const view = editor();
    expect(status(view)).toBe("");
    view.click(`${action}: ${tuesday(hour)}`);
    expect(refresh).not.toHaveBeenCalled();
    await settle();
    expect(methods()).toEqual(sent);
    expect(status(view)).toBe(said);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("disables every action while a request runs", async () => {
    const view = editor();
    view.click(`הסתרה: ${tuesday("09:00")}`);
    expect(view.nodes().filter((n) => n.type === "button").every((n) => n.props.disabled)).toBe(true);
    await settle();
    expect(view.nodes().filter((n) => n.type === "button").some((n) => n.props.disabled)).toBe(false);
  });

  it("shows the fixed message of a refused write and still refreshes", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, 404));
    const view = editor();
    view.click(`פרסום: ${tuesday("10:00")}`);
    await settle();
    expect(status(view)).toBe("השעה לא נמצאה. הנתונים עודכנו.");
    expect(view.text()).not.toContain("RAW-BODY");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("keyboard focus after a write", () => {
  const body = {};
  const focused: string[] = [];
  let active: unknown;
  let shown = days;
  const Host = () => <AvailabilityEditor days={shown} week={0} caption="c" />;
  /** Renders and runs that render's effects, as React would after drawing. */
  const draw = (view: View) => {
    effects = [];
    view.nodes();
    effects.forEach((effect) => effect());
  };
  /** What the server sends after router.refresh(): new objects, here with the 09:00 slot hidden. */
  const refreshed = (slots: Slot[]) =>
    buildScheduleGrid({ dates: weekDates("2026-12-06"), timeZone: TZ, now: NOW, slots, patients: [patient] });
  const HIDDEN_NOW = [slot(OPEN, { published: false }), ...SLOTS.slice(1)];

  beforeEach(() => {
    shown = days;
    active = body;
    focused.length = 0;
    vi.stubGlobal("document", {
      body,
      get activeElement() {
        return active;
      },
      getElementById: (id: string) => ({ focus: () => focused.push(id) }),
    });
  });

  async function hide() {
    const view = mount(<Host />);
    view.click(`הסתרה: ${tuesday("09:00")}`);
    draw(view);
    await settle();
    draw(view);
    return view;
  }

  it("gives each control an id of its cell and action", () => {
    const ids = mount(<Host />).nodes().filter((n) => n.type === "button").map((n) => n.props.id);
    expect(ids).toContain("slot-2026-12-08-9-hide");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("returns to the same cell once the refreshed grid is drawn, and only once", async () => {
    const view = await hide();
    expect(focused).toEqual([]); // the old grid is still on the screen
    shown = refreshed(HIDDEN_NOW);
    draw(view);
    draw(view);
    expect(focused).toEqual(["slot-2026-12-08-9-publish"]);
  });

  it("leaves the focus where the user has moved it meanwhile", async () => {
    const view = await hide();
    active = {};
    shown = refreshed(HIDDEN_NOW);
    draw(view);
    expect(focused).toEqual([]);
  });

  it("moves nothing when the grid is refreshed without a write", () => {
    const view = mount(<Host />);
    draw(view);
    shown = refreshed(HIDDEN_NOW);
    draw(view);
    expect(focused).toEqual([]);
  });
});

describe("the availability page", () => {
  const render = async (week?: string) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ week }) }));
  const serve = (slots: unknown) =>
    fetchMock.mockImplementation(async (url: string) => jsonResponse(url.includes("/slots") ? slots : [patient]));

  it("shows the week's grid, Sunday to Thursday, with the editor and its legend", async () => {
    serve(SLOTS);
    const html = await render();
    expect(html).toContain(">עריכת זמינות</h1>");
    expect(html).toContain("--days:5");
    expect(html).not.toContain("יום שישי");
    expect(html).toContain("מוסתר");
    expect(html).toContain("פתיחת שעה");
    expect(html).toContain('aria-live="polite"');
    expect(decodeURIComponent(fetchMock.mock.calls[0][0])).toContain("from=2026-12-06T00:00:00+02:00");
  });

  it("never goes before the current week", async () => {
    serve([]);
    const html = await render("-1");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?השבוע הקודם/);
    expect(html).toContain('href="/therapist/availability?week=1"');
    expect(html).not.toContain("week=-");
  });

  it("links back from a later week", async () => {
    serve([]);
    const html = await render("1");
    expect(html).toContain('href="/therapist/availability"');
    expect(html).toContain('href="/therapist/availability?week=2"');
    expect(decodeURIComponent(fetchMock.mock.calls[0][0])).toContain("from=2026-12-13T00:00:00+02:00");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each([403, 422, 500])("%i: a fixed Hebrew alert and no actions", async (code) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, code));
    const html = await render();
    expect(html).toContain("לא הצלחנו לטעון את השעות. נסו שוב בעוד רגע.");
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain("פתיחת שעה");
  });
});
