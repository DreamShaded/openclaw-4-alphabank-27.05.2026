import { driveSearch, type DriveFile } from "../../clients/gogcli-mcp-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { BriefState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

function buildQueries(c: NonNullable<BriefState["classified"]>): string[] {
  const out: string[] = [];
  if (c.project) out.push(c.project);
  if (c.counterparty) out.push(c.counterparty);
  if (c.topic) out.push(c.topic);
  for (const q of c.searchQueries.slice(0, 2)) {
    if (q && !out.includes(q)) out.push(q);
  }
  return out.slice(0, 4);
}

function dedupe(files: DriveFile[]): DriveFile[] {
  const seen = new Set<string>();
  const out: DriveFile[] = [];
  for (const f of files) {
    if (!f.id || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
  }
  return out;
}

export async function gatherDriveNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { gaps: ["drive skipped: not classified"] };
  if (!config.gmailAccount) {
    return { gaps: ["drive skipped: GMAIL_ACCOUNT not set"] };
  }

  const queries = buildQueries(c);
  if (queries.length === 0) {
    return { gaps: ["drive skipped: no query candidates"] };
  }

  try {
    const results = await Promise.all(
      queries.map((q) =>
        withTimeout(driveSearch({ query: q, limit: 8 }), config.graph.gatherTimeoutMs, `drive:${q.slice(0, 40)}`),
      ),
    );
    const merged = dedupe(results.flat())
      .sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""))
      .slice(0, 20);
    return { driveHits: merged };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "gather-drive failed");
    return { gaps: [`drive unavailable: ${(err as Error).message}`] };
  }
}
