import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

export type CalEvent = {
  id: string;
  summary?: string;
  description?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  htmlLink?: string;
  status?: string;
  calendarId?: string;
};

export type CalListItem = {
  id: string;
  summary?: string;
  primary?: boolean;
  accessRole?: string;
};

export type CreatedEvent = {
  id: string;
  htmlLink?: string;
  summary?: string;
  start?: string;
  end?: string;
};

let _client: Client | null = null;
let _connecting: Promise<Client> | null = null;

async function getClient(): Promise<Client> {
  if (_client) return _client;
  if (_connecting) return _connecting;
  _connecting = (async () => {
    const transport = new StreamableHTTPClientTransport(new URL(config.gogcliMcpUrl));
    const client = new Client({ name: "task-scheduler", version: "0.1.0" });
    await client.connect(transport);
    _client = client;
    _connecting = null;
    return client;
  })();
  return _connecting;
}

async function callGog<T>(args: string[]): Promise<T> {
  const client = await getClient();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.gogcliTimeoutMs);
  try {
    const res = await client.callTool(
      { name: "google_workspace", arguments: { args } },
      undefined,
      { signal: ctrl.signal, timeout: config.gogcliTimeoutMs },
    );
    const content = (res.content ?? []) as Array<{ type: string; text?: string }>;
    const first = content[0];
    if (!first || first.type !== "text" || !first.text) {
      throw new Error("gogcli mcp returned no text content");
    }
    const payload = JSON.parse(first.text) as { exit: number; stdout: string; stderr: string };
    if (payload.exit !== 0) {
      throw new Error(`gog ${args.join(" ")} exit=${payload.exit}: ${payload.stderr.slice(0, 300)}`);
    }
    if (!payload.stdout) return null as T;
    return JSON.parse(payload.stdout) as T;
  } finally {
    clearTimeout(timer);
  }
}

function accountArgs(account?: string): string[] {
  const a = account ?? config.gmailAccount;
  return a ? ["-a", a] : [];
}

function unwrap<T>(out: unknown, key: string): T[] {
  if (Array.isArray(out)) return out as T[];
  if (out && typeof out === "object" && key in (out as Record<string, unknown>)) {
    const v = (out as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v as T[];
  }
  return [];
}

export async function listCalendars(args: { account?: string } = {}): Promise<CalListItem[]> {
  try {
    const out = await callGog<unknown>(["calendar", "calendars", ...accountArgs(args.account)]);
    return unwrap<CalListItem>(out, "calendars");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "listCalendars failed");
    throw err;
  }
}

export async function calendarEvents(args: {
  timeMin: string;
  timeMax: string;
  limit?: number;
  account?: string;
  calendars?: string;
  calendar?: string;
  all?: boolean;
}): Promise<CalEvent[]> {
  const max = args.limit ?? 250;
  const argv: string[] = [
    "calendar",
    "events",
    "--max",
    String(max),
    "--from",
    args.timeMin,
    "--to",
    args.timeMax,
    ...accountArgs(args.account),
  ];
  // gog calendar events has no singular --calendar flag; a single id goes through --calendars.
  if (args.calendar) {
    argv.push("--calendars", args.calendar);
  } else if (args.calendars) {
    argv.push("--calendars", args.calendars);
  } else if (args.all ?? true) {
    argv.push("--all");
  }
  try {
    const out = await callGog<unknown>(argv);
    return unwrap<CalEvent>(out, "events");
  } catch (err) {
    logger.warn({ err: (err as Error).message, calendar: args.calendar }, "calendarEvents failed");
    throw err;
  }
}

export async function calendarCreate(args: {
  summary: string;
  description?: string;
  start: string;
  end: string;
  calendar?: string;
  timezone?: string;
  account?: string;
}): Promise<CreatedEvent> {
  // gog calendar create takes the target calendar as a positional <calendarId>,
  // event times via --from/--to (RFC3339), and tz metadata via --start/--end-timezone.
  const argv: string[] = [
    "calendar",
    "create",
    args.calendar ?? "primary",
    "--summary",
    args.summary,
    "--from",
    args.start,
    "--to",
    args.end,
    ...accountArgs(args.account),
  ];
  if (args.description) argv.push("--description", args.description);
  if (args.timezone) {
    argv.push("--start-timezone", args.timezone, "--end-timezone", args.timezone);
  }
  try {
    const out = await callGog<unknown>(argv);
    const rec = out && typeof out === "object" ? (out as Record<string, unknown>) : null;
    // bare event object
    if (rec && "id" in rec) return rec as unknown as CreatedEvent;
    // gog serializes a single event under an "event" object (list ops use arrays)
    const wrapped = rec?.["event"];
    if (wrapped && typeof wrapped === "object" && !Array.isArray(wrapped)) {
      return wrapped as CreatedEvent;
    }
    const ev = unwrap<CreatedEvent>(out, "event");
    if (ev[0]) return ev[0];
    throw new Error("calendar create returned no event");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "calendarCreate failed");
    throw err;
  }
}
