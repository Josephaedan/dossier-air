import { sendDueProposals } from "@/lib/content-source/proposal-schedule";
import { scheduleRoute } from "@/lib/schedule/route";

// Sends the Proposed changes that haven't reached the connected repository, and settles a merged or closed pull request.
const handler = scheduleRoute("content-proposals", sendDueProposals);
export { handler as GET, handler as POST };
