import { z } from "zod";
import { chatJSON } from "../../llm.js";
import { config } from "../../config.js";
import { INTAKE_SYSTEM } from "../prompts.js";
import type { Classified, PlanState } from "../state.js";

const ClassifiedSchema = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
  category: z.enum(["work", "personal"]),
  deadlineIso: z
    .string()
    .nullish()
    .transform((v) => v ?? null),
  complexity: z.enum(["small", "medium", "large"]),
  hints: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
});

function resolveDeadline(input: PlanState["input"], classified: Classified): number | null {
  if (input.deadlineIso) {
    const t = Date.parse(input.deadlineIso);
    if (Number.isFinite(t)) return t;
  }
  if (classified.deadlineIso) {
    const t = Date.parse(classified.deadlineIso);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

export async function intakeNode(state: PlanState): Promise<Partial<PlanState>> {
  const { input } = state;
  const userPayload = {
    nowIso: new Date().toISOString(),
    rawRequest: input.rawRequest,
    hints: {
      explicitDeadline: input.deadlineIso ?? null,
      explicitCategory: input.category ?? null,
    },
  };

  const classified = (await chatJSON<z.infer<typeof ClassifiedSchema>>({
    system: INTAKE_SYSTEM,
    user: JSON.stringify(userPayload, null, 2),
    schema: ClassifiedSchema,
    label: "intake",
  })) as Classified;

  // Если пользователь явно передал категорию — она побеждает LLM.
  if (input.category) classified.category = input.category;

  let resolved = resolveDeadline(input, classified);
  const gaps: string[] = [];
  if (resolved === null) {
    // Дефолт: now + DEFAULT_HORIZON_DAYS. Skill должен был спросить пользователя, но fail-soft.
    resolved = Date.now() + config.defaultHorizonDays * 24 * 3600 * 1000;
    gaps.push(
      `deadline not provided; defaulting to now+${config.defaultHorizonDays}d (${new Date(resolved).toISOString()})`,
    );
  }

  return {
    classified,
    resolvedDeadlineMs: resolved,
    gaps,
  };
}
