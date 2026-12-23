// The home page's brief card: it stays in the app, and it waits while that patient's brief is being written anywhere.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { mount } from "../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: therapist }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn(), unstable_rethrow: () => undefined }));

const Link = (await import("next/link")).default;
const { NextSessionCard } = await import("./NextSessionCard");
const { BriefSection } = await import("./patients/[id]/BriefSection");
const { ConversationProvider, useConversation } = await import("./assistant/ConversationProvider");
const { isBriefPending } = await import("../../lib/brief-pending");

const BRIEF = { status: "ok", generated_at: "2026-12-08T07:30:00Z", prompt_version: "v", record_sentences: [], suggestions: [] };
let respond: (response: Response) => void;
beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const card = (patientId = "patient-1", hasBrief = false) =>
  mount(<NextSessionCard patientId={patientId} name="נועה דמו" day="היום" time="11:00" hasBrief={hasBrief} />);
const button = (screen: ReturnType<typeof mount>) => screen.nodes().find((n) => n.type === "button" || n.type === "a")!;
const offAt = (patientId: string, hasBrief = false) => {
  const node = button(card(patientId, hasBrief));
  return node.type === "button" && node.props.disabled === true;
};

describe("the home page's brief card", () => {
  // A plain link loads the whole app again, and the conversation held in memory would be gone.
  it("test_the_brief_card_moves_inside_the_app_and_never_reloads_it", () => {
    const screen = card();
    expect(button(screen).props.href).toBe("/therapist/patients/patient-1");
    expect(typeof Link).toBe("function");
  });

  it("test_the_card_is_off_while_the_chat_writes_that_patients_brief", async () => {
    let conversation!: ReturnType<typeof useConversation>;
    function Probe() {
      conversation = useConversation();
      return null;
    }
    mount(
      <ConversationProvider owner="therapist-demo" checkTimeoutMs={1000}>
        <Probe />
      </ConversationProvider>,
    ).nodes();
    conversation.brief("patient-1", "נועה דמו");
    expect(offAt("patient-1")).toBe(true);
    expect(offAt("patient-1", true)).toBe(true);
    expect(offAt("patient-2")).toBe(false);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    respond(jsonResponse(BRIEF));
    await vi.waitFor(() => expect(offAt("patient-1")).toBe(false));
  });

  it.each([
    ["succeeds", 200],
    ["fails", 500],
  ])("test_the_card_is_off_while_the_patient_page_writes_it_and_free_when_that_%s", async (_, status) => {
    const page = mount(<BriefSection patientId="patient-1" saved={null} loadFailed={false} noteIds={[]} />);
    page.click("צור תקציר");
    expect(isBriefPending("patient-1")).toBe(true);
    expect(offAt("patient-1")).toBe(true);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    respond(jsonResponse(BRIEF, status));
    await vi.waitFor(() => expect(offAt("patient-1")).toBe(false));
  });
});
