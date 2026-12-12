import { Button } from "./Button";
import styles from "./ReadyQuestions.module.css";

/** The ready questions as chips, like the quick replies of a support chat. A tap asks the question. */
export function ReadyQuestions({ questions, onAsk, disabled = false }: { questions: readonly string[]; onAsk: (question: string) => void; disabled?: boolean }) {
  return (
    <div role="group" aria-label="שאלות מוכנות" className={styles.list}>
      {questions.map((question) => (
        <Button key={question} variant="secondary" className={styles.chip} onClick={() => onAsk(question)} disabled={disabled}>
          {question}
        </Button>
      ))}
    </div>
  );
}
