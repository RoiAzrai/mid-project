import { describe, expect, it, vi } from "vitest";

import { patientIdentity, therapistIdentity } from "./login";

const LIST = [{ patient_id: "p-1" }, { patient_id: "p-2" }];

describe("therapistIdentity", () => {
  it("accepts a typed therapist id", () => {
    expect(therapistIdentity("therapist-demo")).toEqual({ role: "therapist", therapistId: "therapist-demo" });
  });

  it("trims spaces around the id", () => {
    expect(therapistIdentity("  therapist-demo ")).toEqual({ role: "therapist", therapistId: "therapist-demo" });
  });

  it.each([null, undefined, "", "   ", "has space", "a/b", "x".repeat(65)])("refuses %j", (raw) => {
    expect(therapistIdentity(raw)).toBeNull();
  });
});

describe("patientIdentity", () => {
  it("signs in a patient id that is in the therapist's list", async () => {
    const list = vi.fn().mockResolvedValue(LIST);
    await expect(patientIdentity("therapist-demo", "p-2", list)).resolves.toEqual({
      role: "patient",
      therapistId: "therapist-demo",
      patientId: "p-2",
    });
    expect(list).toHaveBeenCalledWith("therapist-demo");
  });

  // Named permission test (M4.1 "Patient list"): only a patient id from that list can be signed in.
  it("refuses a patient id that is not in the therapist's list", async () => {
    const list = vi.fn().mockResolvedValue(LIST);
    await expect(patientIdentity("therapist-demo", "p-of-another-therapist", list)).resolves.toBeNull();
  });

  it("refuses an invalid therapist id without asking for the list", async () => {
    const list = vi.fn();
    await expect(patientIdentity("bad id", "p-1", list)).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("refuses a missing patient id", async () => {
    const list = vi.fn().mockResolvedValue(LIST);
    await expect(patientIdentity("therapist-demo", null, list)).resolves.toBeNull();
  });
});
