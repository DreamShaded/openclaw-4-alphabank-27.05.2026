import { config } from "../config.js";

export type RagHit = {
  filePath: string;
  heading?: string;
  text: string;
  score: number;
  meta?: Record<string, unknown>;
};

export type RagAskResult = {
  question: string;
  answer: string;
  hops: Array<{
    query?: string;
    hits: RagHit[];
    reasoning?: string;
  }>;
  decomposition?: unknown;
};

async function call<T>(path: string, body: unknown): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.ragTimeoutMs);
  try {
    const res = await fetch(`${config.ragUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`rag ${path} ${res.status}: ${text.slice(0, 300)}`);
    }
    return text ? (JSON.parse(text) as T) : (null as T);
  } finally {
    clearTimeout(timer);
  }
}

export async function ragSearch(args: {
  query: string;
  k?: number;
  rerank?: boolean;
  filter?: { project?: string; type?: string; tag?: string };
}): Promise<{ hits: RagHit[] }> {
  return call("/search", { q: args.query, ...args });
}

export async function ragAsk(args: {
  question: string;
  mode?: "fast" | "deep";
  maxHops?: number;
  kPerHop?: number;
}): Promise<RagAskResult> {
  return call("/ask", {
    q: args.question,
    mode: args.mode,
    maxHops: args.maxHops,
    kPerHop: args.kPerHop,
  });
}

export async function ragHealth(): Promise<{ ok: boolean }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const res = await fetch(`${config.ragUrl}/healthz`, { signal: ctrl.signal });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}
