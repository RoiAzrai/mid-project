"use client";

// Never shows the raw error: it may hold technical details.
export default function ErrorScreen({ reset }: { error: Error; reset: () => void }) {
  return (
    <main style={{ padding: "var(--space-4)" }}>
      <h1>משהו השתבש</h1>
      <p role="alert">לא הצלחנו להציג את המסך. נסו שוב, ואם זה חוזר, צאו והיכנסו מחדש.</p>
      <button type="button" onClick={reset}>
        נסו שוב
      </button>
    </main>
  );
}
