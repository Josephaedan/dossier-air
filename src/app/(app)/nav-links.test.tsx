import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { sidebarStatuses } from "@/lib/applications-list";
import { currentSection } from "@/lib/nav";

import { NavLinks, type ApplicationsNav } from "./nav-links";
import { SidebarFrame } from "./sidebar-frame";

let pathname = "/";
let search = "";
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(search) }));
vi.mock("next/link", () => ({
  default: ({ href, ...props }: ComponentProps<"a">) => <a href={href} {...props} />,
}));
vi.mock("./profile/profiles-actions", () => ({ newProfile: vi.fn(), renameProfileAction: vi.fn(), deleteProfileAction: vi.fn() }));

function currentItem(path: string) {
  pathname = path;
  const { unmount } = render(<NavLinks />);
  const current = screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);
  unmount();
  return current;
}

describe("NavLinks", () => {
  it("lists the sections in the refresh's groups (E27-3)", () => {
    render(<NavLinks />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Dashboard",
      "Applications",
      "Inbox",
      "Leads",
      "Positions",
      "Startups",
      "Agent",
      "Profile",
      "Base resume",
      "Embed",
      "Usage",
      "Settings",
    ]);
    expect(screen.getByText("Track")).toBeInTheDocument();
    expect(screen.getByText("Find work")).toBeInTheDocument();
  });

  it("marks exactly one current section", () => {
    expect(currentItem("/")).toEqual(["Dashboard"]);
    expect(currentItem("/profile")).toEqual(["Profile"]);
    expect(currentItem("/resume")).toEqual(["Base resume"]);
    expect(currentItem("/leads")).toEqual(["Leads"]);
    expect(currentItem("/embed")).toEqual(["Embed"]);
    expect(currentItem("/jobs")).toEqual(["Positions"]);
    expect(currentItem("/startups")).toEqual(["Startups"]);
    expect(currentItem("/usage")).toEqual(["Usage"]);
    expect(currentItem("/settings")).toEqual(["Settings"]);
  });

  it("keeps Applications current on an application and in the new application flow", () => {
    expect(currentItem("/applications")).toEqual(["Applications"]);
    expect(currentItem("/applications/abc123")).toEqual(["Applications"]);
    expect(currentItem("/new")).toEqual(["Applications"]);
  });

  it("sets the current section apart from a hovered one, by more than colour", () => {
    pathname = "/profile";
    render(<NavLinks />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveClass("bg-nav-active", "shadow-raised", "font-medium");
    expect(screen.getByRole("link", { name: "Settings" })).not.toHaveClass("font-medium");
  });

  it("doesn't treat a path that only starts with the same letters as a match", () => {
    expect(currentItem("/profiles")).toEqual([]);
    expect(currentItem("/embedded")).toEqual([]);
    expect(currentItem("/newsletter")).toEqual([]);
  });

  describe("Embed under Your profiles (#21 review)", () => {
    const profiles = { profiles: [{ id: "p1", name: "Product design", strength: 80 }], openId: "p1", expanded: true };

    it("is in the group's items, which give the rail's icons and the page bar's title", () => {
      expect(currentSection("/embed")?.label).toBe("Embed");
      pathname = "/";
      render(
        <SidebarFrame initialCollapsed brand={<span>Dossier Air</span>}>
          <NavLinks profiles={profiles} />
        </SidebarFrame>,
      );
      // Collapsed, the group's own items show, Embed after Base resume.
      expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(expect.arrayContaining(["Profile", "Base resume", "Embed"]));
      expect(screen.getByRole("link", { name: "Embed" })).toHaveAttribute("href", "/embed");
    });

    it("is listed once under the profiles in the expanded sidebar, after the profile rows and not as one of them", () => {
      pathname = "/";
      render(<NavLinks profiles={profiles} />);
      const embed = screen.getAllByRole("link", { name: "Embed" });
      expect(embed).toHaveLength(1);
      expect(embed[0]).toHaveAttribute("href", "/embed");
      expect(within(screen.getByRole("list", { name: "Your profiles" })).queryByRole("link", { name: "Embed" })).not.toBeInTheDocument();
      const links = screen.getAllByRole("link").map((link) => link.textContent);
      expect(links.indexOf("Embed")).toBeGreaterThan(links.findIndex((text) => text?.startsWith("Product design")));
    });

    it("is the current page on /embed in the expanded sidebar, and nothing else is", () => {
      pathname = "/embed";
      render(<NavLinks profiles={profiles} />);
      const current = screen
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent);
      expect(current).toEqual(["Embed"]);
      expect(screen.getByRole("link", { name: "Embed" })).toHaveClass("bg-nav-active", "font-medium");
    });
  });

  describe("statuses under Applications (E27-4)", () => {
    const applications = (open = true): ApplicationsNav => ({
      total: 9,
      statuses: sidebarStatuses(new Map([["DRAFT", 2], ["SENT", 2], ["SCREENING", 1], ["INTERVIEW", 1], ["OFFER", 1], ["REJECTED", 1], ["DECLINED", 1]] as const)),
      open,
    });

    it("lists each status with its count and link, Closed last", () => {
      pathname = "/";
      search = "";
      render(<NavLinks applications={applications()} />);
      expect(screen.getByRole("link", { name: /^Applications/ })).toHaveTextContent("9");
      const list = screen.getByRole("list", { name: "Applications by status" });
      expect(within(list).getAllByRole("link").map((link) => link.textContent)).toEqual(["Draft2", "Sent2", "Screening1", "Interview1", "Offer1", "Closed2"]);
      expect(within(list).getByRole("link", { name: /Sent/ })).toHaveAttribute("href", "/applications?status=sent");
    });

    it("marks the open status current, and sets Applications in ink instead of the chip", () => {
      pathname = "/applications";
      search = "status=sent&view=list";
      render(<NavLinks applications={applications()} />);
      const list = screen.getByRole("list", { name: "Applications by status" });
      expect(within(list).getByRole("link", { name: /Sent/ })).toHaveAttribute("aria-current", "page");
      const parent = screen.getByRole("link", { name: /^Applications/ });
      expect(parent).not.toHaveAttribute("aria-current");
      expect(parent).toHaveClass("font-medium", "text-ink");
      expect(parent).not.toHaveClass("bg-nav-active");
    });

    it("keeps Applications current on the plain list", () => {
      pathname = "/applications";
      search = "";
      render(<NavLinks applications={applications()} />);
      expect(screen.getByRole("link", { name: /^Applications/ })).toHaveAttribute("aria-current", "page");
    });

    it("hides and shows the statuses, and remembers it", async () => {
      pathname = "/";
      search = "";
      render(<NavLinks applications={applications(false)} />);
      expect(screen.queryByRole("list", { name: "Applications by status" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Show statuses" }));
      expect(screen.getByRole("list", { name: "Applications by status" })).toBeInTheDocument();
      expect(document.cookie).toContain("dossier_sidebar_statuses=open");
      await userEvent.click(screen.getByRole("button", { name: "Hide statuses" }));
      expect(document.cookie).toContain("dossier_sidebar_statuses=closed");
    });
  });
});
