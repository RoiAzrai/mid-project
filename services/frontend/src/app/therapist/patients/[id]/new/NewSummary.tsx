"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "../../../../../components/Button";
import type { AppointmentConsent } from "../../../../../lib/api/schemas";
import { markReplace } from "../../../../../lib/back-stack";
import { RECORDING_SUCCESS } from "../../../../../lib/recordings";
import { focusTitleOnArrival } from "../PatientTitle";
import { RecordingUpload } from "../RecordingUpload";
import { SuccessDialog } from "../SuccessDialog";
import { NoteForm } from "./NoteForm";

type Props = {
  patientId: string;
  /** The meeting without a summary, checked by the page. */
  appointmentId: string;
  /** For example "פגישה מתאריך 1 בדצמבר 2026, 10:00": names the meeting in the upload's buttons. */
  title: string;
  consent: AppointmentConsent;
};

type Way = "write" | "upload";

/** Two ways to give one meeting its summary, one at a time: write it, or upload the recording (decision 50). */
export function NewSummary({ patientId, appointmentId, title, consent }: Props) {
  const router = useRouter();
  const [way, setWay] = useState<Way>("write");
  const [uploaded, setUploaded] = useState(false);

  function done() {
    focusTitleOnArrival();
    markReplace(); // the back button must not return to this form
    router.replace(`/therapist/patients/${patientId}`); // the meeting's row shows that the recording is being processed
  }

  return (
    <>
      <div role="group" aria-label="דרך ליצירת הסיכום" style={{ display: "flex", flexWrap: "wrap", gap: "var(--s3)", marginBlockEnd: "var(--s4)" }}>
        <Button variant={way === "write" ? "primary" : "secondary"} aria-pressed={way === "write"} onClick={() => setWay("write")} disabled={uploaded}>
          כתיבת סיכום
        </Button>
        <Button variant={way === "upload" ? "primary" : "secondary"} aria-pressed={way === "upload"} onClick={() => setWay("upload")} disabled={uploaded}>
          העלאת הקלטה
        </Button>
      </div>
      {way === "write" ? (
        <NoteForm patientId={patientId} appointmentId={appointmentId} />
      ) : (
        <RecordingUpload patientId={patientId} appointmentId={appointmentId} title={title} consent={consent} onUploaded={() => setUploaded(true)} />
      )}
      {uploaded && <SuccessDialog message={RECORDING_SUCCESS.uploaded} onDone={done} />}
    </>
  );
}
