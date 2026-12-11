import { Button } from "./Button";
import styles from "./ReadyQuestions.module.css";

/** The ready questions: one card, one full-width row per question, an arrow at the row end. */
export function ReadyQuestions({ questions, onAsk, disabled = false }: { questions: readonly string[]; onAsk: (question: string) => void; disabled?: boolean }) {
  return (
    <div role="group" aria-label="שאלות מוכנות" className={styles.list}>
      {questions.map((question) => (
        <Button key={question} variant="secondary" className={styles.row} onClick={() => onAsk(question)} disabled={disabled}>
          {question}
          {/* Points left, the way forward in right-to-left text. */}
          <svg className={styles.arrow} viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M10 3 5 8l5 5" />
          </svg>
        </Button>
      ))}
    </div>
  );
}
