// The parts of the smoke test (scripts/smoke-test.ts) that don't touch a
// browser or the network, so they can be tested on their own.

/** The schedule endpoint the smoke test calls: the Archive's, which only moves untouched postings and is safe to repeat. */
export const SMOKE_SCHEDULE_PATH = "/api/schedule/archive";

/** A deployment's address with no path, for the smoke test to add its own. Throws with the reason when it isn't one. */
export function deploymentOrigin(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Give the deployment address, e.g. https://dossier-air.vercel.app.");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`"${trimmed}" isn't a web address. Give the deployment address, e.g. https://dossier-air.vercel.app.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The deployment address must start with https:// (or http:// for a local build).");
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error("The deployment address must have no path, query or fragment after the host.");
  }
  return url.origin;
}

export type ScheduleRequest = {
  url: string;
  method: "POST";
  headers: { authorization: string };
};

/** The call that runs a schedule endpoint, authorised with CRON_SECRET as Vercel sends it. */
export function scheduleRequest(origin: string, cronSecret: string): ScheduleRequest {
  return {
    url: `${origin}${SMOKE_SCHEDULE_PATH}`,
    method: "POST",
    headers: { authorization: `Bearer ${cronSecret}` },
  };
}

/** Why a schedule call failed, or null when it worked: a 200 with a JSON body. */
export function scheduleFailure(status: number, body: string): string | null {
  if (status !== 200) return `The schedule endpoint answered ${status}. Check that CRON_SECRET matches the one in the deployment.`;
  try {
    JSON.parse(body);
    return null;
  } catch {
    return "The schedule endpoint answered 200, but not with JSON, so it probably isn't Dossier Air's endpoint.";
  }
}

/** Whether downloaded bytes start like a PDF. */
export function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
}
