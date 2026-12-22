// The end-to-end run's GitHub (#24), started by playwright.config.ts. The app's Git content adapter
// calls it because appEnv() in e2e/support.ts sets DOSSIER_GITHUB_TEST_BASE_URL: it holds one
// repository (octocat/portfolio) in memory and answers GitHub's REST API as the database tests'
// FakeGitHub does (src/test/fake-github.ts). A spec drives the repository from outside:
//   POST /_test/reset {files}   a fresh repository with these files (path -> content)
//   POST /_test/merge/<n>       merge pull request n          POST /_test/close/<n>   close it unmerged
//   POST /_test/fail {status}   answer every request with this status (null: answer normally again)
//   POST /_test/push {changes}  someone pushes to the default branch (null deletes a file)
//   GET  /_test/state           { pulls, files: { <branch>: { path: content } }, requests }

import { createServer, type IncomingMessage } from "node:http";

import { FakeGitHub } from "../src/test/fake-github.ts";

const port = Number(process.env.FAKE_GITHUB_PORT ?? 3995);
let github = new FakeGitHub();

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

createServer(async (request, response) => {
  const send = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  try {
    const url = request.url ?? "/";
    const method = request.method ?? "GET";
    const text = await readBody(request);
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    if (url === "/health") return send(200, { ok: true });
    if (url.startsWith("/_test/")) {
      const path = url.slice("/_test/".length);
      let match: RegExpExecArray | null;
      if (method === "POST" && path === "reset") github = new FakeGitHub((body?.files ?? {}) as Record<string, string>);
      else if (method === "POST" && path === "fail") {
        const status = body?.status;
        github.fail = typeof status === "number" ? () => ({ status, body: { message: "Resource not accessible by personal access token" } }) : null;
      } else if (method === "POST" && path === "push") github.pushToDefault((body?.changes ?? {}) as Record<string, string | null>);
      else if (method === "POST" && (match = /^merge\/(\d+)$/.exec(path))) github.merge(Number(match[1]));
      else if (method === "POST" && (match = /^close\/(\d+)$/.exec(path))) github.close(Number(match[1]));
      else if (method === "GET" && path === "state") {
        const files = Object.fromEntries([...github.branches.keys()].map((branch) => [branch, Object.fromEntries(github.files(branch))]));
        return send(200, { pulls: github.pulls, files, requests: github.requests });
      } else return send(404, { message: "Not Found" });
      return send(200, { ok: true });
    }
    const reply = await github.handle(method, url, body);
    send(reply.status, reply.body);
  } catch (error) {
    send(500, { message: error instanceof Error ? error.message : String(error) });
  }
}).listen(port, "127.0.0.1", () => console.log(`Fake GitHub on ${port}`));
