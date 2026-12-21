import { test as base, type Page } from "@playwright/test";

import { e2eRecordingHoldMs } from "../scripts/e2e-recording";

// The `test` for a spec that should read well when recorded (`yarn test:e2e:record`,
// docs/agents/pr-standard.md). In recording mode it holds the screen after each
// page change or action (toasts, progress messages and new rows then stay in
// view), and once more before the test ends. Otherwise it changes nothing, so
// `yarn test:e2e` and CI run at full speed. Import `test` from here instead of
// "@playwright/test" to opt a spec in.

const holdMs = e2eRecordingHoldMs(process.env);

/** Page and locator methods that change what's on screen: a hold follows them. */
const ACTIONS = new Set([
  "goto",
  "reload",
  "goBack",
  "goForward",
  "click",
  "dblclick",
  "tap",
  "fill",
  "clear",
  "press",
  "pressSequentially",
  "type",
  "check",
  "uncheck",
  "setChecked",
  "selectOption",
  "hover",
  "dragTo",
  "setInputFiles",
]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wraps an object so its methods return wrapped objects and actions hold afterwards. */
function holding<T extends object>(target: T): T {
  const wrap = (value: unknown): unknown => (value !== null && typeof value === "object" ? holding(value) : value);
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, object, args);
        const acts = typeof property === "string" && ACTIONS.has(property);
        if (result instanceof Promise) {
          return result.then(async (resolved: unknown) => {
            if (acts) await sleep(holdMs);
            return wrap(resolved);
          });
        }
        return wrap(result);
      };
    },
  });
}

export const test = base.extend({
  page: async ({ page }, runTest) => {
    if (!holdMs) {
      await runTest(page);
      return;
    }
    await runTest(holding<Page>(page));
    // The final state, before the test ends.
    await sleep(holdMs);
  },
});
