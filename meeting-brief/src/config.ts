import "dotenv/config";

function num(name: string, def: number): number {
  const raw = process.env[name];
  if (!raw) return def;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : def;
}

function str(name: string, def = ""): string {
  return process.env[name] ?? def;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env: ${name}`);
  return v;
}

export const config = {
  port: num("PORT", 7799),
  host: str("HOST", "0.0.0.0"),
  logLevel: str("LOG_LEVEL", "info"),
  ragUrl: str("RAG_URL", "http://rag:7787").replace(/\/$/, ""),
  ragTimeoutMs: num("RAG_TIMEOUT_MS", 30_000),
  gogcliMcpUrl: str("GOGCLI_MCP_URL", "http://gogcli-mcp:8080/mcp"),
  gogcliTimeoutMs: num("GOGCLI_TIMEOUT_MS", 20_000),
  gmailAccount: str("GMAIL_ACCOUNT", ""),
  llm: {
    apiKey: () => required("MOONSHOT_API_KEY"),
    baseUrl: str("MOONSHOT_BASE_URL", "https://api.moonshot.ai/v1"),
    model: str("MEETING_BRIEF_MODEL", "moonshot-v1-32k"),
    timeoutMs: num("LLM_TIMEOUT_MS", 120_000),
  },
  graph: {
    defaultDaysBack: num("DEFAULT_DAYS_BACK", 60),
    gatherTimeoutMs: num("GATHER_TIMEOUT_MS", 25_000),
  },
} as const;

export type AppConfig = typeof config;
