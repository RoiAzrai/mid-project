import { Spinner } from "../components/Spinner";

export default function Loading() {
  return (
    <div style={{ display: "flex", justifyContent: "center", padding: "var(--s7) var(--s5)" }}>
      <Spinner size="lg" />
    </div>
  );
}
