/** A single file in a connected Git repository's Portfolio content. */
export type ContentFile = {
  /** Repository-relative POSIX path, e.g. `content/experience/acme.md`. */
  path: string;
  /** UTF-8 file contents. */
  content: string;
  /** Blob SHA from the Git host, when known. */
  sha?: string;
};

export type PullRequestRequest = {
  /** Source branch holding the proposed changes. */
  branch: string;
  /** Target branch (defaults to the configured repository branch). */
  baseBranch?: string;
  /**
   * The pull request opened earlier. It's reported on, and while it's merged or
   * closed no new one is opened or changed in its place: the caller decides what that means.
   */
  number?: number;
  /** Without a title and body only `number`'s state is reported, and nothing is opened or changed. */
  title?: string;
  body?: string;
};

export type PullRequestResult = {
  number: number;
  url: string;
  branch: string;
  /** True when a new pull request was opened; false when an open one was updated or only reported on. */
  created: boolean;
  state: "open" | "merged" | "closed";
};

/**
 * Error safe to show to the Owner when communicating with a Git content host.
 * Messages never include tokens or raw server secrets.
 */
export class ContentSourceError extends Error {
  override name = "ContentSourceError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Small host-agnostic interface for reading and proposing Portfolio content
 * (ADR-0002). GitHub is the first implementation; other hosts can implement
 * this interface later without changing the sync engine.
 */
export interface GitContentAdapter {
  /** Optional content root path used to enforce strict `<content-path>/<kind>/<file>` depth during parsing. */
  readonly contentPath?: string;
  /** Reads all supported Portfolio content files under the configured content path. */
  readContent(): Promise<ContentFile[]>;
  /**
   * Writes content files, and removes the paths in `options.remove`, in a single commit on
   * `options.branch` (or the configured branch). With `options.fresh` the branch first starts
   * again from the configured branch's head, dropping what it held.
   */
  writeContent(
    files: readonly ContentFile[],
    options: { message: string; branch?: string; remove?: readonly string[]; fresh?: boolean },
  ): Promise<{ sha: string }>;
  /** Opens a pull request for `request.branch`, or updates the existing open one; with `number` and no title, reports on that one. */
  openOrUpdatePullRequest(request: PullRequestRequest): Promise<PullRequestResult>;
}
