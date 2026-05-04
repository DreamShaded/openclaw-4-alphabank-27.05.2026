import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from '../src/chunker';

const SAMPLE = `---
date: 2026-04-23
type: meeting
tags: [work, rag]
project: integration-module
---

# Архитектурное ревью

## Обсудили

- BM25 vs sparse weights от BGE-M3
- хранение sparse_index в Postgres

## Договорённости

- используем sparse weights от BGE-M3
- k=60 для RRF
`;

describe('chunkMarkdown', () => {
  it('extracts frontmatter into every chunk', () => {
    const chunks = chunkMarkdown('/notes/x.md', SAMPLE, 3200);
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(c.frontmatter).toMatchObject({ type: 'meeting', project: 'integration-module' });
    }
  });

  it('splits by H2 headings', () => {
    const chunks = chunkMarkdown('/notes/x.md', SAMPLE, 3200);
    const headings = chunks.map((c) => c.heading);
    expect(headings).toContain('Обсудили');
    expect(headings).toContain('Договорённости');
  });

  it('produces stable chunk ids', () => {
    const a = chunkMarkdown('/notes/x.md', SAMPLE, 3200);
    const b = chunkMarkdown('/notes/x.md', SAMPLE, 3200);
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id));
  });

  it('falls back to size-based split when section is too big', () => {
    const big = `# Big\n\n## One\n\n${'word '.repeat(5000)}`;
    const chunks = chunkMarkdown('/notes/big.md', big, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(200);
  });

  it('skips empty sections', () => {
    const empty = `# Title\n\n## A\n\n## B\n\nbody\n`;
    const chunks = chunkMarkdown('/notes/e.md', empty, 3200);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading).toBe('B');
  });
});
