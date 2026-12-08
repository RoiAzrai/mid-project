import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { HOME } from "./routes";
import { currentHref, NAV } from "./nav";

const APP = join(__dirname, "..", "app");

describe("sidebar items", () => {
  it("lists exactly the items of the screens plan, in order", () => {
    expect(NAV.patient.map((item) => [item.href, item.text])).toEqual([
      ["/patient", "ראשי"],
      ["/patient/booking", "קביעת תור"],
      ["/patient/notes", "הסיכומים שלי"],
      ["/patient/consent", "הסכמה להקלטה"],
    ]);
    expect(NAV.therapist.map((item) => [item.href, item.text])).toEqual([
      ["/therapist", "ראשי"],
      ["/therapist/schedule", "סיכום שבוע"],
      ["/therapist/availability", "עריכת זמינות"],
      ["/therapist/patients", "מטופלים וסיכומים"],
      ["/therapist/assistant", "העוזר האישי"],
    ]);
  });

  // Named: a nav item never leads to a 404.
  it("has a page for every item", () => {
    for (const item of [...NAV.patient, ...NAV.therapist]) {
      expect(existsSync(join(APP, item.href, "page.tsx")), item.href).toBe(true);
    }
  });

  it("starts each role's list at that role's home", () => {
    expect(NAV.patient[0].href).toBe(HOME.patient);
    expect(NAV.therapist[0].href).toBe(HOME.therapist);
  });
});

describe("currentHref", () => {
  it("marks ראשי only on the home itself", () => {
    expect(currentHref("/patient", NAV.patient)).toBe("/patient");
    expect(currentHref("/patient/booking", NAV.patient)).toBe("/patient/booking");
    expect(currentHref("/therapist/availability", NAV.therapist)).toBe("/therapist/availability");
  });

  it("marks the parent of a deeper screen", () => {
    expect(currentHref("/therapist/patients/abc/notes", NAV.therapist)).toBe("/therapist/patients");
  });

  it("marks nothing outside the nav, and does not match a longer name", () => {
    expect(currentHref("/login", NAV.patient)).toBeNull();
    expect(currentHref("/patientsfoo", NAV.patient)).toBeNull();
  });
});
