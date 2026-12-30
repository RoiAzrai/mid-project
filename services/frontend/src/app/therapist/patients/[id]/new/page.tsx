// A new summary for one meeting of one patient. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../../../components/Alert";
import { listSlots } from "../../../../../lib/api/appointments";
import { ApiError } from "../../../../../lib/api/client";
import { getConsents, getPatient, listNotes } from "../../../../../lib/api/records";
import { getConfig } from "../../../../../lib/config";
import { meetingChoices, type MeetingChoice } from "../../../../../lib/missing-summaries";
import { NO_CONSENT } from "../../../../../lib/recordings";
import { isSlotId, THERAPIST_MESSAGES } from "../../../../../lib/therapist-text";
import { formatClock, formatDayAndMonth } from "../../../../../lib/time";
import Link from "next/link";

import { CurrentPatient } from "../../../CurrentPatient";
import { loadPatient } from "../load-patient";
import styles from "../patient.module.css";
import { NoteForm } from "./NoteForm";
import { NewSummary } from "./NewSummary";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  /** appointment=<slot id>: the meeting this summary is for, from the home tasks card or a Togepy link. */
  searchParams?: Promise<{ appointment?: string }>;
};

export default async function Page({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const requested = isSlotId(query?.appointment) ? query.appointment : undefined;
  const timeZone = getConfig().APP_TIME_ZONE;
  const when = (start: Date) => `${formatDayAndMonth(start, timeZone)}, ${formatClock(start, timeZone)}`;
  const loaded = await loadPatient(id, async (token, _, owner) => {
    // The same reads as the patient page (all the therapist's slots, and the notes): the picker, and the check of ?appointment.
    const [patient, slots, notes, consents] = await Promise.all([
      getPatient(token, id),
      listSlots(token).catch((error) => {
        if (error instanceof ApiError && error.kind !== "unauthorized") return null;
        throw error;
      }),
      listNotes(token, id),
      getConsents(token, id),
    ]);
    const meetings: MeetingChoice[] | null = slots && meetingChoices({ slots, notes, patientId: id, now: new Date() }).filter((meeting) => isSlotId(meeting.slotId));
    return { owner, name: patient.display_name, meetings, consents };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  // ?appointment is kept only when it is one of this patient's meetings that started; otherwise the page asks for one.
  const meeting = loaded.meetings?.find((option) => option.slotId === requested);
  // One summary per meeting, checked here only (the server still accepts a second one): the picker offers only meetings
  // with no summary and no recording being processed.
  const open = loaded.meetings?.filter((option) => option.state === "none").map((option) => ({ slotId: option.slotId, label: when(option.start) }));
  const patientPage = `/therapist/patients/${id}`;

  return (
    <section className={styles.card} aria-labelledby="new-note-title">
      <CurrentPatient key={id} owner={loaded.owner} name={loaded.name} />
      <h1 id="new-note-title">סיכום חדש</h1>
      <p className={styles.subtitle}>
        <bdi>{loaded.name}</bdi>
      </p>
      {meeting && (
        <p className={styles.note}>
          סיכום לפגישה: <bdi>{when(meeting.start)}</bdi>
        </p>
      )}
      {meeting && meeting.state !== "none" ? (
        <>
          <Alert tone="info">{meeting.state === "summary" ? THERAPIST_MESSAGES.meetingHasSummary : THERAPIST_MESSAGES.meetingProcessing}</Alert>
          <Link href={patientPage} className="tap-link">
            לדף המטופל/ת
          </Link>
        </>
      ) : meeting ? (
        <NewSummary
          key={`${id}-${meeting.slotId}`}
          patientId={id}
          appointmentId={meeting.slotId}
          title={`פגישה: ${when(meeting.start)}`}
          consent={loaded.consents[meeting.slotId] ?? NO_CONSENT}
        />
      ) : (
        <>
          {loaded.meetings === null && <Alert tone="danger">{THERAPIST_MESSAGES.meetingsFailed}</Alert>}
          {loaded.meetings?.length === 0 && <Alert tone="info">{THERAPIST_MESSAGES.noMeetings}</Alert>}
          {loaded.meetings && loaded.meetings.length > 0 && open?.length === 0 && <Alert tone="info">{THERAPIST_MESSAGES.noMeetingsLeft}</Alert>}
          {open && open.length > 0 && <NoteForm key={id} patientId={id} meetings={open} />}
        </>
      )}
    </section>
  );
}
