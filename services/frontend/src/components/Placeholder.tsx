import { EmptyState } from "./EmptyState";

/** A screen that is not built yet (M4.5 steps 2 and 3). */
export function Placeholder({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <EmptyState>המסך הזה ייבנה בשלב הבא.</EmptyState>
    </>
  );
}
