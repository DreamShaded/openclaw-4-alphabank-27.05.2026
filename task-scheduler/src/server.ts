import Fastify from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { startPlanJob, getPlanJob } from "./plan-jobs.js";
import { calendarCreate } from "./clients/gogcli-mcp-client.js";

const HHMM = z
  .string()
  .regex(/^\d{1,2}:\d{2}$/)
  .transform((s) => {
    const [h, m] = s.split(":");
    return { h: Number.parseInt(h ?? "0", 10), m: Number.parseInt(m ?? "0", 10) };
  });

const PlanRequest = z.object({
  rawRequest: z.string().min(1),
  deadlineIso: z.string().datetime({ offset: true }).optional(),
  category: z.enum(["work", "personal"]).optional(),
  includeWeekends: z.boolean().optional(),
  includeHolidays: z.boolean().optional(),
  distribution: z.enum(["even", "blocks"]).optional(),
  workHoursStart: HHMM.optional(),
  workHoursEnd: HHMM.optional(),
});

const CommitSlot = z.object({
  subtaskId: z.string().min(1),
  title: z.string().min(1),
  startIso: z.string().datetime({ offset: true }),
  endIso: z.string().datetime({ offset: true }),
  notes: z.string().optional(),
});

const CommitRequest = z.object({
  taskTitle: z.string().min(1),
  slots: z.array(CommitSlot).min(1),
  calendar: z.string().optional(),
  account: z.string().optional(),
});

const app = Fastify({ loggerInstance: logger });
await app.register(cors, { origin: false });

app.get("/healthz", async () => ({
  ok: true,
  service: "task-scheduler",
  deps: {
    gogcliMcpUrl: config.gogcliMcpUrl,
    holidaysCalendarId: config.holidaysCalendarId,
    userTimezone: config.userTimezone,
  },
}));

// Async: start a background plan job and return its id immediately.
app.post("/plan", async (req, reply) => {
  const parsed = PlanRequest.safeParse(req.body);
  if (!parsed.success) {
    reply.code(400);
    return { error: "invalid request", issues: parsed.error.issues };
  }
  const jobId = startPlanJob(parsed.data);
  return { jobId, status: "running" };
});

// Poll a plan job. running → keep polling; done → full plan result; error → failure.
app.get("/plan/:jobId", async (req, reply) => {
  const { jobId } = req.params as { jobId: string };
  const job = getPlanJob(jobId);
  if (!job) {
    reply.code(404);
    return { status: "not_found", jobId };
  }
  if (job.status === "running") {
    return { status: "running", jobId, elapsedMs: Date.now() - job.startedAt };
  }
  if (job.status === "error") {
    return { status: "error", jobId, error: job.error };
  }
  return { status: "done", jobId, ...job.result };
});

app.post("/commit", async (req, reply) => {
  const parsed = CommitRequest.safeParse(req.body);
  if (!parsed.success) {
    reply.code(400);
    return { error: "invalid request", issues: parsed.error.issues };
  }
  const { taskTitle, slots, calendar, account } = parsed.data;

  const created: Array<{
    subtaskId: string;
    id: string;
    htmlLink?: string;
    summary?: string;
    startIso: string;
    endIso: string;
  }> = [];
  const errors: Array<{ subtaskId: string; error: string }> = [];

  for (const s of slots) {
    try {
      const ev = await calendarCreate({
        summary: `${taskTitle}: ${s.title}`,
        description: s.notes,
        start: s.startIso,
        end: s.endIso,
        calendar,
        account,
        timezone: config.userTimezone,
      });
      created.push({
        subtaskId: s.subtaskId,
        id: ev.id,
        htmlLink: ev.htmlLink,
        summary: ev.summary,
        startIso: s.startIso,
        endIso: s.endIso,
      });
    } catch (err) {
      errors.push({ subtaskId: s.subtaskId, error: (err as Error).message });
    }
  }

  if (created.length === 0) {
    reply.code(502);
    return { error: "all calendar create calls failed", errors };
  }

  return { created, errors };
});

await app.listen({ host: config.host, port: config.port });
logger.info({ port: config.port }, "task-scheduler listening");
