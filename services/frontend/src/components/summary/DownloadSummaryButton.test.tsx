// The download button: what it asks for, what it shows while it works, and what it saves. The PDF library
// and the page drawing are faked; the server action is a fake too.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { SummaryDocumentData, SummaryDownload } from "../../lib/summary-print";
import { mount, settle, textOf } from "../../test/mini-react";

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../test/mini-react")).hooks }));
vi.mock("react-dom", () => ({ flushSync: (work: () => void) => work() }));
vi.mock("../../lib/summary-pdf", () => ({ renderSummaryPdf: vi.fn(), saveBlob: vi.fn() }));

const { DownloadSummaryButton, DOWNLOAD_MESSAGES } = await import("./DownloadSummaryButton");
const { renderSummaryPdf, saveBlob } = await import("../../lib/summary-pdf");

const LABEL = "הורדת הסיכום כ-PDF: סיכום א";
const DOC: SummaryDocumentData = {
  title: "TheraBrief-summary-2026-12-07",
  badge: "מאושר",
  details: [{ label: "מטופל/ת", value: "נועה דמו" }],
  paragraphs: ["SUMMARY-TEXT"],
  tasks: [],
  signature: "דנה דמו",
};
const OK: SummaryDownload = { ok: true, doc: DOC, fileName: "therabrief-summary-2026-12-07.pdf" };
const PDF = new Blob(["%PDF-1.4"], { type: "application/pdf" });

let resolveLoad: (value: SummaryDownload) => void;
let load: Mock<() => Promise<SummaryDownload>>;

/** The click's work is asynchronous: let it finish before reading the screen. */
const finish = () => new Promise((resolve) => setTimeout(resolve, 0));
const button = (screen: ReturnType<typeof mount>) => screen.find(LABEL) ?? screen.find(DOWNLOAD_MESSAGES.busy);

beforeEach(() => {
  vi.mocked(renderSummaryPdf).mockReset().mockResolvedValue(PDF);
  vi.mocked(saveBlob).mockReset();
  load = vi.fn((): Promise<SummaryDownload> => new Promise((resolve) => (resolveLoad = resolve)));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const render = () => mount(<DownloadSummaryButton ariaLabel={LABEL} load={load} />);

describe("the download button", () => {
  it("is a button named for the summary, with no link and no navigation", () => {
    const screen = render();
    expect(textOf(screen.find(LABEL)!)).toBe("הורדה");
    expect(screen.nodes().some((n) => n.type === "a")).toBe(false);
  });

  it("asks for the summary once per click, and draws nothing until the answer is in", () => {
    const screen = render();
    screen.click(LABEL);
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.nodes().some((n) => n.type === "article")).toBe(false);
  });

  it("is busy while the file is made, and saves the PDF under the server's file name", async () => {
    const screen = render();
    screen.click(LABEL);
    const busy = button(screen)!;
    expect(textOf(busy)).toBe(DOWNLOAD_MESSAGES.busy);
    expect(busy.props.disabled).toBe(true);
    expect(busy.props["aria-busy"]).toBe(true);

    resolveLoad(OK);
    await finish();
    expect(renderSummaryPdf).toHaveBeenCalledOnce();
    expect(saveBlob).toHaveBeenCalledWith("therabrief-summary-2026-12-07.pdf", PDF);
    const idle = screen.find(LABEL)!;
    expect(textOf(idle)).toBe("הורדה");
    expect(idle.props.disabled).toBe(false);
  });

  it("shows the server's fixed message and saves nothing when the summary is refused", async () => {
    const screen = render();
    screen.click(LABEL);
    resolveLoad({ ok: false, message: "הסיכום לא נמצא." });
    await finish();
    expect(renderSummaryPdf).not.toHaveBeenCalled();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(textOf(screen.nodes().find((n) => n.props.role === "alert")!)).toBe("הסיכום לא נמצא.");
    expect(screen.find(LABEL)!.props.disabled).toBe(false);
  });

  it("shows a Hebrew message when the file cannot be made, and saves nothing", async () => {
    vi.mocked(renderSummaryPdf).mockRejectedValue(new Error("canvas failed with SECRET-TEXT"));
    const screen = render();
    screen.click(LABEL);
    resolveLoad(OK);
    await finish();
    expect(saveBlob).not.toHaveBeenCalled();
    const alert = screen.nodes().find((n) => n.props.role === "alert")!;
    expect(textOf(alert)).toBe(DOWNLOAD_MESSAGES.failed);
    expect(textOf(alert)).not.toContain("SECRET-TEXT");
  });

  it("shows the same message when the request itself fails, and saves nothing", async () => {
    const failing = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
    const screen = mount(<DownloadSummaryButton ariaLabel={LABEL} load={failing} />);
    screen.click(LABEL);
    await finish();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(textOf(screen.nodes().find((n) => n.props.role === "alert")!)).toBe(DOWNLOAD_MESSAGES.failed);
  });

  it("draws nothing on screen after the download, so the summary is not shown twice", async () => {
    const screen = render();
    screen.click(LABEL);
    resolveLoad(OK);
    await finish();
    expect(screen.nodes().some((n) => n.type === "article")).toBe(false);
    expect(screen.nodes().some((n) => n.props["aria-hidden"] === "true")).toBe(true);
  });
});

describe("the icon-only variant (the patient's list)", () => {
  it("has the given name, a tooltip, no visible text and the same download behaviour", async () => {
    const screen = mount(<DownloadSummaryButton iconOnly ariaLabel="הורדת הסיכום: סיכום א" load={load} />);
    const button = screen.find("הורדת הסיכום: סיכום א")!;
    expect(button.props.title).toBe("הורדה");
    expect(textOf(button)).toBe("");
    expect(String(button.props.className)).toMatch(/secondary/);
    screen.click("הורדת הסיכום: סיכום א");
    await settle();
    expect(load).toHaveBeenCalledOnce();
  });

  it("leaves the text button as it was when the variant is not asked for", () => {
    expect(textOf(render().find(LABEL)!)).toBe("הורדה");
  });
});
