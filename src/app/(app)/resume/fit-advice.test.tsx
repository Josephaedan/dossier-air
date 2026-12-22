import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { FitAdvice } from "./fit-advice";

const cut = { id: "project:zine", label: "Photo zine project", why: "An older project", rank: 1, space: 42, column: 0, keys: ["project:zine"] };

it("says how far over the page is, and hides a recommended cut in one click (#88)", async () => {
  const onCut = vi.fn();
  render(<FitAdvice over={40} lineHeight={14} advice={{ enough: true, cuts: [cut] }} onCut={onCut} />);
  expect(screen.getByRole("note")).toHaveTextContent("About 3 lines over one page");
  expect(screen.getByRole("listitem")).toHaveTextContent("Photo zine projectAn older project · frees about 3 lines");
  await userEvent.click(screen.getByRole("button", { name: "Hide Photo zine project" }));
  expect(onCut).toHaveBeenCalledWith(cut);
});

it("says plainly when the cuts aren't enough, or there are none (#88)", () => {
  const { rerender } = render(<FitAdvice over={10} lineHeight={14} advice={{ enough: false, cuts: [cut] }} onCut={vi.fn()} />);
  expect(screen.getByRole("note")).toHaveTextContent("About 1 line over one page");
  expect(screen.getByRole("note")).toHaveTextContent("Even without all of these, it runs over.");
  rerender(<FitAdvice over={10} lineHeight={14} advice={{ enough: false, cuts: [] }} onCut={vi.fn()} />);
  expect(screen.getByRole("note")).toHaveTextContent("There's nothing more to recommend.");
});
