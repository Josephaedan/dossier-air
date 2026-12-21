import { createHash } from "node:crypto";

import { loadProfile } from "@/lib/profile-data";
import { loadProfileSettings } from "@/lib/profiles";
import { publicApi } from "@/lib/public-resume/api";
import { profileToJsonResume } from "@/lib/public-resume/json-resume";
import { publicProfileId } from "@/lib/public-resume/profile";
import { loadSettings } from "@/lib/settings-data";

// Content API (#27, ADR-0002): the Public profile as read-only JSON Resume
// v1.0.0, with Public fields applied. It answers 404 while the Public resume
// is off (or its chosen Public profile is gone), allows cross-origin requests
// only from the Owner's allowed sites, and lets static sites fetch it at build
// time with no Origin header.

const CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

/** RFC 9110 weak comparison for `If-None-Match` against a strong quoted ETag. */
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((candidate) => {
    const trimmed = candidate.trim();
    if (trimmed === "*") return true;
    const normalized = trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
    return normalized === etag;
  });
}

const handle = publicApi(async (request) => {
  const settings = await loadSettings();
  const profileId = await publicProfileId(settings);
  if (!profileId) return new Response(null, { status: 404 });

  const [profile, own] = await Promise.all([loadProfile(profileId), loadProfileSettings(profileId)]);
  const resume = profileToJsonResume(profile, settings.publicFields, {
    sections: own.resumeSections,
    entrySkills: settings.entrySkills,
  });
  const body = JSON.stringify(resume);
  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  const cacheHeaders = {
    etag,
    "cache-control": CACHE_CONTROL,
    "access-control-expose-headers": "ETag",
  };

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: cacheHeaders });
  }

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...cacheHeaders,
    },
  });
});

export const GET = handle;
export const OPTIONS = handle;
