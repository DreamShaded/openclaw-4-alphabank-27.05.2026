import { randomUUID } from "node:crypto";
import { runPlan, type PlanResult } from "./graph/index.js";
import { logger } from "./logger.js";

type PlanInput = Parameters<typeof runPlan>[0];

export type PlanJob =
  | { status: "running"; startedAt: number }
  | { status: "done"; startedAt: number; finishedAt: number; result: PlanResult }
  | { status: "error"; startedAt: number; finishedAt: number; error: string };

// Reasoning-model planning can run for several minutes — far longer than the
// openclaw MCP client's per-callTool timeout. So the HTTP layer never blocks on it:
// POST /plan starts a job here and returns a jobId; GET /plan/:jobId polls it.
const TTL_MS = 30 * 60_000;
const jobs = new Map<string, PlanJob>();

function sweep(): void {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (j.status !== "running" && now - j.finishedAt > TTL_MS) jobs.delete(id);
  }
}

export function startPlanJob(input: PlanInput): string {
  sweep();
  const jobId = randomUUID();
  const startedAt = Date.now();
  jobs.set(jobId, { status: "running", startedAt });
  runPlan(input)
    .then((result) => {
      jobs.set(jobId, { status: "done", startedAt, finishedAt: Date.now(), result });
    })
    .catch((err) => {
      logger.error({ err, jobId }, "plan job failed");
      jobs.set(jobId, {
        status: "error",
        startedAt,
        finishedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      });
    });
  return jobId;
}

export function getPlanJob(jobId: string): PlanJob | undefined {
  return jobs.get(jobId);
}
