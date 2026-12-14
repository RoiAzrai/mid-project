import { describe, expect, it } from "vitest";

import { DEMO_NOTES, seedDemoNotes } from "./seed-notes.mjs";

type Sent = [path: string, method: string, body: unknown];

/** A fake records service: patients named in `existing` already have a note. */
function fake(existing: string[] = []) {
  const sent: Sent[] = [];
  let next = 0;
  const records = async (path: string, method = "GET", body?: unknown) => {
    sent.push([path, method, body]);
    if (method === "GET") return existing.some((id) => path === `/patients/${id}/notes`) ? [{}] : [];
    return method === "POST" ? { note_id: `n${++next}` } : {};
  };
  return { sent, records };
}
const patients = [{ patient_id: "a" }, { patient_id: "b" }];

describe("demo notes", () => {
  it("are two to publish, one of them with homework, and one that stays private", () => {
    expect(DEMO_NOTES.filter((n) => n.publish)).toHaveLength(2);
    expect(DEMO_NOTES.filter((n) => n.publish && n.homework)).toHaveLength(1);
    expect(DEMO_NOTES.filter((n) => !n.publish)).toHaveLength(1);
  });

  it("test_each_demo_note_is_linked_to_one_past_meeting_with_a_slot_id", () => {
    // records-service refuses a new written summary without appointment_id (decision 49).
    for (const note of DEMO_NOTES) {
      expect(note.appointment_id).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      expect(Date.parse(note.appointment_id)).toBeLessThan(Date.now());
    }
  });

  it("are labelled as demo data", () => {
    for (const note of DEMO_NOTES) {
      expect(note.text.startsWith("נתוני הדגמה בלבד")).toBe(true);
      if (note.homework) expect(note.homework.startsWith("נתוני הדגמה בלבד")).toBe(true);
    }
  });

  it("creates three written notes per patient and publishes only the first two", async () => {
    const { sent, records } = fake();
    expect(await seedDemoNotes(patients, records)).toEqual({ seeded: 2, skipped: 0 });

    const created = sent.filter(([, method]) => method === "POST");
    expect(created).toHaveLength(6);
    expect(Object.keys(created[0][2] as object).sort()).toEqual(["appointment_id", "homework", "text"]); // the service forbids more
    const published = sent.filter(([, method]) => method === "PUT");
    expect(published.map(([path]) => path)).toEqual([
      "/patients/a/notes/n1/publish",
      "/patients/a/notes/n2/publish",
      "/patients/b/notes/n4/publish",
      "/patients/b/notes/n5/publish",
    ]);
    expect(published[0][2]).toEqual({ published: true });
  });

  it("skips a patient who already has notes, so a second run adds nothing", async () => {
    const { sent, records } = fake(["a"]);
    expect(await seedDemoNotes(patients, records)).toEqual({ seeded: 1, skipped: 1 });
    expect(sent.filter(([path, method]) => path.startsWith("/patients/a/") && method !== "GET")).toEqual([]);
  });
});
