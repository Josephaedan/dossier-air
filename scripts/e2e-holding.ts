// Holds the screen after each step of an end-to-end test in recording mode
// (e2e/record.ts). Pure: the sleep is passed in, so the tests don't wait.

export type HoldOptions = {
  /** How long to hold after a step, in milliseconds. 0 returns the target unchanged. */
  holdMs: number;
  /** Whether a method's call holds after it resolves, by the method's name. */
  holdAfter: (method: string) => boolean;
  /**
   * Also wrap object properties (expect's `not`). Off by default: a locator's
   * frame and other objects must keep their identity, which Playwright checks.
   */
  wrapProperties?: boolean;
  sleep?: (ms: number) => Promise<void>;
};

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Wraps `target` (a Page, a Locator, expect's matchers) so that calling a
 * method whose name `holdAfter` accepts waits `holdMs` once its promise
 * resolves. A failed step doesn't hold, so its error shows at once. Objects a
 * method returns are wrapped the same way, and so are object properties when
 * `wrapProperties` is set.
 */
export function holding<T extends object>(target: T, options: HoldOptions): T {
  if (options.holdMs <= 0) return target;
  const sleep = options.sleep ?? sleepFor;
  const wrap = (value: unknown): unknown =>
    value !== null && typeof value === "object" ? holding(value, options) : value;

  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") return options.wrapProperties ? wrap(value) : value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, object, args);
        if (!(result instanceof Promise)) return wrap(result);
        const name = typeof property === "string" ? property : "";
        const hold = options.holdAfter(name);
        return result.then(async (resolved: unknown) => {
          if (hold) await sleep(options.holdMs);
          return wrap(resolved);
        });
      };
    },
  });
}
