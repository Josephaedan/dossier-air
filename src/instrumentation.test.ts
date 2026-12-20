import { beforeEach, describe, expect, it, vi } from "vitest";

// Start-up does environment validation and nothing else (A5): every other
// start-up job is a module this test would see loaded.

const loaded = vi.hoisted(() => new Set<string>());
const checkEnvOnStartup = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => {
  loaded.add("@/lib/env");
  return { checkEnvOnStartup };
});

vi.mock("@/lib/log", () => {
  loaded.add("@/lib/log");
  return {};
});
vi.mock("@/lib/prisma", () => {
  loaded.add("@/lib/prisma");
  return {};
});
vi.mock("@/lib/auth/login-throttle", () => {
  loaded.add("@/lib/auth/login-throttle");
  return {};
});
vi.mock("@/lib/jobs/runner", () => {
  loaded.add("@/lib/jobs/runner");
  return {};
});
vi.mock("@/lib/frozen-copy", () => {
  loaded.add("@/lib/frozen-copy");
  return {};
});
vi.mock("@/lib/jobs/retention", () => {
  loaded.add("@/lib/jobs/retention");
  return {};
});
vi.mock("@/lib/backup-schedule", () => {
  loaded.add("@/lib/backup-schedule");
  return {};
});
vi.mock("@/lib/google/sync", () => {
  loaded.add("@/lib/google/sync");
  return {};
});
vi.mock("@/lib/agent/schedule", () => {
  loaded.add("@/lib/agent/schedule");
  return {};
});
vi.mock("@/lib/notifications/notify", () => {
  loaded.add("@/lib/notifications/notify");
  return {};
});
vi.mock("@/lib/notifications/daily", () => {
  loaded.add("@/lib/notifications/daily");
  return {};
});
vi.mock("@/lib/startups/schedule", () => {
  loaded.add("@/lib/startups/schedule");
  return {};
});
vi.mock("@/lib/job-search/config", () => {
  loaded.add("@/lib/job-search/config");
  return {};
});
vi.mock("@/lib/portals/installed", () => {
  loaded.add("@/lib/portals/installed");
  return {};
});
vi.mock("@/lib/library", () => {
  loaded.add("@/lib/library");
  return {};
});
vi.mock("@/lib/agent/fill-coverage", () => {
  loaded.add("@/lib/agent/fill-coverage");
  return {};
});
vi.mock("@/lib/agent/move-in", () => {
  loaded.add("@/lib/agent/move-in");
  return {};
});
vi.mock("@/lib/archive", () => {
  loaded.add("@/lib/archive");
  return {};
});
vi.mock("@/lib/usage-ping", () => {
  loaded.add("@/lib/usage-ping");
  return {};
});
vi.mock("@/lib/settings-data", () => {
  loaded.add("@/lib/settings-data");
  return {};
});

import { register } from "./instrumentation";

describe("start-up", () => {
  beforeEach(() => {
    loaded.clear();
    checkEnvOnStartup.mockClear();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
  });

  it("validates the environment and loads nothing else", async () => {
    await register();
    expect(checkEnvOnStartup).toHaveBeenCalledOnce();
    expect([...loaded]).toEqual(["@/lib/env"]);
  });

  it("does nothing outside the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(checkEnvOnStartup).not.toHaveBeenCalled();
    expect([...loaded]).toEqual([]);
  });
});
