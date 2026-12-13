// A stand-in for the browser's speech recognition. Tests drive it by hand: no microphone, no network.
export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static last = () => FakeRecognition.instances[FakeRecognition.instances.length - 1];

  lang = "";
  continuous = true;
  interimResults = false;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; [i: number]: { transcript: string } }> }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  started = 0;
  stopped = 0;
  aborted = 0;

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started++;
  }
  /** As in a browser: the last result arrives, then the end. */
  stop() {
    this.stopped++;
    this.onend?.();
  }
  abort() {
    this.aborted++;
  }

  say(transcript: string, isFinal = true) {
    this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] });
  }
  /** The browser has the microphone. */
  audioStart() {
    this.onaudiostart?.();
  }
  /** A turn that ends by itself, as after a pause. */
  endTurn() {
    this.onend?.();
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}
