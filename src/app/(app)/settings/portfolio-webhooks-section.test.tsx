import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { copyText } from "@/lib/copy-text";
import { toast } from "@/components/toast";

import { createPortfolioWebhook, deletePortfolioWebhook } from "./portfolio-webhooks-actions";
import { PortfolioWebhooksSection } from "./portfolio-webhooks-section";

vi.mock("./portfolio-webhooks-actions", () => ({
  createPortfolioWebhook: vi.fn(async ({ url }: { url: string }) => ({
    ok: true,
    data: {
      webhook: {
        id: "wh_new",
        url,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastStatus: null,
        lastError: null,
        createdAt: "2026-12-21T15:00:00.000Z",
      },
      secret: "a1b2c3d4e5f6",
    },
    toast: "Webhook added.",
  })),
  deletePortfolioWebhook: vi.fn(async ({ id }: { id: string }) => ({
    ok: true,
    data: { id },
    toast: "Webhook removed.",
  })),
}));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));

beforeEach(() => vi.clearAllMocks());

describe("Settings → Profile changed webhooks (#28)", () => {
  it("adds a webhook URL, reveals its signing secret once with copy, and dismisses it", async () => {
    const user = userEvent.setup();
    render(<PortfolioWebhooksSection initial={[]} />);

    expect(screen.getByRole("heading", { name: "Profile changed webhooks" })).toBeInTheDocument();
    expect(screen.getByText("No webhooks configured yet.")).toBeInTheDocument();

    const input = screen.getByLabelText("Webhook URL");
    await user.type(input, "https://api.vercel.com/v1/integrations/deploy/prj_1/abc");
    await user.click(screen.getByRole("button", { name: "Add webhook" }));

    expect(createPortfolioWebhook).toHaveBeenCalledWith({
      url: "https://api.vercel.com/v1/integrations/deploy/prj_1/abc",
    });
    expect(input).toHaveValue("");
    expect(screen.getByText("a1b2c3d4e5f6")).toBeInTheDocument();
    expect(screen.getByText(/shown only once/i)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Profile changed webhooks" })).toHaveTextContent(
      "https://api.vercel.com/v1/integrations/deploy/prj_1/abc",
    );
    expect(screen.getByText("Never sent.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy secret" }));
    expect(copyText).toHaveBeenCalledWith("a1b2c3d4e5f6");
    expect(toast).toHaveBeenCalledWith("Signing secret copied.");

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("a1b2c3d4e5f6")).not.toBeInTheDocument();
  });

  it("hides the revealed signing secret when that webhook is removed", async () => {
    const user = userEvent.setup();
    render(<PortfolioWebhooksSection initial={[]} />);

    await user.type(screen.getByLabelText("Webhook URL"), "https://remove-me.example/hook");
    await user.click(screen.getByRole("button", { name: "Add webhook" }));
    expect(screen.getByText("a1b2c3d4e5f6")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Remove https:\/\/remove-me\.example\/hook/ }));
    expect(screen.queryByText("a1b2c3d4e5f6")).not.toBeInTheDocument();
  });

  it("shows delivery status, previous success alongside failure with last attempt and retry note, and removes a webhook", async () => {
    const user = userEvent.setup();
    render(
      <PortfolioWebhooksSection
        initial={[
          {
            id: "wh_ok",
            url: "https://ok.example/hook",
            lastAttemptAt: "2026-12-21T14:30:00.000Z",
            lastSuccessAt: "2026-12-21T14:30:00.000Z",
            lastStatus: 204,
            lastError: null,
            createdAt: "2026-12-21T12:00:00.000Z",
          },
          {
            id: "wh_fail",
            url: "https://fail.example/hook",
            lastAttemptAt: "2026-12-21T14:45:00.000Z",
            lastSuccessAt: "2026-12-21T13:15:00.000Z",
            lastStatus: 502,
            lastError: "The webhook answered 502.",
            createdAt: "2026-12-21T12:05:00.000Z",
          },
        ]}
      />,
    );

    expect(screen.getByText(/Delivered /)).toBeInTheDocument();
    expect(screen.getByText(/Last delivered /)).toBeInTheDocument();
    expect(screen.getByText(/The webhook answered 502\./)).toBeInTheDocument();
    expect(screen.getByText(/Retries on the next change\./)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Remove https:\/\/fail\.example\/hook/ }));
    expect(deletePortfolioWebhook).toHaveBeenCalledWith({ id: "wh_fail" });
    const list = screen.getByRole("list", { name: "Profile changed webhooks" });
    expect(list).not.toHaveTextContent("https://fail.example/hook");
    expect(list).toHaveTextContent("https://ok.example/hook");
  });
});
