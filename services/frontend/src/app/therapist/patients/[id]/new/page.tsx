// A new note for one patient. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../../../components/Alert";
import { ApiError } from "../../../../../lib/api/client";
import { getBrief, getPatient } from "../../../../../lib/api/records";
import { BRIEF_MESSAGES, briefSummaryText, briefView } from "../../../../../lib/brief";
import { getConfig } from "../../../../../lib/config";
import { isSlotId } from "../../../../../lib/therapist-text";
import { formatClock, formatDayAndMonth } from "../../../../../lib/time";
import { loadPatient } from "../load-patient";
import styles from "../patient.module.css";
import { NoteForm } from "./NoteForm";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  /** from=brief fills the form from the saved brief. The text itself is never in the URL. */
  searchParams?: Promise<{ from?: string; appointment?: string }>;
};

export default async function Page({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const fromBrief = query?.from === "brief";
  // The meeting this summary is for. Format only: a value that is not a slot id is ignored.
  const appointmentId = isSlotId(query?.appointment) ? query.appointment : undefined;
  const loaded = await loadPatient(id, async (token) => {
    const [patient, brief] = await Promise.all([
      getPatient(token, id),
      // null when there is none or it cannot be read: the form is still shown, empty.
      fromBrief
        ? getBrief(token, id).catch((error) => {
            if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error;
            return null;
          })
        : null,
    ]);
    return { name: patient.display_name, brief };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  const text = loaded.brief ? briefSummaryText(loaded.brief) : "";
  const timeZone = getConfig().APP_TIME_ZONE;
  const meeting = appointmentId ? new Date(appointmentId) : null;
  const written = loaded.brief && text ? briefView(loaded.brief, timeZone) : null;

  return (
    <section className={styles.card} aria-labelledby="new-note-title">
      <h1 id="new-note-title">סיכום חדש</h1>
      <p className={styles.subtitle}>
        <bdi>{loaded.name}</bdi>
      </p>
      {meeting && (
        <p className={styles.note}>
          סיכום לפגישה: <bdi>{`${formatDayAndMonth(meeting, timeZone)}, ${formatClock(meeting, timeZone)}`}</bdi>
        </p>
      )}
      {fromBrief && !written && <Alert tone="danger">{BRIEF_MESSAGES.nothingToSave}</Alert>}
      {written && (
        <p className={styles.note}>
          הטקסט מולא מהתקציר שנוצר ב-{written.day}, <bdi dir="ltr">{written.time}</bdi>. אפשר לערוך לפני השמירה. הסיכום
          יסומן &quot;נוצר בעזרת Togepy&quot; ולא ישמש מקור לתקצירים הבאים.
        </p>
      )}
      <NoteForm key={`${id}-${written ? "brief" : "new"}-${appointmentId ?? ""}`} patientId={id} initialText={text} fromBrief={written !== null} appointmentId={appointmentId} />
    </section>
  );
}
