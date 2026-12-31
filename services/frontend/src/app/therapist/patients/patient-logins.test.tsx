// The "כניסה למערכת" card, the shown-once password and the add-patient form (AUTH_MODE=cognito only).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reloadHeld } from "../../../lib/version-reload";
import { flushEffects, mount, settle, textOf, unmount } from "../../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../test/mini-react")).hooks,
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next/link", () => ({ default: "a" }));
const actions = { addPatientAction: vi.fn(), createLoginAction: vi.fn(), resetLoginAction: vi.fn() };
vi.mock("./login-actions", () => actions);

const { LoginCard } = await import("./[id]/LoginCard");
const { AddPatient } = await import("./AddPatient");

const PASSWORD = "Kq7m-2xPt-9hvR";
const OK = { ok: true, login: { username: "p-k7m2qx", password: PASSWORD } };
const NONE = { status: "none", username: null } as const;
const ACTIVE = { status: "active", username: "p-k7m2qx" } as const;
const card = (login: Parameters<typeof LoginCard>[0]["login"]) => mount(<LoginCard patientId="patient-1" login={login} />);
type Screen = ReturnType<typeof mount>;
const dialog = (screen: Screen) => screen.nodes().find((n) => n.type === "dialog");
const writeText = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
});
afterEach(() => vi.unstubAllGlobals());

describe("the login card", () => {
  it("without a login says so and offers only to create one", () => {
    const screen = card(NONE);
    expect(screen.text()).toContain("כניסה למערכת");
    expect(screen.text()).toContain("אין כניסה");
    expect(screen.find("יצירת כניסה")).toBeDefined();
    expect(screen.find("איפוס כניסה")).toBeUndefined();
  });

  it.each([
    ["pending", "ממתינה לכניסה ראשונה"],
    ["active", "פעילה"],
  ] as const)("%s: shows the username and the status, and offers only a reset", (status, words) => {
    const screen = card({ status, username: "p-k7m2qx" });
    expect(screen.text()).toContain("p-k7m2qx");
    expect(screen.text()).toContain(words);
    expect(screen.find("איפוס כניסה")).toBeDefined();
    expect(screen.find("יצירת כניסה")).toBeUndefined();
  });

  it("when the status cannot be read says so and offers nothing", () => {
    const screen = card(null);
    expect(screen.nodes().some((n) => n.props.role === "alert")).toBe(true);
    expect(screen.nodes().filter((n) => n.type === "button")).toEqual([]);
  });

  it("creates a login and shows the password once", async () => {
    actions.createLoginAction.mockResolvedValue(OK);
    const screen = card(NONE);
    screen.click("יצירת כניסה");
    await settle();
    expect(actions.createLoginAction).toHaveBeenCalledWith("patient-1");
    expect(textOf(dialog(screen)!)).toContain("p-k7m2qx");
    expect(textOf(dialog(screen)!)).toContain(PASSWORD);
    screen.click("סגירה");
    expect(dialog(screen)).toBeUndefined();
    expect(screen.text()).not.toContain(PASSWORD);
    expect(refresh).toHaveBeenCalled();
  });

  it("asks before a reset, saying what stops working; going back sends nothing", () => {
    const screen = card(ACTIVE);
    screen.click("איפוס כניסה");
    const text = textOf(dialog(screen)!);
    expect(text).toContain("הסיסמה הנוכחית");
    expect(text).toContain("אפליקציית האימות");
    expect(text).toContain("יפסיקו לפעול");
    expect(text).toContain("מכשיר שכבר מחובר יישאר מחובר עד 4 שעות");
    screen.click("חזרה");
    expect(dialog(screen)).toBeUndefined();
    expect(actions.resetLoginAction).not.toHaveBeenCalled();
  });

  it("after the confirmation resets and shows the new password", async () => {
    actions.resetLoginAction.mockResolvedValue(OK);
    const screen = card(ACTIVE);
    screen.click("איפוס כניסה");
    screen.click("איפוס");
    await settle();
    expect(actions.resetLoginAction).toHaveBeenCalledWith("patient-1");
    expect(textOf(dialog(screen)!)).toContain(PASSWORD);
  });

  it("a failure is an alert with no dialog, and the status is read again", async () => {
    actions.createLoginAction.mockResolvedValue({ ok: false, message: "הודעה קבועה" });
    const screen = card(NONE);
    screen.click("יצירת כניסה");
    await settle();
    expect(textOf(screen.nodes().find((n) => n.props.role === "alert")!)).toBe("הודעה קבועה");
    expect(dialog(screen)).toBeUndefined();
    expect(refresh).toHaveBeenCalled();
  });

  it("copies the password only, and says whether it worked", async () => {
    actions.createLoginAction.mockResolvedValue(OK);
    const screen = card(NONE);
    screen.click("יצירת כניסה");
    await settle();
    writeText.mockResolvedValueOnce(undefined);
    screen.click("העתקת הסיסמה");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(PASSWORD);
    expect(screen.text()).toContain("הסיסמה הועתקה.");
    writeText.mockRejectedValueOnce(new Error("denied"));
    screen.click("העתקת הסיסמה");
    await new Promise((done) => setTimeout(done));
    expect(screen.text()).toContain("ההעתקה לא הצליחה");
  });

  it("Escape does not close the password: it cannot be shown again", async () => {
    actions.createLoginAction.mockResolvedValue(OK);
    const screen = card(NONE);
    screen.click("יצירת כניסה");
    await settle();
    const preventDefault = vi.fn();
    (dialog(screen)!.props.onCancel as (event: unknown) => void)({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(textOf(dialog(screen)!)).toContain(PASSWORD);
  });
});

describe("adding a patient", () => {
  const submit = async (screen: Screen, name = "נועה דמו", gender = "female") => {
    const form = screen.nodes().find((n) => n.type === "form")!;
    const data = new FormData();
    data.set("name", name);
    data.set("gender", gender);
    (form.props.action as (data: FormData) => void)(data);
    await settle();
  };

  it("is a button until it is pressed", () => {
    const screen = mount(<AddPatient />);
    expect(screen.nodes().some((n) => n.type === "form")).toBe(false);
    screen.click("הוספת מטופל/ת");
    expect(screen.nodes().some((n) => n.type === "form")).toBe(true);
  });

  it("sends the name and the gender, then shows the password once", async () => {
    actions.addPatientAction.mockResolvedValue({ ...OK, patientId: "patient-9" });
    const screen = mount(<AddPatient />);
    screen.click("הוספת מטופל/ת");
    await submit(screen);
    expect(actions.addPatientAction).toHaveBeenCalledWith({ name: "נועה דמו", gender: "female" });
    expect(textOf(dialog(screen)!)).toContain(PASSWORD);
    screen.click("סגירה");
    expect(screen.text()).not.toContain(PASSWORD);
    expect(screen.nodes().some((n) => n.type === "form")).toBe(false);
    expect(refresh).toHaveBeenCalled();
  });

  it("with no login says that the patient was added, and links to their page", async () => {
    actions.addPatientAction.mockResolvedValue({ ok: true, patientId: "patient-9", login: null });
    const screen = mount(<AddPatient />);
    screen.click("הוספת מטופל/ת");
    await submit(screen);
    expect(screen.text()).toContain("הכניסה למערכת לא נוצרה");
    expect(screen.nodes().some((n) => n.props.href === "/therapist/patients/patient-9")).toBe(true);
    expect(screen.nodes().some((n) => n.type === "form")).toBe(false); // sending again would add a second patient
    expect(refresh).toHaveBeenCalled();
  });

  it("a failure keeps the form open with a fixed message", async () => {
    actions.addPatientAction.mockResolvedValue({ ok: false, message: "הודעה קבועה" });
    const screen = mount(<AddPatient />);
    screen.click("הוספת מטופל/ת");
    await submit(screen);
    expect(screen.text()).toContain("הודעה קבועה");
    expect(screen.nodes().some((n) => n.type === "form")).toBe(true);
  });
});

// After a deploy an open tab reloads itself (lib/version-reload.ts), and a shown-once password would be lost.
describe("the reload after a deploy", () => {
  const open = {
    card: () => {
      const screen = card(NONE);
      return { screen, act: () => screen.click("יצירת כניסה") };
    },
    form: () => {
      const screen = mount(<AddPatient />);
      screen.click("הוספת מטופל/ת");
      const act = () => (screen.nodes().find((n) => n.type === "form")!.props.action as (data: FormData) => void)(new FormData());
      return { screen, act };
    },
  };

  it.each(["card", "form"] as const)("waits while the %s creates a login and shows its password", async (name) => {
    actions.createLoginAction.mockResolvedValue(OK);
    actions.addPatientAction.mockResolvedValue({ ...OK, patientId: "patient-9" });
    const { screen, act } = open[name]();
    screen.nodes();
    flushEffects();
    expect(reloadHeld()).toBe(false);
    act();
    screen.nodes();
    flushEffects();
    expect(reloadHeld()).toBe(true); // while the request runs
    await settle();
    expect(textOf(dialog(screen)!)).toContain(PASSWORD);
    expect(reloadHeld()).toBe(true);
    unmount();
    expect(reloadHeld()).toBe(false);
  });
});
