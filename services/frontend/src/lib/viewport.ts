// The height that can be seen, for the chat window. A phone keyboard covers the page without making it
// shorter (iOS Safari), so CSS alone cannot keep the composer above it. Browser only.

export const VIEWPORT_HEIGHT = "--viewport-height";

type View = Pick<Window, "scrollTo"> & {
  visualViewport?: Pick<VisualViewport, "height" | "scale" | "addEventListener" | "removeEventListener"> | null;
};

/** Keeps the visible height on `root` until the returned function is called. */
export function followVisualViewport(view: View, root: { style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty"> }): () => void {
  const visual = view.visualViewport;
  if (!visual) return () => {};
  const update = () => {
    // Times the scale: a pinch zoom must not shrink the chat.
    root.style.setProperty(VIEWPORT_HEIGHT, `${Math.round(visual.height * visual.scale)}px`);
    // iOS scrolls the page up to show the focused field; the chat already fits, so put it back.
    if (visual.scale === 1) view.scrollTo(0, 0);
  };
  update();
  visual.addEventListener("resize", update);
  return () => {
    visual.removeEventListener("resize", update);
    root.style.removeProperty(VIEWPORT_HEIGHT);
  };
}
