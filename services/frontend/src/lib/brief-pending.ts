// The briefs being written in this tab, wherever they were asked: a button that would start another one for the
// same patient waits. Patient ids only, in memory. Browser only.
import { useSyncExternalStore } from "react";

const pending = new Map<string, number>();
const listeners = new Set<() => void>();

function count(patientId: string, change: number) {
  const next = (pending.get(patientId) ?? 0) + change;
  if (next > 0) pending.set(patientId, next);
  else pending.delete(patientId);
  listeners.forEach((listener) => listener());
}

/** Marks one brief of this patient as being written, until the returned function is called (once). */
export function holdBrief(patientId: string): () => void {
  count(patientId, 1);
  return () => count(patientId, -1);
}

export const isBriefPending = (patientId: string): boolean => pending.has(patientId);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useBriefPending = (patientId: string): boolean =>
  useSyncExternalStore(subscribe, () => isBriefPending(patientId), () => false);
