import Fastify from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { runBrief } from "./graph/index.js";

const BriefRequest = z.object({
  counterparty: z.string().min(1).optional(),
  topic: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  daysBack: z.number().int().positive().max(365).optional(),
  intent: z.enum(["status-by-counterparty", "retro-digest", "integration-progress", "generic"]).optional(),
  rawRequest: z.string().min(1).optional(),
});

const app = Fastify({ loggerInstance: logger });
await app.register(cors, { origin: false });

app.get("/healthz", async () => ({
  ok: true,
  service: "meeting-brief",
  deps: {
    ragUrl: config.ragUrl,
    gogcliMcpUrl: config.gogcliMcpUrl,
  },
}));

app.post("/brief", async (req, reply) => {
  const parsed = BriefRequest.safeParse(req.body);
  if (!parsed.success) {
    reply.code(400);
    return { error: "invalid request", issues: parsed.error.issues };
  }
  const input = parsed.data;
  if (!input.counterparty && !input.topic && !input.project && !input.rawRequest) {
    reply.code(400);
    return { error: "at least one of counterparty/topic/project/rawRequest required" };
  }
  try {
    const result = await runBrief(input);
    return result;
  } catch (err) {
    req.log.error({ err }, "brief failed");
    reply.code(500);
    return { error: "brief failed", message: err instanceof Error ? err.message : String(err) };
  }
});

await app.listen({ host: config.host, port: config.port });
logger.info({ port: config.port }, "meeting-brief listening");
