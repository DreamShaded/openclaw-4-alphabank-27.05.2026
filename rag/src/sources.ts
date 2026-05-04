import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { logger } from './logger';

export type Source = { path: string; origin: 'env' | 'dynamic' };

const STORE_FILE = path.join(config.dataDir, 'sources.json');

async function readStore(): Promise<string[]> {
  try {
    const raw = await fs.readFile(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    logger.warn({ err }, 'failed to read sources store, starting empty');
    return [];
  }
}

async function writeStore(paths: string[]): Promise<void> {
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.writeFile(STORE_FILE, JSON.stringify(paths, null, 2), 'utf8');
}

async function isAccessibleDir(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function listSources(): Promise<Source[]> {
  const env = config.envDirs.map((p) => ({ path: p, origin: 'env' as const }));
  const dynamic = (await readStore()).map((p) => ({ path: p, origin: 'dynamic' as const }));
  const seen = new Set<string>();
  return [...env, ...dynamic].filter((s) => {
    if (seen.has(s.path)) return false;
    seen.add(s.path);
    return true;
  });
}

export async function addSource(p: string): Promise<Source> {
  const abs = path.resolve(p);
  if (!(await isAccessibleDir(abs))) {
    throw new Error(`path is not an accessible directory: ${abs}`);
  }
  const all = await listSources();
  if (all.some((s) => s.path === abs)) {
    return all.find((s) => s.path === abs)!;
  }
  const store = await readStore();
  store.push(abs);
  await writeStore(store);
  return { path: abs, origin: 'dynamic' };
}

export async function removeSource(p: string): Promise<{ removed: boolean; reason?: string }> {
  const abs = path.resolve(p);
  if (config.envDirs.includes(abs) || config.envDirs.includes(p)) {
    return { removed: false, reason: 'source is defined via RAG_NOTE_DIRS, edit .env to remove' };
  }
  const store = await readStore();
  const next = store.filter((x) => x !== abs && x !== p);
  if (next.length === store.length) return { removed: false, reason: 'not found' };
  await writeStore(next);
  return { removed: true };
}
