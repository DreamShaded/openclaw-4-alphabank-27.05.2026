import chokidar, { type FSWatcher } from 'chokidar';
import { config } from './config';
import { logger } from './logger';
import { indexFile, reconcileDirs, removeFile } from './indexer';
import { listSources } from './sources';

let watcher: FSWatcher | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let watchedPaths = new Set<string>();

async function currentDirs(): Promise<string[]> {
  const srcs = await listSources();
  return srcs.map((s) => s.path);
}

function isMarkdown(p: string): boolean {
  return /\.md$/i.test(p);
}

async function attachWatcher(dirs: string[]): Promise<void> {
  if (watcher) {
    await watcher.close();
    watcher = null;
  }
  if (dirs.length === 0) return;
  watcher = chokidar.watch(dirs, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 },
    ignored: (p: string) => p.includes(`${'/'}.`),
  });
  watcher
    .on('add', (p) => isMarkdown(p) && safe('add', () => indexFile(p)))
    .on('change', (p) => isMarkdown(p) && safe('change', () => indexFile(p)))
    .on('unlink', (p) => isMarkdown(p) && safe('unlink', () => removeFile(p)))
    .on('error', (err) => logger.error({ err }, 'watcher error'));
  watchedPaths = new Set(dirs);
  logger.info({ dirs }, 'watcher attached');
}

function safe(label: string, fn: () => Promise<unknown>): void {
  fn().catch((err) => logger.error({ err, label }, 'watcher handler failed'));
}

async function periodicReconcile(): Promise<void> {
  const dirs = await currentDirs();
  const sameDirs =
    dirs.length === watchedPaths.size && dirs.every((d) => watchedPaths.has(d));
  if (!sameDirs) await attachWatcher(dirs);
  try {
    const r = await reconcileDirs(dirs);
    logger.info({ ...r, dirs: dirs.length }, 'reconcile complete');
  } catch (err) {
    logger.error({ err }, 'reconcile failed');
  }
}

export async function startWatcher(): Promise<void> {
  const dirs = await currentDirs();
  await attachWatcher(dirs);
  try {
    const r = await reconcileDirs(dirs);
    logger.info({ ...r, dirs: dirs.length }, 'initial index complete');
  } catch (err) {
    logger.error({ err }, 'initial index failed');
  }
  pollTimer = setInterval(() => {
    periodicReconcile().catch((err) => logger.error({ err }, 'periodic reconcile crashed'));
  }, config.pollIntervalMs);
}

export async function refreshWatcher(): Promise<void> {
  await attachWatcher(await currentDirs());
}

export async function stopWatcher(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (watcher) {
    await watcher.close();
    watcher = null;
  }
}
