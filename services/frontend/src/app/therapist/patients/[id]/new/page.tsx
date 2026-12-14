// A new summary for one meeting of one patient. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../../../components/Alert";
import { listSlots } from "../../../../../lib/api/appointments";
import { ApiError } from "../../../../../lib/api/client";
import { getPatient, listNotes } from "../../../../../lib/api/records";
import { getConfig } from "../../../../../lib/config";
import { meetingChoices } from "../../../../../lib/missing-summaries";
import { isSlotId, THERAPIST_MESSAGES } from "../../../../../lib/therapist-text";
import { formatClock, formatDayAndMonth } from "../../../../../lib/time";
import { loadPatient } from "../load-patient";
import styles from "../patient.module.css";
import { NoteForm, type MeetingOption } from "./NoteForm";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  /** appointment=<slot id>: the meeting this summary is for, from the home tasks card or a Togepy link. */
  searchParams?: Promise<{ appointment?: string }>;
};

export default async function Page({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  // The meeting this summary is for. Format only: a value that is not a slot id is ignored, and the page asks for one.
  const appointmentId = isSlotId(query?.appointment) ? query.appointment : undefined;
  const timeZone = getConfig().APP_TIME_ZONE;
  const when = (start: Date) => `${formatDayAndMonth(start, timeZone)}, ${formatClock(start, timeZone)}`;
  const loaded = await loadPatient(id, async (token) => {
    const patient = await getPatient(token, id);
    if (appointmentId) return { name: patient.display_name, meetings: [] as MeetingOption[] };
    // Without a meeting, the picker: the same reads as the patient page (all the therapist's slots, and the notes).
    const [slots, notes] = await Promise.all([
      listSlots(token).catch((error) => {
        if (error instanceof ApiError && error.kind !== "unauthorized") return null;
        throw error;
      }),
      listNotes(token, id),
    ]);
    const meetings =
      slots &&
      meetingChoices({ slots, notes, patientId: id, now: new Date() })
        .filter((meeting) => isSlotId(meeting.slotId))
        .map((meeting) => ({ slotId: meeting.slotId, label: when(meeting.start), missing: meeting.missing }));
    return { name: patient.display_name, meetings };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  const meeting = appointmentId ? new Date(appointmentId) : null;

  return (
    <section className={styles.card} aria-labelledby="new-note-title">
      <h1 id="new-note-title">סיכום חדש</h1>
      <p className={styles.subtitle}>
        <bdi>{loaded.name}</bdi>
      </p>
      {meeting && (
        <p className={styles.note}>
          סיכום לפגישה: <bdi>{when(meeting)}</bdi>
        </p>
      )}
      {!meeting && loaded.meetings === null && <Alert tone="danger">{THERAPIST_MESSAGES.meetingsFailed}</Alert>}
      {!meeting && loaded.meetings?.length === 0 && <Alert tone="info">{THERAPIST_MESSAGES.noMeetings}</Alert>}
      {(meeting || (loaded.meetings && loaded.meetings.length > 0)) && (
        <NoteForm key={`${id}-${appointmentId ?? ""}`} patientId={id} appointmentId={appointmentId} meetings={loaded.meetings ?? []} />
      )}
    </section>
  );
}
