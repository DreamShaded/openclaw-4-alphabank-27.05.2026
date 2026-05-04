import { QdrantClient } from '@qdrant/js-client-rest';
import { config } from './config';
import { logger } from './logger';
import type { Chunk } from './chunker';
import type { SparseVector } from './embeddings';

export const qdrant = new QdrantClient({ url: config.qdrantUrl });

export type SearchHit = {
  id: string | number;
  score: number;
  payload: Record<string, unknown>;
};

export async function ensureCollection(): Promise<void> {
  const existing = await qdrant.getCollections();
  if (existing.collections.some((c) => c.name === config.collection)) return;
  await qdrant.createCollection(config.collection, {
    vectors: { dense: { size: config.denseDim, distance: 'Cosine' } },
    sparse_vectors: { sparse: { modifier: 'idf' } },
  });
  await qdrant.createPayloadIndex(config.collection, {
    field_name: 'filePath',
    field_schema: 'keyword',
  });
  logger.info({ collection: config.collection }, 'qdrant collection created');
}

export async function waitForQdrant(timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await qdrant.getCollections();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error('qdrant did not become reachable');
}

type UpsertPoint = {
  chunk: Chunk;
  dense: number[];
  sparse: SparseVector;
};

export async function upsertChunks(points: UpsertPoint[]): Promise<void> {
  if (points.length === 0) return;
  await qdrant.upsert(config.collection, {
    wait: true,
    points: points.map((p) => ({
      id: p.chunk.id,
      vector: { dense: p.dense, sparse: p.sparse },
      payload: {
        filePath: p.chunk.filePath,
        heading: p.chunk.heading,
        text: p.chunk.text,
        position: p.chunk.position,
        frontmatter: p.chunk.frontmatter,
      },
    })),
  });
}

export async function deleteByFilePath(filePath: string): Promise<void> {
  await qdrant.delete(config.collection, {
    wait: true,
    filter: { must: [{ key: 'filePath', match: { value: filePath } }] },
  });
}

export async function deleteByIds(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await qdrant.delete(config.collection, { wait: true, points: ids });
}

export async function fetchByIds(ids: string[]): Promise<SearchHit[]> {
  if (ids.length === 0) return [];
  const res = await qdrant.retrieve(config.collection, {
    ids,
    with_payload: true,
    with_vector: false,
  });
  return res.map((p) => ({ id: p.id, score: 0, payload: (p.payload ?? {}) as Record<string, unknown> }));
}

export async function hybridSearch(
  dense: number[],
  sparse: SparseVector,
  k: number,
  filter?: Record<string, unknown>,
): Promise<SearchHit[]> {
  const prefetchLimit = Math.max(k * 4, 20);
  const res = await qdrant.query(config.collection, {
    prefetch: [
      { query: dense, using: 'dense', limit: prefetchLimit },
      { query: sparse, using: 'sparse', limit: prefetchLimit },
    ],
    query: { fusion: 'rrf' },
    limit: k,
    with_payload: true,
    filter: filter as never,
  });
  return res.points.map((p) => ({
    id: p.id,
    score: p.score,
    payload: (p.payload ?? {}) as Record<string, unknown>,
  }));
}
