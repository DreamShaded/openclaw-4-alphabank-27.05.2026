import { promises as fs } from 'node:fs';
import path from 'node:path';
import { retrieve } from './retrieve';
import { ask } from './ircot';
import { embedHybrid } from './embeddings';
import { metrics } from './metrics';

export type EvalCategory =
  | 'single-hop'
  | 'multi-hop-dependent'
  | 'multi-hop-independent'
  | 'entity-enumeration'
  | 'negative';

export type EvalQuestion = {
  id: string;
  question: string;
  expectedFiles: string[];
  keywords?: string[];
  hops?: number;
  category?: EvalCategory;
  expectedAnswer?: string; // optional — enables answer-similarity scoring
};

export type EvalResult = {
  id: string;
  question: string;
  mode: 'search' | 'ask';
  category?: EvalCategory;
  hitAtK: number;
  filesFound: string[];
  expectedFiles: string[];
  keywordHits: number;
  keywordCoverage: number;
  hopCount?: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  answer?: string;
  answerSimilarity?: number;
};

export type EvalSummary = {
  mode: 'search' | 'ask';
  total: number;
  passed: number;
  avgHitAtK: number;
  avgKeywordCoverage: number;
  avgAnswerSimilarity?: number;
  avgLatencyMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  byCategory: Record<string, { count: number; avgHitAtK: number; avgKeywordCoverage: number }>;
  results: EvalResult[];
  startedAt: string;
  finishedAt: string;
};

async function loadQuestions(file: string): Promise<EvalQuestion[]> {
  const raw = await fs.readFile(file, 'utf8');
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as EvalQuestion);
}

function baseName(p: string): string {
  return path.basename(p);
}

function countKeywordHits(text: string, keywords?: string[]): number {
  if (!keywords) return 0;
  const lower = text.toLowerCase();
  return keywords.filter((k) => lower.includes(k.toLowerCase())).length;
}

function tokenSnapshot(): { prompt: number; completion: number } {
  const get = (kind: string): number => {
    for (const s of metrics.llmTokens.series.values()) {
      if (s.labels?.kind === kind) return s.value;
    }
    return 0;
  };
  return { prompt: get('prompt'), completion: get('completion') };
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}
function norm(a: number[]): number {
  return Math.sqrt(dot(a, a));
}
function cosine(a: number[], b: number[]): number {
  const na = norm(a);
  const nb = norm(b);
  if (na === 0 || nb === 0) return 0;
  return dot(a, b) / (na * nb);
}

const EVAL_ANSWER_SIM = (process.env.EVAL_ANSWER_SIMILARITY ?? '0') === '1';

export async function runEvals(
  file: string,
  opts: { mode?: 'search' | 'ask'; k?: number } = {},
): Promise<EvalSummary> {
  const mode = opts.mode ?? 'search';
  const k = opts.k ?? 5;
  const questions = await loadQuestions(file);
  const results: EvalResult[] = [];
  const startedAt = new Date().toISOString();

  for (const q of questions) {
    const tok0 = tokenSnapshot();
    const t0 = Date.now();
    let filesFound: string[];
    let answer: string | undefined;
    let hopCount: number | undefined;
    if (mode === 'search') {
      const hits = await retrieve(q.question, { k, rerank: true });
      filesFound = hits.map((h) => baseName((h.payload.filePath as string) ?? ''));
    } else {
      const trace = await ask(q.question, { maxHops: q.hops ?? 3 });
      answer = trace.answer;
      hopCount = trace.hops.length;
      filesFound = Array.from(
        new Set(trace.hops.flatMap((h) => h.hits.map((x) => baseName(x.filePath)))),
      );
    }
    const latencyMs = Date.now() - t0;
    const tok1 = tokenSnapshot();

    const expected = new Set(q.expectedFiles.map(baseName));
    const hits = filesFound.filter((f) => expected.has(f)).length;
    const hitAtK = expected.size === 0 ? 0 : hits / expected.size;
    const keywordHits = countKeywordHits(answer ?? filesFound.join(' '), q.keywords);
    const keywordCoverage = q.keywords && q.keywords.length > 0 ? keywordHits / q.keywords.length : 0;

    let answerSimilarity: number | undefined;
    if (EVAL_ANSWER_SIM && q.expectedAnswer && answer) {
      try {
        const { dense } = await embedHybrid([q.expectedAnswer, answer]);
        if (dense[0] && dense[1]) answerSimilarity = cosine(dense[0], dense[1]);
      } catch {
        /* embeddings unavailable — skip silently */
      }
    }

    results.push({
      id: q.id,
      question: q.question,
      mode,
      category: q.category,
      hitAtK,
      filesFound,
      expectedFiles: Array.from(expected),
      keywordHits,
      keywordCoverage,
      hopCount,
      latencyMs,
      promptTokens: tok1.prompt - tok0.prompt,
      completionTokens: tok1.completion - tok0.completion,
      answer,
      answerSimilarity,
    });
  }

  const passed = results.filter((r) => r.hitAtK >= 0.5).length;
  const avgHitAtK = results.length > 0 ? results.reduce((a, r) => a + r.hitAtK, 0) / results.length : 0;
  const avgKeywordCoverage =
    results.length > 0 ? results.reduce((a, r) => a + r.keywordCoverage, 0) / results.length : 0;
  const simResults = results.filter((r) => typeof r.answerSimilarity === 'number');
  const avgAnswerSimilarity =
    simResults.length > 0
      ? simResults.reduce((a, r) => a + (r.answerSimilarity ?? 0), 0) / simResults.length
      : undefined;
  const avgLatencyMs =
    results.length > 0 ? results.reduce((a, r) => a + r.latencyMs, 0) / results.length : 0;
  const totalPromptTokens = results.reduce((a, r) => a + r.promptTokens, 0);
  const totalCompletionTokens = results.reduce((a, r) => a + r.completionTokens, 0);

  const byCategory: EvalSummary['byCategory'] = {};
  for (const r of results) {
    const key = r.category ?? 'uncategorized';
    const bucket = byCategory[key] ?? { count: 0, avgHitAtK: 0, avgKeywordCoverage: 0 };
    bucket.count += 1;
    bucket.avgHitAtK += r.hitAtK;
    bucket.avgKeywordCoverage += r.keywordCoverage;
    byCategory[key] = bucket;
  }
  for (const key of Object.keys(byCategory)) {
    const b = byCategory[key];
    b.avgHitAtK /= b.count;
    b.avgKeywordCoverage /= b.count;
  }

  return {
    mode,
    total: results.length,
    passed,
    avgHitAtK,
    avgKeywordCoverage,
    avgAnswerSimilarity,
    avgLatencyMs,
    totalPromptTokens,
    totalCompletionTokens,
    byCategory,
    results,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

// --- Baseline / regression utilities ---------------------------------------

export type BaselineEntry = {
  id: string;
  hitAtK: number;
  keywordCoverage: number;
  answerSimilarity?: number;
};
export type Baseline = { savedAt: string; mode: 'search' | 'ask'; entries: BaselineEntry[] };

export function summaryToBaseline(s: EvalSummary): Baseline {
  return {
    savedAt: s.finishedAt,
    mode: s.mode,
    entries: s.results.map((r) => ({
      id: r.id,
      hitAtK: r.hitAtK,
      keywordCoverage: r.keywordCoverage,
      answerSimilarity: r.answerSimilarity,
    })),
  };
}

export type Regression = {
  id: string;
  metric: 'hitAtK' | 'keywordCoverage' | 'answerSimilarity';
  baseline: number;
  current: number;
  delta: number;
};

export function compareToBaseline(
  s: EvalSummary,
  baseline: Baseline,
  opts: { tolerance?: number } = {},
): { regressions: Regression[]; improvements: Regression[] } {
  const tol = opts.tolerance ?? 0.05;
  const baseById = new Map(baseline.entries.map((e) => [e.id, e]));
  const regressions: Regression[] = [];
  const improvements: Regression[] = [];
  for (const r of s.results) {
    const b = baseById.get(r.id);
    if (!b) continue;
    const pairs: { metric: Regression['metric']; baseline: number; current: number }[] = [
      { metric: 'hitAtK', baseline: b.hitAtK, current: r.hitAtK },
      { metric: 'keywordCoverage', baseline: b.keywordCoverage, current: r.keywordCoverage },
    ];
    if (b.answerSimilarity !== undefined && r.answerSimilarity !== undefined) {
      pairs.push({ metric: 'answerSimilarity', baseline: b.answerSimilarity, current: r.answerSimilarity });
    }
    for (const p of pairs) {
      const delta = p.current - p.baseline;
      if (delta < -tol) regressions.push({ id: r.id, metric: p.metric, baseline: p.baseline, current: p.current, delta });
      else if (delta > tol) improvements.push({ id: r.id, metric: p.metric, baseline: p.baseline, current: p.current, delta });
    }
  }
  return { regressions, improvements };
}
