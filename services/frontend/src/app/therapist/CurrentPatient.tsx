"use client";

// Which patient's screen is open, for the floating Togepy. The patient's own page says it: no request of its own, and
// in memory only.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { useConversation } from "./assistant/ConversationProvider";

type Named = { name: string };
/** `enter` says whose screen is open and for which therapist, and returns the way out. */
type Current = { patient: Named | null; removed: boolean; remove: () => void; enter: (owner: string, name: string) => () => void };
const CurrentPatientContext = createContext<Current>({ patient: null, removed: false, remove: () => {}, enter: () => () => {} });

/** Inside ConversationProvider, whose key is the therapist: a new therapist starts with no patient. */
export function CurrentPatientProvider({ children }: { children: ReactNode }) {
  const conversation = useConversation();
  const [patient, setPatient] = useState<Named | null>(null);
  /** The visit whose patient was taken off the chat. Another visit, also of the same patient, is another object. */
  const [off, setOff] = useState<Named | null>(null);
  const [enter] = useState(() => (owner: string, name: string) => {
    // Not the conversation's therapist: someone else logged in, and the conversation goes at once.
    conversation.switched(owner);
    const mine = { name };
    setPatient(mine);
    return () => setPatient((now) => (now === mine ? null : now));
  });
  return <CurrentPatientContext.Provider value={{ patient, removed: patient !== null && patient === off, remove: () => setOff(patient), enter }}>{children}</CurrentPatientContext.Provider>;
}

/** `open`: the full name of the patient whose screen is open, or null. `about`: the same, unless the therapist took it
 * off the chat with `remove`, for as long as this screen is open. */
export function useCurrentPatient(): { open: string | null; about: string | null; remove: () => void } {
  const { patient, removed, remove } = useContext(CurrentPatientContext);
  const open = patient?.name ?? null;
  return { open, about: removed ? null : open, remove };
}

/** On a patient's screen, for as long as it is open. `owner`: the therapist the server rendered it for. */
export function CurrentPatient({ owner, name }: { owner: string; name: string }) {
  const { enter } = useContext(CurrentPatientContext);
  useEffect(() => enter(owner, name), [enter, owner, name]);
  return null;
}
