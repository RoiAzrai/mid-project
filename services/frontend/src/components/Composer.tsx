import { useEffect, useRef, type ReactNode } from "react";

import type { SpeechInput } from "../lib/useSpeechInput";
import { isSendKey } from "../lib/send-key";
import { Alert } from "./Alert";
import styles from "./Composer.module.css";
import { SendButton } from "./SendButton";
import { VoiceWave } from "./VoiceWave";

export const DICTATE_LABEL = "הכתבה בקול";
export const CANCEL_DICTATION_LABEL = "ביטול ההכתבה";
export const FINISH_DICTATION_LABEL = "סיום ההכתבה";
export const LISTENING_LABEL = "מקשיב";
export const PLACEHOLDER = "איך אפשר לעזור?";

/** The check's place becomes send's place: a double tap on the check must not send what was not yet read. */
const CONFIRM_GUARD_MS = 600;

/** m:ss */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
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
  className?: string;
  /** Under a hairline, inside the same box: the ready questions on the home page. */
  footer?: ReactNode;
};

/** The message box of the home page and of the chat: a full-width field, and under it, at the right, send and
 * then the microphone. */
export function Composer({ value, onChange, onSend, maxLength, dictation, id, sendLabel, sendTitle, waiting = false, announceBusy = false, className, footer }: Props) {
  const { listening, supported } = dictation;
  const busyHint = announceBusy ? waiting : undefined;
  // One line, growing with what is typed up to the height the style allows; then it scrolls.
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = area.current;
    if (!box) return;
    box.style.blockSize = "auto";
    box.style.blockSize = `${box.scrollHeight}px`;
  }, [value, listening]);
  const send = () => {
    dictation.cancel();
    onSend();
  };
  /** When the check was last pressed. */
  const confirmedAt = useRef(0);
  const confirm = () => {
    confirmedAt.current = Date.now();
    dictation.confirm();
  };
  const sendPressed = () => {
    // Ignored before anything: a cancel here would throw away words still on their way.
    if (Date.now() - confirmedAt.current >= CONFIRM_GUARD_MS) send();
  };
  return (
    <div className={[styles.box, className].filter(Boolean).join(" ")}>
      {listening ? (
        <div className={styles.recording}>
          <VoiceWave live={dictation.audioStarted} />
          <span className={styles.timer} aria-hidden="true">
            {clock(dictation.seconds)}
          </span>
          <span className="visually-hidden" aria-live="polite">
            {LISTENING_LABEL}
          </span>
        </div>
      ) : (
        <textarea
          id={id}
          ref={area}
          placeholder={PLACEHOLDER}
          className={styles.area}
          // Empty, "auto" would read as left to right and put the placeholder on the wrong side.
          dir={value ? "auto" : "rtl"}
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
      {/* Send first: the rightmost. While dictating, the check takes its place and the X the microphone's. */}
      <div className={styles.actions}>
        {listening ? (
          <>
            <SendButton key="finish" onClick={confirm} aria-label={FINISH_DICTATION_LABEL} title={FINISH_DICTATION_LABEL}>
              <path d="m5 12 5 5L20 7" />
            </SendButton>
            <button type="button" key="cancel" className={styles.mic} onClick={dictation.cancel} aria-label={CANCEL_DICTATION_LABEL} title={CANCEL_DICTATION_LABEL}>
              <Icon>
                <path d="M18 6 6 18M6 6l12 12" />
              </Icon>
            </button>
          </>
        ) : (
          <>
            <SendButton key="send" onClick={sendPressed} disabled={waiting} aria-busy={busyHint} aria-label={sendLabel} title={sendTitle} />
            {supported && (
              <button type="button" key="dictate" className={styles.mic} onClick={dictation.start} disabled={waiting} aria-label={DICTATE_LABEL} title={DICTATE_LABEL}>
                <Icon>
                  <path d="M9 2m0 3a3 3 0 0 1 3 -3h0a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h0a3 3 0 0 1 -3 -3z" />
                  <path d="M5 10a7 7 0 0 0 14 0" />
                  <path d="M8 21l8 0" />
                  <path d="M12 17l0 4" />
                </Icon>
              </button>
            )}
          </>
        )}
      </div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </div>
  );
}
