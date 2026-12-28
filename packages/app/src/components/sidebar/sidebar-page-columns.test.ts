import { expect, it } from "vitest";
import {
  sidebarPageColumns,
  sidebarPageCountsFit,
  sidebarQuestionsFitsCell,
} from "./sidebar-page-columns";

const titles = ["Dashboard", "History", "Schedules", "Build queue", "All Factories"];

// Room kept for counts beside the titles once left every ordinary sidebar with a single column.
it("stands in two columns at an unfolded phone's sidebar width and in one where titles would cut", () => {
  const columns = (width: number) =>
    sidebarPageColumns({ width, inset: 2, fontSize: 15.5, titles });
  expect(columns(295)).toBe(2);
  expect(columns(180)).toBe(1);
});

// Counts once stayed beside large text in a narrow sidebar and cut the titles.
it("drops the counts of a full row where larger text needs their room", () => {
  const fit = (fontSize: number) =>
    sidebarPageCountsFit({ width: 240, inset: 3, fontSize, titles });
  expect(fit(15)).toBe(true);
  expect(fit(20)).toBe(false);
});

// Collapsed Questions carries only the desktop chevron (32px) and no inline buttons on touch
// (modal-only); give it a full row whenever a cell would cut its title.
it("gives collapsed Questions a full row when a grid cell cannot hold its title and inline control", () => {
  // Real floating sidebars use panelSpacingForWidth(width), which is 2px at desktop widths.
  const fits = (width: number, columns: 1 | 2 | 3, touch = false) =>
    sidebarQuestionsFitsCell({ width, inset: 2, fontSize: 15, columns, touch, title: "Questions" });
  expect(fits(260, 2)).toBe(false);
  expect(fits(272, 2)).toBe(true);
  expect(fits(396, 3)).toBe(false);
  expect(fits(408, 3)).toBe(true);
  expect(fits(200, 2, true)).toBe(false);
  expect(fits(210, 2, true)).toBe(true);
  expect(fits(300, 3, true)).toBe(false);
  expect(fits(312, 3, true)).toBe(true);
});
