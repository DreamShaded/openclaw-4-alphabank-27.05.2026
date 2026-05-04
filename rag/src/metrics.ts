// Minimal Prometheus-compatible metrics. Counters + histograms (linear buckets
// good enough for latency-in-seconds). Single in-process registry, no PR-deps.

type Labels = Record<string, string>;

function labelKey(labels: Labels | undefined): string {
  if (!labels) return '';
  const keys = Object.keys(labels).sort();
  return keys.map((k) => `${k}="${labels[k].replace(/"/g, '\\"')}"`).join(',');
}

function formatLabels(labels: Labels | undefined): string {
  const k = labelKey(labels);
  return k ? `{${k}}` : '';
}

type CounterSeries = Map<string, { labels: Labels | undefined; value: number }>;

class Counter {
  readonly name: string;
  readonly help: string;
  readonly series: CounterSeries = new Map();
  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }
  inc(value = 1, labels?: Labels): void {
    const k = labelKey(labels);
    const cur = this.series.get(k);
    if (cur) cur.value += value;
    else this.series.set(k, { labels, value });
  }
  expose(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    if (this.series.size === 0) lines.push(`${this.name} 0`);
    for (const { labels, value } of this.series.values()) {
      lines.push(`${this.name}${formatLabels(labels)} ${value}`);
    }
    return lines.join('\n');
  }
}

type HistSeries = {
  labels: Labels | undefined;
  buckets: number[]; // cumulative counts per bucket boundary
  sum: number;
  count: number;
};

class Histogram {
  readonly name: string;
  readonly help: string;
  readonly buckets: number[]; // upper bounds, ascending
  readonly series: Map<string, HistSeries> = new Map();
  constructor(name: string, help: string, buckets: number[]) {
    this.name = name;
    this.help = help;
    this.buckets = buckets;
  }
  observe(value: number, labels?: Labels): void {
    const k = labelKey(labels);
    let s = this.series.get(k);
    if (!s) {
      s = { labels, buckets: new Array(this.buckets.length).fill(0), sum: 0, count: 0 };
      this.series.set(k, s);
    }
    s.sum += value;
    s.count += 1;
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]) s.buckets[i] += 1;
    }
  }
  expose(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const s of this.series.values()) {
      for (let i = 0; i < this.buckets.length; i++) {
        const le = this.buckets[i].toString();
        const labels = { ...(s.labels ?? {}), le };
        lines.push(`${this.name}_bucket${formatLabels(labels)} ${s.buckets[i]}`);
      }
      const infLabels = { ...(s.labels ?? {}), le: '+Inf' };
      lines.push(`${this.name}_bucket${formatLabels(infLabels)} ${s.count}`);
      lines.push(`${this.name}_sum${formatLabels(s.labels)} ${s.sum}`);
      lines.push(`${this.name}_count${formatLabels(s.labels)} ${s.count}`);
    }
    return lines.join('\n');
  }
}

class Gauge {
  readonly name: string;
  readonly help: string;
  private value = 0;
  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }
  set(v: number): void {
    this.value = v;
  }
  add(delta: number): void {
    this.value += delta;
  }
  get(): number {
    return this.value;
  }
  expose(): string {
    return [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`, `${this.name} ${this.value}`].join('\n');
  }
}

const latencyBuckets = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60];

export const metrics = {
  llmCalls: new Counter('rag_llm_calls_total', 'Total LLM calls by outcome'),
  llmRetries: new Counter('rag_llm_retries_total', 'Total LLM call retries by reason'),
  llmTokens: new Counter('rag_llm_tokens_total', 'LLM tokens consumed by kind (prompt|completion)'),
  llmLatency: new Histogram('rag_llm_latency_seconds', 'LLM call latency seconds', latencyBuckets),
  retrieveLatency: new Histogram('rag_retrieve_latency_seconds', 'Retrieve latency seconds', latencyBuckets),
  askLatency: new Histogram('rag_ask_latency_seconds', '/ask total latency seconds', latencyBuckets),
  graphIngestQueue: new Gauge('rag_graph_ingest_queue', 'Current graph-ingest in-flight tasks'),
  indexedChunks: new Gauge('rag_indexed_chunks', 'Indexed chunks total (best-effort estimate)'),
  slowQueries: new Counter('rag_slow_queries_total', 'Total /ask calls exceeding slow-query threshold'),
};

export function renderMetrics(): string {
  return [
    metrics.llmCalls.expose(),
    metrics.llmRetries.expose(),
    metrics.llmTokens.expose(),
    metrics.llmLatency.expose(),
    metrics.retrieveLatency.expose(),
    metrics.askLatency.expose(),
    metrics.graphIngestQueue.expose(),
    metrics.indexedChunks.expose(),
    metrics.slowQueries.expose(),
  ].join('\n\n') + '\n';
}
