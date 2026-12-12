import type { CSSProperties, ReactNode, Ref } from "react";

import type { SpeechInput } from "../lib/useSpeechInput";
import { isSendKey } from "../lib/send-key";
import { Alert } from "./Alert";
import { Button } from "./Button";
import styles from "./Composer.module.css";
import { SendButton } from "./SendButton";

export const DICTATE_LABEL = "הכתבה בקול";
export const CANCEL_DICTATION_LABEL = "ביטול ההכתבה";
export const FINISH_DICTATION_LABEL = "סיום ההכתבה";
export const LISTENING_LABEL = "מקשיב";

const BARS = 40;
/** Fixed, varied heights and pace, so the strip looks like a waveform and is the same on every render. */
const WAVE = Array.from({ length: BARS }, (_, at) => ({
  "--peak": (25 + ((at * 53) % 70)) / 100,
  "--delay": `${-((at * 0.13) % 1.4).toFixed(2)}s`,
  "--pace": `${(0.8 + (at % 5) * 0.14).toFixed(2)}s`,
})) as CSSProperties[];

/** m:ss */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

type Props = {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  maxLength: number;
  dictation: SpeechInput;
  /** The id the page's label points at. */
  id: string;
  sendLabel: string;
  sendTitle?: string;
  /** Waiting for the server: the box is read-only and both buttons are off. */
  waiting?: boolean;
  /** The chat has always said aria-busy, true or false; the home box has none. */
  announceBusy?: boolean;
  areaRef?: Ref<HTMLTextAreaElement>;
  className?: string;
  /** Under a hairline, inside the same box: the ready questions on the home page. */
  footer?: ReactNode;
};

/** The message box of the home page and of the chat: a full-width field, and under it the microphone and send buttons. */
export function Composer({ value, onChange, onSend, maxLength, dictation, id, sendLabel, sendTitle, waiting = false, announceBusy = false, areaRef, className, footer }: Props) {
  const { listening, supported } = dictation;
  const busyHint = announceBusy ? waiting : undefined;
  const send = () => {
    dictation.cancel();
    onSend();
  };
  return (
    <div className={[styles.box, className].filter(Boolean).join(" ")}>
      {listening ? (
        <div className={styles.recording}>
          <Button variant="secondary" className={styles.round} onClick={dictation.cancel} aria-label={CANCEL_DICTATION_LABEL} title={CANCEL_DICTATION_LABEL}>
            <Icon>
              <path d="M18 6 6 18M6 6l12 12" />
            </Icon>
          </Button>
          <div className={styles.wave} aria-hidden="true">
            {WAVE.map((style, at) => (
              <span key={at} className={styles.bar} style={style} />
            ))}
          </div>
          <span className={styles.timer} aria-hidden="true">
            {clock(dictation.seconds)}
          </span>
          <span className="visually-hidden" aria-live="polite">
            {LISTENING_LABEL}
          </span>
          <Button className={styles.round} onClick={dictation.confirm} aria-label={FINISH_DICTATION_LABEL} title={FINISH_DICTATION_LABEL}>
            <Icon>
              <path d="m5 12 5 5L20 7" />
            </Icon>
          </Button>
        </div>
      ) : (
        <textarea
          id={id}
          ref={areaRef}
          className={styles.area}
          dir="auto"
          rows={1}
          maxLength={maxLength}
          readOnly={waiting}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendKey(event)) return;
            event.preventDefault();
            send();
          }}
        />
      )}
      {dictation.error && !listening && <Alert tone="danger">{dictation.error}</Alert>}
      {!listening && (
        <div className={styles.actions}>
          {supported && (
            <Button variant="secondary" className={styles.round} onClick={dictation.start} disabled={waiting} aria-label={DICTATE_LABEL} title={DICTATE_LABEL}>
              <Icon>
                <path d="M9 2m0 3a3 3 0 0 1 3 -3h0a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h0a3 3 0 0 1 -3 -3z" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <path d="M8 21l8 0" />
                <path d="M12 17l0 4" />
              </Icon>
            </Button>
          )}
          <SendButton onClick={send} disabled={waiting} waiting={waiting} aria-busy={busyHint} aria-label={sendLabel} title={sendTitle} />
        </div>
      )}
      {footer && <div className={styles.footer}>{footer}</div>}
    </div>
  );
}
