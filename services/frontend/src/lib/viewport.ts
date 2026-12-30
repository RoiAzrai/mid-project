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

/** Where the seen part of the page starts, and how much of the page's bottom a keyboard hides. */
export const VISIBLE_TOP = "--visible-top";
export const HIDDEN_BELOW = "--hidden-below";

type Area = Pick<Window, "innerHeight"> & {
  visualViewport?: Pick<VisualViewport, "height" | "offsetTop" | "scale" | "addEventListener" | "removeEventListener"> | null;
};

/** For a window that floats over a page: as followVisualViewport, but the page behind is never scrolled. */
export function followVisibleArea(view: Area, root: { style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty"> }): () => void {
  const visual = view.visualViewport;
  if (!visual) return () => {};
  const update = () => {
    // A pinch zoom shows a part of the page too, and the window stays as it is.
    const zoomed = visual.scale > 1.01;
    const top = zoomed ? 0 : Math.max(0, Math.round(visual.offsetTop));
    const hidden = zoomed ? 0 : Math.max(0, Math.round(view.innerHeight - visual.offsetTop - visual.height));
    root.style.setProperty(VISIBLE_TOP, `${top}px`);
    root.style.setProperty(HIDDEN_BELOW, `${hidden}px`);
  };
  update();
  visual.addEventListener("resize", update);
  visual.addEventListener("scroll", update);
  return () => {
    visual.removeEventListener("resize", update);
    visual.removeEventListener("scroll", update);
    root.style.removeProperty(VISIBLE_TOP);
    root.style.removeProperty(HIDDEN_BELOW);
  };
}
