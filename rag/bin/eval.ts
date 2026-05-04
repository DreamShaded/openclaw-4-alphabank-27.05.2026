#!/usr/bin/env tsx
// Run evals locally (against the running RAG dependencies: Qdrant + embeddings
// + LLM). Writes the summary as JSON; optionally compares to baseline or saves
// a new baseline.
//
// Usage:
//   tsx bin/eval.ts                                                # search mode, default questions
//   tsx bin/eval.ts --mode ask --file evals/questions.jsonl
//   tsx bin/eval.ts --save-baseline                                 # write evals/baseline.json
//   tsx bin/eval.ts --compare evals/baseline.json                   # diff vs baseline
//   tsx bin/eval.ts --out evals/results-latest.json

import path from 'node:path';
import { promises as fs } from 'node:fs';
import { compareToBaseline, runEvals, summaryToBaseline, type Baseline } from '../src/evals';

type Args = {
  file: string;
  mode: 'search' | 'ask';
  k?: number;
  out?: string;
  compare?: string;
  saveBaseline: boolean;
  tolerance: number;
};

function parseArgs(argv: string[]): Args {
  const out: Args = {
    file: path.resolve(__dirname, '..', 'evals', 'questions.jsonl'),
    mode: 'search',
    saveBaseline: false,
    tolerance: 0.05,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') out.file = path.resolve(argv[++i]);
    else if (a === '--mode') {
      const v = argv[++i];
      if (v === 'search' || v === 'ask') out.mode = v;
    } else if (a === '--k') out.k = parseInt(argv[++i], 10);
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--compare') out.compare = path.resolve(argv[++i]);
    else if (a === '--save-baseline') out.saveBaseline = true;
    else if (a === '--tolerance') out.tolerance = Number(argv[++i]);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[eval] file=${args.file} mode=${args.mode}`);
  const summary = await runEvals(args.file, { mode: args.mode, k: args.k });
  console.log(
    `[eval] total=${summary.total} passed=${summary.passed} avgHit@K=${summary.avgHitAtK.toFixed(3)} ` +
      `avgKwCov=${summary.avgKeywordCoverage.toFixed(3)} avgLatency=${summary.avgLatencyMs.toFixed(0)}ms ` +
      `tokens=p${summary.totalPromptTokens}+c${summary.totalCompletionTokens}`,
  );
  if (summary.avgAnswerSimilarity !== undefined) {
    console.log(`[eval] avgAnswerSimilarity=${summary.avgAnswerSimilarity.toFixed(3)}`);
  }
  console.log(`[eval] byCategory:`);
  for (const [cat, b] of Object.entries(summary.byCategory)) {
    console.log(`  ${cat.padEnd(24)} n=${b.count} hit@K=${b.avgHitAtK.toFixed(3)} kwCov=${b.avgKeywordCoverage.toFixed(3)}`);
  }

  const outPath = args.out ?? path.resolve(__dirname, '..', 'evals', 'results-latest.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[eval] wrote ${outPath}`);

  if (args.saveBaseline) {
    const baselinePath = path.resolve(__dirname, '..', 'evals', 'baseline.json');
    const baseline = summaryToBaseline(summary);
    await fs.writeFile(baselinePath, JSON.stringify(baseline, null, 2), 'utf8');
    console.log(`[eval] saved baseline → ${baselinePath}`);
  }

  if (args.compare) {
    const raw = await fs.readFile(args.compare, 'utf8');
    const baseline = JSON.parse(raw) as Baseline;
    const diff = compareToBaseline(summary, baseline, { tolerance: args.tolerance });
    console.log(`\n[compare] tolerance=±${args.tolerance}`);
    console.log(`[compare] regressions: ${diff.regressions.length}`);
    for (const r of diff.regressions) {
      console.log(`  - ${r.id} ${r.metric}: ${r.baseline.toFixed(3)} → ${r.current.toFixed(3)} (Δ${r.delta.toFixed(3)})`);
    }
    console.log(`[compare] improvements: ${diff.improvements.length}`);
    for (const r of diff.improvements) {
      console.log(`  + ${r.id} ${r.metric}: ${r.baseline.toFixed(3)} → ${r.current.toFixed(3)} (Δ+${r.delta.toFixed(3)})`);
    }
    if (diff.regressions.length > 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
