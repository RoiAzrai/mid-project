// UI polish, round 2: the badge shape, one spinner, the recording upload card.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the badge shape", () => {
  it("test_radius_badge_token_is_8px", () => {
    expect(read("./globals.css")).toMatch(/--radius-badge:\s*8px/);
  });

  it("uses the token in the shared Badge, in both sizes", () => {
    const css = read("../components/Badge.module.css");
    expect(css).toContain("border-radius: var(--radius-badge)");
    expect(css).not.toContain("--radius-pill");
    // The compact size only changes the padding and the text, so it keeps the base radius.
    const compact = css.slice(css.indexOf(".compact"), css.indexOf(".neutral"));
    expect(compact).not.toContain("border-radius");
  });

  it("uses it for the booking badges", () => {
    const css = read("./patient/booking/booking.module.css");
    const badge = css.slice(css.indexOf(".badge {"), css.indexOf(".badge-free"));
    expect(badge).toContain("border-radius: var(--radius-badge)");
    expect(badge).not.toContain("999px");
  });

  it("uses it for the test tag on wide screens, and keeps the phone strip square", () => {
    const css = read("../components/TestTag.module.css");
    const wide = css.slice(0, css.indexOf("@media"));
    expect(wide).toContain("border-radius: var(--radius-badge)");
    expect(css.slice(css.indexOf("@media"))).toContain("border-radius: 0");
  });

  it("leaves the summary PDF chip and the brief source chips as they are", () => {
    expect(read("../components/summary/summary.module.css")).toContain("border-radius: 999px");
    const chip = read("./therapist/patients/[id]/patient.module.css");
    expect(chip.slice(chip.indexOf(".chip {"), chip.indexOf("a.chip"))).toContain("border-radius: var(--radius-pill)");
  });
});

// ---- 2. The spinner ----
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync } from "node:fs";

import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Spinner } from "../components/Spinner";
import { Thinking } from "../components/Thinking";

describe("the spinner", () => {
  it("test_spinner_has_12_bars_and_a_hebrew_label_for_screen_readers", () => {
    const html = renderToStaticMarkup(<Spinner />);
    expect(html.match(/<i /g) ?? html.match(/data-bar/g)).toHaveLength(12);
    expect(html).toContain('role="status"');
    expect(html).toMatch(/visually-hidden[^>]*>טוען</);
  });

  it("takes its own label and its three sizes", () => {
    expect(renderToStaticMarkup(<Spinner label="מעלה את הקובץ" />)).toContain(">מעלה את הקובץ<");
    for (const size of ["sm", "md", "lg"] as const) expect(renderToStaticMarkup(<Spinner size={size} />)).toContain(size);
    const css = read("../components/Spinner.module.css");
    expect(css).toMatch(/\.sm[^}]*18px/);
    expect(css).toMatch(/\.md[^}]*32px/);
    expect(css).toMatch(/\.lg[^}]*64px/);
  });

  it("test_spinner_is_hidden_from_screen_readers_when_decorative", () => {
    const html = renderToStaticMarkup(<Spinner decorative />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("טוען");
  });

  it("is the loading.io spinner: bar 6.4x17.6, 20% radius, 1.2s linear, delays -1.1s..0s, currentColor", () => {
    const css = read("../components/Spinner.module.css");
    expect(css).toContain("6.4px");
    expect(css).toContain("17.6px");
    expect(css).toContain("border-radius: 20%");
    expect(css).toMatch(/animation:[^;]*1\.2s linear infinite/);
    expect(css).toContain("-1.1s");
    expect(css).toMatch(/@keyframes[^{]*\{\s*0%\s*\{\s*opacity: 1;\s*\}\s*100%\s*\{\s*opacity: 0;/);
    expect(css).toContain("currentColor");
    expect(css).toContain("var(--harbor)"); // Tide, unless a button hands its own colour down
    // 30 degree steps from 0 to 330: the bar index times 30deg
    expect(css).toMatch(/rotate\(calc\(var\(--i\) \* 30deg\)\)/);
    const html = renderToStaticMarkup(<Spinner />);
    expect(html).toContain("--i:0");
    expect(html).toContain("--i:11");
  });

  it("test_spinner_reduced_motion_shows_static_bars_that_still_look_like_a_spinner", () => {
    const css = read("../components/Spinner.module.css");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain("animation: none");
    // The global rule already stops every animation (all bars would be one flat ring), so each bar gets its own opacity.
    expect(reduced).toMatch(/opacity: calc\(/);
    expect(reduced).not.toContain("display: none");
    expect(read("./globals.css")).toMatch(/prefers-reduced-motion[\s\S]*animation: none !important/);
  });

  it("test_spinner_is_the_same_in_rtl: left-to-right inside, logical properties, no left or right", () => {
    const css = read("../components/Spinner.module.css");
    expect(css).toMatch(/direction: ltr/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });
});

describe("a busy button", () => {
  it("test_button_busy_shows_a_small_spinner_before_the_label_and_keeps_the_label", () => {
    const html = renderToStaticMarkup(<Button busy>העלאת ההקלטה</Button>);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("disabled");
    expect(html.indexOf("sm")).toBeGreaterThan(-1);
    expect(html.indexOf('aria-hidden="true"')).toBeLessThan(html.indexOf("העלאת ההקלטה"));
    expect(html).not.toContain('role="status"'); // aria-hidden inside the button: the label stays the name
    expect(html).toContain("העלאת ההקלטה");
  });

  it("has no spinner and no aria-busy when it is not busy", () => {
    const html = renderToStaticMarkup(<Button>שמירה</Button>);
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain("<i ");
    expect(renderToStaticMarkup(<Button busy={false}>שמירה</Button>)).not.toContain("disabled");
  });

  it("hands its own text colour to the spinner, and the label does not move", () => {
    const css = read("../components/Button.module.css");
    expect(css).toContain("--spinner-color: currentColor");
    expect(css).toMatch(/\.busy[^}]*position: relative/);
    // 8px more at the start for the spinner, 8px less at the end: the same width as the idle button.
    const busy = css.slice(css.indexOf(".busy {"), css.indexOf(".spin {"));
    expect(busy).toContain("padding-inline-start: calc(var(--s5) + var(--s2))");
    expect(busy).toContain("padding-inline-end: calc(var(--s5) - var(--s2))");
  });
});

describe("the badge in progress", () => {
  it("test_badge_busy_shows_a_spinner_for_a_recording_being_processed", () => {
    expect(renderToStaticMarkup(<Badge busy>בתמלול</Badge>)).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(<Badge>בתמלול</Badge>)).not.toContain("<i ");
  });

  it("is busy for transcribing and summarizing only, so it stops when the next refresh says מוכן לעיון", () => {
    const source = read("./therapist/patients/[id]/Recordings.tsx");
    expect(source).toContain("busy={recording !== null && isProcessing(recording.status)}");
    const lib = read("../lib/recordings.ts");
    expect(lib).toMatch(/isProcessing = \(status: Status\) => status === "transcribing" \|\| status === "summarizing"/);
  });
});

describe("the thinking state", () => {
  it("keeps its two text lines and swaps the dots for the medium spinner", () => {
    const html = renderToStaticMarkup(<Thinking label="העוזר חושב" note="זה יכול להימשך עד שתי דקות." />);
    expect(html).toContain("העוזר חושב");
    expect(html).toContain("זה יכול להימשך עד שתי דקות.");
    expect(html).toContain("md");
    expect(html).toContain("aria-label=\"העוזר חושב. זה יכול להימשך עד שתי דקות.\"");
    expect(read("../components/Thinking.module.css")).not.toContain(".dots");
  });
});

describe("the page loading screens", () => {
  it("test_route_loading_screens_use_the_large_spinner", () => {
    expect(read("./loading.tsx")).toMatch(/<Spinner size="lg"/);
    const patientLoading = "./therapist/patients/[id]/loading.tsx";
    expect(existsSync(new URL(patientLoading, import.meta.url))).toBe(true);
    expect(read(patientLoading)).toMatch(/<Spinner size="lg"/);
  });
});

describe("the busy prop on the buttons that wait", () => {
  const rows: [string, string[]][] = [
    ["./therapist/patients/[id]/Recordings.tsx", ['working === "continue"', 'working === "approve"', 'working === "delete"', 'working === "share"']],
    ["./therapist/patients/[id]/RecordingUpload.tsx", ["busy={uploading}"]],
    ["./therapist/patients/[id]/TherapistNoteList.tsx", ["busy={pending}"]],
    ["./therapist/patients/[id]/BriefSection.tsx", ["busy={creating}", "busy={deleting}"]],
    ["./therapist/medical-sources/UploadForm.tsx", ["busy={pending}"]],
    ["./therapist/medical-sources/SourcesScreen.tsx", ["busy={"]],
    ["../components/summary/DownloadSummaryButton.tsx", ["busy={busy}"]],
    ["../components/SubmitButton.tsx", ["busy={pending}"]],
    ["../components/ConsentControl.tsx", ["busy={pending}"]],
    ["./therapist/patients/[id]/new/NoteForm.tsx", ["busy={pending}"]],
    ["./patient/UpcomingAppointments.tsx", ["busy={pending}"]],
    ["./patient/booking/BookingScreen.tsx", ["busy={pending}"]],
    ["./therapist/availability/AvailabilityEditor.tsx", ["busy={"]],
  ];
  for (const [file, needles] of rows) {
    it(`test_busy_is_used_in_${file.split("/").pop()}`, () => {
      const source = read(file);
      for (const needle of needles) expect(source).toContain(needle);
      expect(source).not.toMatch(/aria-busy=\{/); // Button sets it
    });
  }
});

// ---- 3. The file card (the recording upload, and the sources form that uses the same FileField) ----
import { FileField } from "../components/FileField";

const noop = () => {};
const fieldHtml = (over: Partial<Parameters<typeof FileField>[0]> = {}) =>
  renderToStaticMarkup(<FileField id="f" label="קובץ ההקלטה" accept=".mp3,.m4a" disabled={false} file={null} onSelect={noop} {...over} />);

describe("the file card", () => {
  it("test_file_card_idle_is_a_dashed_card_and_keeps_the_hidden_input_and_the_accept_list", () => {
    const html = fieldHtml();
    expect(html).toMatch(/<input type="file"[^>]*class="visually-hidden"/);
    expect(html).toContain('accept=".mp3,.m4a"');
    expect(html).toContain("בחירת קובץ");
    expect(html).toContain("לא נבחר קובץ");
    // Words, not dotted extensions: ".mp3, .m4a" lost its order and its period in a Hebrew line.
    expect(html).toContain('<bdi dir="ltr">MP3, M4A</bdi>');
    expect(html).not.toContain("הסרת הקובץ");
    expect(read("../components/FileField.module.css")).toMatch(/\.drop \{[^}]*border: 2px dashed/);
  });

  it("test_file_card_chosen_shows_name_size_and_remove_for_the_recording_and_the_sources_form", () => {
    const html = fieldHtml({ file: new File(["x".repeat(2048)], "פגישה.m4a") });
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>פגישה\.m4a<\/bdi>/);
    expect(html).toContain('<bdi dir="ltr">2 KB</bdi>');
    expect(html).toContain("הסרת הקובץ");
    expect(html).not.toContain("לא נבחר קובץ");
    // The input stays in the page, out of the tab order while the card shows the file.
    expect(html).toMatch(/<input type="file"[^>]*tabindex="-1"/);
    // The remove button is a Button: 44px tall.
    expect(read("../components/Button.module.css")).toContain("min-block-size: var(--tap)");
    for (const file of ["./therapist/patients/[id]/RecordingUpload.tsx", "./therapist/medical-sources/UploadForm.tsx"]) {
      expect(read(file)).toMatch(/<FileField\s[^>]*id=/);
    }
  });

  it("is dimmed while the file goes up (the field is disabled), in both states", () => {
    expect(fieldHtml({ disabled: true })).toContain('data-disabled="true"');
    expect(fieldHtml({ disabled: true, file: new File(["x"], "a.mp3") })).toContain('data-disabled="true"');
    expect(fieldHtml({ disabled: true, file: new File(["x"], "a.mp3") })).toMatch(/<button[^>]*disabled/);
    expect(read("../components/FileField.module.css")).toMatch(/\[data-disabled="true"\][^}]*opacity: 0\.6/);
  });

  it("shows an error under the card, and no error when there is none", () => {
    const html = fieldHtml({ error: "יש לבחור קובץ הקלטה." });
    expect(html).toContain('role="alert"');
    expect(html.indexOf('role="alert"')).toBeGreaterThan(html.indexOf("בחירת קובץ"));
    expect(fieldHtml()).not.toContain('role="alert"');
  });

  it("uses logical properties only, keeps a steady width and puts the name at the start", () => {
    const css = read("../components/FileField.module.css");
    expect(css).not.toMatch(/\b(left|right)\b/);
    expect(css).toMatch(/\.field \{[^}]*max-inline-size: 34rem/);
    expect(css).toMatch(/\.name,\s*\.size \{[^}]*justify-self: start/);
  });

  it("keeps the file after a failed upload so it can be tried again, and clears it only on success", () => {
    const source = read("./therapist/patients/[id]/RecordingUpload.tsx");
    expect(source.match(/setFile\(null\)/g)).toHaveLength(1);
    expect(source).toMatch(/setFile\(null\);\s*onUploaded\(\)/);
  });
});
