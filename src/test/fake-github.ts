// An in-memory stand-in for the parts of GitHub's REST API that the Git content
// adapter uses (ADR-0002): one repository with branches, commits, trees, blobs
// and pull requests. Database tests call `fetch`, the end-to-end tests serve
// `handle` over HTTP (e2e/fake-github.mts), so both run the adapter's real
// requests. It only uses syntax Node can run without a build.
import { createHash } from "node:crypto";

export type FakePull = {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: "open" | "closed";
  merged: boolean;
  html_url: string;
};

export type FakeCommit = { sha: string; message: string; tree: string; parents: string[] };

export type FakeReply = { status: number; body: unknown };

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

export class FakeGitHub {
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch: string;
  /** Every request seen, "METHOD /path", for assertions. */
  readonly requests: string[] = [];
  readonly pulls: FakePull[] = [];
  readonly commits = new Map<string, FakeCommit>();
  /** Each tree is a whole snapshot: path -> content. */
  readonly trees = new Map<string, Map<string, string>>();
  readonly branches = new Map<string, string>();
  /** Makes a request fail before it's handled: return a reply to answer with (e.g. `{ status: 500, body: {} }`). */
  fail: ((method: string, path: string) => FakeReply | null) | null = null;
  /** Called with each request before it's handled, e.g. to make an edit in the middle of a push. */
  onRequest: ((method: string, path: string) => Promise<void> | void) | null = null;
  private counter = 0;

  constructor(files: Record<string, string> = {}, options: { owner?: string; repo?: string; defaultBranch?: string } = {}) {
    this.owner = options.owner ?? "octocat";
    this.repo = options.repo ?? "portfolio";
    this.defaultBranch = options.defaultBranch ?? "main";
    const tree = this.addTree(new Map(Object.entries(files)));
    const commit = this.addCommit("Initial commit", tree, []);
    this.branches.set(this.defaultBranch, commit);
  }

  private addTree(files: Map<string, string>): string {
    const sha = sha1(`tree-${++this.counter}`);
    this.trees.set(sha, files);
    return sha;
  }

  private addCommit(message: string, tree: string, parents: string[]): string {
    const sha = sha1(`commit-${++this.counter}`);
    this.commits.set(sha, { sha, message, tree, parents });
    return sha;
  }

  /** The files at the head of a branch. */
  files(branch = this.defaultBranch): Map<string, string> {
    const head = this.branches.get(branch);
    const commit = head ? this.commits.get(head) : undefined;
    return new Map(commit ? this.trees.get(commit.tree) : []);
  }

  /** The commit messages on a branch since it left the default branch's history, newest first. */
  branchCommits(branch: string): string[] {
    const messages: string[] = [];
    const stop = new Set<string>();
    for (let sha = this.branches.get(this.defaultBranch); sha; sha = this.commits.get(sha)?.parents[0]) stop.add(sha);
    for (let sha = this.branches.get(branch); sha && !stop.has(sha); sha = this.commits.get(sha)?.parents[0]) {
      messages.push(this.commits.get(sha)?.message ?? "");
    }
    return messages;
  }

  /** Someone pushes to the default branch. `null` deletes a file. */
  pushToDefault(changes: Record<string, string | null>, message = "Edit content"): void {
    const files = this.files();
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) files.delete(path);
      else files.set(path, content);
    }
    const head = this.branches.get(this.defaultBranch)!;
    this.branches.set(this.defaultBranch, this.addCommit(message, this.addTree(files), [head]));
  }

  /** Someone commits to a branch other than the default, e.g. to fix a pull request by hand. `null` deletes a file. */
  pushToBranch(branch: string, changes: Record<string, string | null>, message = "Edit on GitHub"): void {
    const files = this.files(branch);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) files.delete(path);
      else files.set(path, content);
    }
    const head = this.branches.get(branch)!;
    this.branches.set(branch, this.addCommit(message, this.addTree(files), [head]));
  }

  /** Merges a pull request: its branch's files become the default branch's, as after a fast-forward. */
  merge(number: number): void {
    const pull = this.pull(number);
    const files = this.files(pull.head);
    const head = this.branches.get(this.defaultBranch)!;
    this.branches.set(this.defaultBranch, this.addCommit(`Merge pull request #${number}`, this.addTree(files), [head]));
    pull.state = "closed";
    pull.merged = true;
  }

  /** Closes a pull request without merging it. */
  close(number: number): void {
    this.pull(number).state = "closed";
  }

  pull(number: number): FakePull {
    const pull = this.pulls.find((entry) => entry.number === number);
    if (!pull) throw new Error(`No pull request #${number}.`);
    return pull;
  }

  openPulls(): FakePull[] {
    return this.pulls.filter((entry) => entry.state === "open");
  }

  /** `fetch`, for the adapter's `fetch` option. */
  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    const reply = await this.handle(method, url.pathname + url.search, body);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  };

  async handle(method: string, pathAndQuery: string, body?: unknown): Promise<FakeReply> {
    const [path, query = ""] = pathAndQuery.split("?");
    this.requests.push(`${method} ${path}`);
    await this.onRequest?.(method, path);
    const failed = this.fail?.(method, path);
    if (failed) return failed;
    const prefix = `/repos/${this.owner}/${this.repo}`;
    if (!path.startsWith(prefix)) return { status: 404, body: { message: "Not Found" } };
    const route = path.slice(prefix.length);
    const data = (body ?? {}) as Record<string, unknown>;
    const ok = (reply: unknown, status = 200): FakeReply => ({ status, body: reply });
    const missing = (): FakeReply => ({ status: 404, body: { message: "Not Found" } });

    let match: RegExpExecArray | null;
    if (method === "GET" && (match = /^\/git\/trees\/(.+)$/.exec(route))) {
      const files = this.files(decodeURIComponent(match[1]));
      if (!this.branches.has(decodeURIComponent(match[1]))) return missing();
      return ok({ truncated: false, tree: [...files].map(([filePath, content]) => ({ path: filePath, type: "blob", sha: sha1(`blob ${content}`) })) });
    }
    if (method === "GET" && (match = /^\/git\/blobs\/(.+)$/.exec(route))) {
      for (const files of this.trees.values()) {
        for (const content of files.values()) {
          if (sha1(`blob ${content}`) === match[1]) return ok({ content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" });
        }
      }
      return missing();
    }
    if (method === "GET" && (match = /^\/git\/ref\/heads\/(.+)$/.exec(route))) {
      const head = this.branches.get(decodeURIComponent(match[1]));
      return head ? ok({ object: { sha: head } }) : missing();
    }
    if (method === "POST" && route === "/git/refs") {
      const ref = String(data.ref).replace(/^refs\/heads\//, "");
      if (this.branches.has(ref)) return { status: 422, body: { message: "Reference already exists" } };
      this.branches.set(ref, String(data.sha));
      return ok({ object: { sha: String(data.sha) } }, 201);
    }
    if (method === "PATCH" && (match = /^\/git\/refs\/heads\/(.+)$/.exec(route))) {
      const branch = decodeURIComponent(match[1]);
      if (!this.branches.has(branch)) return missing();
      const current = this.branches.get(branch)!;
      const next = String(data.sha);
      if (data.force !== true && !this.isAncestor(current, next)) return { status: 422, body: { message: "Update is not a fast forward" } };
      this.branches.set(branch, next);
      return ok({ object: { sha: next } });
    }
    if (method === "GET" && (match = /^\/git\/commits\/(.+)$/.exec(route))) {
      const commit = this.commits.get(match[1]);
      return commit ? ok({ sha: commit.sha, tree: { sha: commit.tree } }) : missing();
    }
    if (method === "POST" && route === "/git/trees") {
      const base = this.trees.get(String(data.base_tree));
      if (!base) return missing();
      const files = new Map(base);
      for (const entry of data.tree as { path: string; content?: string; sha?: string | null }[]) {
        if (entry.sha === null) files.delete(entry.path);
        else files.set(entry.path, String(entry.content));
      }
      return ok({ sha: this.addTree(files) }, 201);
    }
    if (method === "POST" && route === "/git/commits") {
      const parents = data.parents as string[];
      return ok({ sha: this.addCommit(String(data.message), String(data.tree), parents) }, 201);
    }
    if (method === "GET" && route === "/pulls") {
      const params = new URLSearchParams(query);
      const head = params.get("head")?.split(":")[1];
      const state = params.get("state") ?? "open";
      return ok(this.pulls.filter((pull) => (state === "all" || pull.state === state) && (!head || pull.head === head)));
    }
    if (method === "POST" && route === "/pulls") {
      const number = this.pulls.length + 1;
      const pull: FakePull = {
        number,
        title: String(data.title),
        body: String(data.body),
        head: String(data.head),
        base: String(data.base),
        state: "open",
        merged: false,
        html_url: `https://github.com/${this.owner}/${this.repo}/pull/${number}`,
      };
      if (this.openPulls().some((entry) => entry.head === pull.head)) return { status: 422, body: { message: "A pull request already exists" } };
      this.pulls.push(pull);
      return ok(pull, 201);
    }
    if ((match = /^\/pulls\/(\d+)$/.exec(route))) {
      const pull = this.pulls.find((entry) => entry.number === Number(match![1]));
      if (!pull) return missing();
      if (method === "PATCH") {
        if (typeof data.title === "string") pull.title = data.title;
        if (typeof data.body === "string") pull.body = data.body;
      }
      return ok(pull);
    }
    return { status: 404, body: { message: `Unhandled ${method} ${path}` } };
  }

  private isAncestor(ancestor: string, descendant: string): boolean {
    for (let sha: string | undefined = descendant; sha; sha = this.commits.get(sha)?.parents[0]) if (sha === ancestor) return true;
    return false;
  }
}
