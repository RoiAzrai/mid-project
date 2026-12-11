// Demo data shared by seed-local.mjs, seed-demo.mjs and create-therapist.mjs. Synthetic only: every
// name and story is invented. The demo notes are in seed-notes.mjs.

// An invented name for the therapist's login (the patients' logins use their own record's name).
export const THERAPIST_NAME = "רונית ארבלי";

// Order matters: the second week rotates each patient to the next one in this list.
export const PATIENTS = [
  { display_name: "מיכל אברהם", gender: "female", treatment_approaches: ["CBT"], focus_topics: ["שינה"], index_event: null },
  { display_name: "יעל כהן", gender: "female", treatment_approaches: ["ACT"], focus_topics: ["חרדה"], index_event: null },
  { display_name: "תמר שטרן", gender: "female", treatment_approaches: ["EMDR"], focus_topics: ["אבל"], index_event: null },
  { display_name: "אלון מזרחי", gender: "male", treatment_approaches: ["CBT"], focus_topics: ["ריכוז"], index_event: null },
  { display_name: "דניאל פרץ", gender: "male", treatment_approaches: ["PE"], focus_topics: ["קשרים משפחתיים"], index_event: null },
];

// The seed's week, by day of the week counted from the Sunday: 50-minute slots, Israel time.
// A slot with no patient is free; `cancelled` is withdrawn by the therapist after it is published.
export const WEEK = [
  { day: 0, slots: [{ time: "09:00", patient: "תמר שטרן" }, { time: "10:00", patient: "דניאל פרץ" }, { time: "12:00", patient: "מיכל אברהם" }, { time: "14:00" }] },
  { day: 1, slots: [{ time: "10:00", patient: "מיכל אברהם" }, { time: "12:00", patient: "יעל כהן" }] },
  { day: 2, slots: [{ time: "09:00", patient: "אלון מזרחי" }, { time: "11:00" }] },
  { day: 3, slots: [{ time: "10:00", patient: "דניאל פרץ" }, { time: "14:00", patient: "תמר שטרן" }] },
  { day: 4, slots: [{ time: "09:00", patient: "יעל כהן" }, { time: "11:00", cancelled: true }] },
];
