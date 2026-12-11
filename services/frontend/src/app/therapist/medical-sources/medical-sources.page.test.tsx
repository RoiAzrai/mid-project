// The page as the therapist gets it: the table, the empty state, a failed load, and what the browser never sees.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SOURCE_TEXT } from "../../../lib/medical-sources";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const Page = (await import("./page")).default;

const FILES = [
  { id: "principles.md", name: "principles.md", title: "עקרונות הטיפול", version: "1.0", size: 4096, uploaded_at: "2026-12-08T10:00:00Z", uploaded_by: "seed" },
  { id: "book.txt", name: "book.txt", title: "ספר מקצועי", version: "2.1", size: 1024, uploaded_at: "2026-12-09T08:30:00Z", uploaded_by: "therapist-demo" },
];

let fetchMock: ReturnType<typeof vi.fn>;

async function html(): Promise<string> {
  return renderToStaticMarkup(await Page());
}

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse(FILES));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the medical sources page", () => {
  it("shows the heading, what the sources are for, and the warning about patient data", async () => {
    const page = await html();
    expect(page).toContain(">ניהול מקורות רפואיים</h1>");
    expect(page).toContain(SOURCE_TEXT.helper);
    expect(page).toContain(SOURCE_TEXT.warning);
  });

  it("lists each file with its name, title, size, upload time, uploader and index status", async () => {
    const page = await html();
    expect(page).toContain("principles.md");
    expect(page).toContain("עקרונות הטיפול");
    expect(page).toContain("4 KB");
    expect(page).toContain("טעינה ראשונית");
    expect(page).toContain("את/ה");
    // The version is stored but never shown (owner decision 11-12-2026).
    expect(page).not.toContain("גרסה");
    expect(page).not.toContain("2.1");
    expect(page).not.toContain("medical-source-version");
    // One badge per file, and the column header has the same word.
    expect(page.match(/>במאגר</g)).toHaveLength(3);
  });

  it("names each row's download and delete buttons by the file", async () => {
    const page = await html();
    expect(page).toContain('aria-label="הורדת principles.md"');
    expect(page).toContain('aria-label="מחיקת book.txt"');
  });

  it("invites the first file when the clinic has none", async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));
    const page = await html();
    expect(page).toContain(SOURCE_TEXT.empty);
    expect(page).not.toContain("<table");
  });

  it("says the list could not be loaded when the service fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "x" }, 500));
    expect(await html()).toContain("לא הצלחנו לטעון את מאגר המקורות");
  });

  // Named: the browser never gets a token or a service URL.
  it("never puts the session token or a service address into the page", async () => {
    const page = await html();
    expect(page).not.toContain(token);
    expect(page).not.toContain("records.test");
    expect(page).not.toContain("Bearer");
  });
});
