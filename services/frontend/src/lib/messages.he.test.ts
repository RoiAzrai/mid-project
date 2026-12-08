import { describe, expect, it } from "vitest";

import { API_ERROR_KINDS } from "./api/client";
import { LOGIN_ERRORS, messageFor } from "./messages.he";

const HEBREW = /[֐-׿]/;
const GENERIC = messageFor(undefined);

describe("messageFor", () => {
  it.each([...API_ERROR_KINDS, ...LOGIN_ERRORS, "expired"])("has its own Hebrew message for %s", (key) => {
    const text = messageFor(key);
    expect(text).toMatch(HEBREW);
    expect(text).not.toBe(GENERIC);
  });

  it("falls back to a generic Hebrew message for an unknown key", () => {
    expect(GENERIC).toMatch(HEBREW);
    expect(messageFor("<script>")).toBe(GENERIC);
    expect(messageFor("toString")).toBe(GENERIC);
  });

  it("uses an action's own message when one is given", () => {
    expect(messageFor("conflict", { conflict: "התור כבר נתפס." })).toBe("התור כבר נתפס.");
    expect(messageFor("forbidden", { conflict: "התור כבר נתפס." })).toBe(messageFor("forbidden"));
  });
});
