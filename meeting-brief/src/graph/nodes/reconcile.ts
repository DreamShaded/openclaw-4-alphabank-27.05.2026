import { z } from "zod";
import { chatJSON } from "../../llm.js";
import { RECONCILE_SYSTEM } from "../prompts.js";
import type { BriefState, FactBuckets } from "../state.js";
import { EMPTY_BUCKETS } from "../state.js";

const FactSchema = z.object({
  text: z.string().min(1),
  source: z.enum(["rag", "gmail", "calendar", "drive"]),
  ref: z.string().min(1),
  date: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
});

const nullableFactArray = z
  .array(FactSchema)
  .nullish()
  .transform((v) => v ?? []);

const BucketsSchema = z.object({
  context: nullableFactArray,
  discussed: nullableFactArray,
  ours: nullableFactArray,
  theirs: nullableFactArray,
  open: nullableFactArray,
  blockers: nullableFactArray,
});

function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + "…";
}

function compactRag(state: BriefState) {
  return state.ragHits.slice(0, 25).map((h) => ({
    source: "rag" as const,
    ref: h.filePath,
    heading: h.heading,
    text: clip(h.text, 600),
  }));
}

function compactGmail(state: BriefState) {
  return state.gmailHits.slice(0, 20).map((m) => ({
    source: "gmail" as const,
    ref: m.id,
    from: m.from,
    to: m.to,
    subject: m.subject,
    date: m.date,
    snippet: clip(m.snippet ?? "", 400),
  }));
}

function compactCal(state: BriefState) {
  return state.calHits.slice(0, 20).map((e) => ({
    source: "calendar" as const,
    ref: e.id,
    summary: e.summary,
    start: e.start,
    end: e.end,
    attendees: (e.attendees ?? []).map((a) => a.email ?? a.displayName).filter(Boolean),
    description: clip(e.description ?? "", 400),
  }));
}

function compactDrive(state: BriefState) {
  return state.driveHits.slice(0, 15).map((f) => ({
    source: "drive" as const,
    ref: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    link: f.webViewLink,
  }));
}

export async function reconcileNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { facts: EMPTY_BUCKETS };

  const totalHits =
    state.ragHits.length + state.gmailHits.length + state.calHits.length + state.driveHits.length;
  if (totalHits === 0) {
    return { facts: EMPTY_BUCKETS, gaps: ["all sources empty"] };
  }

  const userPayload = {
    classified: c,
    ragAnswer: state.ragAnswer || null,
    sources: {
      rag: compactRag(state),
      gmail: compactGmail(state),
      calendar: compactCal(state),
      drive: compactDrive(state),
    },
  };

  const facts = await chatJSON<FactBuckets>({
    system: RECONCILE_SYSTEM,
    user: JSON.stringify(userPayload, null, 2),
    schema: BucketsSchema,
    label: "reconcile",
  });

  return { facts };
}
