// A very small renderer for click tests, because the project has no DOM test library. A test mocks
// "react" with `hooks`, then renders a client component, calls the onClick of a button and renders
// again. State is kept per place in the tree and key, as React does. Effects run on flushEffects().
// Types only from "react": a runtime import here would be a cycle with the mock that uses `hooks`.
import type { ReactElement, ReactNode } from "react";

const Fragment = Symbol.for("react.fragment");
const isValidElement = (value: unknown): value is ReactElement<Props> =>
  typeof value === "object" && value !== null && "$$typeof" in value;

type Props = Record<string, unknown> & { children?: ReactNode };
export type Node = { type: string; props: Props; children: (Node | string)[] };

let store = new Map<string, unknown[]>();
let slots: unknown[] = [];
let index = 0;
let running: Promise<unknown>[] = [];
type Effect = () => void | (() => void);
let effects: Effect[] = [];
let mounted: { effect: Effect; cleanup: void | (() => void) }[] = [];

function useState<T>(initial: T) {
  const own = slots;
  const at = index++;
  // As React does, a function is the initializer: it is called once.
  if (!(at in own)) own[at] = typeof initial === "function" ? (initial as () => T)() : initial;
  const set = (next: T | ((previous: T) => T)) => {
    own[at] = typeof next === "function" ? (next as (previous: T) => T)(own[at] as T) : next;
  };
  return [own[at] as T, set] as const;
}

// Context: the value of the nearest provider being expanded, else the context's default.
type Context = { $$typeof: symbol; _currentValue: unknown };
const CONTEXT = Symbol.for("react.context");
const provided = new Map<Context, unknown[]>();
/** React's own useContext, for a static render by react-dom in the same test file. Set by that file. */
export const outside: { useContext?: (context: never) => unknown } = {};

export const hooks = {
  useState,
  useContext(context: Context) {
    const values = provided.get(context);
    if (values?.length) return values[values.length - 1];
    return outside.useContext ? outside.useContext(context as never) : context._currentValue;
  },
  // Every query renders again, so reading the store is enough.
  useSyncExternalStore<T>(_subscribe: unknown, getSnapshot: () => T) {
    return getSnapshot();
  },
  useRef<T>(initial: T) {
    return useState({ current: initial })[0];
  },
  // Runs on flushEffects(), once per place in the tree (the dependencies are not read).
  useEffect(effect: Effect) {
    const [ran, setRan] = useState(false);
    if (ran) return;
    setRan(true);
    effects.push(effect);
  },
  useTransition() {
    const [pending, setPending] = useState(false);
    const start = (work: () => Promise<void>) => {
      setPending(true);
      running.push(work().finally(() => setPending(false)));
    };
    return [pending, start] as const;
  },
};

/** Run the effects the last render left, as the browser does after a mount. */
export function flushEffects() {
  const pending = effects;
  effects = [];
  for (const effect of pending) mounted.push({ effect, cleanup: effect() });
}

/** The tree is gone: every effect that ran is cleaned up. */
export function unmount() {
  const gone = mounted;
  mounted = [];
  for (const { cleanup } of gone) cleanup?.();
}

/** What strict mode does right after a mount: each cleanup, then each effect again, at once. */
export function strictRemount() {
  const again = mounted;
  unmount();
  effects = again.map(({ effect }) => effect);
  flushEffects();
}

/** Wait for every transition a click started. */
export async function settle() {
  await Promise.all(running);
  running = [];
}

function expand(element: ReactNode, path: string): (Node | string)[] {
  if (typeof element === "string" || typeof element === "number") return [String(element)];
  if (Array.isArray(element)) return element.flatMap((child, i) => expand(child, `${path}.${isValidElement(child) && child.key !== null ? child.key : i}`));
  if (!isValidElement(element)) return [];
  const { type, props } = element;
  if ((type as unknown) === Fragment) return expand(props.children, path);
  if ((type as unknown as Context).$$typeof === CONTEXT) {
    const context = type as unknown as Context;
    const values = provided.get(context) ?? provided.set(context, []).get(context)!;
    values.push(props.value);
    try {
      return expand(props.children, `${path}/context`);
    } finally {
      values.pop();
    }
  }
  if (typeof type === "string") return [{ type, props, children: expand(props.children, `${path}>${type}`) }];
  const own = `${path}/${(type as { name: string }).name}:${element.key ?? ""}`;
  if (!store.has(own)) store.set(own, []);
  slots = store.get(own)!;
  index = 0;
  return expand((type as (p: Props) => ReactNode)(props), own);
}

const all = (nodes: (Node | string)[]): Node[] => nodes.flatMap((n) => (typeof n === "string" ? [] : [n, ...all(n.children)]));
export const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

/** A mounted component. Every query renders again, so it sees the latest state. */
export function mount(element: ReactNode) {
  store = new Map();
  running = [];
  effects = [];
  mounted = [];
  const nodes = () => all(expand(element, "root"));
  const buttons = () => nodes().filter((n) => n.type === "button");
  /** The button with this accessible name: its aria-label, else its text. */
  const find = (name: string | RegExp) =>
    buttons().find((n) => {
      const label = (n.props["aria-label"] as string | undefined) ?? textOf(n);
      return typeof name === "string" ? label === name : name.test(label);
    });
  return {
    nodes,
    find,
    text: () => expand(element, "root").map(textOf).join(""),
    click(name: string | RegExp) {
      const button = find(name);
      if (!button) throw new Error(`no button ${name}`);
      if (button.props.disabled) throw new Error(`button ${name} is disabled`);
      (button.props.onClick as () => void)();
    },
  };
}
