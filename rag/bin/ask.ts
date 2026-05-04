#!/usr/bin/env tsx
// CLI client for /ask/stream. Reads SSE events and renders progress.
//
// Usage:
//   tsx bin/ask.ts "Какие решения мы приняли по retrieval?"
//   tsx bin/ask.ts --mode fast "Кто такой Игорь Петров?"
//   RAG_URL=http://localhost:7787 tsx bin/ask.ts "..."

type AskEvent =
  | { type: 'decompose'; subQuestions: string[]; independent: boolean }
  | { type: 'hop:start'; index: number; subQuestion: string }
  | { type: 'hop:retrieved'; index: number; count: number }
  | { type: 'hop:reasoned'; index: number; intermediate: string; sufficient: boolean; confidence: number }
  | { type: 'synthesizing'; contextSize: number }
  | { type: 'answer'; answer: string }
  | { type: 'done'; trace: unknown }
  | { type: 'error'; message: string };

function parseArgs(argv: string[]): { question: string; mode?: 'fast' | 'deep'; maxHops?: number } {
  const out: { question: string; mode?: 'fast' | 'deep'; maxHops?: number } = { question: '' };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) {
      const v = argv[++i];
      if (v === 'fast' || v === 'deep') out.mode = v;
    } else if (a === '--maxHops' && argv[i + 1]) {
      out.maxHops = parseInt(argv[++i], 10);
    } else {
      rest.push(a);
    }
  }
  out.question = rest.join(' ').trim();
  return out;
}

async function main(): Promise<void> {
  const { question, mode, maxHops } = parseArgs(process.argv.slice(2));
  if (!question) {
    console.error('usage: tsx bin/ask.ts [--mode fast|deep] [--maxHops N] "<question>"');
    process.exit(2);
  }
  const url = (process.env.RAG_URL ?? 'http://localhost:7787').replace(/\/$/, '') + '/ask/stream';
  const t0 = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ q: question, mode, maxHops }),
  });
  if (!res.ok || !res.body) {
    console.error(`request failed: ${res.status} ${res.statusText}`);
    const body = await res.text().catch(() => '');
    if (body) console.error(body);
    process.exit(1);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finalAnswer = '';

  const handle = (ev: AskEvent) => {
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    switch (ev.type) {
      case 'decompose':
        console.log(`[${dt}s] decomposed (${ev.independent ? 'independent' : 'sequential'}): ${ev.subQuestions.join(' | ')}`);
        break;
      case 'hop:start':
        console.log(`[${dt}s] hop ${ev.index} → ${ev.subQuestion}`);
        break;
      case 'hop:retrieved':
        console.log(`[${dt}s]   retrieved ${ev.count} hits`);
        break;
      case 'hop:reasoned':
        console.log(`[${dt}s]   reasoned (conf=${ev.confidence.toFixed(2)}, sufficient=${ev.sufficient}): ${ev.intermediate}`);
        break;
      case 'synthesizing':
        console.log(`[${dt}s] synthesizing from ${ev.contextSize} chunks…`);
        break;
      case 'answer':
        finalAnswer = ev.answer;
        break;
      case 'done':
        console.log(`\n--- answer (${dt}s) ---\n${finalAnswer}`);
        break;
      case 'error':
        console.error(`[${dt}s] error: ${ev.message}`);
        break;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
      if (!dataLine) continue;
      try {
        const ev = JSON.parse(dataLine.slice(6)) as AskEvent;
        handle(ev);
      } catch {
        // ignore malformed frame
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
