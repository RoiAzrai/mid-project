// Demo summaries for the patient's screen, used by seed-local.mjs --reset. Obviously fake and
// generic: no clinical detail and no names.
// Every summary belongs to one meeting (decision 49), so each is linked to a fixed past slot id. records-service
// checks the format only: these meetings are not booked in appointments-service, so they close nothing.
export const DEMO_NOTES = [
  {
    text: "נתוני הדגמה בלבד: סיכום לדוגמה מספר 1.\nהטקסט בדוי ואינו מתאר אדם או טיפול.",
    homework: "נתוני הדגמה בלבד: משימה לדוגמה מספר 1.\nמשימה לדוגמה מספר 2.",
    appointment_id: "2026-11-01T07:00:00Z",
    publish: true,
  },
  {
    text: "נתוני הדגמה בלבד: סיכום לדוגמה מספר 2.\nהטקסט בדוי ואינו מתאר אדם או טיפול.",
    homework: null,
    appointment_id: "2026-11-08T07:00:00Z",
    publish: true,
  },
  {
    text: "נתוני הדגמה בלבד: סיכום שלא פורסם. אם הוא מופיע במסך של המטופל, יש תקלה.",
    homework: null,
    appointment_id: "2026-11-15T07:00:00Z",
    publish: false,
  },
];

/** Through the records API with the therapist's token. A patient who has any note is left alone. */
export async function seedDemoNotes(patients, records) {
  let seeded = 0;
  for (const patient of patients) {
    const path = `/patients/${patient.patient_id}/notes`;
    if ((await records(path)).length > 0) continue;
    for (const { publish, ...note } of DEMO_NOTES) {
      const { note_id } = await records(path, "POST", note);
      if (publish) await records(`${path}/${note_id}/publish`, "PUT", { published: true });
    }
    seeded++;
  }
  return { seeded, skipped: patients.length - seeded };
}
