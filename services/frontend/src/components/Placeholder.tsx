import { EmptyState } from "./EmptyState";
import { PageHeader } from "./PageHeader";

/** A screen that is not built yet. `builtBy` names the step that builds it. */
export function Placeholder({ title, builtBy }: { title: string; builtBy: string }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState>{`המסך הזה ייבנה ב${builtBy}.`}</EmptyState>
    </>
  );
}
