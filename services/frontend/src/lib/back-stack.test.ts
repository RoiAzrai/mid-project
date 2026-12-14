// R4: the back button's memory of the pages opened inside the app (lib/back-stack.ts).
import { beforeEach, describe, expect, it } from "vitest";

import { hasPreviousPage, markReplace, recordPath, resetBackStack } from "./back-stack";

beforeEach(resetBackStack);

describe("the pages opened inside the app", () => {
  it("test_R4_a_direct_link_has_no_previous_page", () => {
    recordPath("/therapist/patients/p1", false);
    expect(hasPreviousPage()).toBe(false);
  });

  it("test_R4_a_page_opened_from_another_has_a_previous_page", () => {
    recordPath("/therapist/patients", false);
    recordPath("/therapist/patients/p1", false);
    expect(hasPreviousPage()).toBe(true);
  });

  it("test_R4_going_back_by_history_returns_to_no_previous_page_and_never_loops", () => {
    recordPath("/therapist/patients", false);
    recordPath("/therapist/patients/p1", false);
    recordPath("/therapist/patients", true); // the browser's back
    expect(hasPreviousPage()).toBe(false);
  });

  it("test_R4_a_link_back_to_the_earlier_page_is_a_new_page_not_a_step_back", () => {
    recordPath("/a", false);
    recordPath("/b", false);
    recordPath("/a", false); // a link, not history: the browser has [a, b, a]
    recordPath("/b", false);
    recordPath("/a", true); // back
    expect(hasPreviousPage()).toBe(true);
  });

  it("test_R4_a_replace_swaps_the_open_page_and_leaves_no_twin", () => {
    recordPath("/list", false);
    recordPath("/list/p1", false);
    recordPath("/list/p1/new", false);
    markReplace();
    recordPath("/list/p1", false); // router.replace after saving
    recordPath("/list", true);
    expect(hasPreviousPage()).toBe(false);
  });
});
