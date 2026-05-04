import type DatabaseModule from 'better-sqlite3';
import type { Chunk } from '../chunker';
import { logger } from '../logger';
import { extractFacts, type ExtractedFacts } from './extractor';
import { personalizedPageRank } from './pagerank';
import {
  bumpMention,
  chunksForEntities,
  findEntitiesByAliases,
  getDb,
  linkChunk,
  removeChunkLinks,
  removeFileLinks,
  upsertEdge,
  upsertEntity,
  type Entity,
  type EntityType,
} from './store';

const GRAPH_ENABLED = (process.env.GRAPH_ENABLED ?? '1') === '1';

const VALID_TYPES: ReadonlySet<EntityType> = new Set([
  'person',
  'project',
  'tech',
  'decision',
  'adr',
  'sprint',
  'tag',
  'concept',
  'event',
  'time',
  'commitment',
]);

function coerceType(t: string): EntityType | null {
  return VALID_TYPES.has(t as EntityType) ? (t as EntityType) : null;
}

export async function isGraphEnabled(): Promise<boolean> {
  return GRAPH_ENABLED;
}

type Db = DatabaseModule.Database;

function loadCachedFacts(db: Db, chunkId: string): ExtractedFacts | null {
  const row = db
    .prepare<[string], { facts_json: string }>('SELECT facts_json FROM extractions_cache WHERE chunk_id = ?')
    .get(chunkId);
  if (!row) return null;
  try {
    return JSON.parse(row.facts_json) as ExtractedFacts;
  } catch {
    return null;
  }
}

function storeCachedFacts(db: Db, chunkId: string, facts: ExtractedFacts): void {
  db.prepare(
    `INSERT INTO extractions_cache (chunk_id, facts_json) VALUES (?, ?)
     ON CONFLICT(chunk_id) DO UPDATE SET facts_json = excluded.facts_json, extracted_at = strftime('%s','now')`,
  ).run(chunkId, JSON.stringify(facts));
}

export async function ingestChunkFacts(chunk: Chunk): Promise<{ entities: number; relations: number }> {
  if (!GRAPH_ENABLED) return { entities: 0, relations: 0 };
  const db = await getDb();
  let facts = loadCachedFacts(db, chunk.id);
  if (!facts) {
    facts = await extractFacts(chunk);
    if (facts.entities.length > 0) storeCachedFacts(db, chunk.id, facts);
  }
  const factsResolved = facts;
  const nameToId = new Map<string, string>();
  const txn = db.transaction(() => {
    for (const e of factsResolved.entities) {
      const type = coerceType(e.type);
      if (!type || !e.name) continue;
      const id = upsertEntity(db, { type, name: e.name });
      if (id) {
        nameToId.set(e.name, id);
        bumpMention(db, id, 1);
      }
    }
    const chunkEntityIds = Array.from(new Set(nameToId.values()));
    linkChunk(db, chunk.id, chunkEntityIds, chunk.filePath);
    for (const r of factsResolved.relations) {
      const src = nameToId.get(r.src);
      const dst = nameToId.get(r.dst);
      if (!src || !dst) continue;
      upsertEdge(db, { src, dst, rel: r.rel, weight: 1 });
    }
  });
  try {
    txn();
  } catch (err) {
    logger.warn({ err, chunkId: chunk.id }, 'graph ingest txn failed');
    return { entities: 0, relations: 0 };
  }
  return { entities: nameToId.size, relations: facts.relations.length };
}

export async function unlinkChunks(chunkIds: string[]): Promise<void> {
  if (!GRAPH_ENABLED || chunkIds.length === 0) return;
  const db = await getDb();
  removeChunkLinks(db, chunkIds);
}

export async function unlinkFile(filePath: string): Promise<void> {
  if (!GRAPH_ENABLED) return;
  const db = await getDb();
  removeFileLinks(db, filePath);
}

export type GraphStats = {
  totals: { entities: number; aliases: number; edges: number; chunkLinks: number };
  entitiesByType: { type: string; count: number }[];
  topEntities: { id: string; type: string; name: string; mentions: number }[];
  edgeRels: { rel: string; count: number; totalWeight: number }[];
};

export async function graphStats(opts: { topEntities?: number } = {}): Promise<GraphStats> {
  const db = await getDb();
  const topN = opts.topEntities ?? 25;
  const totals = {
    entities: (db.prepare('SELECT COUNT(*) AS n FROM entities').get() as { n: number }).n,
    aliases: (db.prepare('SELECT COUNT(*) AS n FROM entity_aliases').get() as { n: number }).n,
    edges: (db.prepare('SELECT COUNT(*) AS n FROM edges').get() as { n: number }).n,
    chunkLinks: (db.prepare('SELECT COUNT(*) AS n FROM chunk_entities').get() as { n: number }).n,
  };
  const entitiesByType = db
    .prepare<[], { type: string; count: number }>(
      'SELECT type, COUNT(*) AS count FROM entities GROUP BY type ORDER BY count DESC',
    )
    .all();
  const topEntities = db
    .prepare<[number], { id: string; type: string; name: string; mentions: number }>(
      'SELECT id, type, name, mentions FROM entities ORDER BY mentions DESC LIMIT ?',
    )
    .all(topN);
  const edgeRels = db
    .prepare<[], { rel: string; count: number; totalWeight: number }>(
      'SELECT rel, COUNT(*) AS count, SUM(weight) AS totalWeight FROM edges GROUP BY rel ORDER BY count DESC',
    )
    .all();
  return { totals, entitiesByType, topEntities, edgeRels };
}

export type GraphHint = {
  seedEntities: Entity[];
  topEntities: { entity: Entity; score: number }[];
  chunkIds: string[];
  filePaths: string[];
  // Normalized [0,1] PPR score per chunk = max entity score among entities the
  // chunk is linked to, divided by the top entity score in this hint. Used by
  // the retriever to fuse graph signal with rerank score.
  chunkScores: Map<string, number>;
};

export async function graphHintFromQuery(
  queryEntities: string[],
  opts: { topK?: number } = {},
): Promise<GraphHint | null> {
  if (!GRAPH_ENABLED) return null;
  const db = await getDb();
  const seeds = findEntitiesByAliases(db, queryEntities);
  if (seeds.length === 0) {
    return { seedEntities: [], topEntities: [], chunkIds: [], filePaths: [], chunkScores: new Map() };
  }
  const maxNodes = parseInt(process.env.PPR_MAX_NODES ?? '10000', 10) || 10000;
  const ranked = personalizedPageRank(
    db,
    seeds.map((e) => e.id),
    { iterations: 20, damping: 0.85, maxNodes },
  );
  const topK = opts.topK ?? 15;
  const top = ranked.slice(0, topK);
  const topIdSet = new Set(top.map((r) => r.entityId));
  const topEntitiesById = new Map<string, Entity>();
  if (topIdSet.size > 0) {
    const placeholders = Array.from(topIdSet)
      .map(() => '?')
      .join(',');
    const rows = db
      .prepare<string[], Entity>(
        `SELECT id, type, name, normalized, mentions FROM entities WHERE id IN (${placeholders})`,
      )
      .all(...topIdSet);
    for (const e of rows) topEntitiesById.set(e.id, e);
  }
  const topEntities = top
    .map((r) => {
      const ent = topEntitiesById.get(r.entityId);
      return ent ? { entity: ent, score: r.score } : null;
    })
    .filter((x): x is { entity: Entity; score: number } => x !== null);

  const chunkRows = chunksForEntities(db, Array.from(topIdSet));
  const chunkIds = Array.from(new Set(chunkRows.map((r) => r.chunk_id)));
  const filePaths = Array.from(new Set(chunkRows.map((r) => r.file_path)));
  const scoreByEntity = new Map(ranked.map((r) => [r.entityId, r.score]));
  const maxScore = top[0]?.score ?? 0;
  const chunkScores = new Map<string, number>();
  if (maxScore > 0) {
    for (const r of chunkRows) {
      const s = scoreByEntity.get(r.entity_id);
      if (s === undefined) continue;
      const norm = s / maxScore;
      const prev = chunkScores.get(r.chunk_id) ?? 0;
      if (norm > prev) chunkScores.set(r.chunk_id, norm);
    }
  }
  return { seedEntities: seeds, topEntities, chunkIds, filePaths, chunkScores };
}
