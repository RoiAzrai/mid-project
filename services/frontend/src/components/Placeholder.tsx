import { EmptyState } from "./EmptyState";
import { PageHeader } from "./PageHeader";

/** A screen that is not built yet (M4.5 steps 2b, 2c and 3). */
export function Placeholder({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState>המסך הזה ייבנה בשלב הבא.</EmptyState>
    </>
  );
}
