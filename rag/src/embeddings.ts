import { config } from './config';
import { logger } from './logger';

export type SparseVector = { indices: number[]; values: number[] };

type EmbedItem = {
  index: number;
  dense?: number[];
  sparse?: Record<string, number>;
};
type EmbedResponse = { model: string; data: EmbedItem[] };

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`POST ${url} → ${res.status}: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

function sparseObjToVector(obj: Record<string, number>): SparseVector {
  const indices: number[] = [];
  const values: number[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const idx = Number(k);
    if (!Number.isFinite(idx) || v === 0) continue;
    indices.push(idx);
    values.push(v);
  }
  return { indices, values };
}

export async function embedHybrid(
  texts: string[],
): Promise<{ dense: number[][]; sparse: SparseVector[] }> {
  if (texts.length === 0) return { dense: [], sparse: [] };
  const url = `${config.embeddingsUrl}/embed`;
  const json = await postJson<EmbedResponse>(url, { input: texts, dense: true, sparse: true });
  const dense: number[][] = new Array(texts.length);
  const sparse: SparseVector[] = new Array(texts.length);
  for (const item of json.data) {
    if (item.dense) dense[item.index] = item.dense;
    if (item.sparse) sparse[item.index] = sparseObjToVector(item.sparse);
  }
  return { dense, sparse };
}

type RerankResponse = {
  model: string;
  results: { index: number; score: number }[];
};

export async function rerank(
  query: string,
  documents: string[],
  topN?: number,
): Promise<{ index: number; score: number }[]> {
  if (documents.length === 0) return [];
  const url = `${config.embeddingsUrl}/rerank`;
  const json = await postJson<RerankResponse>(url, { query, documents, top_n: topN });
  return json.results;
}

export async function waitForEmbeddings(timeoutMs = 600_000): Promise<void> {
  const start = Date.now();
  const url = `${config.embeddingsUrl}/health`;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { status?: string };
        if (body.status === 'ok') return;
      }
    } catch {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  logger.warn({ url }, 'embeddings backend did not become healthy within timeout');
}
