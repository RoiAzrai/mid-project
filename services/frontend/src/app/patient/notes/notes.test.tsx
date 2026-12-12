import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const Page = pageModule.default;
const { NoteItem } = await import("./NoteItem");

const note = (over: object = {}) => ({
  note_id: "20261207T080000000000Z-0123456789abcdef",
  patient_id: "patient-1",
  type: "written",
  text: "SECRET-TEXT",
  homework: "SECRET-HOMEWORK",
  created_at: "2026-12-07T08:00:00+00:00",
  ...over,
});
const render = async () => renderToStaticMarkup(await Page());
const ERROR_TEXT = "לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.";
const EMPTY_TEXT = "עדיין לא שותפו איתך סיכומים.";
let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug", "trace", "dir", "table"] as const).map((method) =>
    vi.spyOn(console, method),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the summaries page", () => {
  it("asks for the session patient's notes with that patient's token, uncached", async () => {
    fetchMock.mockResolvedValue(jsonResponse([note()]));
    await render();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients/patient-1/notes");
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(init.cache).toBe("no-store");
  });

  it("is dynamic: never built or cached ahead of a request", () => {
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it("takes no input: no patient id from a URL", () => {
    expect(Page).toHaveLength(0);
  });

  it("puts no note text in the page metadata", () => {
    expect(Object.keys(pageModule).sort()).toEqual(["default", "dynamic"]);
  });

  it("shows the header, and one collapsed item per note with its title and a print link", async () => {
    fetchMock.mockResolvedValue(jsonResponse([note()]));
    const html = await render();
    expect(html).toContain(">הסיכומים שלי</h1>");
    expect(html).toContain("סיכומים ששותפו איתך");
    expect(html).not.toContain("שהמטפל");
    expect(html).toContain("סיכום מתאריך 7 בדצמבר 2026");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(EMPTY_TEXT);
    // The note id is only sent with the download request; the patient's id never appears.
    expect(html).not.toContain("patient-1");
    expect(html).not.toContain("0123456789abcdef");
  });

  it("has no TXT file any more: the button saves a PDF, and the list shows no file name", async () => {
    fetchMock.mockResolvedValue(jsonResponse([note()]));
    const html = await render();
    expect(html).toContain('aria-label="הורדת הסיכום: סיכום מתאריך 7 בדצמבר 2026"');
    expect(html).not.toContain(".txt");
    expect(html).not.toContain("therabrief-summary-");
    expect(html).not.toContain("<a ");
  });

  it("drops another patient's note and a non-written one", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([note({ patient_id: "patient-2", text: "OTHER" }), note({ type: "pdf", text: "FILE" })]),
    );
    const html = await render();
    expect(html).not.toContain("OTHER");
    expect(html).not.toContain("FILE");
    expect(html).toContain(EMPTY_TEXT);
  });

  it("says so when nothing was shared", async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));
    const html = await render();
    expect(html).toContain(EMPTY_TEXT);
    expect(html).not.toContain("<li");
    expect(html).not.toContain(ERROR_TEXT);
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(Page()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each([403, 404, 500])("%i: a fixed Hebrew message, never the service's text", async (status) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "internal patient-1 detail" }, status));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("internal");
    expect(html).not.toContain("patient-1");
    expect(html).not.toContain(EMPTY_TEXT);
  });

  it("an unreachable service and a malformed response show the same message", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"));
    expect(await render()).toContain(ERROR_TEXT);
    fetchMock.mockResolvedValue(jsonResponse([{ text: "SECRET-TEXT" }]));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).not.toContain("SECRET-TEXT");
  });

  // Named: clinical text is never written to a log.
  it("never passes note text to the console, on success or on a bad response", async () => {
    fetchMock.mockResolvedValue(jsonResponse([note()]));
    await render();
    fetchMock.mockResolvedValue(jsonResponse([note({ type: "unknown" })]));
    await render();
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("one summary", () => {
  const summary = {
    noteId: "20261207T080000000000Z-0123456789abcdef",
    title: "סיכום מתאריך 7 בדצמבר 2026",
    text: '<img src=x onerror="alert(1)"><b>bold</b>\nsecond line',
    homework: "<script>steal()</script>",
  };
  const item = (open: boolean, over: object = {}) =>
    renderToStaticMarkup(<NoteItem summary={{ ...summary, ...over }} open={open} onToggle={() => {}} />);

  // Named: a note is shown as plain text, never as HTML.
  it("shows HTML in a note literally", () => {
    const html = item(true);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;b&gt;bold&lt;/b&gt;\nsecond line");
    expect(html).toContain("&lt;script&gt;steal()&lt;/script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
  });

  it("keeps line breaks and picks each block's direction from its text", () => {
    expect(item(true).match(/<p dir="auto" class="[^"]*text[^"]*">/g)).toHaveLength(2);
    expect(readFileSync(new URL("./notes.module.css", import.meta.url), "utf8")).toMatch(
      /\.text \{[^}]*white-space: pre-wrap;/,
    );
  });

  it("never uses dangerouslySetInnerHTML or the console", () => {
    for (const file of ["./page.tsx", "./NoteItem.tsx", "./NoteList.tsx", "../../../lib/notes.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toContain("console.");
    }
  });

  it("is hidden until expanded, and the control says which", () => {
    const closed = item(false);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toMatch(/<div id="[^"]+" class="[^"]*" hidden="">/);
    const open = item(true);
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toContain(' hidden=""');
    const controls = open.match(/aria-controls="([^"]+)"/)?.[1];
    expect(open).toContain(`<div id="${controls}"`);
  });

  it("names the toggle and the PDF download with the note's title", () => {
    const html = item(false);
    expect(html).toContain('aria-label="תוכן הסיכום: סיכום מתאריך 7 בדצמבר 2026"');
    expect(html).toContain('aria-label="הורדת הסיכום: סיכום מתאריך 7 בדצמבר 2026"');
    expect(html).not.toContain("<a ");
  });

  it("makes the toggle and the download icon-only secondary buttons with a tooltip, toggle first", () => {
    const html = item(false);
    const toggle = html.match(/<button[^>]*aria-label="תוכן הסיכום: [^"]*"[^>]*>/)![0];
    const download = html.match(/<button[^>]*aria-label="הורדת הסיכום: [^"]*"[^>]*>/)![0];
    expect(toggle).toContain('title="תוכן הסיכום"');
    expect(toggle).toContain('aria-controls="');
    expect(download).toContain('title="הורדה"');
    for (const button of [toggle, download]) expect(button).toMatch(/class="[^"]*secondary/);
    expect(html.indexOf(toggle)).toBeLessThan(html.indexOf(download));
    // No visible text in either: only an icon, hidden from screen readers.
    expect(html).not.toContain(">הורדה<");
    expect(html).not.toContain("▾");
    expect(html).not.toContain("▴");
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it("flips aria-expanded of the toggle with the state, and the chevron turns by CSS", () => {
    expect(item(false)).toMatch(/aria-expanded="false"[^>]*aria-controls|aria-controls[^>]*aria-expanded="false"/);
    expect(item(true)).toMatch(/aria-expanded="true"/);
    const css = readFileSync(new URL("./notes.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.toggle\[aria-expanded="true"\] \.chevron\s*\{\s*transform: rotate\(180deg\)/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.chevron\s*\{\s*transition: none/);
    expect(css).toMatch(/\.toggle \{[^}]*min-inline-size: var\(--tap\)/);
  });

  it("labels the homework part, only when there is homework", () => {
    expect(item(true)).toContain(">משימות לבית</h3>");
    expect(item(true, { homework: null })).not.toContain("משימות לבית");
  });
});
