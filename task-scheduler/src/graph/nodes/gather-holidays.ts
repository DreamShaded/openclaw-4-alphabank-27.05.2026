import { calendarEvents } from "../../clients/gogcli-mcp-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { PlanState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

export async function gatherHolidaysNode(state: PlanState): Promise<Partial<PlanState>> {
  const deadlineMs = state.resolvedDeadlineMs;
  if (!deadlineMs) return { gaps: ["holidays skipped: deadline unresolved"] };

  if (!config.holidaysCalendarId) {
    return { gaps: ["holidays_unavailable: HOLIDAYS_CALENDAR_ID not set"] };
  }

  const fromIso = new Date(Date.now()).toISOString();
  const toIso = new Date(deadlineMs).toISOString();

  try {
    const events = await withTimeout(
      calendarEvents({
        timeMin: fromIso,
        timeMax: toIso,
        limit: 200,
        calendar: config.holidaysCalendarId,
      }),
      config.graph.gatherTimeoutMs,
      "gather-holidays",
    );
    return { holidays: events };
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, calendar: config.holidaysCalendarId },
      "gather-holidays failed",
    );
    return {
      gaps: [
        `holidays_unavailable: ${config.holidaysCalendarId} — подпишите календарь "Праздники в России" в Google Calendar. ${(err as Error).message}`,
      ],
    };
  }
}
