import { chat, chatJSON } from './llm';
import { logger } from './logger';
import { retrieve, type RetrievedHit } from './retrieve';

export type AskHop = {
  index: number;
  subQuestion: string;
  intermediate: string;
  hits: { filePath: string; heading: string; score: number; text: string }[];
};

export type AskTrace = {
  question: string;
  decomposition: { subQuestions: string[]; independent: boolean };
  hops: AskHop[];
  answer: string;
};

export type AskMode = 'fast' | 'deep';

export type AskEvent =
  | { type: 'decompose'; subQuestions: string[]; independent: boolean }
  | { type: 'hop:start'; index: number; subQuestion: string }
  | { type: 'hop:retrieved'; index: number; count: number }
  | { type: 'hop:reasoned'; index: number; intermediate: string; sufficient: boolean; confidence: number }
  | { type: 'synthesizing'; contextSize: number }
  | { type: 'answer'; answer: string }
  | { type: 'done'; trace: AskTrace }
  | { type: 'error'; message: string };

export type AskOptions = {
  maxHops?: number;
  kPerHop?: number;
  confidenceThreshold?: number;
  mode?: AskMode;
  contextCharBudget?: number;
  onEvent?: (ev: AskEvent) => void | Promise<void>;
};

// Rough 4 chars/token heuristic. 16K tokens ≈ 64K chars cap on context payload
// that we feed to the synthesizer.
const DEFAULT_CONTEXT_CHAR_BUDGET = 64_000;

const DECOMPOSE_SYSTEM = `Ты ассистент-планировщик для retrieval-augmented поиска по корпоративным заметкам пользователя (daily-заметки, протоколы встреч, ADR'ы на русском). Твоя задача: разбить пользовательский вопрос на 1-4 атомарных под-вопроса, каждый из которых отдельно решается через поиск в корпусе заметок. Также определи, независимы ли под-вопросы друг от друга (можно ли искать ответы параллельно), либо ответы на поздние под-вопросы зависят от ответов на ранние.

Верни СТРОГО JSON формата:
{
  "subQuestions": ["...", "..."],
  "independent": true | false,
  "reasoning": "короткое пояснение почему такая декомпозиция"
}

Если вопрос уже атомарный — верни массив с одним под-вопросом.`;

const REASON_SYSTEM = `Ты ассистент, который анализирует найденные фрагменты заметок и решает: достаточно ли информации для ответа на исходный вопрос, или нужен ещё один шаг поиска. Тебе дают: исходный вопрос, текущий под-вопрос, найденные фрагменты, и историю предыдущих шагов.

Верни СТРОГО JSON:
{
  "sufficient": true | false,
  "intermediate": "то, что ты понял из найденного — короткое summary в 1-3 предложениях",
  "nextSubQuestion": "если sufficient=false, сформулируй следующий под-вопрос; иначе пустая строка",
  "confidence": 0.0-1.0
}`;

const SYNTHESIZE_SYSTEM = `Ты ассистент, который синтезирует финальный ответ на вопрос пользователя по корпусу его личных заметок. Используй ТОЛЬКО предоставленные фрагменты. Если информации недостаточно — честно скажи об этом одной фразой. Указывай источник для каждого факта в формате [имя_файла.md] в конце соответствующего утверждения. Отвечай на том же языке, что и вопрос.

Стиль ответа:
- Сразу по делу, без преамбулы. Не пиши «Пользователь спрашивает…», «Давайте проанализируем…», «Смотрим на фрагменты…», «У меня есть контекст из N фрагментов…» — это шум.
- Не повторяй вопрос. Не описывай свой ход рассуждений. Не нумеруй фрагменты в ответе.
- Финальный ответ — короткий и плотный (1-4 предложения для простых вопросов, маркированный список для перечислений). Цитаты-источники в квадратных скобках после фактов.
- Если в заметках есть и «обсудили» и «решили» по одной теме — приоритет решению; «обсудили» упоминай только если решения нет.`;

type DecomposeResult = { subQuestions: string[]; independent: boolean; reasoning?: string };
type ReasonResult = { sufficient: boolean; intermediate: string; nextSubQuestion: string; confidence: number };

// Модель для structured-JSON вызовов (decompose, REASON). Reasoning-модели
// Kimi (k2.5/k2.6) плохо держат response_format=json_object — обычно лучше
// non-reasoning (moonshot-v1-*). Дефолта не ставим: если LLM_JSON_MODEL не
// задан, используем GRAPH_LLM_MODEL (его юзер тоже подобрал под JSON-mode).
// Если и его нет — кидаем ошибку при первом вызове, чтобы не молчать в случае
// неправильной конфигурации.
function jsonModel(): string {
  const m = process.env.LLM_JSON_MODEL || process.env.GRAPH_LLM_MODEL;
  if (!m) {
    throw new Error(
      'LLM_JSON_MODEL (или GRAPH_LLM_MODEL) не задан. Укажи модель для structured JSON вызовов в .env, например moonshot-v1-32k.',
    );
  }
  return m;
}

// Модель для финального synthesize. Reasoning-модели (kimi-k2.5/k2.6) выдают
// thinking-преамбулу даже с enable_thinking=false и съедают токены до того как
// доедут до итога. Берём non-reasoning по умолчанию. Если LLM_SYNTHESIZE_MODEL
// не задан — fallback на LLM_MODEL (т.е. поведение по умолчанию).
function synthesizeModel(): string | undefined {
  return process.env.LLM_SYNTHESIZE_MODEL || undefined;
}

function formatHits(hits: RetrievedHit[]): string {
  if (hits.length === 0) return '(ничего не найдено)';
  return hits
    .map((h, i) => {
      const fp = (h.payload.filePath as string) ?? '?';
      const head = (h.payload.heading as string) ?? '?';
      const text = ((h.payload.text as string) ?? '').slice(0, 600);
      return `[${i + 1}] ${fp} — секция «${head}»\n${text}`;
    })
    .join('\n\n');
}

function uniqueHits(all: RetrievedHit[]): RetrievedHit[] {
  const best = new Map<string | number, RetrievedHit>();
  for (const h of all) {
    const prev = best.get(h.id);
    if (!prev || h.score > prev.score) best.set(h.id, h);
  }
  return Array.from(best.values()).sort((a, b) => b.score - a.score);
}

export async function decompose(question: string): Promise<DecomposeResult> {
  const result = await chatJSON<DecomposeResult>(
    [
      { role: 'system', content: DECOMPOSE_SYSTEM },
      { role: 'user', content: question },
    ],
    { temperature: 0.1, maxTokens: 400, model: jsonModel() },
  );
  const cleaned = Array.isArray(result.subQuestions)
    ? result.subQuestions.map((s) => (typeof s === 'string' ? s.trim() : '')).filter((s) => s.length > 0)
    : [];
  if (cleaned.length === 0) {
    return { subQuestions: [question], independent: true };
  }
  return { ...result, subQuestions: cleaned };
}

async function reasonOverHits(
  question: string,
  subQuestion: string,
  hits: RetrievedHit[],
  history: string[],
): Promise<ReasonResult> {
  return chatJSON<ReasonResult>(
    [
      { role: 'system', content: REASON_SYSTEM },
      {
        role: 'user',
        content: `Исходный вопрос: ${question}\nТекущий под-вопрос: ${subQuestion}\nИстория предыдущих шагов:\n${history.join('\n') || '(пусто)'}\n\nНайденные фрагменты:\n${formatHits(hits)}`,
      },
    ],
    { temperature: 0.2, maxTokens: 400, model: jsonModel() },
  );
}

function hitToTraceHit(h: RetrievedHit) {
  return {
    filePath: (h.payload.filePath as string) ?? '',
    heading: (h.payload.heading as string) ?? '',
    score: h.score,
    text: ((h.payload.text as string) ?? '').slice(0, 600),
  };
}

function capContextByBudget(hits: RetrievedHit[], charBudget: number): RetrievedHit[] {
  const out: RetrievedHit[] = [];
  let used = 0;
  for (const h of hits) {
    const t = ((h.payload.text as string) ?? '').slice(0, 600);
    const fp = (h.payload.filePath as string) ?? '';
    const head = (h.payload.heading as string) ?? '';
    const overhead = fp.length + head.length + 32;
    const cost = t.length + overhead;
    if (used + cost > charBudget && out.length > 0) break;
    out.push(h);
    used += cost;
  }
  return out;
}

export async function ask(question: string, opts: AskOptions = {}): Promise<AskTrace> {
  const mode: AskMode = opts.mode ?? 'deep';
  const maxHops = mode === 'fast' ? 1 : opts.maxHops ?? 3;
  // 10 (а не 6) — реранкер часто кладёт «обсуждение по теме» выше «решения»
  // (формулировка вопроса лексически ближе к обсуждению). Запас ловит чанк с
  // фактическим ответом, цена — пара лишних чанков в синтез.
  const kPerHop = opts.kPerHop ?? 10;
  const confidenceThreshold = opts.confidenceThreshold ?? 0.8;
  const charBudget = opts.contextCharBudget ?? DEFAULT_CONTEXT_CHAR_BUDGET;
  const useGraph = mode !== 'fast';
  const emit = async (ev: AskEvent) => {
    if (opts.onEvent) await opts.onEvent(ev);
  };

  const decomposition = mode === 'fast'
    ? { subQuestions: [question], independent: true }
    : await decompose(question);
  logger.info({ decomposition, mode }, 'decomposed');
  await emit({ type: 'decompose', subQuestions: decomposition.subQuestions, independent: decomposition.independent });

  const hops: AskHop[] = [];
  const allHits: RetrievedHit[] = [];

  if (decomposition.independent && decomposition.subQuestions.length > 1) {
    for (let i = 0; i < decomposition.subQuestions.length; i++) {
      await emit({ type: 'hop:start', index: i, subQuestion: decomposition.subQuestions[i] });
    }
    const results = await Promise.all(
      decomposition.subQuestions.map((sq) => retrieve(sq, { k: kPerHop, rerank: true, useGraph })),
    );
    for (let i = 0; i < results.length; i++) {
      await emit({ type: 'hop:retrieved', index: i, count: results[i].length });
    }
    const reasons = await Promise.all(
      decomposition.subQuestions.map((sq, i) =>
        reasonOverHits(question, sq, results[i], []).catch((err) => {
          logger.warn({ err, subQuestion: sq }, 'independent reason failed');
          return { sufficient: false, intermediate: '', nextSubQuestion: '', confidence: 0 } as ReasonResult;
        }),
      ),
    );
    for (let i = 0; i < reasons.length; i++) {
      await emit({
        type: 'hop:reasoned',
        index: i,
        intermediate: reasons[i].intermediate,
        sufficient: reasons[i].sufficient,
        confidence: reasons[i].confidence,
      });
    }
    decomposition.subQuestions.forEach((sq, i) => {
      const hits = results[i];
      allHits.push(...hits);
      hops.push({ index: i, subQuestion: sq, intermediate: reasons[i].intermediate, hits: hits.map(hitToTraceHit) });
    });
  } else {
    const firstQ = (decomposition.subQuestions[0] ?? '').trim();
    let nextQ = firstQ.length > 0 ? firstQ : question;
    const history: string[] = [];
    for (let hop = 0; hop < maxHops; hop++) {
      await emit({ type: 'hop:start', index: hop, subQuestion: nextQ });
      const hits = await retrieve(nextQ, { k: kPerHop, rerank: true, useGraph });
      await emit({ type: 'hop:retrieved', index: hop, count: hits.length });
      allHits.push(...hits);
      const reason = await reasonOverHits(question, nextQ, hits, history);
      await emit({
        type: 'hop:reasoned',
        index: hop,
        intermediate: reason.intermediate,
        sufficient: reason.sufficient,
        confidence: reason.confidence,
      });
      hops.push({ index: hop, subQuestion: nextQ, intermediate: reason.intermediate, hits: hits.map(hitToTraceHit) });
      history.push(`Шаг ${hop + 1} (${nextQ}): ${reason.intermediate}`);
      if (reason.sufficient && reason.confidence >= confidenceThreshold) break;
      if (!reason.nextSubQuestion || reason.nextSubQuestion.trim().length === 0) break;
      nextQ = reason.nextSubQuestion;
    }
  }

  const context = capContextByBudget(uniqueHits(allHits).slice(0, 12), charBudget);
  await emit({ type: 'synthesizing', contextSize: context.length });
  const answer = await chat(
    [
      { role: 'system', content: SYNTHESIZE_SYSTEM },
      {
        role: 'user',
        content: `Вопрос: ${question}\n\nКонтекст из заметок:\n${formatHits(context)}\n\nОтветь на вопрос, опираясь только на этот контекст. Указывай источник в формате [имя_файла.md].`,
      },
    ],
    { temperature: 0.3, maxTokens: 1500, model: synthesizeModel() },
  );
  await emit({ type: 'answer', answer });

  const trace: AskTrace = {
    question,
    decomposition: { subQuestions: decomposition.subQuestions, independent: decomposition.independent },
    hops,
    answer,
  };
  await emit({ type: 'done', trace });
  return trace;
}
