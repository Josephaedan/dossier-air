import { expect as playwrightExpect, test as base, type Page } from "@playwright/test";

import { holding } from "../scripts/e2e-holding";
import { e2eRecordingSettings } from "../scripts/e2e-recording";

// What every spec imports `test` and `expect` from (instead of "@playwright/test").
// In recording mode (`yarn test:e2e:record`, docs/agents/pr-standard.md) it holds
// the screen for a moment after each page change or action, and after each
// expect resolves, so toasts and progress messages that appear during a step
// stay in view. Otherwise it changes nothing, so `yarn test:e2e` and CI run at
// full speed.

export type { APIResponse, Locator, Page } from "@playwright/test";

const { holdMs } = e2eRecordingSettings(process.env);

/** Page and locator methods that change what's on screen: a hold follows them. */
const ACTION_METHODS = new Set([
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

export const test = base.extend({
  page: async ({ page }, runTest) => {
    await runTest(holding<Page>(page, { holdMs, holdAfter: (method) => ACTION_METHODS.has(method) }));
  },
});

/** expect, with a hold after each matcher resolves (and after `.not` matchers). */
export const expect: typeof playwrightExpect = Object.assign(
  ((...args: unknown[]) =>
    holding(Reflect.apply(playwrightExpect, undefined, args) as object, { holdMs, holdAfter: () => true, wrapProperties: true })) as typeof playwrightExpect,
  playwrightExpect,
);
