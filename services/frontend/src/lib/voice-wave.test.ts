// The sound strip: the level drives the bars, and every stop path frees the microphone.
// getUserMedia, AudioContext and AnalyserNode are fakes; the animation frame is stepped by hand.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { BAR_PITCH, BAR_WIDTH, barRects, isAndroid, rmsToLevel, simulatedLevel, startVoiceWave, STEP_MS, stillLevels, type VoiceEnv, type WaveFrame } from "./voice-wave";

class FakeTrack {
  stopped = 0;
  stop() {
    this.stopped++;
  }
}
class FakeStream {
  tracks = [new FakeTrack(), new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
}
class FakeAnalyser {
  fftSize = 0;
  /** What the "microphone" says now: a constant sample value, so RMS is that value. */
  static sample = 0;
  getFloatTimeDomainData(buffer: Float32Array) {
    buffer.fill(FakeAnalyser.sample);
  }
  connect() {}
}
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = "running";
  closed = 0;
  analyser = new FakeAnalyser();
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createAnalyser() {
    return this.analyser;
  }
  createMediaStreamSource() {
    return { connect: (node: FakeAnalyser) => node.connect() };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.closed++;
    this.state = "closed";
    return Promise.resolve();
  }
}

function setup(over: Partial<VoiceEnv> = {}, microphone = true) {
  FakeAudioContext.instances = [];
  FakeAnalyser.sample = 0;
  const stream = new FakeStream();
  const getUserMedia = vi.fn(async () => stream as unknown as MediaStream);
  let callback: ((time: number) => void) | null = null;
  let now = 0;
  let nextHandle = 1;
  const cancelled: number[] = [];
  const env: VoiceEnv = {
    getUserMedia,
    AudioContext: FakeAudioContext as unknown as typeof AudioContext,
    requestAnimationFrame: (next) => {
      callback = next;
      return nextHandle++;
    },
    cancelAnimationFrame: (handle) => {
      cancelled.push(handle);
      callback = null;
    },
    reducedMotion: false,
    ...over,
  };
  const frames: WaveFrame[] = [];
  const draw = vi.fn((frame: WaveFrame) => frames.push({ levels: [...frame.levels], phase: frame.phase }));
  const stop = startVoiceWave({ env, capacity: () => 100, draw, microphone });
  /** One animation frame every `ms`. */
  const step = (ms = 16) => {
    now += ms;
    callback?.(now);
  };
  const run = (ms: number) => {
    for (let spent = 0; spent < ms; spent += 16) step(16);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { env, stream, getUserMedia, stop, step, run, settle, frames, draw, cancelled, pending: () => callback !== null };
}

describe("the level drives the bars", () => {
  it("asks for the microphone with echo cancellation and noise suppression", async () => {
    const { getUserMedia, settle } = setup();
    await settle();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true } });
  });

  it("test_quiet_room_gives_silence_and_loud_speech_gives_tall_bars", async () => {
    const wave = setup();
    await wave.settle();
    FakeAnalyser.sample = 0.004; // room noise
    wave.run(400);
    const quiet = wave.frames[wave.frames.length - 1];
    expect(Math.max(...quiet.levels)).toBeLessThan(0.05);
    FakeAnalyser.sample = 0.2; // speech
    wave.run(600);
    const loud = wave.frames[wave.frames.length - 1];
    expect(loud.levels[0]).toBeGreaterThan(0.8);
    expect(loud.levels[0]).toBeGreaterThan(quiet.levels[0] * 10);
    // The older bars still show the quiet part: the history scrolls.
    expect(loud.levels[loud.levels.length - 1]).toBeLessThan(0.1);
  });

  it("smooths: a sudden shout does not reach full height in one step, and falls slowly", async () => {
    const wave = setup();
    await wave.settle();
    wave.run(200);
    FakeAnalyser.sample = 0.3;
    wave.step(16);
    const first = wave.frames[wave.frames.length - 1];
    wave.run(STEP_MS);
    const rising = wave.frames[wave.frames.length - 1];
    expect(Math.max(...first.levels, 0)).toBeLessThan(1);
    FakeAnalyser.sample = 0;
    wave.run(100);
    const falling = wave.frames[wave.frames.length - 1];
    expect(falling.levels[0]).toBeGreaterThan(0); // not an instant drop
    expect(falling.levels[0]).toBeLessThan(rising.levels[0]);
  });

  it("adds a bar every step, keeps a bounded history and slides between steps", async () => {
    const wave = setup();
    await wave.settle();
    wave.run(STEP_MS * 4);
    const early = wave.frames[wave.frames.length - 1];
    expect(early.levels.length).toBeGreaterThanOrEqual(3);
    wave.run(STEP_MS * 400);
    expect(wave.frames[wave.frames.length - 1].levels.length).toBeLessThanOrEqual(103);
    const phases = new Set(wave.frames.slice(-10).map((frame) => frame.phase.toFixed(2)));
    expect(phases.size).toBeGreaterThan(1);
  });

  it("maps room noise to nothing and speech to a clear height", () => {
    expect(rmsToLevel(0)).toBe(0);
    expect(rmsToLevel(0.01)).toBe(0);
    expect(rmsToLevel(0.1)).toBeGreaterThan(0.5);
    expect(rmsToLevel(5)).toBe(1);
  });
});

describe("the bars", () => {
  const frame = (levels: number[], phase = 0): WaveFrame => ({ levels, phase });

  it("are 2px wide with a 3px gap, centred by the painter, and silence is a dot", () => {
    expect([BAR_WIDTH, BAR_PITCH - BAR_WIDTH]).toEqual([2, 3]);
    const bars = barRects(frame([]), 500, 32, true);
    expect(bars.every((bar) => bar.height === BAR_WIDTH)).toBe(true);
    expect(bars.length).toBeGreaterThanOrEqual(100); // dense: the row is full
  });

  it("test_newest_bar_is_next_to_the_done_button_and_older_ones_move_toward_cancel", () => {
    // Right-to-left: done is on the left, cancel on the right.
    const rtl = barRects(frame([1, 0.5, 0.2]), 500, 32, true);
    expect(rtl[0].x).toBeLessThan(rtl[1].x);
    expect(rtl[1].x).toBeLessThan(rtl[2].x);
    expect(rtl[0].x).toBe(0);
    expect(rtl[0].height).toBe(32);
    // Left-to-right: done is on the right.
    const ltr = barRects(frame([1, 0.5, 0.2]), 500, 32, false);
    expect(ltr[0].x).toBeGreaterThan(ltr[1].x);
    expect(ltr[0].x).toBe(500 - BAR_WIDTH);
  });

  it("slides by a fraction of a pitch between steps", () => {
    const a = barRects(frame([1], 0), 500, 32, true)[0];
    const b = barRects(frame([1], 0.5), 500, 32, true)[0];
    expect(b.x - a.x).toBeCloseTo(BAR_PITCH / 2);
  });

  it("does not draw bars outside the strip", () => {
    const bars = barRects(frame([]), 100, 32, true);
    expect(bars.every((bar) => bar.x >= -BAR_WIDTH && bar.x <= 100)).toBe(true);
  });
});

describe("everything is freed", () => {
  it("test_stop_frees_tracks_context_and_the_frame", async () => {
    const wave = setup();
    await wave.settle();
    wave.run(100);
    wave.stop();
    expect(wave.stream.tracks.map((track) => track.stopped)).toEqual([1, 1]);
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeAudioContext.instances[0].closed).toBe(1);
    expect(wave.cancelled.length).toBe(1);
    expect(wave.pending()).toBe(false);
    const drawn = wave.draw.mock.calls.length;
    wave.step(16);
    expect(wave.draw.mock.calls.length).toBe(drawn); // nothing paints after the stop
  });

  it("test_stop_before_the_permission_answer_still_frees_the_stream", async () => {
    let answer!: (stream: MediaStream) => void;
    const wave = setup({ getUserMedia: () => new Promise<MediaStream>((resolve) => (answer = resolve)) });
    wave.stop();
    const late = new FakeStream();
    answer(late as unknown as MediaStream);
    await wave.settle();
    expect(late.tracks.map((track) => track.stopped)).toEqual([1, 1]);
    expect(FakeAudioContext.instances).toHaveLength(0); // never even opened
  });

  it("can be stopped twice", async () => {
    const wave = setup();
    await wave.settle();
    wave.stop();
    wave.stop();
    expect(FakeAudioContext.instances[0].closed).toBe(1);
  });

  it("test_every_stop_path_goes_through_the_row_unmounting", () => {
    // V, X, send, a chip, leaving the page and waiting all end `listening`, which removes the row and its wave.
    const source = readFileSync(new URL("../components/VoiceWave.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/return startVoiceWave\(/); // the effect returns the stop function: it is the cleanup
    const composer = readFileSync(new URL("../components/Composer.tsx", import.meta.url), "utf8");
    expect(composer).toMatch(/\{listening \? \([\s\S]*<VoiceWave live=\{dictation\.audioStarted\} \/>/);
  });
});

describe("when the microphone is not available", () => {
  it("test_rejected_permission_falls_back_to_a_smooth_wave_without_an_error", async () => {
    const wave = setup({ getUserMedia: () => Promise.reject(new Error("NotAllowedError raw text")) });
    await wave.settle();
    wave.run(2000);
    const levels = wave.frames[wave.frames.length - 1].levels;
    expect(Math.max(...levels)).toBeGreaterThan(0.2); // it moves
    expect(new Set(levels.map((level) => level.toFixed(2))).size).toBeGreaterThan(5); // and it is not flat
    expect(wave.pending()).toBe(true); // the loop keeps going
    for (let at = 1; at < levels.length; at++) expect(Math.abs(levels[at] - levels[at - 1])).toBeLessThan(0.25); // smooth
  });

  it("falls back when the browser has no getUserMedia or no AudioContext", async () => {
    for (const over of [{ getUserMedia: undefined }, { AudioContext: undefined }]) {
      const wave = setup(over);
      await wave.settle();
      wave.run(2000);
      expect(Math.max(...wave.frames[wave.frames.length - 1].levels)).toBeGreaterThan(0.2);
      wave.stop();
    }
  });

  it("frees a stream that was opened when the audio context then fails", async () => {
    const wave = setup({
      AudioContext: class {
        constructor() {
          throw new Error("no audio");
        }
      } as unknown as typeof AudioContext,
    });
    await wave.settle();
    expect(wave.stream.tracks.map((track) => track.stopped)).toEqual([1, 1]);
    wave.run(1000);
    expect(Math.max(...wave.frames[wave.frames.length - 1].levels)).toBeGreaterThan(0.1);
  });

  it("shows silence (dots) while the permission is still pending", () => {
    const wave = setup({ getUserMedia: () => new Promise<MediaStream>(() => {}) });
    wave.run(500);
    expect(Math.max(...wave.frames[wave.frames.length - 1].levels)).toBe(0);
  });

  it("the made-up wave stays between 0 and 1", () => {
    for (let t = 0; t < 60000; t += 137) {
      const level = simulatedLevel(t);
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(1);
    }
  });
});

describe("prefers-reduced-motion", () => {
  it("test_reduced_motion_paints_static_small_bars_once_and_opens_no_microphone", async () => {
    const wave = setup({ reducedMotion: true });
    await wave.settle();
    expect(wave.getUserMedia).not.toHaveBeenCalled();
    expect(wave.pending()).toBe(false); // no frame loop
    expect(wave.draw).toHaveBeenCalledTimes(1);
    const { levels } = wave.frames[0];
    expect(levels).toHaveLength(100);
    expect(Math.max(...levels)).toBeLessThan(0.3); // small
    expect(new Set(levels.map((level) => level.toFixed(2))).size).toBeGreaterThan(2); // varied
    expect(stillLevels(3)).toHaveLength(3);
    wave.stop();
  });
});

describe("no second microphone stream where the recognition needs the microphone", () => {
  it("test_android_is_found_by_its_user_agent", () => {
    expect(isAndroid("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36")).toBe(true);
    expect(isAndroid("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36")).toBe(false);
    expect(isAndroid("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1")).toBe(false);
  });

  it("test_without_the_microphone_no_stream_is_opened_and_a_made_up_wave_moves", async () => {
    const wave = setup({}, false);
    await wave.settle();
    expect(wave.getUserMedia).not.toHaveBeenCalled();
    expect(FakeAudioContext.instances).toHaveLength(0);
    wave.run(600);
    expect(Math.max(...wave.frames[wave.frames.length - 1].levels)).toBeGreaterThan(0.05);
    wave.stop();
    expect(wave.pending()).toBe(false);
  });

  it("test_the_voice_wave_component_opens_the_microphone_only_when_live_and_not_on_android", () => {
    const source = readFileSync(new URL("../components/VoiceWave.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/microphone: live && !isAndroid\(navigator\.userAgent\)/);
    const composer = readFileSync(new URL("../components/Composer.tsx", import.meta.url), "utf8");
    expect(composer).toMatch(/<VoiceWave live=\{dictation\.audioStarted\} \/>/);
  });
});
