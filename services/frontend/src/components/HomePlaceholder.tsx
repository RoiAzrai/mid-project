import { Panel } from "./Panel";

/** The reserved place on a home screen for what later steps add. */
export function HomePlaceholder({ children }: { children: string }) {
  return (
    <Panel aria-label="מקום שמור" data-placeholder>
      <p>
        <strong>מקום שמור (בבנייה):</strong> {children}
      </p>
    </Panel>
  );
}
