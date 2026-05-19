import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number.parseInt(process.env.MCP_PORT || "8080", 10);
const ENDPOINT = "/mcp";
const BASE_URL = (process.env.TASK_SCHEDULER_URL || "http://task-scheduler:7801").replace(/\/$/, "");
// Planning is async and lives in the service (POST /plan starts a job, GET /plan/:id
// polls it), so every call here is short and never approaches the openclaw MCP
// client's ~60s callTool timeout.
const FETCH_TIMEOUT_MS = Number.parseInt(process.env.TASK_SCHEDULER_TIMEOUT_MS || "120000", 10);

async function request(method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      signal: ctrl.signal,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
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

const postJson = (path, body) => request("POST", path, body);
const getJson = (path) => request("GET", path);

function asContent(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function buildMcpServer() {
  const mcp = new McpServer({ name: "task-scheduler", version: "0.1.0" });

  mcp.registerTool(
    "plan_task",
    {
      title: "Decompose a task into subtasks and propose calendar slots until a deadline",
      description:
        "Run a deterministic LangGraph pipeline: classify the request (title/category/deadline), decompose into subtasks with time estimates + buffer, fetch user's busy events and Russian holidays via gogcli MCP, and place subtasks into free 30-min slots respecting working hours, weekend and holiday policy. " +
        "Does NOT create calendar events. ASYNC: planning uses a slow reasoning model and can take a few minutes, so this returns immediately with { jobId, status: 'running' }. " +
        "You MUST then poll `plan_result` with that jobId every few seconds until status is 'done' (or 'error'). The finished result carries { planMd, classified, deadlineIso, subtasks, placed, unplaced, gaps, evidence }. " +
        "Use when the user asks to plan a task / project with a deadline, e.g. 'распланируй задачу X до пятницы', 'распиши на неделю', 'разбей и расставь по календарю'. " +
        "When done: show `planMd` to the user verbatim, surface `gaps` as warnings, and ask the user to confirm before calling `commit_plan`.",
      inputSchema: {
        rawRequest: z
          .string()
          .min(1)
          .describe(
            "Свободный текст запроса пользователя — что планировать, опц. дедлайн в тексте.",
          ),
        deadlineIso: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("ISO-дедлайн (UTC). Если опущен — LLM попытается извлечь из текста; иначе default-горизонт."),
        category: z
          .enum(["work", "personal"])
          .optional()
          .describe("Рабочая (рабочее окно 09-18, по умолчанию без выходных/праздников) или личная (любое время, по умолчанию с выходными)."),
        includeWeekends: z.boolean().optional().describe("Включать ли субботу/воскресенье. Дефолт: work=false, personal=true."),
        includeHolidays: z.boolean().optional().describe("Включать ли праздничные дни. Дефолт: work=false, personal=true."),
        distribution: z
          .enum(["even", "blocks"])
          .optional()
          .describe("blocks (по умолчанию) — крупные смежные блоки под каждую подзадачу; even — равномерно по дням до дедлайна."),
        workHoursStart: z
          .string()
          .regex(/^\d{1,2}:\d{2}$/)
          .optional()
          .describe("HH:MM, override начала рабочего окна на этот вызов."),
        workHoursEnd: z
          .string()
          .regex(/^\d{1,2}:\d{2}$/)
          .optional()
          .describe("HH:MM, override конца рабочего окна на этот вызов."),
      },
    },
    async (args) => {
      // Service starts the job and returns { jobId, status: "running" } immediately.
      const r = await postJson("/plan", args);
      if (!r.ok) return { ...asContent(r.body), isError: true };
      return asContent({
        ...r.body,
        poll: "Call plan_result with this jobId every ~5s until status is 'done' or 'error' (planning can take a few minutes).",
      });
    },
  );

  mcp.registerTool(
    "plan_result",
    {
      title: "Poll the result of a plan_task job",
      description:
        "Return the status/result of a plan_task job by jobId. " +
        "Status 'running' → keep polling every few seconds. Status 'done' → result fields { planMd, classified, deadlineIso, subtasks, placed, unplaced, gaps, evidence } are included; show planMd verbatim and proceed to confirmation. Status 'error' → planning failed (see error). Status 'not_found' → jobId unknown or expired; call plan_task again.",
      inputSchema: {
        jobId: z.string().min(1).describe("jobId, возвращённый plan_task."),
      },
    },
    async ({ jobId }) => {
      const r = await getJson(`/plan/${encodeURIComponent(jobId)}`);
      const status = r.body?.status;
      // not_found (404) and error are surfaced as MCP errors so the agent reacts.
      return { ...asContent(r.body), isError: status === "error" || status === "not_found" };
    },
  );

  mcp.registerTool(
    "commit_plan",
    {
      title: "Create Google Calendar events for the previously planned slots",
      description:
        "Take the `placed` array returned by plan_task (or a curated subset of it) and create one Google Calendar event per slot via gogcli. " +
        "MUST be called only after the user explicitly confirmed the plan. Returns { created, errors } with htmlLink per event. " +
        "If you need to drop or shift a slot, edit the `slots` array before calling — do NOT call commit_plan with the raw plan_task output without user review.",
      inputSchema: {
        taskTitle: z
          .string()
          .min(1)
          .describe("Заголовок задачи — будет префиксом каждого события: '<taskTitle>: <subtask title>'."),
        slots: z
          .array(
            z.object({
              subtaskId: z.string().min(1),
              title: z.string().min(1),
              startIso: z.string().datetime({ offset: true }),
              endIso: z.string().datetime({ offset: true }),
              notes: z.string().optional(),
            }),
          )
          .min(1)
          .describe("Слоты для создания. Берутся из placed[] результата plan_task."),
        calendar: z
          .string()
          .optional()
          .describe("ID календаря. Опционально — по умолчанию primary."),
        account: z
          .string()
          .optional()
          .describe("Google-аккаунт (-a). Опционально — по умолчанию из GMAIL_ACCOUNT."),
      },
    },
    async (args) => {
      const r = await postJson("/commit", args);
      return { ...asContent(r.body), isError: !r.ok };
    },
  );

  mcp.registerTool(
    "plan_healthz",
    {
      title: "Check task-scheduler service health",
      description: "Probe the task-scheduler service and report upstream URLs and config.",
      inputSchema: {},
    },
    async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5_000);
      try {
        const res = await fetch(`${BASE_URL}/healthz`, { signal: ctrl.signal });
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
  console.error(`task-scheduler-mcp listening on http://0.0.0.0:${PORT}${ENDPOINT}  (BASE=${BASE_URL})`);
});
