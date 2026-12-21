import type { Metadata } from "next";

import { listLeads } from "@/lib/leads-data";
import { userTimeZone } from "@/lib/time-zone";

import { LeadsScreen } from "./leads-screen";

export const metadata: Metadata = { title: "Leads" };

/**
 * Leads from Visitors' Tailored resume requests (#20, ADR-0010): keeps the
 * posting, company, title, match and time — never Visitor data. Deleted after
 * 180 days.
 */
export default async function LeadsPage() {
  const [leads, timeZone] = await Promise.all([listLeads(), userTimeZone()]);
  return <LeadsScreen leads={leads} timeZone={timeZone} />;
}
