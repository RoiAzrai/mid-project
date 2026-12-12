import { Spinner } from "../../../../components/Spinner";

/** The patient page waits for several services: its own spinner, so the rest of the screen stays in place. */
export default function Loading() {
  return (
    <div style={{ display: "flex", justifyContent: "center", padding: "var(--s7) var(--s5)" }}>
      <Spinner size="lg" label="טוען את דף המטופל/ת" />
    </div>
  );
}
