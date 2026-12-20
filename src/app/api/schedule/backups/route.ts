import { runDueNightlyBackup } from "@/lib/backup-schedule";
import { scheduleRoute } from "@/lib/schedule/route";

// Nightly backups, at night in the Owner's time zone (ADR-0003).
const handler = scheduleRoute("backups", () => runDueNightlyBackup());
export { handler as GET, handler as POST };
