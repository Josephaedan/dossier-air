import { startDueStartupsRefresh } from "@/lib/startups/schedule";
import { scheduleRoute } from "@/lib/schedule/route";

// Startups' daily refresh, while the screen is in use and the last refresh is a day old.
const handler = scheduleRoute("startups", async () => ({ started: await startDueStartupsRefresh() }));
export { handler as GET, handler as POST };
