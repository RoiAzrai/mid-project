"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { Button, type ButtonVariant } from "./Button";

/** A form's submit button: disabled while the form is being sent, so it is not sent twice. */
export function SubmitButton({ children, variant }: { children: ReactNode; variant?: ButtonVariant }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending} aria-busy={pending}>
      {children}
    </Button>
  );
}
