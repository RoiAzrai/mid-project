"use client";

import { Button } from "../components/Button";

// Never shows the raw error: it may hold technical details.
export default function ErrorScreen({ reset }: { error: Error; reset: () => void }) {
  return (
    <main style={{ display: "grid", gap: "var(--s4)", justifyItems: "start", maxInlineSize: "40rem", margin: "0 auto", padding: "var(--s7) var(--s5)" }}>
      <h1>המסך לא נטען</h1>
      <p role="alert">נסו שוב. אם זה חוזר, צאו מהמערכת והיכנסו מחדש.</p>
      <Button onClick={reset}>ניסיון נוסף</Button>
    </main>
  );
}
