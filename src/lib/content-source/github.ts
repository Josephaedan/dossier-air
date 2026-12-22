import { ContentSourceError, type ContentFile, type GitContentAdapter, type PullRequestRequest, type PullRequestResult } from "./adapter";
import { contentKindForPath } from "./format";

export type GitHubAdapterOptions = {
  /** `owner/repo` slug (or full GitHub URL). */
  repo: string;
  /** Default branch to read from and target for pull requests. */
  branch: string;
  /** Directory inside the repo holding experience/, projects/, education/, achievements/, technologies/. */
  contentPath: string;
  /** Fine-grained token scoped to this single repository. */
  token: string;
  /** Overridable for tests; defaults to `https://api.github.com`. */
  apiBaseUrl?: string;
  /** Overridable for tests; defaults to global `fetch`. */
  fetch?: typeof globalThis.fetch;
  /** How long one request may take; defaults to GITHUB_TIMEOUT_MS. */
  timeoutMs?: number;
};

/** How long one request to GitHub may take: well below the lease a push holds (five minutes), so a hung request fails the push instead of outliving it. */
export const GITHUB_TIMEOUT_MS = 20_000;

/** Parses `owner/repo` or a GitHub URL into `{ owner, repo }`, or null when invalid. */
export function parseRepoSlug(input: string): { owner: string; repo: string } | null {
  const trimmed = input
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = trimmed.split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  return { owner, repo };
}

/** Normalizes a repository content path to POSIX form without leading or trailing slashes. */
export function normalizeContentPath(input: string): string {
  return input
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
}

/** Encodes a Git branch name segment-by-segment so slashes stay intact for GitHub's ref routes. */
const encodeRef = (branch: string): string => branch.split("/").map(encodeURIComponent).join("/");

/**
 * GitHub REST API implementation of `GitContentAdapter` (ADR-0002).
 * Uses `fetch` directly so tests can fake GitHub at its HTTP boundary.
 */
export class GitHubContentAdapter implements GitContentAdapter {
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  readonly contentPath: string;
  private readonly token: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(options: GitHubAdapterOptions) {
    const slug = parseRepoSlug(options.repo);
    if (!slug) throw new ContentSourceError("Enter the repository as owner/repo (for example, octocat/portfolio).");
    this.owner = slug.owner;
    this.repo = slug.repo;
    this.branch = options.branch.trim() || "main";
    this.contentPath = normalizeContentPath(options.contentPath);
    this.token = options.token.trim();
    if (!this.token) throw new ContentSourceError("Add a GitHub token scoped to this repository first.");
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? GITHUB_TIMEOUT_MS;
  }

  private async request<T>(path: string, init: RequestInit = {}, allow404 = false): Promise<T | null> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        ...init,
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "dossier-air",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "TimeoutError") throw new ContentSourceError("GitHub didn't answer in time. Try again in a moment.");
      throw new ContentSourceError("Couldn't reach GitHub. Check your network connection and try again.");
    }

    if (allow404 && response.status === 404) return null;
    if (!response.ok) {
      if (response.status === 401) {
        throw new ContentSourceError("GitHub rejected the token. Check that it's valid and not expired.", 401);
      }
      if (response.status === 403) {
        throw new ContentSourceError("GitHub refused access. Check that the token has Contents and Pull requests permission (read and write) for this repository.", 403);
      }
      if (response.status === 404) {
        throw new ContentSourceError(`Couldn't find ${this.owner}/${this.repo} or branch "${this.branch}" on GitHub.`, 404);
      }
      throw new ContentSourceError(`GitHub returned an error (${response.status}).`, response.status);
    }

    return (await response.json()) as T;
  }

  private repoPath(suffix: string): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
  }

  async readContent(): Promise<ContentFile[]> {
    const tree = await this.request<{ truncated?: boolean; tree: { path: string; type: string; sha: string }[] }>(
      this.repoPath(`/git/trees/${encodeRef(this.branch)}?recursive=1`),
    );
    if (!tree) return [];
    if (tree.truncated === true) {
      throw new ContentSourceError("GitHub truncated the repository tree. Use a narrower content path before syncing.");
    }

    const targets = tree.tree.filter(
      (entry) => entry.type === "blob" && contentKindForPath(entry.path, this.contentPath) !== null,
    );

    const files: ContentFile[] = [];
    for (const entry of targets) {
      const blob = await this.request<{ content: string; encoding: string }>(this.repoPath(`/git/blobs/${encodeURIComponent(entry.sha)}`));
      if (!blob) continue;
      const content = blob.encoding === "base64" ? Buffer.from(blob.content.replace(/\s+/g, ""), "base64").toString("utf8") : blob.content;
      files.push({ path: entry.path, sha: entry.sha, content });
    }
    return files;
  }

  async writeContent(
    files: readonly ContentFile[],
    options: { message: string; branch?: string; remove?: readonly string[]; fresh?: boolean },
  ): Promise<{ sha: string }> {
    const targetBranch = options.branch?.trim() || this.branch;
    let ref = options.fresh
      ? null
      : await this.request<{ object: { sha: string } }>(this.repoPath(`/git/ref/heads/${encodeRef(targetBranch)}`), {}, true);
    if (!ref) {
      const baseRef = await this.request<{ object: { sha: string } }>(
        this.repoPath(`/git/ref/heads/${encodeRef(this.branch)}`),
      );
      if (!baseRef) throw new ContentSourceError(`Branch "${this.branch}" doesn't exist.`, 404);
      const existing = options.fresh
        ? await this.request<{ object: { sha: string } }>(this.repoPath(`/git/ref/heads/${encodeRef(targetBranch)}`), {}, true)
        : null;
      if (existing) {
        // Whatever the old branch held was merged or turned down: it starts again from the default branch.
        ref = await this.request<{ object: { sha: string } }>(this.repoPath(`/git/refs/heads/${encodeRef(targetBranch)}`), {
          method: "PATCH",
          body: JSON.stringify({ sha: baseRef.object.sha, force: true }),
        });
      } else {
        ref = await this.request<{ object: { sha: string } }>(this.repoPath("/git/refs"), {
          method: "POST",
          body: JSON.stringify({ ref: `refs/heads/${targetBranch}`, sha: baseRef.object.sha }),
        });
      }
      if (!ref) throw new ContentSourceError(`Couldn't create branch "${targetBranch}".`);
    }

    const parentSha = ref.object.sha;
    const parentCommit = await this.request<{ tree: { sha: string } }>(
      this.repoPath(`/git/commits/${encodeURIComponent(parentSha)}`),
    );
    if (!parentCommit) throw new ContentSourceError("Couldn't read the base commit from GitHub.");

    const newTree = await this.request<{ sha: string }>(this.repoPath("/git/trees"), {
      method: "POST",
      body: JSON.stringify({
        base_tree: parentCommit.tree.sha,
        tree: [
          ...files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.content })),
          ...(options.remove ?? []).map((path) => ({ path, mode: "100644", type: "blob", sha: null })),
        ],
      }),
    });
    if (!newTree) throw new ContentSourceError("Couldn't create the Git tree on GitHub.");

    const commit = await this.request<{ sha: string }>(this.repoPath("/git/commits"), {
      method: "POST",
      body: JSON.stringify({ message: options.message, tree: newTree.sha, parents: [parentSha] }),
    });
    if (!commit) throw new ContentSourceError("Couldn't create the commit on GitHub.");

    await this.request(this.repoPath(`/git/refs/heads/${encodeRef(targetBranch)}`), {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha }),
    });

    return { sha: commit.sha };
  }

  async openOrUpdatePullRequest(request: PullRequestRequest): Promise<PullRequestResult> {
    type Pull = { number: number; html_url: string; state?: string; merged?: boolean };
    const stateOf = (pull: Pull): PullRequestResult["state"] => (pull.merged ? "merged" : pull.state === "closed" ? "closed" : "open");
    const result = (pull: Pull, created: boolean): PullRequestResult => ({
      number: pull.number,
      url: pull.html_url,
      branch: request.branch,
      created,
      state: created ? "open" : stateOf(pull),
    });
    const { title, body } = request;

    if (request.number !== undefined) {
      const known = await this.request<Pull>(this.repoPath(`/pulls/${request.number}`));
      if (!known) throw new ContentSourceError("Couldn't read the pull request from GitHub.");
      if (stateOf(known) !== "open" || title === undefined || body === undefined) return result(known, false);
      const updated = await this.request<Pull>(this.repoPath(`/pulls/${known.number}`), { method: "PATCH", body: JSON.stringify({ title, body }) });
      return result({ ...known, ...updated }, false);
    }
    if (title === undefined || body === undefined) throw new ContentSourceError("A pull request needs a title and a description.");

    const base = request.baseBranch?.trim() || this.branch;
    const headQuery = encodeURIComponent(`${this.owner}:${request.branch}`);
    const existing = await this.request<Pull[]>(this.repoPath(`/pulls?state=open&head=${headQuery}&base=${encodeURIComponent(base)}`));

    if (existing && existing.length > 0) {
      const pr = existing[0];
      const updated = await this.request<Pull>(this.repoPath(`/pulls/${pr.number}`), { method: "PATCH", body: JSON.stringify({ title, body }) });
      return result({ ...pr, ...updated }, false);
    }

    const created = await this.request<Pull>(this.repoPath("/pulls"), {
      method: "POST",
      body: JSON.stringify({ title, body, head: request.branch, base }),
    });
    if (!created) throw new ContentSourceError("Couldn't open the pull request on GitHub.");
    return result(created, true);
  }
}
