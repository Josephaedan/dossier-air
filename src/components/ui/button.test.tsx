import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./button";

describe("Button while busy (#86)", () => {
  it("shows a spinner, says it's busy and keeps keyboard focus", async () => {
    const { rerender, container } = render(<Button>Merge</Button>);
    await userEvent.setup().tab();
    expect(container.querySelector("svg")).toBeNull();
    rerender(<Button busy>Merging…</Button>);
    const button = screen.getByRole("button", { name: "Merging…" });
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveFocus();
    expect(container.querySelector("svg")).toHaveClass("motion-safe:animate-spin");
  });

  it("takes no second click, and submits no form", async () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Name" />
        <Button type="submit" busy onClick={onClick}>
          Saving…
        </Button>
      </form>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button"));
    await user.type(screen.getByRole("textbox"), "x{Enter}");
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("is an ordinary button otherwise", async () => {
    const onClick = vi.fn();
    render(<Button busy={false} onClick={onClick}>Merge</Button>);
    await userEvent.setup().click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-disabled");
  });
});
