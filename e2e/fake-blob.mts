// The end-to-end run's private Blob store (ADR-0008), started by playwright.config.ts.
// The app's @vercel/blob calls go here, because appEnv() in e2e/support.ts sets
// VERCEL_BLOB_API_URL to this server: it answers the Blob API's own requests (the
// shapes the SDK sends and reads), keeping files in memory. The browser's uploads
// (a file too big for a request body, issue #12) reach the API root as well; a spec
// routes them here (routeBrowserBlobUploads). Private files are served at /blob/<pathname>.
// POST /_test/reset empties the store; a put may set its upload time with x-e2e-uploaded-at.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const port = Number(process.env.FAKE_BLOB_PORT ?? 3996);
const origin = `http://127.0.0.1:${port}`;
const files = new Map<string, { body: Buffer; contentType: string; uploadedAt: Date }>();

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "*",
};

const readBody = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });

const send = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json", ...CORS });
  response.end(JSON.stringify(body));
};

/** A file's metadata, as the Blob API describes it. */
function describe(pathname: string) {
  const file = files.get(pathname)!;
  const name = pathname.split("/").pop();
  return {
    url: `${origin}/blob/${pathname}`,
    downloadUrl: `${origin}/blob/${pathname}?download=1`,
    pathname,
    size: file.body.length,
    contentType: file.contentType,
    contentDisposition: `attachment; filename="${name}"`,
    cacheControl: "private, no-cache",
    uploadedAt: file.uploadedAt.toISOString(),
    etag: `"${file.body.length}"`,
  };
}

/** The pathname a `url` argument names: a pathname as it is, or the path of a URL of this store. */
const pathnameOf = (value: string) => (value.startsWith("http") ? decodeURIComponent(new URL(value).pathname.replace(/^\/blob\//, "")) : value);

createServer(async (request, response) => {
  // A browser preflight names the upload's headers, authorization among them, which "*" doesn't cover.
  if (request.method === "OPTIONS") {
    return void response.writeHead(204, { ...CORS, "access-control-allow-headers": String(request.headers["access-control-request-headers"] ?? "*") }).end();
  }
  const url = new URL(request.url ?? "/", origin);
  if (url.pathname === "/health") return send(response, 200, { ok: true });

  if (url.pathname === "/_test/reset" && request.method === "POST") {
    files.clear();
    return send(response, 200, { ok: true });
  }

  if (url.pathname.startsWith("/blob/") && request.method === "GET") {
    const file = files.get(decodeURIComponent(url.pathname.slice("/blob/".length)));
    if (!file) return send(response, 404, { error: { code: "not_found", message: "The requested blob does not exist" } });
    return void response.writeHead(200, { "content-type": file.contentType, "content-length": file.body.length, ...CORS }).end(file.body);
  }

  if (url.pathname === "/delete" && request.method === "POST") {
    const { urls } = JSON.parse((await readBody(request)).toString("utf8")) as { urls: string[] };
    for (const value of urls) files.delete(pathnameOf(value));
    return send(response, 200, {});
  }

  if (url.pathname === "/" && request.method === "GET") {
    const head = url.searchParams.get("url");
    if (head !== null) {
      const pathname = pathnameOf(head);
      if (!files.has(pathname)) return send(response, 404, { error: { code: "not_found", message: "The requested blob does not exist" } });
      return send(response, 200, describe(pathname));
    }
    const prefix = url.searchParams.get("prefix") ?? "";
    const blobs = [...files.keys()].filter((name) => name.startsWith(prefix)).sort().map(describe);
    return send(response, 200, { blobs, hasMore: false });
  }

  const pathname = url.searchParams.get("pathname");
  if (url.pathname === "/" && pathname && (request.method === "PUT" || request.method === "POST")) {
    const body = await readBody(request);
    if (request.headers["x-allow-overwrite"] === "0" && files.has(pathname)) return send(response, 400, { error: { code: "bad_request", message: "This blob already exists" } });
    const contentType = String(request.headers["x-content-type"] ?? request.headers["content-type"] ?? "application/octet-stream");
    const uploadedAt = request.headers["x-e2e-uploaded-at"] ? new Date(String(request.headers["x-e2e-uploaded-at"])) : new Date();
    files.set(pathname, { body, contentType, uploadedAt });
    return send(response, 200, describe(pathname));
  }

  send(response, 404, { error: { code: "not_found", message: "Not a Blob API request" } });
}).listen(port, "127.0.0.1", () => console.log(`Fake Blob store on ${origin}`));
