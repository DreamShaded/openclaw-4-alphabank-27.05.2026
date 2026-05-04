import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number.parseInt(process.env.MCP_PORT || "8080", 10);
const ENDPOINT = "/mcp";
const RAG_URL = (process.env.RAG_URL || "http://host.docker.internal:7787").replace(/\/$/, "");
const FETCH_TIMEOUT_MS = Number.parseInt(process.env.RAG_FETCH_TIMEOUT_MS || "120000", 10);

async function ragFetch(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${RAG_URL}${path}`, {
      ...opts,
      signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(opts.headers || {}) },
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { ok: res.ok, status: res.status, body: json };
  } finally {
    clearTimeout(timer);
  }
}

function asContent(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function buildMcpServer() {
  const mcp = new McpServer({ name: "rag", version: "0.1.0" });

  mcp.registerTool(
    "rag_search",
    {
      title: "Hybrid retrieval over user's notes",
      description:
        "Run a hybrid (dense+sparse) BGE-M3 retrieval with cross-encoder reranking against the user's local markdown notes corpus. " +
        "Use when you need to FIND relevant note fragments by keyword/semantic match. " +
        "Returns ranked chunks with file paths, headings, scores, and excerpted text. " +
        "Prefer rag_ask for natural-language questions requiring synthesis; use rag_search when you want raw context to inspect.",
      inputSchema: {
        query: z.string().min(1).describe("Search query — natural language, Russian or English."),
        k: z.number().int().positive().max(50).optional().describe("Top-K to return (default 8)."),
        rerank: z.boolean().optional().describe("Whether to apply cross-encoder reranking (default true)."),
        filter: z
          .object({
            project: z.string().optional(),
            type: z.string().optional(),
            tag: z.string().optional(),
          })
          .optional()
          .describe("Optional frontmatter filters."),
      },
    },
    async (args) => {
      const r = await ragFetch("/search", { method: "POST", body: JSON.stringify({ q: args.query, ...args }) });
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  mcp.registerTool(
    "rag_ask",
    {
      title: "Answer a question using IRCoT over user's notes",
      description:
        "Decompose a user question, run multi-hop retrieval+reasoning over the notes corpus (BGE-M3 + reranker + entity graph + Kimi for reasoning/synthesis), and return a synthesized answer with sources. " +
        "Use for natural-language questions like 'Кто обещал X к пятнице?' or 'Какие решения мы приняли по retrieval?'. " +
        "mode='fast' skips the graph + multi-hop (single hop, faster, ~3-5s); mode='deep' uses full IRCoT (default, 8-15s). " +
        "Returns a trace: decomposition, hops with intermediate reasoning, and final answer.",
      inputSchema: {
        question: z.string().min(1).describe("The user's question, in any language."),
        mode: z.enum(["fast", "deep"]).optional().describe("'fast' (single hop, no graph) or 'deep' (default)."),
        maxHops: z.number().int().min(1).max(5).optional().describe("Hop budget for IRCoT (default 3)."),
        kPerHop: z.number().int().positive().max(20).optional().describe("Hits per hop (default 6)."),
      },
    },
    async (args) => {
      const r = await ragFetch("/ask", {
        method: "POST",
        body: JSON.stringify({ q: args.question, mode: args.mode, maxHops: args.maxHops, kPerHop: args.kPerHop }),
      });
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  mcp.registerTool(
    "rag_graph_stats",
    {
      title: "Inspect the entity-graph corpus stats",
      description:
        "Returns counts of entities/aliases/edges/chunk-links, top entities by mentions, and edge relation distribution. " +
        "Useful for understanding what the corpus contains before asking a question, or for debugging why a graph-aware retrieve missed an entity.",
      inputSchema: {},
    },
    async () => {
      const r = await ragFetch("/graph/stats");
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  mcp.registerTool(
    "rag_healthz",
    {
      title: "Check RAG dependencies (qdrant + embeddings)",
      description: "Probe the RAG service health endpoint. Returns per-dependency latency + ok status.",
      inputSchema: {},
    },
    async () => {
      const r = await ragFetch("/healthz");
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  return mcp;
}

const transports = new Map();

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString("utf-8");
  return raw ? JSON.parse(raw) : undefined;
}

const httpServer = createServer(async (req, res) => {
  if (!req.url?.startsWith(ENDPOINT)) {
    res.writeHead(404).end("not found");
    return;
  }

  let body;
  if (req.method === "POST") {
    try {
      body = await readJsonBody(req);
    } catch {
      res.writeHead(400).end("invalid json");
      return;
    }
  }

  const sessionHeader = req.headers["mcp-session-id"];
  const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;

  let transport = sessionId ? transports.get(sessionId) : undefined;

  if (!transport) {
    if (req.method !== "POST" || !body || !isInitializeRequest(body)) {
      res.writeHead(400).end("session not initialized");
      return;
    }
    const newTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        console.error(`[session/init] ${id}`);
        transports.set(id, newTransport);
      },
    });
    newTransport.onclose = () => {
      if (newTransport.sessionId) {
        console.error(`[session/close] ${newTransport.sessionId}`);
        transports.delete(newTransport.sessionId);
      }
    };
    const mcp = buildMcpServer();
    await mcp.connect(newTransport);
    transport = newTransport;
  }

  await transport.handleRequest(req, res, body);
});

httpServer.listen(PORT, "0.0.0.0", () => {
  console.error(`rag-mcp listening on http://0.0.0.0:${PORT}${ENDPOINT}  (RAG_URL=${RAG_URL})`);
});
