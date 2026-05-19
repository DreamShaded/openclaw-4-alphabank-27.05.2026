import { Annotation } from "@langchain/langgraph";
import type { CalEvent } from "../clients/gogcli-mcp-client.js";
import type { PlacedSlot, Subtask } from "../scheduler/distribute.js";

export type TaskCategory = "work" | "personal";
export type DistributionMode = "even" | "blocks";

export type PlanInput = {
  rawRequest: string;
  // Опциональные явные подсказки от пользователя (skill их собирает через AskUserQuestion)
  deadlineIso?: string;
  category?: TaskCategory;
  includeWeekends?: boolean;
  includeHolidays?: boolean;
  distribution?: DistributionMode;
  // Override рабочего окна на этот вызов (если null/undefined — берём из config)
  workHoursStart?: { h: number; m: number };
  workHoursEnd?: { h: number; m: number };
};

export type Classified = {
  title: string;
  summary: string;
  category: TaskCategory;
  deadlineIso: string | null;
  complexity: "small" | "medium" | "large";
  hints: string[];
};

export const PlanStateAnnotation = Annotation.Root({
  input: Annotation<PlanInput>(),
  classified: Annotation<Classified | null>({
    reducer: (_p, n) => n,
    default: () => null,
  }),
  // итоговые поля плана
  resolvedDeadlineMs: Annotation<number | null>({
    reducer: (_p, n) => n,
    default: () => null,
  }),
  subtasks: Annotation<Subtask[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  busy: Annotation<CalEvent[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  holidays: Annotation<CalEvent[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  placed: Annotation<PlacedSlot[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  unplaced: Annotation<Subtask[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  gaps: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  planMd: Annotation<string>({
    reducer: (_p, n) => n,
    default: () => "",
  }),
});

export type PlanState = typeof PlanStateAnnotation.State;
