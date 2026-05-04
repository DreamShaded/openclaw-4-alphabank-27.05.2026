import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { logger } from './logger';
import { addSource, listSources, removeSource } from './sources';
import { embedHybrid, rerank, waitForEmbeddings } from './embeddings';
import { ensureCollection, hybridSearch, qdrant, waitForQdrant } from './qdrant';
import { fullReindex, purgeDir } from './indexer';
import { graphStats } from './graph';
import { ask as runIrcot, type AskEvent, type AskTrace } from './ircot';
import { runEvals } from './evals';
import { refreshWatcher, startWatcher, stopWatcher } from './watcher';
import { metrics, renderMetrics } from './metrics';

const SLOW_QUERY_THRESHOLD_MS = Math.max(
  1000,
  parseInt(process.env.SLOW_QUERY_THRESHOLD_MS ?? '20000', 10) || 20000,
);

async function writeSlowQuery(traceId: string, payload: unknown): Promise<void> {
  try {
    const dir = path.join(config.dataDir, 'slow-queries');
    await fs.mkdir(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.writeFile(path.join(dir, `${ts}-${traceId}.json`), JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    logger.warn({ err, traceId }, 'failed to write slow-query log');
  }
}

const searchSchema = z.object({
  q: z.string().min(1),
  k: z.number().int().positive().max(50).optional(),
  rerank: z.boolean().optional(),
  prefetch: z.number().int().positive().max(200).optional(),
  filter: z
    .object({
      project: z.string().optional(),
      type: z.string().optional(),
      tag: z.string().optional(),
    })
    .optional(),
});

const sourcePathSchema = z.object({ path: z.string().min(1) });

function buildQdrantFilter(f?: { project?: string; type?: string; tag?: string }) {
  if (!f) return undefined;
  const must: unknown[] = [];
  if (f.project) must.push({ key: 'frontmatter.project', match: { value: f.project } });
  if (f.type) must.push({ key: 'frontmatter.type', match: { value: f.type } });
  if (f.tag) must.push({ key: 'frontmatter.tags', match: { value: f.tag } });
  return must.length > 0 ? { must } : undefined;
}

async function buildApp() {
  const app = Fastify({ loggerInstance: logger });
  await app.register(cors, { origin: true });

  // Static web panel. /ui → public/index.html, ассеты (если появятся) — /ui/*.
  await app.register(fastifyStatic, {
    root: path.resolve(__dirname, '..', 'public'),
    prefix: '/ui/',
    decorateReply: false,
  });
  // Удобный rewrite — корень редиректит на панель.
  app.get('/', async (_req, reply) => reply.redirect('/ui/'));

  type HealthSnap = { ts: number; ok: boolean; checks: Record<string, { ok: boolean; latencyMs: number; error?: string }> };
  let healthCache: HealthSnap | null = null;
  const HEALTH_CACHE_MS = 30_000;

  async function probe(name: string, fn: () => Promise<void>): Promise<HealthSnap['checks'][string]> {
    const t0 = Date.now();
    try {
      await fn();
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, error: (err as Error).message.slice(0, 200) };
    }
  }

  app.get('/healthz', async (req, reply) => {
    const now = Date.now();
    if (healthCache && now - healthCache.ts < HEALTH_CACHE_MS) {
      if (!healthCache.ok) reply.code(503);
      return { ...healthCache, cached: true, collection: config.collection, port: config.port };
    }
    const checks: HealthSnap['checks'] = {
      qdrant: await probe('qdrant', async () => {
        await qdrant.getCollections();
      }),
      embeddings: await probe('embeddings', async () => {
        const res = await fetch(`${config.embeddingsUrl}/health`);
        if (!res.ok) throw new Error(`status ${res.status}`);
      }),
    };
    const ok = Object.values(checks).every((c) => c.ok);
    healthCache = { ts: now, ok, checks };
    if (!ok) reply.code(503);
    return { status: ok ? 'ok' : 'degraded', checks, collection: config.collection, port: config.port };
  });

  app.post('/search', async (req, reply) => {
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { q, k = 8, filter } = parsed.data;
    const useRerank = parsed.data.rerank ?? true;
    const prefetch = parsed.data.prefetch ?? (useRerank ? 30 : k);
    const { dense, sparse } = await embedHybrid([q]);
    const candidates = await hybridSearch(dense[0], sparse[0], prefetch, buildQdrantFilter(filter));
    if (!useRerank || candidates.length === 0) return { hits: candidates.slice(0, k) };
    const docs = candidates.map((c) => (c.payload.text as string) ?? '');
    const ranked = await rerank(q, docs, k);
    const hits = ranked.map((r) => ({
      ...candidates[r.index],
      score: r.score,
      vectorScore: candidates[r.index].score,
    }));
    return { hits };
  });

  app.get('/sources', async () => ({ sources: await listSources() }));

  app.post('/sources', async (req, reply) => {
    const parsed = sourcePathSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const source = await addSource(parsed.data.path);
      await refreshWatcher();
      return { source };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete('/sources', async (req, reply) => {
    const parsed = sourcePathSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const result = await removeSource(parsed.data.path);
    if (!result.removed) return reply.code(400).send({ error: result.reason });
    const purge = await purgeDir(parsed.data.path);
    await refreshWatcher();
    return { removed: true, purgedFiles: purge.removed };
  });

  const askBodySchema = z.object({
    q: z.string().min(1),
    maxHops: z.number().int().min(1).max(5).optional(),
    kPerHop: z.number().int().positive().max(20).optional(),
    confidenceThreshold: z.number().min(0).max(1).optional(),
    mode: z.enum(['fast', 'deep']).optional(),
    contextCharBudget: z.number().int().positive().max(200_000).optional(),
  });

  app.post('/ask', async (req, reply) => {
    const parsed = askBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const traceId = (req.headers['x-trace-id'] as string) || randomUUID();
    const reqLog = logger.child({ traceId, route: '/ask' });
    const t0 = Date.now();
    try {
      const trace = await runIrcot(parsed.data.q, {
        maxHops: parsed.data.maxHops,
        kPerHop: parsed.data.kPerHop,
        confidenceThreshold: parsed.data.confidenceThreshold,
        mode: parsed.data.mode,
        contextCharBudget: parsed.data.contextCharBudget,
      });
      const dtMs = Date.now() - t0;
      metrics.askLatency.observe(dtMs / 1000, { mode: parsed.data.mode ?? 'deep' });
      reqLog.info({ dtMs, mode: parsed.data.mode ?? 'deep' }, 'ask completed');
      if (dtMs > SLOW_QUERY_THRESHOLD_MS) {
        metrics.slowQueries.inc(1);
        void writeSlowQuery(traceId, { traceId, dtMs, request: parsed.data, trace });
      }
      reply.header('x-trace-id', traceId);
      return trace;
    } catch (err) {
      reqLog.error({ err }, 'ask failed');
      reply.header('x-trace-id', traceId);
      return reply.code(500).send({ error: (err as Error).message, traceId });
    }
  });

  app.post('/ask/stream', async (req, reply) => {
    const parsed = askBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const traceId = (req.headers['x-trace-id'] as string) || randomUUID();
    const reqLog = logger.child({ traceId, route: '/ask/stream' });
    const t0 = Date.now();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-trace-id': traceId,
    });
    const write = (ev: AskEvent) => {
      reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    };
    let closed = false;
    let finalTrace: AskTrace | null = null;
    req.raw.on('close', () => {
      closed = true;
    });
    try {
      finalTrace = await runIrcot(parsed.data.q, {
        maxHops: parsed.data.maxHops,
        kPerHop: parsed.data.kPerHop,
        confidenceThreshold: parsed.data.confidenceThreshold,
        mode: parsed.data.mode,
        contextCharBudget: parsed.data.contextCharBudget,
        onEvent: (ev) => {
          if (closed) return;
          write(ev);
        },
      });
    } catch (err) {
      reqLog.error({ err }, 'ask/stream failed');
      if (!closed) write({ type: 'error', message: (err as Error).message });
    } finally {
      const dtMs = Date.now() - t0;
      metrics.askLatency.observe(dtMs / 1000, { mode: parsed.data.mode ?? 'deep' });
      reqLog.info({ dtMs, mode: parsed.data.mode ?? 'deep' }, 'ask/stream completed');
      if (finalTrace && dtMs > SLOW_QUERY_THRESHOLD_MS) {
        metrics.slowQueries.inc(1);
        void writeSlowQuery(traceId, { traceId, dtMs, request: parsed.data, trace: finalTrace });
      }
      if (!closed) reply.raw.end();
    }
    return reply;
  });

  app.get('/graph/stats', async () => {
    return await graphStats({ topEntities: 25 });
  });

  app.get('/metrics', async (_req, reply) => {
    reply.header('content-type', 'text/plain; version=0.0.4');
    return renderMetrics();
  });

  app.post('/evals/run', async (req, reply) => {
    const schema = z.object({
      file: z.string().optional(),
      mode: z.enum(['search', 'ask']).optional(),
      k: z.number().int().positive().max(20).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const file = parsed.data.file ?? path.resolve(__dirname, '../evals/questions.jsonl');
    try {
      return await runEvals(file, { mode: parsed.data.mode, k: parsed.data.k });
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  app.post('/reindex', async () => {
    const dirs = (await listSources()).map((s) => s.path);
    const result = await fullReindex(dirs);
    return result;
  });

  return app;
}

async function main(): Promise<void> {
  logger.info({ qdrant: config.qdrantUrl, embeddings: config.embeddingsUrl }, 'rag starting');
  await waitForQdrant();
  await waitForEmbeddings();
  await ensureCollection();

  const app = await buildApp();
  await app.listen({ host: '0.0.0.0', port: config.port });
  logger.info({ port: config.port }, 'http listening');

  startWatcher().catch((err) => logger.error({ err }, 'watcher start failed'));

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    await stopWatcher();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'fatal startup error');
  process.exit(1);
});
