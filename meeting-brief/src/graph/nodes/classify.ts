import { z } from "zod";
import { chatJSON } from "../../llm.js";
import { config } from "../../config.js";
import { CLASSIFY_SYSTEM } from "../prompts.js";
import type { BriefState, Classified } from "../state.js";

const nullableStringArray = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

const ClassifiedSchema = z.object({
  counterparty: z.string().nullish(),
  project: z.string().nullish(),
  topic: z.string().nullish(),
  intent: z.enum(["status-by-counterparty", "retro-digest", "integration-progress", "generic"]),
  timeRange: z.object({ from: z.string(), to: z.string() }),
  aliases: nullableStringArray,
  emails: nullableStringArray,
  searchQueries: z.array(z.string()).min(1),
});

function defaultRange(daysBack: number): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - daysBack * 24 * 3600 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export async function classifyNode(state: BriefState): Promise<Partial<BriefState>> {
  const { input } = state;
  const daysBack = input.daysBack ?? config.graph.defaultDaysBack;
  const range = defaultRange(daysBack);

  const userPayload = {
    request: input.rawRequest ?? null,
    counterparty: input.counterparty ?? null,
    topic: input.topic ?? null,
    project: input.project ?? null,
    intent: input.intent ?? null,
    defaultTimeRange: range,
  };

  const result = await chatJSON<z.infer<typeof ClassifiedSchema>>({
    system: CLASSIFY_SYSTEM,
    user: JSON.stringify(userPayload, null, 2),
    schema: ClassifiedSchema,
    label: "classify",
  });

  const classified: Classified = {
    counterparty: result.counterparty ?? undefined,
    project: result.project ?? undefined,
    topic: result.topic ?? undefined,
    intent: result.intent,
    timeRange: result.timeRange,
    aliases: result.aliases,
    emails: result.emails,
    searchQueries: result.searchQueries,
  };
  return { classified };
}
