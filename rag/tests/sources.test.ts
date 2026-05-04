import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let workDir: string;
let envDir: string;

beforeAll(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'rag-test-'));
  envDir = path.join(workDir, 'env-notes');
  await mkdir(envDir, { recursive: true });
  process.env.RAG_NOTE_DIRS = envDir;
  process.env.DATA_DIR = path.join(workDir, 'data');
  process.env.QDRANT_URL = 'http://localhost:6333';
  process.env.EMBEDDINGS_URL = 'http://localhost:7997';
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe('sources', () => {
  it('lists env source initially and add/remove dynamic source', async () => {
    const sources = await import('../src/sources');
    const dynDir = path.join(workDir, 'dyn-notes');
    await mkdir(dynDir, { recursive: true });

    const initial = await sources.listSources();
    expect(initial).toEqual([{ path: envDir, origin: 'env' }]);

    const added = await sources.addSource(dynDir);
    expect(added.origin).toBe('dynamic');

    const afterAdd = await sources.listSources();
    expect(afterAdd.map((s) => s.path)).toContain(dynDir);

    const removed = await sources.removeSource(dynDir);
    expect(removed.removed).toBe(true);

    const afterRemove = await sources.listSources();
    expect(afterRemove.map((s) => s.path)).not.toContain(dynDir);
  });

  it('refuses to remove env-defined source', async () => {
    const sources = await import('../src/sources');
    const result = await sources.removeSource(envDir);
    expect(result.removed).toBe(false);
  });

  it('rejects non-existent directories', async () => {
    const sources = await import('../src/sources');
    await expect(sources.addSource(path.join(workDir, 'nope'))).rejects.toThrow();
  });
});
