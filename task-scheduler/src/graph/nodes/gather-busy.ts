import { calendarEvents } from "../../clients/gogcli-mcp-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { PlanState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

export async function gatherBusyNode(state: PlanState): Promise<Partial<PlanState>> {
  if (!config.gmailAccount) {
    return { gaps: ["busy skipped: GMAIL_ACCOUNT not set"] };
  }
  const deadlineMs = state.resolvedDeadlineMs;
  if (!deadlineMs) return { gaps: ["busy skipped: deadline unresolved"] };

  const fromIso = new Date(Date.now()).toISOString();
  const toIso = new Date(deadlineMs).toISOString();

  try {
    const events = await withTimeout(
      calendarEvents({ timeMin: fromIso, timeMax: toIso, limit: 500, all: true }),
      config.graph.gatherTimeoutMs,
      "gather-busy",
    );
    // отбрасываем cancelled и события без start/end
    const busy = events.filter((e) => e.start && e.end && e.status !== "cancelled");
    return { busy };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "gather-busy failed");
    return { gaps: [`busy unavailable: ${(err as Error).message}`] };
  }
}
