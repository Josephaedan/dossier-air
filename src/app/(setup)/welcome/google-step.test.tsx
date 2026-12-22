import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GoogleStep } from "./google-step";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const client = { id: "", idState: "none" as const, secretState: "none" as const };
const open = (addressProblem: "http" | "ip" | null) =>
  render(
    <GoogleStep
      connection={{ status: "disconnected" }}
      client={client}
      redirectUri="http://192.168.1.20/api/google/callback"
      addressProblem={addressProblem}
      outcome={null}
    />,
  );

describe("the setup guide's Google step (E21-5)", () => {
  it("asks for a domain name with https, and says every Vercel deployment has one", () => {
    const { container } = open("ip");
    expect(container).toHaveTextContent("Give it a domain name with https (every Vercel deployment has one), or skip this step for now.");
  });

  it("labels its help as the original Dossier's wiki, since the guides describe that app", () => {
    open("http");
    expect(screen.getByRole("link", { name: /More help on the original Dossier's wiki/ })).toHaveAttribute(
      "href",
      expect.stringContaining("https://github.com/AienTech/dossier/wiki/Connecting-Gmail-and-Calendar"),
    );
  });
});
