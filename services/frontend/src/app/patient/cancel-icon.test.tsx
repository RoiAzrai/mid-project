// The cancel icon in an appointment's row still goes through the same two steps.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { mount, settle, textOf } from "../../test/mini-react";

const token = signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS);
const refresh = vi.fn();
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../test/mini-react")).hooks }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));

const { CancelControl } = await import("./UpcomingAppointments");

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const NAME = "ביטול התור: יום ג׳, 09:00"; // the appointment is named, so rows can be told apart

describe("the cancel icon button", () => {
  const view = () => mount(<CancelControl slotId="s1" when="יום ג׳, 09:00" iconOnly />);

  it("is named, titled and has no visible text", () => {
    const button = view().find(NAME)!;
    expect(button.props.title).toBe(NAME);
    expect(textOf(button)).toBe("");
    expect(String(button.props.className)).toMatch(/danger/);
  });

  // Named: one click never cancels; the confirmation with "השארת התור" comes first.
  it("test_icon_cancel_asks_first_and_cancels_only_on_the_second_step", async () => {
    const screen = view();
    screen.click(NAME);
    expect(screen.text()).toContain("לבטל את התור?");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.find("השארת התור")).toBeDefined();
    // A real secondary button, same shape as the yes button, not an underlined text link.
    expect(String(screen.find("השארת התור")!.props.className)).toMatch(/secondary/);
    expect(String(screen.find("השארת התור")!.props.className)).not.toMatch(/quiet/);
    screen.click("השארת התור");
    expect(screen.text()).not.toContain("לבטל את התור?");
    expect(fetchMock).not.toHaveBeenCalled();
    screen.click(NAME);
    screen.click("כן, לבטל את התור");
    await settle();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalled();
  });

  it("keeps the text button for the booking screen's own use", () => {
    const screen = mount(<CancelControl slotId="s1" when="יום ג׳, 09:00" />);
    expect(textOf(screen.find("ביטול התור: יום ג׳, 09:00")!)).toBe("ביטול התור");
  });
});
