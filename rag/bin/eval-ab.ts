#!/usr/bin/env tsx
// Side-by-side diff of two eval summary JSON files. Used for A/B sweeps over
// configurations — run `bin/eval.ts --out a.json` with config A, then again
// with config B, then `bin/eval-ab.ts a.json b.json`.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { EvalSummary } from '../src/evals';

type Row = { id: string; aHit: number; bHit: number; aKw: number; bKw: number; aLat: number; bLat: number };

function pct(n: number): string {
  return (n * 100).toFixed(1).padStart(5) + '%';
}

async function main(): Promise<void> {
  const [aPath, bPath] = process.argv.slice(2).map((p) => p && path.resolve(p));
  if (!aPath || !bPath) {
    console.error('usage: tsx bin/eval-ab.ts <run-a.json> <run-b.json>');
    process.exit(2);
  }
  const [a, b] = await Promise.all([
    fs.readFile(aPath, 'utf8').then((s) => JSON.parse(s) as EvalSummary),
    fs.readFile(bPath, 'utf8').then((s) => JSON.parse(s) as EvalSummary),
  ]);

  console.log(`A: ${aPath}  (n=${a.total}, avgHit@K=${a.avgHitAtK.toFixed(3)}, avgKwCov=${a.avgKeywordCoverage.toFixed(3)}, avgLatency=${a.avgLatencyMs.toFixed(0)}ms)`);
  console.log(`B: ${bPath}  (n=${b.total}, avgHit@K=${b.avgHitAtK.toFixed(3)}, avgKwCov=${b.avgKeywordCoverage.toFixed(3)}, avgLatency=${b.avgLatencyMs.toFixed(0)}ms)`);
  console.log(`Δ avgHit@K=${(b.avgHitAtK - a.avgHitAtK >= 0 ? '+' : '')}${(b.avgHitAtK - a.avgHitAtK).toFixed(3)}, Δ avgKwCov=${(b.avgKeywordCoverage - a.avgKeywordCoverage >= 0 ? '+' : '')}${(b.avgKeywordCoverage - a.avgKeywordCoverage).toFixed(3)}, Δ avgLatency=${b.avgLatencyMs - a.avgLatencyMs >= 0 ? '+' : ''}${(b.avgLatencyMs - a.avgLatencyMs).toFixed(0)}ms`);
  console.log(`Δ tokens=p${b.totalPromptTokens - a.totalPromptTokens}+c${b.totalCompletionTokens - a.totalCompletionTokens}`);

  const byId = new Map(a.results.map((r) => [r.id, r]));
  const rows: Row[] = [];
  for (const br of b.results) {
    const ar = byId.get(br.id);
    if (!ar) continue;
    rows.push({
      id: br.id,
      aHit: ar.hitAtK,
      bHit: br.hitAtK,
      aKw: ar.keywordCoverage,
      bKw: br.keywordCoverage,
      aLat: ar.latencyMs,
      bLat: br.latencyMs,
    });
  }

  console.log(`\n${'id'.padEnd(8)} ${'A hit'.padStart(7)} ${'B hit'.padStart(7)}  ${'Δ hit'.padStart(7)}  ${'A kw'.padStart(7)} ${'B kw'.padStart(7)}  ${'Δ ms'.padStart(8)}`);
  for (const r of rows) {
    const dh = r.bHit - r.aHit;
    const dms = r.bLat - r.aLat;
    console.log(
      `${r.id.padEnd(8)} ${pct(r.aHit)} ${pct(r.bHit)}  ${(dh >= 0 ? '+' : '') + (dh * 100).toFixed(1) + '%'.padStart(2)}  ${pct(r.aKw)} ${pct(r.bKw)}  ${(dms >= 0 ? '+' : '') + dms.toFixed(0) + 'ms'}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
