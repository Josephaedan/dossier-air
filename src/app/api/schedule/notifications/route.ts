import { runDailyCheck } from "@/lib/notifications/daily";
import { sendDueDeliveries } from "@/lib/notifications/notify";
import { scheduleRoute } from "@/lib/schedule/route";

// Queues and sends the notifications that are due, and runs the day's check once it's 18:00 in the Owner's zone.
const handler = scheduleRoute("notifications", async () => ({
  delivered: await sendDueDeliveries(),
  daily: await runDailyCheck(),
}));
export { handler as GET, handler as POST };
