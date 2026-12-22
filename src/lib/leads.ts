// Pure Lead helpers and constants (#20, ADR-0010).

/** How long Leads are kept before the daily schedule deletes them. */
export const LEAD_RETENTION_DAYS = 180;

/** Notice shown to Visitors where a job posting is submitted for tailoring (#20, #21). */
export const VISITOR_POSTING_NOTICE =
  "Your job posting is read by AI and shared with the resume owner, who may keep it, so leave out anything private. Your IP address isn't stored with it; a scrambled code made from it limits how often you can ask.";

/** UTC calendar day key ("YYYY-MM-DD") used to fold same-company requests. */
export function leadDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}
