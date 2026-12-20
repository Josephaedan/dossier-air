import { archiveUntouched } from "@/lib/archive";
import { scheduleRoute } from "@/lib/schedule/route";

// Moves untouched postings to the Archive; idempotent, so a repeat moves nothing more.
const handler = scheduleRoute("archive", async () => ({ moved: await archiveUntouched() }));
export { handler as GET, handler as POST };
