import "dotenv/config";

function num(name: string, def: number): number {
  const raw = process.env[name];
  if (!raw) return def;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : def;
}

function int(name: string, def: number): number {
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

function parseHHMM(s: string, fallback: { h: number; m: number }): { h: number; m: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return fallback;
  const h = Number.parseInt(m[1] ?? "0", 10);
  const min = Number.parseInt(m[2] ?? "0", 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return { h, m: min };
}

export const config = {
  port: int("PORT", 7801),
  host: str("HOST", "0.0.0.0"),
  logLevel: str("LOG_LEVEL", "info"),

  gogcliMcpUrl: str("GOGCLI_MCP_URL", "http://gogcli-mcp:8080/mcp"),
  gogcliTimeoutMs: int("GOGCLI_TIMEOUT_MS", 30_000),
  gmailAccount: str("GMAIL_ACCOUNT", ""),

  holidaysCalendarId: str(
    "HOLIDAYS_CALENDAR_ID",
    "ru.russian#holiday@group.v.calendar.google.com",
  ),

  workHoursStart: parseHHMM(str("WORK_HOURS_START", "09:00"), { h: 9, m: 0 }),
  workHoursEnd: parseHHMM(str("WORK_HOURS_END", "18:00"), { h: 18, m: 0 }),
  personalHoursStart: parseHHMM(str("PERSONAL_HOURS_START", "09:00"), { h: 9, m: 0 }),
  personalHoursEnd: parseHHMM(str("PERSONAL_HOURS_END", "23:00"), { h: 23, m: 0 }),
  slotMinutes: int("SLOT_MINUTES", 30),

  estimateBuffer: num("ESTIMATE_BUFFER", 0.25),
  defaultHorizonDays: int("DEFAULT_HORIZON_DAYS", 14),

  userTimezone: str("USER_TIMEZONE", "Europe/Moscow"),

  llm: {
    apiKey: () => required("MOONSHOT_API_KEY"),
    baseUrl: str("MOONSHOT_BASE_URL", "https://api.moonshot.ai/v1"),
    model: str("TASK_SCHEDULER_MODEL", "kimi-k2.6"),
    timeoutMs: int("LLM_TIMEOUT_MS", 120_000),
  },

  graph: {
    gatherTimeoutMs: int("GATHER_TIMEOUT_MS", 25_000),
  },
} as const;

export type AppConfig = typeof config;
