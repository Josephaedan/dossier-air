// Lets scripts load the app's server modules outside Next.js, where
// `server-only` (which Next resolves itself) throws. backfill-old-export loads
// it with `tsx --require`; the app itself never does.
import Module from "node:module";
import { fileURLToPath } from "node:url";

const empty = fileURLToPath(new URL("./server-only-empty.cjs", import.meta.url));
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return resolve.call(this, request === "server-only" ? empty : request, ...rest);
};
