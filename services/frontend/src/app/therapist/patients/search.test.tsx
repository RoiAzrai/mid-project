// The name search on the patient list. The real component runs; it filters in the browser only.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mount, textOf } from "../../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../test/mini-react")).hooks,
}));
// The small renderer cannot expand next/link, so it is a plain anchor here.
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));

const { PatientList, NO_MATCH, SEARCH_LABEL } = await import("./PatientList");

const PATIENTS = [
  { id: "id-1", name: "איתי דמו", gender: "male" as const },
  { id: "id-2", name: "שירה דמו", gender: "female" as const },
  { id: "id-3", name: "Noa Demo", gender: null },
];
type Screen = ReturnType<typeof mount>;
const box = (screen: Screen) => screen.nodes().find((n) => n.type === "input")!;
const type = (screen: Screen, value: string) => (box(screen).props.onChange as (e: object) => void)({ target: { value } });
const links = (screen: Screen) => screen.nodes().filter((n) => n.type === "a").map((n) => n.props.href);
const status = (screen: Screen) => textOf(screen.nodes().find((n) => n.props.role === "status")!);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("the name search on the patient list", () => {
  it("is a labelled search box, and shows everyone until something is typed", () => {
    const screen = mount(<PatientList patients={PATIENTS} />);
    expect(box(screen).props.type).toBe("search");
    expect(box(screen).props["aria-label"]).toBe(SEARCH_LABEL);
    expect(links(screen)).toHaveLength(3);
    expect(status(screen)).toBe("");
  });

  it.each([
    ["שיר", ["/therapist/patients/id-2"]],
    ["  דמו ", ["/therapist/patients/id-1", "/therapist/patients/id-2"]],
    ["noa", ["/therapist/patients/id-3"]],
  ])("narrows the list by part of a name (%j)", (typed, expected) => {
    const screen = mount(<PatientList patients={PATIENTS} />);
    type(screen, typed);
    expect(links(screen)).toEqual(expected);
  });

  it("says when nothing matches, and brings everyone back when cleared", () => {
    const screen = mount(<PatientList patients={PATIENTS} />);
    type(screen, "אין כזה");
    expect(links(screen)).toEqual([]);
    expect(status(screen)).toBe(NO_MATCH);
    type(screen, "");
    expect(links(screen)).toHaveLength(3);
  });

  it("makes no request: the filtering is in the browser", () => {
    type(mount(<PatientList patients={PATIENTS} />), "שיר");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
