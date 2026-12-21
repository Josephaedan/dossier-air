import { describe, expect, it } from "vitest";

import { holding } from "./e2e-holding";

// A fake sleep records each hold and resolves at once, so the tests don't wait.
function fakeSleep() {
  const holds: number[] = [];
  const sleep = async (ms: number) => {
    holds.push(ms);
  };
  return { holds, sleep };
}

describe("holding", () => {
  it("returns the target itself when the hold is 0, so normal runs are unchanged", () => {
    const target = { click: async () => "done" };
    expect(holding(target, { holdMs: 0, holdAfter: () => true })).toBe(target);
  });

  it("resolves an action to the same result it would have without the hold", async () => {
    const { sleep } = fakeSleep();
    const target = { click: async () => "clicked" };
    const wrapped = holding(target, { holdMs: 300, holdAfter: (name) => name === "click", sleep });
    await expect(wrapped.click()).resolves.toBe("clicked");
  });

  it("holds for the hold duration after an action resolves, not before", async () => {
    const order: string[] = [];
    const target = {
      click: async () => {
        order.push("click");
      },
    };
    const wrapped = holding(target, {
      holdMs: 300,
      holdAfter: (name) => name === "click",
      sleep: async (ms) => {
        order.push(`hold ${ms}`);
      },
    });
    await wrapped.click();
    expect(order).toEqual(["click", "hold 300"]);
  });

  it("doesn't hold after a method that isn't in the list", async () => {
    const { holds, sleep } = fakeSleep();
    const target = { textContent: async () => "text" };
    const wrapped = holding(target, { holdMs: 300, holdAfter: (name) => name === "click", sleep });
    await expect(wrapped.textContent()).resolves.toBe("text");
    expect(holds).toEqual([]);
  });

  it("wraps the objects a method returns, so their actions hold too", async () => {
    const { holds, sleep } = fakeSleep();
    const locator = { fill: async (_value: string) => undefined };
    const page = { getByLabel: (_label: string) => locator };
    const wrapped = holding(page, { holdMs: 300, holdAfter: (name) => name === "fill", sleep });
    await wrapped.getByLabel("Name").fill("Ada");
    expect(holds).toEqual([300]);
  });

  it("leaves object properties alone by default, so a locator's frame keeps its identity", () => {
    const frame = { name: "main" };
    const locator = { frame };
    const wrapped = holding(locator, { holdMs: 300, holdAfter: () => true, sleep: fakeSleep().sleep });
    expect(wrapped.frame).toBe(frame);
  });

  it("wraps object properties when asked, so expect's `not` holds after its matchers too", async () => {
    const { holds, sleep } = fakeSleep();
    const matchers = { not: { toBeVisible: async () => undefined } };
    const wrapped = holding(matchers, { holdMs: 300, holdAfter: () => true, sleep, wrapProperties: true });
    await wrapped.not.toBeVisible();
    expect(holds).toEqual([300]);
  });

  it("holds nothing when the action fails, so the error shows at once", async () => {
    const { holds, sleep } = fakeSleep();
    const target = {
      click: async () => {
        throw new Error("no such button");
      },
    };
    const wrapped = holding(target, { holdMs: 300, holdAfter: () => true, sleep });
    await expect(wrapped.click()).rejects.toThrow("no such button");
    expect(holds).toEqual([]);
  });
});
