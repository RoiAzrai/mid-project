// The unfinished sign-ins kept in this server's memory: the size limit, and one store for the whole process.
import { beforeEach, expect, it, vi } from "vitest";

import { COGNITO_ENV, makeCookieJar } from "../test/cognito";

const { jar, api } = makeCookieJar();
vi.mock("next/headers", () => ({ cookies: async () => api }));

const { MAX_STEPS, MAX_STEPS_PER_USER, readLoginStep, saveLoginStep } = await import("./login-step");

const STEP = "__Host-tb_login";
const step = (typed: string) => ({ challenge: "SOFTWARE_TOKEN_MFA", username: typed, typed, session: "s" }) as const;
/** Each save is another browser: it holds no cookie yet. */
async function save(typed: string): Promise<string> {
  jar.clear();
  await saveLoginStep(step(typed));
  return jar.get(STEP)!.value;
}
async function read(id: string) {
  jar.set(STEP, { name: STEP, value: id });
  return readLoginStep();
}

beforeEach(() => {
  for (const [key, value] of Object.entries(COGNITO_ENV)) vi.stubEnv(key, value);
});

it("drops expired steps first, and then the oldest", async () => {
  const time = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  const oldest = await save("oldest");
  time.mockReturnValue(1_000_000 + 60_000);
  const second = await save("second");
  for (let i = 2; i < MAX_STEPS; i++) await save(`user-${i}`);

  await save("new"); // full, and nothing has expired
  expect(await read(oldest)).toBe("expired");
  expect(await read(second)).toMatchObject({ typed: "second" });

  time.mockReturnValue(1_000_000 + 15 * 60_000 + 1);
  const third = await save("third"); // pushes out "second", which has a minute left
  expect(await read(second)).toBe("expired");
  time.mockReturnValue(1_000_000 + 16 * 60_000 + 1); // all but the last two are over
  await save("fourth");
  await save("fifth");
  expect(await read(third)).toMatchObject({ typed: "third" });
  time.mockRestore();
});

// Named: one account, however it is typed, cannot push out the sign-ins of others.
it("test_one_user_keeps_only_a_few_steps", async () => {
  const other = await save("honest");
  const own: string[] = [];
  for (let i = 0; i < MAX_STEPS; i++) own.push(await save(i % 2 ? "flood" : "FLOOD"));
  expect(await read(other)).toMatchObject({ typed: "honest" });
  const alive = [];
  for (const id of own) if ((await read(id)) !== "expired") alive.push(id);
  expect(alive).toEqual(own.slice(-MAX_STEPS_PER_USER));
});

// Next builds the login page and its actions apart, each with its own copy of this module.
it("is one store for every copy of the module", async () => {
  const id = await save("demo");
  vi.resetModules();
  const copy = await import("./login-step");
  expect(copy.readLoginStep).not.toBe(readLoginStep);
  jar.set(STEP, { name: STEP, value: id });
  expect(await copy.readLoginStep()).toMatchObject({ typed: "demo" });
});
