import { describe, expect, it, vi } from "vitest";

import { followVisualViewport, VIEWPORT_HEIGHT } from "./viewport";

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
