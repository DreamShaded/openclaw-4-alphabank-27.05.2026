import { Annotation } from "@langchain/langgraph";
import type { RagHit } from "../clients/rag-client.js";
import type { GmailMsg, CalEvent, DriveFile } from "../clients/gogcli-mcp-client.js";

export type BriefIntent =
  | "status-by-counterparty"
  | "retro-digest"
  | "integration-progress"
  | "generic";

export type BriefInput = {
  counterparty?: string;
  topic?: string;
  project?: string;
  daysBack?: number;
  intent?: BriefIntent;
  rawRequest?: string;
};

export type Classified = {
  counterparty?: string;
  project?: string;
  topic?: string;
  intent: BriefIntent;
  timeRange: { from: string; to: string };
  aliases: string[];
  emails: string[];
  searchQueries: string[];
};

export type Fact = {
  text: string;
  source: "rag" | "gmail" | "calendar" | "drive";
  ref: string;
  date?: string;
};

export type FactBuckets = {
  context: Fact[];
  discussed: Fact[];
  ours: Fact[];
  theirs: Fact[];
  open: Fact[];
  blockers: Fact[];
};

export const EMPTY_BUCKETS: FactBuckets = {
  context: [],
  discussed: [],
  ours: [],
  theirs: [],
  open: [],
  blockers: [],
};

export const BriefStateAnnotation = Annotation.Root({
  input: Annotation<BriefInput>(),
  classified: Annotation<Classified | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  ragHits: Annotation<RagHit[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  ragAnswer: Annotation<string>({
    reducer: (_p, n) => n,
    default: () => "",
  }),
  gmailHits: Annotation<GmailMsg[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  calHits: Annotation<CalEvent[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  driveHits: Annotation<DriveFile[]>({
    reducer: (_p, n) => n,
    default: () => [],
  }),
  gaps: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  facts: Annotation<FactBuckets>({
    reducer: (_p, n) => n,
    default: () => EMPTY_BUCKETS,
  }),
  briefMd: Annotation<string>({
    reducer: (_p, n) => n,
    default: () => "",
  }),
});

export type BriefState = typeof BriefStateAnnotation.State;
