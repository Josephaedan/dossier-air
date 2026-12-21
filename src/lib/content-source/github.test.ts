import { describe, expect, it, vi } from "vitest";

import { ContentSourceError } from "./adapter";
import { GitHubContentAdapter, normalizeContentPath, parseRepoSlug } from "./github";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("GitHubContentAdapter (#22)", () => {
  it("validates owner/repo slugs and normalizes content paths", () => {
    expect(parseRepoSlug("octocat/portfolio")).toEqual({ owner: "octocat", repo: "portfolio" });
    expect(parseRepoSlug(" https://github.com/octocat/portfolio.git ")).toEqual({ owner: "octocat", repo: "portfolio" });
    expect(parseRepoSlug("not-a-repo")).toBeNull();
    expect(parseRepoSlug("a/b/c")).toBeNull();

    expect(normalizeContentPath(" /content/ ")).toBe("content");
    expect(normalizeContentPath("")).toBe("");
    expect(normalizeContentPath("/")).toBe("");
    expect(normalizeContentPath("apps\\web\\content")).toBe("apps/web/content");
  });

  it("reads only portfolio content files under the configured path via GitHub REST API", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer ghp_secret_token");
      expect(headers.get("accept")).toBe("application/vnd.github+json");

      if (url === "https://api.github.test/repos/octocat/portfolio/git/trees/main?recursive=1") {
        return jsonResponse({
          tree: [
            { path: "content/experience/acme.md", type: "blob", sha: "sha-1" },
            { path: "content/technologies/ts.json", type: "blob", sha: "sha-2" },
            { path: "content/notes/ignore.md", type: "blob", sha: "sha-3" },
            { path: "other/experience/outside.md", type: "blob", sha: "sha-4" },
            { path: "content/experience", type: "tree", sha: "sha-tree" },
          ],
        });
      }
      if (url === "https://api.github.test/repos/octocat/portfolio/git/blobs/sha-1") {
        return jsonResponse({ content: Buffer.from("---\nrole: Eng\n---\n- Did work", "utf8").toString("base64"), encoding: "base64" });
      }
      if (url === "https://api.github.test/repos/octocat/portfolio/git/blobs/sha-2") {
        return jsonResponse({ content: Buffer.from(JSON.stringify({ name: "TypeScript" }), "utf8").toString("base64"), encoding: "base64" });
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    });

    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: "ghp_secret_token",
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    const files = await adapter.readContent();
    expect(files).toEqual([
      { path: "content/experience/acme.md", sha: "sha-1", content: "---\nrole: Eng\n---\n- Did work" },
      { path: "content/technologies/ts.json", sha: "sha-2", content: JSON.stringify({ name: "TypeScript" }) },
    ]);
  });

  it("writes content atomically in a single commit, creating the target branch when missing", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (method === "GET" && url.endsWith("/git/ref/heads/dossier/proposals")) return jsonResponse({ message: "Not Found" }, 404);
      if (method === "GET" && url.endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "base-commit-sha" } });
      if (method === "POST" && url.endsWith("/git/refs")) return jsonResponse({ ref: "refs/heads/dossier/proposals", object: { sha: "base-commit-sha" } }, 201);
      if (method === "GET" && url.endsWith("/git/commits/base-commit-sha")) return jsonResponse({ tree: { sha: "base-tree-sha" } });
      if (method === "POST" && url.endsWith("/git/trees")) return jsonResponse({ sha: "new-tree-sha" }, 201);
      if (method === "POST" && url.endsWith("/git/commits")) return jsonResponse({ sha: "new-commit-sha" }, 201);
      if (method === "PATCH" && url.endsWith("/git/refs/heads/dossier/proposals")) return jsonResponse({ object: { sha: "new-commit-sha" } });
      return jsonResponse({ message: "Unexpected" }, 500);
    });

    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: "ghp_secret_token",
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    const result = await adapter.writeContent(
      [{ path: "content/experience/acme.md", content: "---\nrole: Staff\n---\n" }],
      { message: "Update Acme role", branch: "dossier/proposals" },
    );

    expect(result).toEqual({ sha: "new-commit-sha" });
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/git/refs"))?.body).toEqual({
      ref: "refs/heads/dossier/proposals",
      sha: "base-commit-sha",
    });
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/git/trees"))?.body).toEqual({
      base_tree: "base-tree-sha",
      tree: [{ path: "content/experience/acme.md", mode: "100644", type: "blob", content: "---\nrole: Staff\n---\n" }],
    });
    expect(calls.find((c) => c.method === "PATCH" && c.url.endsWith("/git/refs/heads/dossier/proposals"))?.body).toEqual({
      sha: "new-commit-sha",
    });
  });

  it("opens a pull request when none exists and updates the existing open one otherwise", async () => {
    let existing = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/pulls?state=open")) {
        return jsonResponse(existing ? [{ number: 7, html_url: "https://github.com/octocat/portfolio/pull/7" }] : []);
      }
      if (method === "POST" && url.endsWith("/pulls")) {
        existing = true;
        return jsonResponse({ number: 7, html_url: "https://github.com/octocat/portfolio/pull/7" }, 201);
      }
      if (method === "PATCH" && url.endsWith("/pulls/7")) {
        return jsonResponse({ number: 7, html_url: "https://github.com/octocat/portfolio/pull/7" });
      }
      return jsonResponse({ message: "Unexpected" }, 500);
    });

    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: "ghp_secret_token",
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    expect(
      await adapter.openOrUpdatePullRequest({
        branch: "dossier/proposals",
        title: "Proposed profile changes",
        body: "First body",
      }),
    ).toEqual({ number: 7, url: "https://github.com/octocat/portfolio/pull/7", branch: "dossier/proposals", created: true });

    expect(
      await adapter.openOrUpdatePullRequest({
        branch: "dossier/proposals",
        title: "Proposed profile changes",
        body: "Updated body",
      }),
    ).toEqual({ number: 7, url: "https://github.com/octocat/portfolio/pull/7", branch: "dossier/proposals", created: false });
  });

  it("maps HTTP errors to clear ContentSourceError messages without leaking the token", async () => {
    const token = "ghp_super_secret_value_12345";
    const fetchMock = vi.fn(async () => jsonResponse({ message: `Bad credentials ${token}` }, 401));
    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token,
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    let thrown: unknown;
    try {
      await adapter.readContent();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ContentSourceError);
    expect((thrown as Error).message).toContain("token");
    expect((thrown as Error).message).not.toContain(token);
  });

  it("throws ContentSourceError when GitHub truncates the tree response", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        truncated: true,
        tree: [{ path: "content/experience/acme.md", type: "blob", sha: "sha-1" }],
      }),
    );
    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: "ghp_secret_token",
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    await expect(adapter.readContent()).rejects.toThrow(ContentSourceError);
    await expect(adapter.readContent()).rejects.toThrow(/truncated/i);
  });

  it("rejects nested paths under contentPath and matches extensions case-insensitively", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/git/trees/")) {
        return jsonResponse({
          tree: [
            { path: "content/experience/acme.MD", type: "blob", sha: "sha-1" },
            { path: "content/archive/experience/old.md", type: "blob", sha: "sha-2" },
            { path: "content/experience/nested/old.md", type: "blob", sha: "sha-3" },
            { path: "content/technologies/ts.JSON", type: "blob", sha: "sha-4" },
          ],
        });
      }
      if (url.endsWith("/git/blobs/sha-1")) {
        return jsonResponse({ content: Buffer.from("---\nrole: Eng\n---\n", "utf8").toString("base64"), encoding: "base64" });
      }
      if (url.endsWith("/git/blobs/sha-4")) {
        return jsonResponse({ content: Buffer.from(JSON.stringify({ name: "TypeScript" }), "utf8").toString("base64"), encoding: "base64" });
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    });
    const adapter = new GitHubContentAdapter({
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: "ghp_secret_token",
      apiBaseUrl: "https://api.github.test",
      fetch: fetchMock,
    });

    const files = await adapter.readContent();
    expect(files.map((f) => f.path)).toEqual(["content/experience/acme.MD", "content/technologies/ts.JSON"]);
  });
});
