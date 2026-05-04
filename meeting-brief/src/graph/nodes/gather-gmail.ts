import { gmailSearch, type GmailMsg } from "../../clients/gogcli-mcp-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { BriefState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

function buildQueries(c: NonNullable<BriefState["classified"]>): string[] {
  const queries: string[] = [];
  const afterDate = c.timeRange.from.slice(0, 10).replace(/-/g, "/");

  for (const email of c.emails.slice(0, 3)) {
    queries.push(`(from:${email} OR to:${email}) after:${afterDate}`);
  }
  if (c.counterparty) {
    const safe = JSON.stringify(c.counterparty);
    queries.push(`${safe} after:${afterDate}`);
  }
  if (c.project) {
    queries.push(`${JSON.stringify(c.project)} after:${afterDate}`);
  }
  if (queries.length === 0 && c.topic) {
    queries.push(`${JSON.stringify(c.topic)} after:${afterDate}`);
  }
  return queries.slice(0, 4);
}

function dedupe(msgs: GmailMsg[]): GmailMsg[] {
  const seen = new Set<string>();
  const out: GmailMsg[] = [];
  for (const m of msgs) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

export async function gatherGmailNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { gaps: ["gmail skipped: not classified"] };
  if (!config.gmailAccount) {
    return { gaps: ["gmail skipped: GMAIL_ACCOUNT not set"] };
  }

  const queries = buildQueries(c);
  if (queries.length === 0) {
    return { gaps: ["gmail skipped: no query candidates"] };
  }

  try {
    const results = await Promise.all(
      queries.map((q) =>
        withTimeout(gmailSearch({ query: q, limit: 12 }), config.graph.gatherTimeoutMs, `gmail:${q.slice(0, 40)}`),
      ),
    );
    const merged = dedupe(results.flat()).slice(0, 30);
    return { gmailHits: merged };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "gather-gmail failed");
    return { gaps: [`gmail unavailable: ${(err as Error).message}`] };
  }
}
