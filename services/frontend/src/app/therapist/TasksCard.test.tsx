// The home tasks card: closed until opened, a badge with the number, items that are links.
import { describe, expect, it, vi } from "vitest";

import { mount, textOf } from "../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: Record<string, unknown>) => ({ type: "a", props: { href, ...rest, children }, $$typeof: Symbol.for("react.transitional.element"), key: null }) }));

const { TasksCard, tasksHref } = await import("./TasksCard");

const SLOT = "2026-12-07T07:00:00Z";
const item = (n: number) => ({ patientId: `patient-${n}`, slotId: SLOT, name: `מטופל ${n}`, when: "יום שני, 7 בדצמבר, 09:00" });
const items = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1));
const toggle = (screen: ReturnType<typeof mount>) => screen.nodes().find((n) => n.type === "button")!;
const list = (screen: ReturnType<typeof mount>) => screen.nodes().find((n) => n.type === "ul")!;

describe("the tasks card", () => {
  it("test_it_is_closed_by_default_with_the_number_in_a_badge", () => {
    const screen = mount(<TasksCard items={items(4)} />);
    expect(textOf(toggle(screen))).toContain("משימות");
    expect(textOf(toggle(screen))).toContain("4");
    expect(toggle(screen).props["aria-expanded"]).toBe(false);
    expect(toggle(screen).props["aria-controls"]).toBe(list(screen).props.id);
    expect(toggle(screen).props.type).toBe("button");
    expect(list(screen).props.hidden).toBe(true);
  });

  it("test_the_header_button_opens_and_closes_it", () => {
    const screen = mount(<TasksCard items={items(2)} />);
    (toggle(screen).props.onClick as () => void)();
    expect(toggle(screen).props["aria-expanded"]).toBe(true);
    expect(list(screen).props.hidden).toBe(false);
    (toggle(screen).props.onClick as () => void)();
    expect(toggle(screen).props["aria-expanded"]).toBe(false);
    expect(list(screen).props.hidden).toBe(true);
  });

  it("test_it_lists_every_meeting_with_no_cap_and_no_more_line", () => {
    const screen = mount(<TasksCard items={items(30)} />);
    expect(screen.nodes().filter((n) => n.type === "li")).toHaveLength(30);
    expect(screen.text()).not.toContain("ועוד");
  });

  it("test_the_badge_stops_at_99_plus", () => {
    expect(textOf(toggle(mount(<TasksCard items={items(99)} />)))).toContain("99");
    expect(textOf(toggle(mount(<TasksCard items={items(99)} />)))).not.toContain("99+");
    expect(textOf(toggle(mount(<TasksCard items={items(100)} />)))).toContain("99+");
  });

  it("test_an_item_links_to_the_new_summary_page_of_that_meeting_and_sends_nothing", () => {
    const screen = mount(<TasksCard items={items(2)} />);
    const links = screen.nodes().filter((n) => n.type === "a");
    expect(links.map((n) => n.props.href)).toEqual([
      "/therapist/patients/patient-1/new?appointment=2026-12-07T07%3A00%3A00Z",
      "/therapist/patients/patient-2/new?appointment=2026-12-07T07%3A00%3A00Z",
    ]);
    expect(links.every((n) => n.props.onClick === undefined)).toBe(true);
  });

  it("test_nothing_is_shown_without_tasks", () => {
    expect(mount(<TasksCard items={[]} />).nodes()).toEqual([]);
  });
});

describe("the link of one meeting", () => {
  it("test_tasks_href_opens_the_new_summary_page_with_the_appointment_query", () => {
    expect(tasksHref("p-1", "2026-12-06T08:00:00Z")).toBe("/therapist/patients/p-1/new?appointment=2026-12-06T08%3A00%3A00Z");
  });
});

// Pinned before the card's shell moved to CollapsibleCard: its elements, order, ids and labels must stay.
describe("the tasks card, unchanged", () => {
  const shape = (node: { type: string; props: Record<string, unknown>; children: unknown[] } | string): string =>
    typeof node === "string"
      ? node
      : `<${node.type}${["id", "aria-labelledby", "aria-controls", "aria-expanded", "aria-label", "aria-hidden", "hidden", "tabIndex"]
          .filter((name) => node.props[name] !== undefined)
          .map((name) => ` ${name}=${String(node.props[name])}`)
          .join("")}>${node.children.map((child) => shape(child as never)).join("")}</>`;

  it("test_the_tasks_card_keeps_its_markup", () => {
    const screen = mount(<TasksCard items={items(1)} />);
    expect(shape(screen.nodes()[0])).toBe(
      "<section aria-labelledby=tasks-title><h2 id=tasks-title><button aria-controls=tasks-list aria-expanded=false><span>משימות</><span aria-hidden=true>1</><span>(1 פתוחות)</><svg aria-hidden=true><path></></></></><ul id=tasks-list aria-label=פגישות ללא סיכום hidden=true><li><a><bdi>מטופל 1</><span><bdi>יום שני, 7 בדצמבר, 09:00</></></></></></>",
    );
  });
});
