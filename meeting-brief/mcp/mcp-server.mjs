import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number.parseInt(process.env.MCP_PORT || "8080", 10);
const ENDPOINT = "/mcp";
const BRIEF_URL = (process.env.MEETING_BRIEF_URL || "http://meeting-brief:7799").replace(/\/$/, "");
const FETCH_TIMEOUT_MS = Number.parseInt(process.env.MEETING_BRIEF_TIMEOUT_MS || "120000", 10);

async function briefFetch(path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BRIEF_URL}${path}`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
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
  const mcp = new McpServer({ name: "meeting-brief", version: "0.1.0" });

  mcp.registerTool(
    "meeting_brief",
    {
      title: "Compose a meeting-prep briefing from notes + Gmail + Calendar + Drive",
      description:
        "Run a deterministic LangGraph pipeline that classifies the user request, gathers context in parallel from the user's notes (RAG), Gmail, Calendar, and Drive, reconciles facts into structured buckets (context / discussed / our commitments / their commitments / open questions / blockers), and renders a Russian markdown briefing with source citations. " +
        "Use BEFORE a meeting when the user asks 'дай статус по X', 'подготовь к встрече с Y', 'что мы обсудили с Z', 'статус интеграции', 'саммари перед ретро'. " +
        "Fail-soft: if Gmail/Calendar/Drive are unavailable the brief still builds from RAG and gaps are reported. " +
        "Returns { brief_md, classified, gaps, facts, evidence, ragAnswer } — show brief_md to the user verbatim, surface gaps as warnings.",
      inputSchema: {
        counterparty: z
          .string()
          .min(1)
          .optional()
          .describe("Имя контрагента/подрядчика/человека/компании, с которым встреча."),
        topic: z.string().min(1).optional().describe("Тема встречи, если это не контрагент и не проект."),
        project: z.string().min(1).optional().describe("Кодовое название проекта/инициативы."),
        daysBack: z
          .number()
          .int()
          .positive()
          .max(365)
          .optional()
          .describe("Сколько дней назад смотреть. По умолчанию 60."),
        intent: z
          .enum(["status-by-counterparty", "retro-digest", "integration-progress", "generic"])
          .optional()
          .describe("Тип брифинга. Опционально — классификатор сам определит."),
        rawRequest: z
          .string()
          .min(1)
          .optional()
          .describe("Свободный текст исходного запроса пользователя — поможет классификации."),
      },
    },
    async (args) => {
      const r = await briefFetch("/brief", args);
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  mcp.registerTool(
    "meeting_brief_healthz",
    {
      title: "Check meeting-brief service health",
      description:
        "Probe the meeting-brief service and report upstream URLs (rag, gogcli-mcp). Use to debug 5xx or empty briefings.",
      inputSchema: {},
    },
    async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5_000);
      try {
        const res = await fetch(`${BRIEF_URL}/healthz`, { signal: ctrl.signal });
        const body = await res.json().catch(() => ({ ok: false }));
        return { ...asContent(body), isError: !res.ok };
      } catch (err) {
        return { ...asContent({ ok: false, error: String(err) }), isError: true };
      } finally {
        clearTimeout(timer);
      }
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
  console.error(`meeting-brief-mcp listening on http://0.0.0.0:${PORT}${ENDPOINT}  (BRIEF=${BRIEF_URL})`);
});
