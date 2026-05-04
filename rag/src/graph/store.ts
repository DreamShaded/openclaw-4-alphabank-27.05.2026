import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import Database from 'better-sqlite3';
import { config } from '../config';
import { migrate } from './schema';

export type EntityType =
  | 'person'
  | 'project'
  | 'tech'
  | 'decision'
  | 'adr'
  | 'sprint'
  | 'tag'
  | 'concept'
  | 'event'
  | 'time'
  | 'commitment';

export type Entity = {
  id: string;
  type: EntityType;
  name: string;
  normalized: string;
  mentions: number;
};

export type Edge = { src: string; dst: string; rel: string; weight: number };

let dbInstance: Database.Database | null = null;

// Per-DB mutation counter — bumped on every write. PPR/adjacency caches key on
// this to invalidate cheaply without scanning the graph for changes.
const mutationCounters = new WeakMap<Database.Database, number>();

export function bumpMutation(db: Database.Database): void {
  mutationCounters.set(db, (mutationCounters.get(db) ?? 0) + 1);
}

export function getMutationCounter(db: Database.Database): number {
  return mutationCounters.get(db) ?? 0;
}

export function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[ё]/g, 'е')
    .replace(/[\s\-_.]+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .trim();
}

export function entityId(type: EntityType, normalized: string): string {
  return createHash('sha1').update(`${type}:${normalized}`).digest('hex').slice(0, 16);
}

export async function getDb(): Promise<Database.Database> {
  if (dbInstance) return dbInstance;
  await fs.mkdir(config.dataDir, { recursive: true });
  const dbPath = path.join(config.dataDir, 'graph.db');
  dbInstance = new Database(dbPath);
  migrate(dbInstance);
  return dbInstance;
}

export type UpsertEntityInput = { type: EntityType; name: string; alias?: string };

export function upsertEntity(db: Database.Database, input: UpsertEntityInput): string {
  const normalized = normalizeName(input.name);
  if (!normalized) return '';
  const existingByAlias = db
    .prepare<[string, string], { entity_id: string }>(
      'SELECT entity_id FROM entity_aliases WHERE type = ? AND alias = ?',
    )
    .get(input.type, normalized);
  let id: string;
  if (existingByAlias) {
    id = existingByAlias.entity_id;
  } else {
    id = entityId(input.type, normalized);
    db.prepare(
      `INSERT INTO entities (id, type, name, normalized, mentions)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(id) DO NOTHING`,
    ).run(id, input.type, input.name, normalized);
    db.prepare(
      `INSERT INTO entity_aliases (entity_id, alias, type) VALUES (?, ?, ?)
       ON CONFLICT(entity_id, alias) DO UPDATE SET type = excluded.type`,
    ).run(id, normalized, input.type);
  }
  if (input.alias) {
    const aliasNorm = normalizeName(input.alias);
    if (aliasNorm) {
      db.prepare(
        `INSERT INTO entity_aliases (entity_id, alias, type) VALUES (?, ?, ?)
         ON CONFLICT(entity_id, alias) DO UPDATE SET type = excluded.type`,
      ).run(id, aliasNorm, input.type);
    }
  }
  bumpMutation(db);
  return id;
}

export function bumpMention(db: Database.Database, entityId: string, delta: number): void {
  if (!entityId) return;
  db.prepare('UPDATE entities SET mentions = mentions + ? WHERE id = ?').run(delta, entityId);
}

// Relations that imply a meaningful inverse direction. PPR walks edges
// bidirectionally, so this is purely so that pretty-print of a trace can show
// the reverse traversal with an explicit `_INV` label.
const DIRECTIONAL_RELS: ReadonlySet<string> = new Set([
  'PROMISED_BY',
  'BLOCKED_BY',
  'ASSIGNED_TO',
  'DECIDED',
]);

export function upsertEdge(db: Database.Database, edge: Edge): void {
  if (!edge.src || !edge.dst || edge.src === edge.dst) return;
  const stmt = db.prepare(
    `INSERT INTO edges (src, dst, rel, weight) VALUES (?, ?, ?, ?)
     ON CONFLICT(src, dst, rel) DO UPDATE SET weight = weight + excluded.weight`,
  );
  stmt.run(edge.src, edge.dst, edge.rel, edge.weight);
  if (DIRECTIONAL_RELS.has(edge.rel)) {
    stmt.run(edge.dst, edge.src, `${edge.rel}_INV`, edge.weight);
  }
  bumpMutation(db);
}

export function linkChunk(
  db: Database.Database,
  chunkId: string,
  entityIds: string[],
  filePath: string,
): void {
  const ins = db.prepare(
    `INSERT INTO chunk_entities (chunk_id, entity_id, file_path) VALUES (?, ?, ?)
     ON CONFLICT(chunk_id, entity_id) DO NOTHING`,
  );
  for (const eid of entityIds) if (eid) ins.run(chunkId, eid, filePath);
}

function decrementMentionsFor(
  db: Database.Database,
  rows: { entity_id: string; n: number }[],
): void {
  if (rows.length === 0) return;
  const dec = db.prepare('UPDATE entities SET mentions = MAX(0, mentions - ?) WHERE id = ?');
  for (const r of rows) dec.run(r.n, r.entity_id);
}

export function removeChunkLinks(db: Database.Database, chunkIds: string[]): void {
  if (chunkIds.length === 0) return;
  const placeholders = chunkIds.map(() => '?').join(',');
  const counts = db
    .prepare<string[], { entity_id: string; n: number }>(
      `SELECT entity_id, COUNT(*) AS n FROM chunk_entities WHERE chunk_id IN (${placeholders}) GROUP BY entity_id`,
    )
    .all(...chunkIds);
  decrementMentionsFor(db, counts);
  db.prepare(`DELETE FROM chunk_entities WHERE chunk_id IN (${placeholders})`).run(...chunkIds);
  bumpMutation(db);
}

export function removeFileLinks(db: Database.Database, filePath: string): void {
  const counts = db
    .prepare<[string], { entity_id: string; n: number }>(
      'SELECT entity_id, COUNT(*) AS n FROM chunk_entities WHERE file_path = ? GROUP BY entity_id',
    )
    .all(filePath);
  decrementMentionsFor(db, counts);
  db.prepare('DELETE FROM chunk_entities WHERE file_path = ?').run(filePath);
  bumpMutation(db);
}

export function findEntitiesByAliases(db: Database.Database, aliases: string[]): Entity[] {
  if (aliases.length === 0) return [];
  const normalized = aliases.map(normalizeName).filter(Boolean);
  if (normalized.length === 0) return [];
  const placeholders = normalized.map(() => '?').join(',');
  return db
    .prepare<string[], Entity>(
      `SELECT e.id, e.type, e.name, e.normalized, e.mentions
       FROM entities e
       JOIN entity_aliases a ON a.entity_id = e.id
       WHERE a.alias IN (${placeholders})`,
    )
    .all(...normalized);
}

export function neighbours(db: Database.Database, entityIds: string[]): Edge[] {
  if (entityIds.length === 0) return [];
  const placeholders = entityIds.map(() => '?').join(',');
  return db
    .prepare<string[], Edge>(
      `SELECT src, dst, rel, weight FROM edges WHERE src IN (${placeholders}) OR dst IN (${placeholders})`,
    )
    .all(...entityIds, ...entityIds);
}

export function chunksForEntities(db: Database.Database, entityIds: string[]): { chunk_id: string; file_path: string; entity_id: string }[] {
  if (entityIds.length === 0) return [];
  const placeholders = entityIds.map(() => '?').join(',');
  return db
    .prepare<string[], { chunk_id: string; file_path: string; entity_id: string }>(
      `SELECT chunk_id, file_path, entity_id FROM chunk_entities WHERE entity_id IN (${placeholders})`,
    )
    .all(...entityIds);
}
