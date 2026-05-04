import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/graph/schema';
import {
  bumpMention,
  findEntitiesByAliases,
  linkChunk,
  normalizeName,
  removeChunkLinks,
  removeFileLinks,
  upsertEdge,
  upsertEntity,
} from '../src/graph/store';
import { personalizedPageRank } from '../src/graph/pagerank';

function makeDb() {
  const db = new Database(':memory:');
  migrate(db);
  return db;
}

describe('graph store', () => {
  it('normalizes Russian names and case', () => {
    expect(normalizeName('Игорь  Петров.')).toBe('игорь петров');
    expect(normalizeName('Ёжик')).toBe('ежик');
    expect(normalizeName('  RAG-Service  ')).toBe('rag service');
  });

  it('upserts entities idempotently by normalized name', () => {
    const db = makeDb();
    const a = upsertEntity(db, { type: 'person', name: 'Игорь' });
    const b = upsertEntity(db, { type: 'person', name: 'игорь' });
    expect(a).toBe(b);
    const count = (db.prepare('SELECT count(*) as n FROM entities').get() as { n: number }).n;
    expect(count).toBe(1);
  });

  it('resolves entity by alias lookup', () => {
    const db = makeDb();
    const id = upsertEntity(db, { type: 'person', name: 'Анна', alias: 'А.Иванова' });
    const found = findEntitiesByAliases(db, ['а иванова']);
    expect(found).toHaveLength(1);
    expect(found[0].id).toBe(id);
  });

  it('keeps same-named entities of different types separate (type-aware alias)', () => {
    const db = makeDb();
    const person = upsertEntity(db, { type: 'person', name: 'Ada' });
    const project = upsertEntity(db, { type: 'project', name: 'Ada' });
    expect(person).not.toBe(project);
    const count = (db.prepare('SELECT count(*) as n FROM entities').get() as { n: number }).n;
    expect(count).toBe(2);
    // Re-upsert of same type returns the original id, not the cross-type one.
    expect(upsertEntity(db, { type: 'person', name: 'ada' })).toBe(person);
    expect(upsertEntity(db, { type: 'project', name: 'ada' })).toBe(project);
  });

  it('writes inverse edge for directional relations', () => {
    const db = makeDb();
    const anna = upsertEntity(db, { type: 'person', name: 'Анна' });
    const task = upsertEntity(db, { type: 'commitment', name: 'релиз к пятнице' });
    upsertEdge(db, { src: anna, dst: task, rel: 'PROMISED_BY', weight: 1 });
    const rels = db
      .prepare('SELECT rel FROM edges ORDER BY rel')
      .all() as { rel: string }[];
    expect(rels.map((r) => r.rel)).toEqual(['PROMISED_BY', 'PROMISED_BY_INV']);
  });

  it('decrements mentions when chunk links are removed', () => {
    const db = makeDb();
    const eid = upsertEntity(db, { type: 'tech', name: 'BGE-M3' });
    linkChunk(db, 'c1', [eid], '/notes/a.md');
    linkChunk(db, 'c2', [eid], '/notes/a.md');
    bumpMention(db, eid, 2);
    removeChunkLinks(db, ['c1']);
    const after = (db.prepare('SELECT mentions FROM entities WHERE id=?').get(eid) as { mentions: number }).mentions;
    expect(after).toBe(1);
    removeFileLinks(db, '/notes/a.md');
    const final = (db.prepare('SELECT mentions FROM entities WHERE id=?').get(eid) as { mentions: number }).mentions;
    expect(final).toBe(0);
  });

  it('links chunks to entities and counts', () => {
    const db = makeDb();
    const eid = upsertEntity(db, { type: 'tech', name: 'BGE-M3' });
    linkChunk(db, 'chunk-1', [eid], '/notes/a.md');
    linkChunk(db, 'chunk-1', [eid], '/notes/a.md');
    bumpMention(db, eid, 1);
    const row = db.prepare('SELECT mentions FROM entities WHERE id=?').get(eid) as { mentions: number };
    expect(row.mentions).toBe(1);
    const linkCount = (db.prepare('SELECT count(*) as n FROM chunk_entities').get() as { n: number }).n;
    expect(linkCount).toBe(1);
  });
});

describe('personalized pagerank', () => {
  it('returns empty for no seeds', () => {
    const db = makeDb();
    expect(personalizedPageRank(db, [])).toEqual([]);
  });

  it('ranks seed and direct neighbours high', () => {
    const db = makeDb();
    const a = upsertEntity(db, { type: 'person', name: 'A' });
    const b = upsertEntity(db, { type: 'project', name: 'B' });
    const c = upsertEntity(db, { type: 'tech', name: 'C' });
    const d = upsertEntity(db, { type: 'tech', name: 'D' });
    upsertEdge(db, { src: a, dst: b, rel: 'PART_OF', weight: 1 });
    upsertEdge(db, { src: b, dst: c, rel: 'RELATED_TO', weight: 1 });
    upsertEdge(db, { src: c, dst: d, rel: 'RELATED_TO', weight: 1 });

    const ranked = personalizedPageRank(db, [a], { iterations: 30 });
    const ids = ranked.map((r) => r.entityId);
    const scoreOf = (id: string) => ranked.find((r) => r.entityId === id)?.score ?? 0;
    expect(ids).toContain(a);
    expect(ids).toContain(d);
    expect(scoreOf(a)).toBeGreaterThan(scoreOf(d));
    expect(scoreOf(b)).toBeGreaterThan(scoreOf(d));
  });

  it('respects edge weights', () => {
    const db = makeDb();
    const seed = upsertEntity(db, { type: 'person', name: 'seed' });
    const heavy = upsertEntity(db, { type: 'project', name: 'heavy' });
    const light = upsertEntity(db, { type: 'project', name: 'light' });
    upsertEdge(db, { src: seed, dst: heavy, rel: 'R', weight: 10 });
    upsertEdge(db, { src: seed, dst: light, rel: 'R', weight: 1 });

    const ranked = personalizedPageRank(db, [seed], { iterations: 30 });
    const heavyIdx = ranked.findIndex((r) => r.entityId === heavy);
    const lightIdx = ranked.findIndex((r) => r.entityId === light);
    expect(heavyIdx).toBeLessThan(lightIdx);
  });
});
