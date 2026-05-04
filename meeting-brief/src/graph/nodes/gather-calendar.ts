import { calendarEvents, type CalEvent } from "../../clients/gogcli-mcp-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { BriefState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

function buildQueries(c: NonNullable<BriefState["classified"]>): string[] {
  const out: string[] = [];
  if (c.counterparty) out.push(c.counterparty);
  if (c.project) out.push(c.project);
  if (c.topic) out.push(c.topic);
  for (const alias of c.aliases.slice(0, 2)) {
    if (alias && !out.includes(alias)) out.push(alias);
  }
  return out.slice(0, 4);
}

function dedupe(events: CalEvent[]): CalEvent[] {
  const seen = new Set<string>();
  const out: CalEvent[] = [];
  for (const e of events) {
    if (!e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function expandTimeRangeForFuture(from: string, to: string): { from: string; to: string } {
  const future = new Date();
  future.setDate(future.getDate() + 14);
  return { from, to: future > new Date(to) ? future.toISOString() : to };
}

export async function gatherCalendarNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { gaps: ["calendar skipped: not classified"] };
  if (!config.gmailAccount) {
    return { gaps: ["calendar skipped: GMAIL_ACCOUNT not set"] };
  }

  const queries = buildQueries(c);
  if (queries.length === 0) {
    return { gaps: ["calendar skipped: no query candidates"] };
  }

  const { from, to } = expandTimeRangeForFuture(c.timeRange.from, c.timeRange.to);

  try {
    const results = await Promise.all(
      queries.map((q) =>
        withTimeout(
          calendarEvents({ q, timeMin: from, timeMax: to, limit: 15 }),
          config.graph.gatherTimeoutMs,
          `calendar:${q.slice(0, 40)}`,
        ),
      ),
    );
    const merged = dedupe(results.flat())
      .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""))
      .slice(0, 30);
    return { calHits: merged };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "gather-calendar failed");
    return { gaps: [`calendar unavailable: ${(err as Error).message}`] };
  }
}
