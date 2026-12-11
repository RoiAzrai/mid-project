// The medical source actions. The real actions run; only fetch is fake, so no service is called.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SOURCE_MESSAGES } from "../../../lib/medical-sources";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { createMedicalSourceAction, deleteMedicalSourceAction, downloadMedicalSourceAction, finishMedicalSourceAction } =
  await import("./actions");

const FILE = { id: "clinic.md", name: "clinic.md", title: "עקרונות", version: "1.0", size: 2048, uploaded_at: "2026-12-08T10:00:00Z", uploaded_by: "therapist-demo" };
const UPLOAD = { id: "clinic.md", name: "clinic.md", upload: { url: "https://bucket.s3.test/", fields: { key: "clinic/handbook/clinic.md" } } };
const NEW = { name: "clinic.md", title: "עקרונות", version: "1.0", size: 2048 };

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (status: number, body: unknown = {}) => fetchMock.mockResolvedValueOnce(jsonResponse(body, status));
const sent = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`);

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("creating a file", () => {
  it("refuses a bad file before any service is called", async () => {
    const result = await createMedicalSourceAction({ ...NEW, name: "scan.docx" });
    expect(result).toEqual({ ok: false, message: SOURCE_MESSAGES.badType });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for the upload form with the content type of the file", async () => {
    answer(201, UPLOAD);
    const result = await createMedicalSourceAction(NEW);
    expect(result).toEqual({ ok: true, id: "clinic.md", url: "https://bucket.s3.test/", fields: { key: "clinic/handbook/clinic.md" } });
    expect(sent()).toEqual(["POST /clinic/files"]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ name: "clinic.md", content_type: "text/markdown", title: "עקרונות", version: "1.0" });
  });

  it("says what to do when the name is taken", async () => {
    answer(409, { detail: "x" });
    expect(await createMedicalSourceAction(NEW)).toEqual({ ok: false, message: SOURCE_MESSAGES.nameTaken });
  });

  it("shows the service's fixed 422 message", async () => {
    answer(422, { detail: "יש כבר מספר המסמכים המרבי. מחקו מסמך לפני שמעלים מסמך חדש." });
    expect(await createMedicalSourceAction(NEW)).toEqual({
      ok: false,
      message: "יש כבר מספר המסמכים המרבי. מחקו מסמך לפני שמעלים מסמך חדש.",
    });
  });

  it("never shows a 422 message the browser does not know", async () => {
    answer(422, { detail: "a raw body with a patient's text" });
    const result = await createMedicalSourceAction(NEW);
    expect(result).toEqual({ ok: false, message: SOURCE_MESSAGES.refused });
    expect(JSON.stringify(result)).not.toContain("patient");
  });

  it("sends the user to login on a 401", async () => {
    answer(401, {});
    await expect(createMedicalSourceAction(NEW)).rejects.toThrow(Redirect);
  });
});

describe("finishing an upload", () => {
  it("keeps the file when the service accepts it", async () => {
    answer(200, FILE);
    const result = await finishMedicalSourceAction("clinic.md");
    expect(result).toEqual({ ok: true, source: FILE });
    expect(sent()).toEqual(["POST /clinic/files/clinic.md/finished"]);
  });

  it("says the upload was not done on a 409", async () => {
    answer(409, { detail: "x" });
    expect(await finishMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.uploadNotDone });
  });

  it("shows the index message on a 502", async () => {
    answer(502, { detail: "x" });
    expect(await finishMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.indexUnavailable });
  });

  it("refuses an id that is not a plain name, before any call", async () => {
    expect(await finishMedicalSourceAction("../secret")).toEqual({ ok: false, message: SOURCE_MESSAGES.gone });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("deleting a file", () => {
  it("removes the file and reports it", async () => {
    answer(200, { id: "clinic.md", deleted: true });
    expect(await deleteMedicalSourceAction("clinic.md")).toEqual({ ok: true });
    expect(sent()).toEqual(["DELETE /clinic/files/clinic.md"]);
  });

  // Named: the last file cannot be deleted, and the screen says so.
  it("says the last file cannot be deleted on a 409", async () => {
    answer(409, { detail: "x" });
    expect(await deleteMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.lastFile });
  });

  it("keeps the file and shows the index message when the index is not updated", async () => {
    answer(502, { detail: "x" });
    expect(await deleteMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.indexUnavailable });
  });

  it("shows the forbidden text on a 403", async () => {
    answer(403, {});
    expect(await deleteMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: "אין לך הרשאה לפעולה הזו." });
  });

  it("shows the gone text when the file is no longer there", async () => {
    answer(404, {});
    expect(await deleteMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.gone });
  });
});

describe("downloading a file", () => {
  it("returns a short link to the file", async () => {
    answer(200, { url: "https://bucket.s3.test/clinic.md?sig=1", expires_in_seconds: 300 });
    expect(await downloadMedicalSourceAction("clinic.md")).toEqual({ ok: true, url: "https://bucket.s3.test/clinic.md?sig=1" });
    expect(sent()).toEqual(["GET /clinic/files/clinic.md/download"]);
  });

  it("shows the missing-file text on a 404", async () => {
    answer(404, {});
    expect(await downloadMedicalSourceAction("clinic.md")).toEqual({ ok: false, message: SOURCE_MESSAGES.gone });
  });
});
