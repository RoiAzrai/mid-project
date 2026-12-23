// The login page starts clean: what the last session handed to the chat is gone. Only the effect is under test.
import { expect, it, vi } from "vitest";

import { flushEffects, mount } from "../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
  useActionState: () => [{}, () => {}],
}));
vi.mock("./actions", () => ({ login: async () => ({}) }));
vi.mock("../../components/SubmitButton", () => ({ SubmitButton: () => null }));
const { LoginForm } = await import("./LoginForm");
const { putHandoff, putSwitched } = await import("../../lib/assistant-handoff");

it("test_the_login_page_clears_the_message_handed_to_the_chat", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  putHandoff("שאלה של א", "therapist-a");
  putSwitched();
  expect(store.size).toBe(2);
  mount(<LoginForm />).nodes();
  flushEffects();
  expect(store.size).toBe(0);
  vi.unstubAllGlobals();
});
