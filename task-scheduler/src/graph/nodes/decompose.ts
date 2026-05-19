import { z } from "zod";
import { chatJSON } from "../../llm.js";
import { config } from "../../config.js";
import { DECOMPOSE_SYSTEM } from "../prompts.js";
import type { PlanState } from "../state.js";
import type { Subtask } from "../../scheduler/distribute.js";

const SubtaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  estimateMinutes: z.number().int().positive().max(8 * 60),
  notes: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
});

const DecomposedSchema = z.object({
  subtasks: z.array(SubtaskSchema).min(1).max(20),
});

function applyBuffer(min: number, buffer: number, slotMinutes: number): number {
  const withBuf = min * (1 + buffer);
  // округляем вверх до кратности slotMinutes
  return Math.ceil(withBuf / slotMinutes) * slotMinutes;
}

export async function decomposeNode(state: PlanState): Promise<Partial<PlanState>> {
  const c = state.classified;
  if (!c) return { subtasks: [] };

  const userPayload = {
    title: c.title,
    summary: c.summary,
    category: c.category,
    complexity: c.complexity,
    hints: c.hints,
    deadlineIso: state.resolvedDeadlineMs
      ? new Date(state.resolvedDeadlineMs).toISOString()
      : null,
  };

  const out = await chatJSON<z.infer<typeof DecomposedSchema>>({
    system: DECOMPOSE_SYSTEM,
    user: JSON.stringify(userPayload, null, 2),
    schema: DecomposedSchema,
    label: "decompose",
  });

  const subtasks: Subtask[] = out.subtasks.map((t) => ({
    id: t.id,
    title: t.title,
    estimateMinutes: applyBuffer(t.estimateMinutes, config.estimateBuffer, config.slotMinutes),
    notes: t.notes,
  }));

  return { subtasks };
}
