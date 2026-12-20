import { describe, expect, it } from "vitest";

import { deploymentOrigin, isPdf, scheduleFailure, scheduleRequest } from "./smoke";

describe("deploymentOrigin", () => {
  it("accepts a deployment address and drops a trailing slash", () => {
    expect(deploymentOrigin("https://dossier.example.com/")).toBe("https://dossier.example.com");
    expect(deploymentOrigin("https://dossier-air.vercel.app")).toBe("https://dossier-air.vercel.app");
  });

  it("accepts a local address, for checking a production build on this computer", () => {
    expect(deploymentOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("refuses a path, a query or another scheme, since the smoke test adds its own paths", () => {
    expect(() => deploymentOrigin("https://dossier.example.com/login")).toThrow(/no path/);
    expect(() => deploymentOrigin("https://dossier.example.com/?x=1")).toThrow(/no path/);
    expect(() => deploymentOrigin("ftp://dossier.example.com")).toThrow(/http/);
  });

  it("refuses an empty address, naming what to pass", () => {
    expect(() => deploymentOrigin("")).toThrow(/deployment address/);
  });
});

describe("scheduleRequest", () => {
  it("posts to the archive schedule endpoint with the secret as a bearer token", () => {
    const request = scheduleRequest("https://dossier.example.com", "s".repeat(32));
    expect(request.url).toBe("https://dossier.example.com/api/schedule/archive");
    expect(request.method).toBe("POST");
    expect(request.headers.authorization).toBe(`Bearer ${"s".repeat(32)}`);
  });
});

describe("scheduleFailure", () => {
  it("is null for a 200 answer whose body says what the endpoint did", () => {
    expect(scheduleFailure(200, '{"moved":0}')).toBeNull();
  });

  it("names the status when the endpoint refuses the secret or fails", () => {
    expect(scheduleFailure(401, "{}")).toMatch(/401/);
    expect(scheduleFailure(500, "Internal error")).toMatch(/500/);
  });

  it("flags a 200 whose body is not JSON, such as a sign-in page", () => {
    expect(scheduleFailure(200, "<!doctype html>")).toMatch(/JSON/);
  });
});

describe("isPdf", () => {
  it("recognises a PDF by its header", () => {
    expect(isPdf(new TextEncoder().encode("%PDF-1.7\n..."))).toBe(true);
  });

  it("rejects anything else, such as an HTML error page", () => {
    expect(isPdf(new TextEncoder().encode("<html>"))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });
});
