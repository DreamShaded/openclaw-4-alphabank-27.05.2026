import { logger } from './logger';
import { metrics } from './metrics';

// Provider-нейтральная конфигурация. Wire protocol — OpenAI chat completions
// (подходит Moonshot, Together, OpenRouter, Groq, Anthropic через litellm-прокси
// и т.п.). Никаких дефолтов: и URL, и ключ обязательны — иначе непонятно куда
// и от чьего имени стучаться.
function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} не задан в .env`);
  return v;
}
// Главная модель для синтеза. Намеренно без дефолта — если LLM_MODEL не задан,
// падаем при первом вызове, чтобы не отправлять запросы в несконфигурированный
// аккаунт и не получить 404 на угаданное имя.
function requireDefaultModel(): string {
  const m = process.env.LLM_MODEL;
  if (!m) {
    throw new Error('LLM_MODEL не задан. Укажи модель для синтеза в .env, например kimi-k2.6.');
  }
  return m;
}

// Rate limit (RPM) — token-bucket. Default conservative: 60 RPM.
const LLM_RPM = Math.max(1, parseInt(process.env.LLM_RPM ?? '60', 10) || 60);
// Max retry attempts on 429/5xx.
const LLM_MAX_RETRIES = Math.max(0, parseInt(process.env.LLM_MAX_RETRIES ?? '4', 10));
// Base backoff in ms; exponential, with jitter ±50%.
const LLM_BACKOFF_BASE_MS = Math.max(50, parseInt(process.env.LLM_BACKOFF_BASE_MS ?? '500', 10));

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

type ChatResponse = {
  choices: {
    message: { role: string; content: string | null; reasoning_content?: string | null };
    finish_reason: string;
  }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};

function isThinkingModel(model: string): boolean {
  return /thinking/i.test(model);
}

// Запоминаем модели, у которых API отверг кастомную temperature. На следующих
// вызовах для них сразу не передаём это поле, экономя одну 400-попытку.
const fixedTempModels = new Set<string>();

// Token bucket: capacity = LLM_RPM tokens, refill at LLM_RPM per 60s.
const bucket = {
  capacity: LLM_RPM,
  tokens: LLM_RPM,
  refillPerMs: LLM_RPM / 60_000,
  last: Date.now(),
};

function refill(): void {
  const now = Date.now();
  const dt = now - bucket.last;
  if (dt <= 0) return;
  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + dt * bucket.refillPerMs);
  bucket.last = now;
}

async function acquireToken(): Promise<void> {
  while (true) {
    refill();
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return;
    }
    const need = 1 - bucket.tokens;
    const waitMs = Math.max(10, Math.ceil(need / bucket.refillPerMs));
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function backoffDelay(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs && retryAfterMs > 0) return retryAfterMs;
  const base = LLM_BACKOFF_BASE_MS * Math.pow(2, attempt);
  const jitter = base * (0.5 + Math.random());
  return Math.min(jitter, 30_000);
}

function parseRetryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const sec = Number(h);
  if (Number.isFinite(sec)) return sec * 1000;
  const ts = Date.parse(h);
  if (!Number.isNaN(ts)) return Math.max(0, ts - Date.now());
  return undefined;
}

export async function chat(
  messages: ChatMessage[],
  opts: { model?: string; temperature?: number; maxTokens?: number; responseFormat?: 'json_object' | 'text' } = {},
): Promise<string> {
  const baseUrl = requireEnv('LLM_BASE_URL');
  const apiKey = requireEnv('LLM_API_KEY');
  const model = opts.model ?? requireDefaultModel();
  const body: Record<string, unknown> = {
    model,
    messages,
    max_tokens: opts.maxTokens ?? 1024,
  };
  // Reasoning/thinking-модели Kimi (k2.5, k2.6, *-thinking-*) фиксируют
  // temperature=1 и отдают 400 на любое другое. Опускаем поле либо по имени
  // (быстрый путь), либо по запомненному фейлу прошлого вызова.
  const isReasoning = isThinkingModel(model) || fixedTempModels.has(model);
  if (!isReasoning) {
    body.temperature = opts.temperature ?? 0.2;
  } else {
    // Для reasoning-моделей просим API не «думать» — нам нужен прямой текст в
    // `content`. Иначе ответ улетает в `reasoning_content` и `content` пуст.
    body.enable_thinking = false;
  }
  if (opts.responseFormat === 'json_object') {
    body.response_format = { type: 'json_object' };
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
    await acquireToken();
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      lastErr = err;
      metrics.llmRetries.inc(1, { reason: 'network' });
      if (attempt === LLM_MAX_RETRIES) {
        metrics.llmCalls.inc(1, { outcome: 'error' });
        throw err;
      }
      await new Promise((r) => setTimeout(r, backoffDelay(attempt)));
      continue;
    }

    const dtSec = (Date.now() - t0) / 1000;
    metrics.llmLatency.observe(dtSec);

    if (res.ok) {
      const json = (await res.json()) as ChatResponse;
      const msg = json.choices[0]?.message;
      // Fallback на reasoning_content на случай если enable_thinking=false
      // не сработал и модель всё равно положила ответ туда.
      const content = msg?.content || msg?.reasoning_content || '';
      if (json.usage) {
        metrics.llmTokens.inc(json.usage.prompt_tokens ?? 0, { kind: 'prompt' });
        metrics.llmTokens.inc(json.usage.completion_tokens ?? 0, { kind: 'completion' });
        logger.debug({ usage: json.usage }, 'llm call');
      }
      metrics.llmCalls.inc(1, { outcome: 'ok' });
      return content;
    }

    const text = await res.text().catch(() => '');
    const status = res.status;
    // Reasoning-модели (k2.5, k2.6, и thinking-варианты) часто требуют
    // temperature=1. Если поймали такую 400 — выкидываем поле и повторяем
    // запрос без счётчика попыток. Запоминаем в Set, чтобы для этой модели
    // больше не пробовать передавать temperature.
    if (status === 400 && /only 1 is allowed/i.test(text) && body.temperature !== undefined) {
      logger.warn({ model }, 'model rejects custom temperature, retrying without it');
      delete body.temperature;
      fixedTempModels.add(model);
      metrics.llmRetries.inc(1, { reason: 'fixed_temperature' });
      continue;
    }
    const retriable = status === 429 || (status >= 500 && status < 600);
    if (!retriable || attempt === LLM_MAX_RETRIES) {
      metrics.llmCalls.inc(1, { outcome: 'error' });
      throw new Error(`LLM ${status} (${baseUrl}): ${text.slice(0, 300)}`);
    }
    metrics.llmRetries.inc(1, { reason: String(status) });
    const ra = parseRetryAfter(res.headers.get('retry-after'));
    logger.warn({ status, attempt, retryAfterMs: ra }, 'llm retriable error, backing off');
    await new Promise((r) => setTimeout(r, backoffDelay(attempt, ra)));
  }
  // Unreachable, but TS needs it.
  throw lastErr ?? new Error('llm call failed');
}

export async function chatJSON<T>(messages: ChatMessage[], opts: { model?: string; temperature?: number; maxTokens?: number } = {}): Promise<T> {
  const raw = await chat(messages, { ...opts, responseFormat: 'json_object' });
  try {
    return JSON.parse(raw) as T;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1)) as T;
    throw new Error(`LLM returned non-JSON: ${raw.slice(0, 200)}`);
  }
}
