import { describe, expect, it, vi } from "vitest";

import { followVisibleArea, followVisualViewport, HIDDEN_BELOW, VIEWPORT_HEIGHT, VISIBLE_TOP } from "./viewport";

describe("the visible height", () => {
  const setup = () => {
    let resized = () => {};
    const visual = {
      height: 700,
      scale: 1,
      addEventListener: vi.fn((_: string, listener: unknown) => (resized = listener as () => void)),
      removeEventListener: vi.fn(),
    };
    const style = { setProperty: vi.fn(), removeProperty: vi.fn(() => "") };
    const scrollTo = vi.fn();
    const stop = followVisualViewport({ visualViewport: visual, scrollTo }, { style });
    return { visual, style, scrollTo, stop, resize: () => resized() };
  };

  it("follows the keyboard and removes its property on leaving", () => {
    const { visual, style, stop, resize } = setup();
    visual.height = 420;
    resize();
    expect(style.setProperty).toHaveBeenLastCalledWith(VIEWPORT_HEIGHT, "420px");
    stop();
    expect(style.removeProperty).toHaveBeenCalledWith(VIEWPORT_HEIGHT);
    expect(visual.removeEventListener).toHaveBeenCalled();
  });

  it("does not shrink or move the chat on a pinch zoom", () => {
    const { visual, style, scrollTo, resize } = setup();
    scrollTo.mockClear();
    visual.height = 350;
    visual.scale = 2;
    resize();
    expect(style.setProperty).toHaveBeenLastCalledWith(VIEWPORT_HEIGHT, "700px");
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("does nothing in a browser without visualViewport", () => {
    const style = { setProperty: vi.fn(), removeProperty: vi.fn(() => "") };
    followVisualViewport({ scrollTo: vi.fn() }, { style })();
    expect(style.setProperty).not.toHaveBeenCalled();
  });
});

describe("the visible area, for a window that floats over a page", () => {
  const setup = () => {
    const listeners: Record<string, () => void> = {};
    const visual = {
      height: 800,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, listener: unknown) => void (listeners[type] = listener as () => void)),
      removeEventListener: vi.fn(),
    };
    const values = new Map<string, string>();
    const style = { setProperty: (k: string, v: string | null) => void values.set(k, v!), removeProperty: (k: string) => (values.delete(k), "") };
    const stop = followVisibleArea({ innerHeight: 800, visualViewport: visual }, { style });
    return { visual, values, listeners, stop };
  };

  it("says how much the keyboard hides, and where the seen part starts", () => {
    const { visual, values, listeners, stop } = setup();
    expect([values.get(VISIBLE_TOP), values.get(HIDDEN_BELOW)]).toEqual(["0px", "0px"]);
    visual.height = 450;
    listeners.resize();
    expect([values.get(VISIBLE_TOP), values.get(HIDDEN_BELOW)]).toEqual(["0px", "350px"]);
    visual.offsetTop = 100; // iOS moves the seen part to the focused field
    listeners.scroll();
    expect([values.get(VISIBLE_TOP), values.get(HIDDEN_BELOW)]).toEqual(["100px", "250px"]);
    stop();
    expect(values.size).toBe(0);
    expect(visual.removeEventListener).toHaveBeenCalledTimes(2);
  });

  it("is not changed by a pinch zoom", () => {
    const { visual, values, listeners } = setup();
    Object.assign(visual, { height: 400, scale: 2, offsetTop: 90 });
    listeners.resize();
    expect([values.get(VISIBLE_TOP), values.get(HIDDEN_BELOW)]).toEqual(["0px", "0px"]);
  });

  it("does nothing in a browser without visualViewport", () => {
    const style = { setProperty: vi.fn(), removeProperty: vi.fn(() => "") };
    followVisibleArea({ innerHeight: 800 }, { style })();
    expect(style.setProperty).not.toHaveBeenCalled();
  });
});
