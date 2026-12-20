import { runInboxCheckIfDue } from "@/lib/google/sync";
import { scheduleRoute } from "@/lib/schedule/route";

// Calendar and mail check for replies, once per the Gmail interval in Settings.
const handler = scheduleRoute("inbox", () => runInboxCheckIfDue());
export { handler as GET, handler as POST };
