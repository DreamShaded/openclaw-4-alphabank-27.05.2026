import { embedHybrid, rerank } from './embeddings';
import { fetchByIds, hybridSearch, type SearchHit } from './qdrant';
import { graphHintFromQuery, isGraphEnabled, type GraphHint } from './graph';
import { extractQueryEntities } from './graph/extractor';

export type RetrieveOptions = {
  k?: number;
  prefetch?: number;
  rerank?: boolean;
  useGraph?: boolean;
  filter?: { project?: string; type?: string; tag?: string };
};

export type RetrievedHit = SearchHit & {
  vectorScore?: number;
  graphScore?: number; // normalized PPR score [0,1]
  fromGraph?: boolean;
};

// Graph signal weight in the fused score. Final = rerank^(1-w) * pprNorm^w.
// Tunable via env so eval harness can sweep without code changes. 0.4 — баланс
// при котором PPR помогает вытащить «решения/договорённости» поверх «обсудили»,
// но не подавляет чистый dense+sparse match. Если граф не построен — fallback
// на rerank-only автоматически (graphScore=0).
const GRAPH_FUSION_WEIGHT = (() => {
  const v = Number(process.env.GRAPH_FUSION_WEIGHT);
  if (!Number.isFinite(v) || v < 0 || v > 1) return 0.4;
  return v;
})();

export function buildPayloadFilter(f?: RetrieveOptions['filter']) {
  if (!f) return undefined;
  const must: unknown[] = [];
  if (f.project) must.push({ key: 'frontmatter.project', match: { value: f.project } });
  if (f.type) must.push({ key: 'frontmatter.type', match: { value: f.type } });
  if (f.tag) must.push({ key: 'frontmatter.tags', match: { value: f.tag } });
  return must.length > 0 ? { must } : undefined;
}

async function gatherGraphChunks(query: string): Promise<{ hint: GraphHint | null; hits: RetrievedHit[] }> {
  if (!(await isGraphEnabled())) return { hint: null, hits: [] };
  const queryNames = await extractQueryEntities(query);
  if (queryNames.length === 0) return { hint: null, hits: [] };
  const hint = await graphHintFromQuery(queryNames, { topK: 25 });
  if (!hint || hint.chunkIds.length === 0) return { hint, hits: [] };
  const raw = await fetchByIds(hint.chunkIds.slice(0, 50));
  const hits: RetrievedHit[] = raw.map((h) => ({
    ...h,
    fromGraph: true,
    graphScore: hint.chunkScores.get(String(h.id)) ?? 0,
  }));
  return { hint, hits };
}

export async function retrieve(query: string, opts: RetrieveOptions = {}): Promise<RetrievedHit[]> {
  const k = opts.k ?? 8;
  const useRerank = opts.rerank ?? true;
  // Graph augmentation defaults to OFF for /search (adds LLM round-trip).
  // /ask explicitly enables it via opts.useGraph=true.
  const useGraph = opts.useGraph ?? false;
  const prefetch = opts.prefetch ?? (useRerank ? 30 : k);
  const filter = buildPayloadFilter(opts.filter);

  const [{ dense, sparse }, graphResult] = await Promise.all([
    embedHybrid([query]),
    useGraph ? gatherGraphChunks(query) : Promise.resolve({ hint: null, hits: [] as RetrievedHit[] }),
  ]);

  const vectorHits = await hybridSearch(dense[0], sparse[0], prefetch, filter);
  const merged = new Map<string | number, RetrievedHit>();
  for (const h of vectorHits) merged.set(h.id, { ...h });
  for (const g of graphResult.hits) {
    const existing = merged.get(g.id);
    if (existing) {
      existing.graphScore = g.graphScore;
      existing.fromGraph = true;
    } else {
      merged.set(g.id, g);
    }
  }
  const candidates = Array.from(merged.values());
  if (!useRerank || candidates.length === 0) return candidates.slice(0, k);

  const docs = candidates.map((c) => (c.payload.text as string) ?? '');
  const ranked = await rerank(query, docs, Math.min(k * 2, candidates.length));
  // Reranker score is sigmoided [0,1]. Fuse with normalized PPR via weighted
  // geometric mean so a chunk needs BOTH signals to rank high (one strong + one
  // zero collapses the score). When graph signal is absent, behavior reduces to
  // rerank-only.
  const w = GRAPH_FUSION_WEIGHT;
  const out: RetrievedHit[] = ranked.map((r) => {
    const c = candidates[r.index];
    const gScore = c.graphScore ?? 0;
    let fused: number;
    if (gScore > 0) {
      const rerankPart = Math.max(r.score, 1e-6);
      fused = Math.pow(rerankPart, 1 - w) * Math.pow(gScore, w);
    } else {
      fused = r.score;
    }
    return { ...c, vectorScore: c.score, score: fused };
  });
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, k);
}
