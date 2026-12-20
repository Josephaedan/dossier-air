import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DiscordLink } from "./repository-link";
import { SidebarFrame } from "./sidebar-frame";

afterEach(() => {
  document.cookie = "dossier_sidebar=; max-age=0; path=/";
});

function renderLinks(initialCollapsed = false) {
  render(
    <SidebarFrame initialCollapsed={initialCollapsed} brand={<span>Dossier Air</span>}>
      <DiscordLink />
    </SidebarFrame>,
  );
  return screen.getByRole("link", { name: "Join us on Discord (opens in a new tab)" });
}

describe("DiscordLink", () => {
  it("opens the Discord invite in a new tab", () => {
    const discord = renderLinks();
    expect(discord).toHaveAttribute("href", "https://discord.gg/4pfxADVSf9");
    expect(discord).toHaveAttribute("target", "_blank");
    expect(discord).toHaveAttribute("rel", "noopener noreferrer");
    expect(discord).not.toHaveAttribute("title");
  });

  it("keeps its name and gets a tooltip while the sidebar is collapsed", () => {
    expect(renderLinks(true)).toHaveAttribute("title", "Join us on Discord");
  });

  it("has no link to upstream's repository or donation page", () => {
    renderLinks();
    expect(screen.queryByRole("link", { name: /Star on GitHub|Buy me a coffee/ })).not.toBeInTheDocument();
  });
});
