import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

const schema = z.object({
  RAG_PORT: z.coerce.number().int().positive().default(7787),
  RAG_NOTE_DIRS: z.string().default('/data/notes'),
  RAG_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  QDRANT_URL: z.string().url().default('http://qdrant:6333'),
  EMBEDDINGS_URL: z.string().url().default('http://embeddings:7997'),
  EMBEDDING_MODEL: z.string().default('BAAI/bge-m3'),
  DENSE_DIM: z.coerce.number().int().positive().default(1024),
  QDRANT_COLLECTION: z.string().default('notes'),
  CHUNK_MAX_CHARS: z.coerce.number().int().positive().default(3200),
  DATA_DIR: z.string().default('/app/data'),
});

const parsed = schema.parse(process.env);

export const config = {
  port: parsed.RAG_PORT,
  envDirs: parsed.RAG_NOTE_DIRS.split(':')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p)),
  pollIntervalMs: parsed.RAG_POLL_INTERVAL_MS,
  qdrantUrl: parsed.QDRANT_URL,
  embeddingsUrl: parsed.EMBEDDINGS_URL,
  embeddingModel: parsed.EMBEDDING_MODEL,
  denseDim: parsed.DENSE_DIM,
  collection: parsed.QDRANT_COLLECTION,
  chunkMaxChars: parsed.CHUNK_MAX_CHARS,
  dataDir: parsed.DATA_DIR,
};

export type AppConfig = typeof config;
