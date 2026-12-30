// "פגישות עתידיות": the same card as the home page's tasks, with five rows visible.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { mount, textOf } from "../../../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
}));

const { UpcomingCard } = await import("./UpcomingCard");

const meetings = (n: number) => Array.from({ length: n }, (_, i) => ({ slotId: `slot-${i}`, date: `יום רביעי, ${i + 1} בדצמבר`, time: "10:00" }));
type Screen = ReturnType<typeof mount>;
const toggle = (screen: Screen) => screen.nodes().find((n) => n.type === "button")!;
const list = (screen: Screen) => screen.nodes().find((n) => n.props.id === "upcoming-list")!;
const rows = (screen: Screen) => screen.nodes().filter((n) => n.type === "li");
const press = (screen: Screen) => (toggle(screen).props.onClick as () => void)();

describe("the upcoming meetings card", () => {
  it("is closed by default, and the header button opens and closes it", () => {
    const screen = mount(<UpcomingCard meetings={meetings(3)} />);
    expect(textOf(toggle(screen))).toContain("פגישות עתידיות");
    expect(toggle(screen).props).toMatchObject({ type: "button", "aria-expanded": false, "aria-controls": "upcoming-list" });
    expect(list(screen).props.hidden).toBe(true);
    press(screen);
    expect(toggle(screen).props["aria-expanded"]).toBe(true);
    expect(list(screen).props.hidden).toBe(false);
    press(screen);
    expect(list(screen).props.hidden).toBe(true);
  });

  it("shows the date first in bold and then the time, and no link or button in a row", () => {
    const screen = mount(<UpcomingCard meetings={meetings(2)} />);
    expect(rows(screen)).toHaveLength(2);
    expect(rows(screen).map(textOf)[0]).toBe("יום רביעי, 1 בדצמבר10:00");
    expect(screen.nodes().filter((n) => n.type === "a")).toHaveLength(0);
    expect(screen.nodes().filter((n) => n.type === "button")).toHaveLength(1);
  });

  it("with no meetings says so, with no badge and no list", () => {
    const screen = mount(<UpcomingCard meetings={[]} />);
    expect(textOf(toggle(screen))).toBe("פגישות עתידיות");
    expect(screen.nodes().some((n) => n.type === "ul")).toBe(false);
    expect(list(screen).props.hidden).toBe(true);
    press(screen);
    expect(list(screen).props.hidden).toBe(false);
    expect(screen.text()).toContain("אין פגישות עתידיות");
  });

  it.each([
    [5, undefined],
    [6, 0],
    [13, 0],
  ])("with %i meetings shows them all; the list takes the focus only when it scrolls", (count, tabIndex) => {
    const screen = mount(<UpcomingCard meetings={meetings(count)} />);
    expect(textOf(toggle(screen))).toContain(String(count));
    expect(rows(screen)).toHaveLength(count);
    expect(list(screen).props.tabIndex).toBe(tabIndex);
  });

  it("shows exactly five rows before it scrolls", () => {
    const css = readFileSync(new URL("./patient.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.upcomingList \{[^}]*max-block-size: calc\(5 \* var\(--tap\)\);/);
    expect(css).toMatch(/\.upcomingRow \{[^}]*block-size: var\(--tap\);/);
  });
});
