// The sound strip of the dictation row. It shows how loud the user is, from the microphone's level
// (getUserMedia + AnalyserNode). It is only a picture: if the microphone cannot be opened it falls
// back to a smooth made-up wave, and it never shows an error or touches the dictation itself.
// Everything it opens (tracks, audio context, animation frame) is released by the stop function.

export const BAR_WIDTH = 2;
export const BAR_GAP = 3;
export const BAR_PITCH = BAR_WIDTH + BAR_GAP;
/** A new bar every this many milliseconds; between two the strip slides smoothly. */
export const STEP_MS = 50;

export type VoiceEnv = {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  AudioContext?: typeof AudioContext;
  requestAnimationFrame: (callback: (time: number) => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  reducedMotion: boolean;
};

/** Android Chrome gives the microphone to one user at a time: a second stream next to the speech recognition
 * can starve it (it hears nothing, with no error). There the strip is only a made-up wave. */
export const isAndroid = (userAgent: string): boolean => /Android/i.test(userAgent);

export type WaveFrame = {
  /** Level 0..1 of each bar, the newest first. Missing bars are silence. */
  levels: readonly number[];
  /** 0..1 of the way to the next bar: the sliding between two steps. */
  phase: number;
};

export function browserVoiceEnv(): VoiceEnv {
  const scope = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return {
    getUserMedia: navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices),
    AudioContext: scope.AudioContext ?? scope.webkitAudioContext,
    requestAnimationFrame: (callback) => requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => cancelAnimationFrame(handle),
    reducedMotion: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

/** Room noise (about 0.01 RMS) is silence; speech (0.05 to 0.3) fills the height. */
export function rmsToLevel(rms: number): number {
  return Math.min(1, Math.max(0, (rms - 0.012) / 0.14)) ** 0.7;
}

/** A calm made-up wave: three slow sines that sometimes dip to silence. */
export function simulatedLevel(timeMs: number): number {
  const t = timeMs / 1000;
  const value = 0.34 + 0.28 * Math.sin(t * 2.1) + 0.2 * Math.sin(t * 3.7 + 1) + 0.12 * Math.sin(t * 7.3 + 2);
  return Math.min(1, Math.max(0, value));
}

/** Small bars of varied height that do not move: for `prefers-reduced-motion`. */
export function stillLevels(count: number): number[] {
  return Array.from({ length: count }, (_, at) => 0.08 + ((at * 37) % 7) * 0.02);
}

/**
 * Where each bar goes: `x` is measured from the left edge of the strip, `height` in pixels.
 * The newest bar is at the inline end (next to the done button) and older ones slide to the inline start.
 */
export function barRects(frame: WaveFrame, width: number, height: number, rtl: boolean): { x: number; height: number }[] {
  const dot = BAR_WIDTH;
  const count = Math.ceil(width / BAR_PITCH) + 2;
  const bars: { x: number; height: number }[] = [];
  for (let at = 0; at < count; at++) {
    const level = frame.levels[at] ?? 0;
    const slide = (at + frame.phase) * BAR_PITCH;
    // In right-to-left the inline end is the left edge: the newest bar starts there.
    const x = rtl ? slide : width - slide - BAR_WIDTH;
    if (x < -BAR_WIDTH || x > width) continue;
    bars.push({ x, height: dot + (height - dot) * level });
  }
  return bars;
}

/**
 * Starts the strip. `capacity` is how many bars fit; `draw` paints a frame. Returns the stop function.
 * `microphone: false` never opens a stream: the strip is the made-up wave (Android, or until the recognition
 * has the microphone).
 */
export function startVoiceWave({
  env,
  capacity,
  draw,
  microphone = true,
}: {
  env: VoiceEnv;
  capacity: () => number;
  draw: (frame: WaveFrame) => void;
  microphone?: boolean;
}): () => void {
  let stopped = false;
  let handle = 0;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let buffer: Float32Array<ArrayBuffer> | null = null;
  let simulated = false;

  if (env.reducedMotion) {
    draw({ levels: stillLevels(capacity()), phase: 0 });
    return () => {
      stopped = true;
    };
  }

  /** Free everything the microphone path opened. Safe to call twice. */
  function release() {
    analyser = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    const old = context;
    context = null;
    if (old && old.state !== "closed") void old.close().catch(() => {});
  }

  async function open() {
    try {
      if (!env.getUserMedia || !env.AudioContext) throw new Error("no microphone api");
      const opened = await env.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (stopped) {
        for (const track of opened.getTracks()) track.stop(); // stopped while the permission was pending
        return;
      }
      stream = opened;
      context = new env.AudioContext();
      const node = context.createAnalyser();
      node.fftSize = 1024;
      context.createMediaStreamSource(opened).connect(node);
      void context.resume?.();
      buffer = new Float32Array(node.fftSize);
      analyser = node;
    } catch {
      // No microphone for the picture is not an error: dictation goes on, the wave is made up.
      release();
      if (!stopped) simulated = true;
    }
  }

  const history: number[] = [];
  let smooth = 0;
  let last = -1;
  let acc = 0;

  function read(time: number): number {
    if (analyser && buffer) {
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const sample of buffer) sum += sample * sample;
      return rmsToLevel(Math.sqrt(sum / buffer.length));
    }
    return simulated ? simulatedLevel(time) : 0;
  }

  function tick(time: number) {
    if (stopped) return;
    const dt = last < 0 ? 0 : Math.min(time - last, 100);
    last = time;
    // Quick to rise, slow to fall, so it does not flicker.
    const raw = read(time);
    const tau = raw > smooth ? 40 : 160;
    smooth += (raw - smooth) * (1 - Math.exp(-dt / tau));
    acc += dt;
    const keep = capacity() + 3;
    while (acc >= STEP_MS) {
      acc -= STEP_MS;
      history.unshift(smooth);
    }
    if (history.length > keep) history.length = keep;
    draw({ levels: history, phase: acc / STEP_MS });
    handle = env.requestAnimationFrame(tick);
  }

  if (microphone) void open();
  else simulated = true;
  handle = env.requestAnimationFrame(tick);

  return () => {
    stopped = true;
    env.cancelAnimationFrame(handle);
    release();
  };
}
