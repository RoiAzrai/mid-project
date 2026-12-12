// UI polish (owner decision 11-12-2026): one font, outlined delete buttons, no AI label in the source.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the font", () => {
  it("is Assistant only, bundled by next/font with no outside host", () => {
    const layout = read("./layout.tsx");
    expect(layout).toContain('from "next/font/local"');
    expect(layout).toContain("Assistant-Variable.ttf");
    expect(existsSync(new URL("./fonts/Assistant-Variable.ttf", import.meta.url))).toBe(true);
    for (const file of ["./globals.css", "../components/summary/summary.module.css", "./layout.tsx"]) {
      expect(read(file)).not.toMatch(/Frank|fonts\.googleapis|fonts\.gstatic|serif"/);
    }
    expect(read("./globals.css")).toContain("--font-ui: var(--font-assistant)");
  });
});

describe("the delete buttons", () => {
  it("are outlined in clay, never a text link", () => {
    const css = read("../components/Button.module.css");
    const danger = css.slice(css.indexOf(".danger {"), css.indexOf(".danger:hover"));
    expect(danger).toContain("border-color: var(--clay)");
    expect(danger).toContain("color: var(--clay)");
    expect(danger).not.toContain("underline");
    for (const file of [
      "./therapist/patients/[id]/TherapistNoteList.tsx",
      "./therapist/patients/[id]/Recordings.tsx",
      "./therapist/patients/[id]/BriefSection.tsx",
      "./therapist/medical-sources/SourcesScreen.tsx",
    ]) {
      expect(read(file)).toMatch(/variant="danger"[\s\S]{0,260}?מח(ק|יקה)/);
    }
  });
});

describe("the assistant's next actions", () => {
  it("make the patient link a button like the brief button", () => {
    const source = read("./therapist/assistant/AssistantChat.tsx");
    expect(source).toMatch(/className=\{`\$\{buttonStyles\.button\} \$\{buttonStyles\.secondary\} \$\{reminderStyles\.open\} \$\{styles\.action\}`\}>\s*\n\s*<span className=\{styles\.actionLabel\}>לדף של/);
  });
});

describe("the ready questions", () => {
  // Owner decision 12-12-2026 reverses 38(c): the same chips show on the home page and in the chat.
  it("are one shared component, used in the chat and on the home page", () => {
    expect(read("./therapist/assistant/AssistantChat.tsx")).toContain("<ReadyQuestions");
    expect(read("./therapist/assistant/AssistantChat.tsx")).not.toContain("READY_QUESTIONS.map");
    expect(read("./therapist/AskAssistant.tsx")).toContain("<ReadyQuestions");
    expect(read("./therapist/AskAssistant.tsx")).toContain("questions={READY_QUESTIONS}");
  });
});

describe("what the app requests at runtime", () => {
  // The production image does not copy public/: nothing the app needs may live there.
  it("has a favicon inside the app folder, and nothing in the code points at public/", () => {
    expect(existsSync(new URL("./icon.svg", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../../public/fonts/Heebo-Variable.ttf", import.meta.url))).toBe(true); // used only by scripts/clinic-pdf
    for (const file of ["./layout.tsx", "./globals.css", "../components/Illustrations.tsx"]) {
      expect(read(file)).not.toMatch(/["'(]\/fonts\//);
    }
  });
});
