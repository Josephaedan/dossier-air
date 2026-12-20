import { runJobAgentCheck } from "@/lib/agent/schedule";
import { scheduleRoute } from "@/lib/schedule/route";

// Starts the job agent's day run once its hour has come; a run already today or under way starts nothing.
const handler = scheduleRoute("job-agent", async () => ({ started: await runJobAgentCheck() }));
export { handler as GET, handler as POST };
