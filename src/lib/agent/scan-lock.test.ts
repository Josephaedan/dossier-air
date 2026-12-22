import { beforeEach, expect, it, vi } from "vitest";

import { withAgentScanLock } from "./scan-lock";

const fake = vi.hoisted(() => ({
  connect: vi.fn(async () => {}),
  query: vi.fn(async () => ({ rows: [{ locked: true }] })),
  end: vi.fn(async () => {}),
  options: vi.fn(),
  env: { DATABASE_URL: "" },
}));
vi.mock("@/lib/env", () => ({ env: fake.env }));
vi.mock("pg", () => ({ Client: class {
  constructor(options: unknown) {
    fake.options(options);
  }
  on() {}
  connect = fake.connect;
  query = fake.query;
  end = fake.end;
} }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); });

it.each([
  ["Supabase", "postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres", "postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres"],
  ["Neon", "postgresql://u:p@ep-calm-sky-123-pooler.eu-central-1.aws.neon.tech/neondb", "postgresql://u:p@ep-calm-sky-123.eu-central-1.aws.neon.tech/neondb"],
  ["another server", "postgresql://u:p@db.example.com:5432/x", "postgresql://u:p@db.example.com:5432/x"],
])("holds the lock on a session connection on %s: a transaction pooler would drop it (#82)", async (_, app, session) => {
  fake.env.DATABASE_URL = app;
  await withAgentScanLock(async () => "done");
  expect(fake.options).toHaveBeenCalledWith({ connectionString: session });
});

it("cleans up failed connects, without masking the original connection error", async () => {
  fake.connect.mockRejectedValueOnce(new Error("connect failed"));
  fake.end.mockRejectedValueOnce(new Error("close failed too"));
  const work = vi.fn(async () => "unused");
  await expect(withAgentScanLock(work, "postgresql://unused")).rejects.toThrow("connect failed");
  expect(fake.end).toHaveBeenCalledOnce();
  expect(work).not.toHaveBeenCalled();
});

it("preserves evaluation errors when cleanup also fails", async () => {
  fake.end.mockRejectedValueOnce(new Error("close failed"));
  await expect(withAgentScanLock(async () => { throw new Error("evaluation failed"); }, "postgresql://unused")).rejects.toThrow("evaluation failed");
  expect(fake.end).toHaveBeenCalledOnce();
});
