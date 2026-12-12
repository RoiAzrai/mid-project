import { useEffect, useRef } from "react";

import { barRects, BAR_PITCH, BAR_WIDTH, browserVoiceEnv, startVoiceWave, type WaveFrame } from "../lib/voice-wave";
import styles from "./Composer.module.css";

/** Paints one frame: thin rounded bars, vertically centred, in the canvas's own text colour (--harbor). */
function paint(canvas: HTMLCanvasElement, frame: WaveFrame) {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  const style = getComputedStyle(canvas);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = style.color;
  for (const bar of barRects(frame, width, height, style.direction === "rtl")) {
    const top = (height - bar.height) / 2;
    context.beginPath();
    context.roundRect(bar.x, top, BAR_WIDTH, bar.height, BAR_WIDTH / 2);
    context.fill();
  }
}

/** The live sound strip. It lives only while the recording row is shown: leaving the row stops it and frees the microphone. */
export function VoiceWave() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    return startVoiceWave({
      env: browserVoiceEnv(),
      capacity: () => Math.ceil(element.clientWidth / BAR_PITCH) + 3,
      draw: (frame) => paint(element, frame),
    });
  }, []);
  return <canvas ref={canvas} className={styles.wave} aria-hidden="true" />;
}
