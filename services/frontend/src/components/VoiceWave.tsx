import { useEffect, useRef } from "react";

import { barRects, BAR_PITCH, BAR_WIDTH, browserVoiceEnv, startVoiceWave, type WaveFrame } from "../lib/voice-wave";
import styles from "./Composer.module.css";

/**
 * Paints one frame: thin rounded bars, vertically centred, in the wrapper's text colour (--harbor).
 * The size comes from the wrapper, which the layout decides. The canvas fills it from outside the flow,
 * so the pixels we set on it (css size times the pixel ratio) can never change the layout.
 */
function paint(wrapper: HTMLElement, canvas: HTMLCanvasElement, frame: WaveFrame) {
  const ratio = window.devicePixelRatio || 1;
  const width = wrapper.clientWidth;
  const height = wrapper.clientHeight;
  const pixelsWide = Math.round(width * ratio);
  const pixelsHigh = Math.round(height * ratio);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  const style = getComputedStyle(wrapper);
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
  const wrapper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const box = wrapper.current;
    const element = canvas.current;
    if (!box || !element) return;
    return startVoiceWave({
      env: browserVoiceEnv(),
      capacity: () => Math.ceil(box.clientWidth / BAR_PITCH) + 3,
      draw: (frame) => paint(box, element, frame),
    });
  }, []);
  return (
    <div ref={wrapper} className={styles.wave} aria-hidden="true">
      <canvas ref={canvas} className={styles.canvas} />
    </div>
  );
}
