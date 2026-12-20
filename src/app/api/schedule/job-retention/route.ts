import { sweepFinishedJobs } from "@/lib/jobs/retention";
import { scheduleRoute } from "@/lib/schedule/route";

// Deletes finished jobs past "Keep task data for"; idempotent.
const handler = scheduleRoute("job-retention", async () => ({ deleted: await sweepFinishedJobs() }));
export { handler as GET, handler as POST };
