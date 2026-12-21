import { companyKey } from "@/lib/dedupe";

// Pure Lead helpers and constants (#20, ADR-0010).

/** How long Leads are kept before the daily schedule deletes them. */
export const LEAD_RETENTION_DAYS = 180;

/** Notice shown to Visitors where a job posting is submitted for tailoring (#20, #21). */
export const VISITOR_POSTING_NOTICE =
  "Your job posting is shared with the resume owner so they know who is hiring. No personal details or IP address are stored.";

/** UTC calendar day key ("YYYY-MM-DD") used to fold same-company requests. */
export function leadDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Normalized company key for same-day folding, reusing the posting deduplicator. */
export function leadCompanyKey(company: string): string {
  return companyKey(company);
}
