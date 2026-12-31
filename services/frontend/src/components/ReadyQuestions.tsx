import { Button } from "./Button";
import styles from "./ReadyQuestions.module.css";

/** The ready questions as chips, like the quick replies of a support chat. A tap asks the question. `labels`: shorter
 * texts to show, in the order of the questions; the text on a chip is its name, and the question its tooltip and
 * accessible description (both from `title`). */
export function ReadyQuestions({ questions, labels, onAsk, disabled = false, className }: { questions: readonly string[]; labels?: readonly string[]; onAsk: (question: string) => void; disabled?: boolean; className?: string }) {
  return (
    <div
      role="group"
      aria-label="שאלות מוכנות"
      className={[styles.list, className].filter(Boolean).join(" ")}
      // In a sideways row the browser leaves a half-seen chip where it is. By keyboard only: a tap must not move it.
      // A mouse wheel moves a sideways row, without Shift. The page is right to left, so further is negative.
      onWheel={(event) => {
        const row = event.currentTarget;
        if (row.scrollWidth <= row.clientWidth) return;
        row.scrollLeft -= event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      }}
      onFocus={(event) => {
        const chip = event.target as HTMLElement;
        if (chip.matches(":focus-visible")) chip.scrollIntoView({ block: "nearest", inline: "nearest" });
      }}
    >
      {questions.map((question, at) => (
        <Button key={question} variant="secondary" className={styles.chip} onClick={() => onAsk(question)} disabled={disabled} title={labels && question}>
          {labels?.[at] ?? question}
        </Button>
      ))}
    </div>
  );
}
