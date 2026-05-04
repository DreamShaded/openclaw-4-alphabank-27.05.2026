import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { logger } from './logger';
import { chunkMarkdown } from './chunker';
import { embedHybrid } from './embeddings';
import { deleteByFilePath, deleteByIds, upsertChunks } from './qdrant';
import { ingestChunkFacts, unlinkChunks, unlinkFile } from './graph';

type FileState = { mtimeMs: number; chunkIds: string[] };
type IndexState = { files: Record<string, FileState> };

const STATE_FILE = path.join(config.dataDir, 'index-state.json');
const GRAPH_INGEST_CONCURRENCY = Math.max(
  1,
  parseInt(process.env.GRAPH_INGEST_CONCURRENCY ?? '4', 10) || 4,
);

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

let stateCache: IndexState | null = null;

async function loadState(): Promise<IndexState> {
  if (stateCache) return stateCache;
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    stateCache = JSON.parse(raw) as IndexState;
  } catch {
    stateCache = { files: {} };
  }
  return stateCache;
}

async function saveState(): Promise<void> {
  if (!stateCache) return;
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(stateCache), 'utf8');
}

async function listMarkdownFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      logger.warn({ dir, err }, 'skipping unreadable directory');
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.startsWith('.')) continue;
        await walk(full);
      } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
        out.push(full);
      }
    }
  }
  await walk(root);
  return out;
}

export async function indexFile(filePath: string): Promise<{ chunks: number; skipped: boolean }> {
  const state = await loadState();
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    await removeFile(filePath);
    return { chunks: 0, skipped: true };
  }
  const prev = state.files[filePath];
  if (prev && prev.mtimeMs === stat.mtimeMs) return { chunks: prev.chunkIds.length, skipped: true };

  const raw = await fs.readFile(filePath, 'utf8');
  const chunks = chunkMarkdown(filePath, raw, config.chunkMaxChars);
  if (chunks.length === 0) {
    if (prev) await deleteByIds(prev.chunkIds);
    delete state.files[filePath];
    await saveState();
    return { chunks: 0, skipped: false };
  }
  const { dense, sparse } = await embedHybrid(chunks.map((c) => c.text));
  const points = chunks.map((c, i) => ({ chunk: c, dense: dense[i], sparse: sparse[i] }));
  const newIds = new Set(chunks.map((c) => c.id));
  const staleIds = prev ? prev.chunkIds.filter((id) => !newIds.has(id)) : [];
  await upsertChunks(points);
  if (staleIds.length > 0) {
    await deleteByIds(staleIds);
    await unlinkChunks(staleIds);
  }
  await runWithConcurrency(chunks, GRAPH_INGEST_CONCURRENCY, async (c) => {
    try {
      await ingestChunkFacts(c);
    } catch (err) {
      logger.warn({ err, chunk: c.id }, 'graph ingest skipped');
    }
  });
  // State saved AFTER graph ingest: on crash, file is not marked indexed and
  // will be retried fully on next reconcile. Upserts/cache make retry cheap.
  state.files[filePath] = { mtimeMs: stat.mtimeMs, chunkIds: chunks.map((c) => c.id) };
  await saveState();
  return { chunks: chunks.length, skipped: false };
}

export async function removeFile(filePath: string): Promise<void> {
  const state = await loadState();
  if (!state.files[filePath]) return;
  await deleteByFilePath(filePath);
  await unlinkFile(filePath);
  delete state.files[filePath];
  await saveState();
}

export async function reconcileDirs(dirs: string[]): Promise<{ scanned: number; indexed: number; removed: number }> {
  const state = await loadState();
  const seen = new Set<string>();
  let scanned = 0;
  let indexed = 0;
  for (const dir of dirs) {
    const files = await listMarkdownFiles(dir);
    for (const f of files) {
      seen.add(f);
      scanned += 1;
      try {
        const r = await indexFile(f);
        if (!r.skipped) indexed += 1;
      } catch (err) {
        logger.error({ err, file: f }, 'failed to index file');
      }
    }
  }
  let removed = 0;
  for (const known of Object.keys(state.files)) {
    if (!seen.has(known) && dirs.some((d) => known.startsWith(d + path.sep) || known === d)) {
      await removeFile(known);
      removed += 1;
    }
  }
  return { scanned, indexed, removed };
}

export async function fullReindex(dirs: string[]): Promise<{ scanned: number; indexed: number }> {
  const state = await loadState();
  state.files = {};
  await saveState();
  const r = await reconcileDirs(dirs);
  return { scanned: r.scanned, indexed: r.indexed };
}

export async function purgeDir(dir: string): Promise<{ removed: number }> {
  const state = await loadState();
  const target = dir.endsWith(path.sep) ? dir.slice(0, -1) : dir;
  const victims = Object.keys(state.files).filter(
    (p) => p === target || p.startsWith(target + path.sep),
  );
  for (const p of victims) await removeFile(p);
  return { removed: victims.length };
}
