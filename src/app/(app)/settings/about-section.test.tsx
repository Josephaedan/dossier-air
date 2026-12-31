import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { REPOSITORY_URL, UPSTREAM_URL } from "@/lib/repository";

import { AboutSection } from "./about-section";

const facts = [
  { label: "Version", value: "0.1.0" },
  { label: "Database", value: "PostgreSQL · 9.0 MB" },
];

describe("About", () => {
  it("lists the install's facts and the setup guide", () => {
    render(<AboutSection facts={facts} />);
    expect(screen.getByRole("heading", { name: "About this install" })).toBeInTheDocument();
    expect(screen.getByText("Free and open source. No accounts, no subscriptions.")).toBeInTheDocument();
    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual(["0.1.0", "PostgreSQL · 9.0 MB"]);
    expect(screen.getByText("PostgreSQL · 9.0 MB")).toHaveClass("font-mono");
    expect(screen.getByRole("link", { name: "Open the setup guide" })).toHaveAttribute("href", "/welcome?step=start");
  });

  it("credits the original Dossier, and links to its licence and this fork's source (#94)", () => {
    render(<AboutSection facts={facts} />);
    expect(screen.getByText(/is a fork of/)).toHaveTextContent("Dossier Air is a fork of Dossier by AienTech, under the AGPL-3.0 licence. Source code.");
    expect(screen.getByRole("link", { name: "Dossier" })).toHaveAttribute("href", UPSTREAM_URL);
    expect(screen.getByRole("link", { name: "AGPL-3.0 licence" })).toHaveAttribute("href", `${REPOSITORY_URL}/blob/main/LICENSE`);
    expect(screen.getByRole("link", { name: "Source code" })).toHaveAttribute("href", REPOSITORY_URL);
  });

  it("has no update check, announcements or usage ping", () => {
    render(<AboutSection facts={facts} />);
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check for updates" })).not.toBeInTheDocument();
    expect(screen.queryByText(/usage ping|GitHub|latest release|telemetry/i)).not.toBeInTheDocument();
  });
});
