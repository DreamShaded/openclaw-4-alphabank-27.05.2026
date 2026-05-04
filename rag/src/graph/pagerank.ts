import type Database from 'better-sqlite3';
import { getMutationCounter, type Edge } from './store';

export type PPRResult = { entityId: string; score: number };

type AdjEntry = { dst: string; weight: number };

type AdjCacheEntry = {
  counter: number;
  data: { nodes: string[]; outEdges: Map<string, AdjEntry[]> };
};
const adjacencyCache = new WeakMap<Database.Database, Map<string, AdjCacheEntry>>();

function adjacencyCacheKey(seedIds: Set<string>, maxNodes: number): string {
  const sorted = Array.from(seedIds).sort().join(',');
  return `${maxNodes}|${sorted}`;
}

function buildAdjacency(
  db: Database.Database,
  seedIds: Set<string>,
  maxNodes: number,
): { nodes: string[]; outEdges: Map<string, AdjEntry[]> } {
  const counter = getMutationCounter(db);
  let perDb = adjacencyCache.get(db);
  const key = adjacencyCacheKey(seedIds, maxNodes);
  const hit = perDb?.get(key);
  if (hit && hit.counter === counter) return hit.data;

  const data = computeAdjacency(db, seedIds, maxNodes);
  if (!perDb) {
    perDb = new Map();
    adjacencyCache.set(db, perDb);
  }
  perDb.set(key, { counter, data });
  return data;
}

function computeAdjacency(
  db: Database.Database,
  seedIds: Set<string>,
  maxNodes: number,
): { nodes: string[]; outEdges: Map<string, AdjEntry[]> } {
  const visited = new Set<string>(seedIds);
  const frontier: string[] = Array.from(seedIds);
  const outEdges = new Map<string, AdjEntry[]>();

  // PPR treats edges as undirected (we walk both src→dst and dst→src). For
  // directed semantics, symmetrize at ingest by inserting reverse edges.
  const stmt = db.prepare<[string, string], Edge>(
    'SELECT src, dst, rel, weight FROM edges WHERE src = ? OR dst = ?',
  );

  while (frontier.length > 0 && visited.size < maxNodes) {
    const node = frontier.shift()!;
    const rows = stmt.all(node, node);
    for (const e of rows) {
      const neighbour = e.src === node ? e.dst : e.src;
      if (!neighbour) continue;
      const list = outEdges.get(node) ?? [];
      list.push({ dst: neighbour, weight: e.weight });
      outEdges.set(node, list);
      if (!visited.has(neighbour) && visited.size < maxNodes) {
        visited.add(neighbour);
        frontier.push(neighbour);
      }
    }
  }
  return { nodes: Array.from(visited), outEdges };
}

export function personalizedPageRank(
  db: Database.Database,
  seedIds: string[],
  opts: { damping?: number; iterations?: number; maxNodes?: number } = {},
): PPRResult[] {
  const damping = opts.damping ?? 0.85;
  const iterations = opts.iterations ?? 20;
  const maxNodes = opts.maxNodes ?? 5000;
  const seedSet = new Set(seedIds.filter(Boolean));
  if (seedSet.size === 0) return [];

  const { nodes, outEdges } = buildAdjacency(db, seedSet, maxNodes);
  if (nodes.length === 0) return [];

  const idx = new Map<string, number>();
  nodes.forEach((n, i) => idx.set(n, i));

  const teleport = new Float64Array(nodes.length);
  for (const seed of seedSet) {
    const i = idx.get(seed);
    if (i !== undefined) teleport[i] = 1;
  }
  const teleportSum = teleport.reduce((a, b) => a + b, 0);
  if (teleportSum === 0) return [];
  for (let i = 0; i < teleport.length; i++) teleport[i] /= teleportSum;

  let rank = new Float64Array(teleport);
  const outWeightSum = new Float64Array(nodes.length);
  for (const [node, edges] of outEdges) {
    const i = idx.get(node);
    if (i === undefined) continue;
    outWeightSum[i] = edges.reduce((a, e) => a + e.weight, 0);
  }

  for (let iter = 0; iter < iterations; iter++) {
    const next = new Float64Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) next[i] = (1 - damping) * teleport[i];

    for (let i = 0; i < nodes.length; i++) {
      if (rank[i] === 0) continue;
      const edges = outEdges.get(nodes[i]);
      if (!edges || edges.length === 0 || outWeightSum[i] === 0) {
        for (let j = 0; j < nodes.length; j++) next[j] += (damping * rank[i] * teleport[j]);
        continue;
      }
      const share = damping * rank[i];
      for (const e of edges) {
        const j = idx.get(e.dst);
        if (j === undefined) continue;
        next[j] += (share * e.weight) / outWeightSum[i];
      }
    }
    rank = next;
  }

  const ranked: PPRResult[] = nodes.map((id, i) => ({ entityId: id, score: rank[i] }));
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}
