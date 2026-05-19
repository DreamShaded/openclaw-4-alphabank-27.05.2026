import { END, START, StateGraph } from "@langchain/langgraph";
import { PlanStateAnnotation, type PlanInput, type PlanState } from "./state.js";
import { intakeNode } from "./nodes/intake.js";
import { decomposeNode } from "./nodes/decompose.js";
import { gatherBusyNode } from "./nodes/gather-busy.js";
import { gatherHolidaysNode } from "./nodes/gather-holidays.js";
import { scheduleNode } from "./nodes/schedule.js";
import { renderNode } from "./nodes/render.js";
import { logger } from "../logger.js";

const graph = new StateGraph(PlanStateAnnotation)
  .addNode("intake", intakeNode)
  .addNode("decompose", decomposeNode)
  .addNode("gather-busy", gatherBusyNode)
  .addNode("gather-holidays", gatherHolidaysNode)
  .addNode("schedule", scheduleNode)
  .addNode("render", renderNode)
  .addEdge(START, "intake")
  .addEdge("intake", "decompose")
  .addEdge("intake", "gather-busy")
  .addEdge("intake", "gather-holidays")
  .addEdge("decompose", "schedule")
  .addEdge("gather-busy", "schedule")
  .addEdge("gather-holidays", "schedule")
  .addEdge("schedule", "render")
  .addEdge("render", END);

const compiled = graph.compile();

export type PlanResult = {
  planMd: string;
  classified: PlanState["classified"];
  deadlineIso: string | null;
  subtasks: PlanState["subtasks"];
  placed: Array<{
    subtaskId: string;
    title: string;
    startIso: string;
    endIso: string;
    notes?: string;
  }>;
  unplaced: PlanState["unplaced"];
  gaps: string[];
  evidence: { busy: number; holidays: number };
};

export async function runPlan(input: PlanInput): Promise<PlanResult> {
  const t0 = Date.now();
  const final = (await compiled.invoke({ input })) as PlanState;
  logger.info(
    {
      ms: Date.now() - t0,
      placed: final.placed.length,
      unplaced: final.unplaced.length,
      busy: final.busy.length,
      holidays: final.holidays.length,
      gaps: final.gaps.length,
    },
    "plan done",
  );
  return {
    planMd: final.planMd,
    classified: final.classified,
    deadlineIso: final.resolvedDeadlineMs ? new Date(final.resolvedDeadlineMs).toISOString() : null,
    subtasks: final.subtasks,
    placed: final.placed.map((p) => ({
      subtaskId: p.subtaskId,
      title: p.title,
      startIso: new Date(p.startMs).toISOString(),
      endIso: new Date(p.endMs).toISOString(),
      notes: p.notes,
    })),
    unplaced: final.unplaced,
    gaps: final.gaps,
    evidence: { busy: final.busy.length, holidays: final.holidays.length },
  };
}
