// Demo data shared by seed-local.mjs, seed-demo.mjs and create-therapist.mjs. Synthetic only: every
// name and story is invented. The demo notes are in seed-notes.mjs.

// An invented name for the therapist's login (the patients' logins use their own record's name).
export const THERAPIST_NAME = "ד״ר דנה דמו";

export const PATIENTS = [
  {
    display_name: "נועה דמו",
    treatment_approaches: ["CBT", "PE"],
    focus_topics: ["שינה", "סיוטים", "חזרה לעבודה"],
    index_event: "אירוע בדוי לצורכי הדגמה: חשיפה לאירוע ביטחוני במהלך שירות מילואים.",
  },
  {
    display_name: "איתי דמו",
    treatment_approaches: ["EMDR"],
    focus_topics: ["חרדה", "ריכוז"],
    index_event: "אירוע בדוי לצורכי הדגמה: תאונת דרכים.",
  },
  {
    display_name: "שירה דמו",
    treatment_approaches: ["ACT"],
    focus_topics: ["אבל", "קשרים משפחתיים"],
    index_event: null,
  },
];
