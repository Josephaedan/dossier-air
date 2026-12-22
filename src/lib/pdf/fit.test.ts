import { expect, it, vi } from "vitest";

import { fittedRender } from "./fit";

const pages = (count: number) => new TextEncoder().encode(`%PDF ${"/Type /Page ".repeat(count)}`);

it("squeezes a step at a time until the PDF fits one page, and sends the last try when none does (#88)", async () => {
  const render = vi.fn(async (fit: number) => pages(fit === 2 ? 1 : 2));
  expect(await fittedRender(render, (pdf) => pdf, true)).toEqual(pages(1));
  expect(render.mock.calls).toEqual([[0], [1], [2]]);
  const never = vi.fn(async () => pages(2));
  await fittedRender(never, (pdf) => pdf, true);
  expect(never).toHaveBeenCalledTimes(5);
});

it("renders once when it isn't asked to fit", async () => {
  const render = vi.fn(async () => pages(3));
  await fittedRender(render, (pdf) => pdf, false);
  expect(render).toHaveBeenCalledExactlyOnceWith(0);
});
