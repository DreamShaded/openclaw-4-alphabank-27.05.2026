import { ragAsk, ragSearch, type RagHit } from "../../clients/rag-client.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import type { BriefState } from "../state.js";
import { withTimeout } from "./with-timeout.js";

function dedupeHits(hits: RagHit[]): RagHit[] {
  const seen = new Set<string>();
  const out: RagHit[] = [];
  for (const h of hits) {
    const key = `${h.filePath}::${(h.heading ?? "").slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}

export async function gatherRagNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { gaps: ["rag skipped: not classified"] };

  const askQuestion = buildAskQuestion(c);
  try {
    const [ask, ...searches] = await Promise.all([
      withTimeout(ragAsk({ question: askQuestion, mode: "deep", maxHops: 3 }), config.graph.gatherTimeoutMs, "rag.ask"),
      ...c.searchQueries.slice(0, 4).map((q) =>
        withTimeout(
          ragSearch({
            query: q,
            k: 6,
            rerank: true,
            filter: c.project ? { project: c.project } : undefined,
          }),
          config.graph.gatherTimeoutMs,
          `rag.search:${q}`,
        ),
      ),
    ]);

    const allHits: RagHit[] = [];
    for (const hop of ask.hops ?? []) allHits.push(...(hop.hits ?? []));
    for (const s of searches) allHits.push(...(s.hits ?? []));

    return {
      ragHits: dedupeHits(allHits).slice(0, 40),
      ragAnswer: ask.answer ?? "",
    };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "gather-rag failed");
    return { gaps: [`rag unavailable: ${(err as Error).message}`] };
  }
}

function buildAskQuestion(c: NonNullable<BriefState["classified"]>): string {
  const subject = c.counterparty ?? c.project ?? c.topic ?? "тема встречи";
  return `Брифинг ко встрече: ${subject}. Что обсуждали ранее, какие договорённости (наши и их), открытые вопросы, блокеры? Окно: ${c.timeRange.from}..${c.timeRange.to}.`;
}
