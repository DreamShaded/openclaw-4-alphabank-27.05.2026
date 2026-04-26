import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const PORT = Number.parseInt(process.env.MCP_PORT || "8080", 10);
const ENDPOINT = "/mcp";
const EXEC_TIMEOUT_MS = Number.parseInt(process.env.GOG_EXEC_TIMEOUT_MS || "120000", 10);

function buildMcpServer() {
  const mcp = new McpServer({ name: "gogcli", version: "0.1.0" });
  mcp.registerTool(
    "google_workspace",
    {
      title: "User's personal Google Workspace (Gmail, Calendar, Drive, Docs, ...)",
      description:
        "USE THIS for any request touching the user's PERSONAL Google account: " +
        "Gmail (письма, почта, email, inbox, отправить), " +
        "Calendar (события, встречи, расписание, calendar), " +
        "Drive (файлы, документы, files), " +
        "Docs / Sheets / Slides / Forms, " +
        "Tasks (задачи), Contacts (контакты), People, Keep, Photos, YouTube, Meet, Chat. " +
        "DO NOT use web_search for personal email/calendar/files — web_search cannot access the user's private Google account. " +
        "Runs the authenticated `gog` CLI under the hood, returns structured JSON (`--json --no-input` injected automatically). " +
        "Examples: " +
        "args=['gmail','list','--limit','5','-a','user@gmail.com'] — последние письма; " +
        "args=['gmail','search','from:boss after:2026/05/01','--limit','20','-a','user@gmail.com']; " +
        "args=['calendar','events','--calendar','primary','--limit','10','-a','user@gmail.com']; " +
        "args=['drive','search','project notes','-a','user@gmail.com']. " +
        "If unsure of the exact subcommand, first call with args=['--help'] or args=['<area>','--help']. " +
        "Destructive operations (gmail send, drive rm, calendar delete, tasks delete) MUST be confirmed with the user before invocation.",
      inputSchema: {
        args: z
          .array(z.string())
          .min(1)
          .describe(
            "Subcommand and flags passed to `gog`. First element is the area (gmail/calendar/drive/docs/sheets/tasks/contacts/keep/photos/youtube/meet/chat/...) or `--help`. Always include `-a <email>` when the user has multiple accounts.",
          ),
      },
    },
    async ({ args }) => {
      console.error(`[tool/call] google_workspace ${JSON.stringify(args)}`);
      const finalArgs = ["--json", "--no-input", ...args];
      const result = await runGog(finalArgs);
      console.error(`[tool/done] exit=${result.exit} stdout=${result.stdout.length}B stderr=${result.stderr.length}B`);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: result.exit !== 0,
      };
    },
  );
  return mcp;
}

function runGog(args) {
  return new Promise((resolve) => {
    const child = spawn("gog", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const killTimer = setTimeout(() => child.kill("SIGKILL"), EXEC_TIMEOUT_MS);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(killTimer);
      resolve({ exit: -1, stdout, stderr: `${stderr}\nspawn error: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      resolve({ exit: code ?? -1, stdout, stderr });
    });
  });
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
  console.error(`gogcli-mcp listening on http://0.0.0.0:${PORT}${ENDPOINT}`);
});
