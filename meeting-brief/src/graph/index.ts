import { END, START, StateGraph } from "@langchain/langgraph";
import { BriefStateAnnotation, type BriefInput, type BriefState } from "./state.js";
import { classifyNode } from "./nodes/classify.js";
import { gatherRagNode } from "./nodes/gather-rag.js";
import { gatherGmailNode } from "./nodes/gather-gmail.js";
import { gatherCalendarNode } from "./nodes/gather-calendar.js";
import { gatherDriveNode } from "./nodes/gather-drive.js";
import { reconcileNode } from "./nodes/reconcile.js";
import { renderNode } from "./nodes/render.js";
import { logger } from "../logger.js";

const graph = new StateGraph(BriefStateAnnotation)
  .addNode("classify", classifyNode)
  .addNode("gather-rag", gatherRagNode)
  .addNode("gather-gmail", gatherGmailNode)
  .addNode("gather-calendar", gatherCalendarNode)
  .addNode("gather-drive", gatherDriveNode)
  .addNode("reconcile", reconcileNode)
  .addNode("render", renderNode)
  .addEdge(START, "classify")
  .addEdge("classify", "gather-rag")
  .addEdge("classify", "gather-gmail")
  .addEdge("classify", "gather-calendar")
  .addEdge("classify", "gather-drive")
  .addEdge("gather-rag", "reconcile")
  .addEdge("gather-gmail", "reconcile")
  .addEdge("gather-calendar", "reconcile")
  .addEdge("gather-drive", "reconcile")
  .addEdge("reconcile", "render")
  .addEdge("render", END);

const compiled = graph.compile();

export type BriefResult = {
  brief_md: string;
  classified: BriefState["classified"];
  gaps: string[];
  facts: BriefState["facts"];
  evidence: {
    rag: number;
    gmail: number;
    calendar: number;
    drive: number;
  };
  ragAnswer: string;
};

export async function runBrief(input: BriefInput): Promise<BriefResult> {
  const t0 = Date.now();
  const final = (await compiled.invoke({ input })) as BriefState;
  logger.info(
    {
      ms: Date.now() - t0,
      gaps: final.gaps.length,
      hits: {
        rag: final.ragHits.length,
        gmail: final.gmailHits.length,
        calendar: final.calHits.length,
        drive: final.driveHits.length,
      },
    },
    "brief done",
  );
  return {
    brief_md: final.briefMd,
    classified: final.classified,
    gaps: final.gaps,
    facts: final.facts,
    evidence: {
      rag: final.ragHits.length,
      gmail: final.gmailHits.length,
      calendar: final.calHits.length,
      drive: final.driveHits.length,
    },
    ragAnswer: final.ragAnswer,
  };
}
