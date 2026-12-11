// The sources screen, click by click: asking before a delete, the delete itself, the download tab and the
// upload's checks. The real actions run; only fetch and window.open are fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SOURCE_MESSAGES, SOURCE_TEXT, type SourceRow } from "../../../lib/medical-sources";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { mount, settle } from "../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../test/mini-react")).hooks,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { SourcesScreen } = await import("./SourcesScreen");

const ROWS: SourceRow[] = [
  { id: "principles.md", name: "principles.md", title: "עקרונות הטיפול", version: "1.0", sizeText: "4 KB", uploadedText: "8.12.2026", byText: "טעינה ראשונית" },
  { id: "book.txt", name: "book.txt", title: "ספר מקצועי", version: "2.1", sizeText: "1 KB", uploadedText: "9.12.2026", byText: "את/ה" },
];
const URL_OF_FILE = "https://bucket.s3.test/clinic/handbook/principles.md?sig=1";

let fetchMock: ReturnType<typeof vi.fn>;
let opened: { location: { href: string }; close: ReturnType<typeof vi.fn>; opener: unknown } | null;
const screen = (rows: SourceRow[] = ROWS) => mount(<SourcesScreen rows={rows} />);
const sent = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`);

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  refresh.mockClear();
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/download")) return jsonResponse({ url: URL_OF_FILE, expires_in_seconds: 300 });
    return jsonResponse({ id: "book.txt", deleted: true });
  });
  vi.stubGlobal("fetch", fetchMock);
  opened = { location: { href: "" }, close: vi.fn(), opener: undefined };
  vi.stubGlobal("window", { open: vi.fn(() => opened) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("deleting a file", () => {
  // Named: a delete asks first and says what it does; nothing is sent until the therapist confirms.
  it("asks first, and says what stops and what keeps working", () => {
    const view = screen();
    view.click("מחיקת book.txt");
    const text = view.text();
    expect(text).toContain("למחוק את המסמך מהמאגר?");
    expect(text).toContain("יוסר מהמאגר");
    expect(text).toContain("העוזר האישי וההכנה לפגישה יפסיקו להשתמש בו");
    expect(text).toContain("סיכומים שנשמרו כבר יישארו עם ההפניות שלהם");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("goes back without deleting", () => {
    const view = screen();
    view.click("מחיקת book.txt");
    view.click("חזרה");
    expect(view.text()).not.toContain("למחוק את המסמך מהמאגר?");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes once confirmed, and says so", async () => {
    const view = screen();
    view.click("מחיקת book.txt");
    view.click("מחיקת המסמך");
    await settle();
    expect(sent()).toEqual(["DELETE /clinic/files/book.txt"]);
    expect(view.text()).toContain(SOURCE_TEXT.deleted);
    expect(refresh).toHaveBeenCalled();
  });

  // Named: the last file cannot be deleted (409), and the screen says so clearly.
  it("says the last file cannot be deleted", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "x" }, 409));
    const view = screen();
    view.click("מחיקת book.txt");
    view.click("מחיקת המסמך");
    await settle();
    expect(view.text()).toContain(SOURCE_MESSAGES.lastFile);
  });
});

describe("downloading a file", () => {
  it("opens the short link in a new tab, without an opener", async () => {
    const view = screen();
    view.click("הורדת principles.md");
    await settle();
    expect(sent()).toEqual(["GET /clinic/files/principles.md/download"]);
    expect(opened?.location.href).toBe(URL_OF_FILE);
    expect(opened?.opener).toBeNull();
    expect(view.text()).not.toContain(SOURCE_MESSAGES.popupBlocked);
  });

  it("says so when the browser blocks the new tab", async () => {
    vi.stubGlobal("window", { open: vi.fn(() => null) });
    const view = screen();
    view.click("הורדת principles.md");
    await settle();
    expect(view.text()).toContain(SOURCE_MESSAGES.popupBlocked);
  });
});

describe("uploading a file", () => {
  it("asks for a file before it sends anything", () => {
    const view = screen();
    view.click(SOURCE_TEXT.upload);
    expect(view.text()).toContain(SOURCE_MESSAGES.noFile);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not show the version in the table or ask for it in the form", () => {
    const text = screen().text();
    expect(text).not.toContain("גרסה");
    expect(text).not.toContain("2.1");
  });

  it("shows the empty state with its invitation when there are no files", () => {
    const view = screen([]);
    expect(view.text()).toContain(SOURCE_TEXT.empty);
  });
});
