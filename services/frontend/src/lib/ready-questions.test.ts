import { describe, expect, it } from "vitest";

import { withPatient } from "./ready-questions";

describe("the patient's name in a typed question", () => {
  it("is added in front", () => {
    expect(withPatient("מה חדש?", "נועה לוי")).toBe("על נועה לוי: מה חדש?");
  });

  it.each(["מה עם נועה לוי?", "תקציר לנועה לוי", "ושנועה לוי אמרה", "נועה  לוי", "על נועה לוי: מה חדש?"])("is not added to %s", (question) => {
    expect(withPatient(question, "נועה לוי")).toBe(question);
  });

  it.each([
    ["רון", "יש לי זיכרון חלש"],
    ["רון", "מה שרון אמר?"],
    ["נועה לוי", "מה עם נועה לוינסקי?"],
    ["נועה לוי", "מה עם נועה לוי-כהן?"],
    ["נועה לוי", "מה עם נועה?"],
    ["א. (דמו)", "מה חדש?"],
  ])("%s is added to %s: that is not the full name", (name, question) => {
    expect(withPatient(question, name)).toBe(`על ${name}: ${question}`);
  });
});
