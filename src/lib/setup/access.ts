import "server-only";

import { createHash, hkdfSync, timingSafeEqual } from "node:crypto";

import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";

import { isHttps } from "@/lib/auth/session";

// Who may use /setup: whoever deployed it, who chose SETUP_PASSWORD on Vercel's
// deploy page. It opens nothing once the setup is saved.

const COOKIE = "dossier_setup";
const AUDIENCE = "dossier-setup";
const LIFETIME_SECONDS = 60 * 60;
export const SETUP_PASSWORD_MIN_LENGTH = 12;

const MAX_WRONG = 10;
const WINDOW_MS = 15 * 60_000;
let wrong: number[] = [];

/** SETUP_PASSWORD when it's long enough to protect the setup, otherwise what's wrong with it. */
export function setupPassword(env: Record<string, string | undefined> = process.env): { ok: true; value: string } | { ok: false; problem: "missing" | "short" } {
  const value = env.SETUP_PASSWORD?.trim();
  if (!value) return { ok: false, problem: "missing" };
  if (value.length < SETUP_PASSWORD_MIN_LENGTH) return { ok: false, problem: "short" };
  return { ok: true, value };
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
const tokenKey = (password: string) => new Uint8Array(hkdfSync("sha256", password, "", "dossier setup-access v1", 32));

/** Checks a try at the setup password. There's no database yet, so tries are counted per server instance. */
export function trySetupPassword(candidate: string, now = Date.now()): "ok" | "wrong" | "paused" {
  const password = setupPassword();
  if (!password.ok) return "wrong";
  wrong = wrong.filter((at) => now - at < WINDOW_MS);
  if (wrong.length >= MAX_WRONG) return "paused";
  if (timingSafeEqual(digest(candidate.trim()), digest(password.value))) return "ok";
  wrong.push(now);
  return "wrong";
}

/** Lets this browser use /setup for an hour. */
export async function openSetup(): Promise<void> {
  const password = setupPassword();
  if (!password.ok) throw new Error("SETUP_PASSWORD isn't usable.");
  const token = await new SignJWT().setProtectedHeader({ alg: "HS256" }).setAudience(AUDIENCE).setExpirationTime(`${LIFETIME_SECONDS}s`).sign(tokenKey(password.value));
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "strict", path: "/setup", secure: await isHttps(), maxAge: LIFETIME_SECONDS });
}

export async function setupIsOpen(): Promise<boolean> {
  const password = setupPassword();
  const token = (await cookies()).get(COOKIE)?.value;
  if (!password.ok || !token) return false;
  try {
    await jwtVerify(token, tokenKey(password.value), { audience: AUDIENCE, algorithms: ["HS256"] });
    return true;
  } catch {
    return false;
  }
}

export async function closeSetup(): Promise<void> {
  (await cookies()).delete({ name: COOKIE, path: "/setup" });
}
