import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

export type GmailMsg = {
  id: string;
  threadId?: string;
  snippet?: string;
  subject?: string;
  from?: string;
  to?: string;
  date?: string;
  labels?: string[];
  messageCount?: number;
};

export type CalEvent = {
  id: string;
  summary?: string;
  description?: string;
  start?: string;
  end?: string;
  attendees?: Array<{ email?: string; displayName?: string }>;
  organizer?: { email?: string; displayName?: string };
  hangoutLink?: string;
};

export type DriveFile = {
  id: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  webViewLink?: string;
  owners?: Array<{ emailAddress?: string }>;
};

let _client: Client | null = null;
let _connecting: Promise<Client> | null = null;

async function getClient(): Promise<Client> {
  if (_client) return _client;
  if (_connecting) return _connecting;
  _connecting = (async () => {
    const transport = new StreamableHTTPClientTransport(new URL(config.gogcliMcpUrl));
    const client = new Client({ name: "meeting-brief", version: "0.1.0" });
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

export async function gmailSearch(args: {
  query: string;
  limit?: number;
  account?: string;
}): Promise<GmailMsg[]> {
  const max = args.limit ?? 15;
  try {
    const out = await callGog<unknown>([
      "gmail",
      "search",
      args.query,
      "--max",
      String(max),
      ...accountArgs(args.account),
    ]);
    // gog gmail search returns { threads: [...] } where each thread has id/date/from/subject
    return unwrap<GmailMsg>(out, "threads");
  } catch (err) {
    logger.warn({ err }, "gmailSearch failed");
    throw err;
  }
}

export async function calendarEvents(args: {
  q?: string;
  timeMin?: string;
  timeMax?: string;
  limit?: number;
  account?: string;
  calendars?: string;
}): Promise<CalEvent[]> {
  const max = args.limit ?? 20;
  const argv: string[] = [
    "calendar",
    "events",
    "--max",
    String(max),
    ...accountArgs(args.account),
  ];
  if (args.calendars) {
    argv.push("--calendars", args.calendars);
  } else {
    argv.push("--all");
  }
  if (args.q) argv.push("--query", args.q);
  if (args.timeMin) argv.push("--from", args.timeMin);
  if (args.timeMax) argv.push("--to", args.timeMax);
  try {
    const out = await callGog<unknown>(argv);
    return unwrap<CalEvent>(out, "events");
  } catch (err) {
    logger.warn({ err }, "calendarEvents failed");
    throw err;
  }
}

export async function driveSearch(args: {
  query: string;
  limit?: number;
  account?: string;
}): Promise<DriveFile[]> {
  const max = args.limit ?? 10;
  try {
    const out = await callGog<unknown>([
      "drive",
      "search",
      args.query,
      "--max",
      String(max),
      ...accountArgs(args.account),
    ]);
    return unwrap<DriveFile>(out, "files");
  } catch (err) {
    logger.warn({ err }, "driveSearch failed");
    throw err;
  }
}
