// The open-tab reload after a deploy: the decision, the safety check and the holds. The real reload
// (mount, visibilitychange, the 60 s timer, once per version) is checked in the browser pass.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { FakeRecognition } from "../test/fake-recognition";
import { createDictation, type RecognitionConstructor } from "./useSpeechInput";
import { holdReload, holdsUserInput, pageIsSafe, reloadHeld, shouldReload, VERSION_PATH, type FieldLike } from "./version-reload";

const base = { mine: "aaa", server: "bbb", reloadedFor: null, safe: true };
const field = (patch: Partial<FieldLike>): FieldLike => ({ tagName: "INPUT", type: "text", value: "", ...patch });
const page = (...fields: FieldLike[]) => ({ querySelectorAll: () => fields });
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("shouldReload", () => {
  it("test_reloads_when_the_server_build_differs", () => {
    expect(shouldReload(base)).toBe(true);
  });
  it("test_no_reload_when_the_builds_are_equal", () => {
    expect(shouldReload({ ...base, server: "aaa" })).toBe(false);
  });
  it("test_no_reload_when_this_page_has_no_build_or_is_dev", () => {
    expect(shouldReload({ ...base, mine: undefined })).toBe(false);
    expect(shouldReload({ ...base, mine: "" })).toBe(false);
    expect(shouldReload({ ...base, mine: "dev" })).toBe(false);
  });
  it("test_no_reload_when_the_server_gives_no_build", () => {
    expect(shouldReload({ ...base, server: undefined })).toBe(false);
    expect(shouldReload({ ...base, server: "" })).toBe(false);
  });
  it("test_at_most_one_reload_per_server_build", () => {
    expect(shouldReload({ ...base, reloadedFor: "bbb" })).toBe(false);
    // An older guard does not stop the reload for a newer build.
    expect(shouldReload({ ...base, reloadedFor: "zzz" })).toBe(true);
  });
  it("test_no_reload_while_the_page_is_unsafe", () => {
    expect(shouldReload({ ...base, safe: false })).toBe(false);
  });
});

describe("pageIsSafe", () => {
  it("test_an_empty_page_is_safe", () => {
    expect(pageIsSafe(page())).toBe(true);
    expect(pageIsSafe(page(field({}), field({ tagName: "TEXTAREA", type: "textarea" })))).toBe(true);
  });
  it("test_typed_text_in_a_textarea_is_unsafe", () => {
    expect(pageIsSafe(page(field({ tagName: "TEXTAREA", type: "textarea", value: "x" })))).toBe(false);
  });
  it("test_typed_text_in_a_text_input_is_unsafe", () => {
    for (const type of ["text", "search", "email", "password", "tel", "url", "number"]) {
      expect(holdsUserInput(field({ type, value: "1" })), type).toBe(true);
    }
    expect(pageIsSafe(page(field({ value: "שלום" })))).toBe(false);
  });
  it("test_a_chosen_file_is_unsafe", () => {
    expect(pageIsSafe(page(field({ type: "file", files: { length: 1 } })))).toBe(false);
    expect(pageIsSafe(page(field({ type: "file", files: { length: 0 } })))).toBe(true);
  });
  it("test_hidden_inputs_choices_and_dates_do_not_count", () => {
    for (const type of ["hidden", "checkbox", "radio", "submit", "date", "time"]) {
      expect(holdsUserInput(field({ type, value: "on" })), type).toBe(false);
    }
  });
  it("test_a_hold_makes_the_page_unsafe_until_released", () => {
    const letGo = holdReload();
    expect(pageIsSafe(page())).toBe(false);
    letGo();
    letGo(); // a second call does not release someone else's hold
    expect(reloadHeld()).toBe(false);
    expect(pageIsSafe(page())).toBe(true);
  });
});

describe("dictation holds the reload", () => {
  const make = () => createDictation(FakeRecognition as unknown as RecognitionConstructor, () => {}, () => {});

  it("test_dictation_holds_the_reload_while_listening_and_lets_go_on_cancel", () => {
    FakeRecognition.instances = [];
    const dictation = make();
    dictation.start();
    expect(reloadHeld()).toBe(true);
    dictation.cancel();
    expect(reloadHeld()).toBe(false);
  });
  it("test_dictation_holds_the_reload_until_the_confirmed_text_is_in", () => {
    vi.useFakeTimers();
    FakeRecognition.instances = [];
    const dictation = make();
    dictation.start();
    const recognition = FakeRecognition.last();
    recognition.stop = () => void recognition.stopped++; // the end event is late
    dictation.confirm();
    expect(reloadHeld()).toBe(true); // still waiting for the last result
    vi.advanceTimersByTime(2000);
    expect(reloadHeld()).toBe(false);
    vi.useRealTimers();
  });
});

describe("wiring", () => {
  it("test_the_version_route_is_outside_the_login_proxy", () => {
    const matcher = read("../proxy.ts").match(/matcher: \[(.*)\]/)?.[1] ?? "";
    expect(matcher).not.toBe("");
    expect(matcher).not.toContain(VERSION_PATH);
    expect(matcher.split(",").map((entry) => entry.trim())).toEqual(['"/"', '"/therapist/:path*"', '"/patient/:path*"']);
  });
  it("test_the_version_route_returns_only_the_version_and_is_never_cached", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUILD_SHA", "abc123");
    const { GET, dynamic } = await import("../app/version/route");
    const response = GET();
    expect(dynamic).toBe("force-dynamic");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ v: "abc123" });
    vi.unstubAllEnvs();
  });
  it("test_the_recording_upload_holds_the_reload", () => {
    const source = read("../app/therapist/patients/[id]/RecordingUpload.tsx");
    expect(source).toMatch(/const letGo = holdReload\(\);[\s\S]*\.finally\(\(\) => \{\s*letGo\(\);/);
  });
  it("test_the_root_layout_mounts_the_version_watch", () => {
    expect(read("../app/layout.tsx")).toContain("<VersionWatch />");
  });
});
