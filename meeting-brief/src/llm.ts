import { ChatOpenAI } from "@langchain/openai";
import { z, type ZodTypeAny } from "zod";
import { config } from "./config.js";
import { logger } from "./logger.js";

let _chat: ChatOpenAI | null = null;

// Kimi reasoning-модели (k2.5/k2.6 и *-thinking-*) фиксируют temperature=1
// и возвращают 400 на любое другое значение. Не передаём поле для них.
function isFixedTempModel(model: string): boolean {
  return /k2\.[56]|thinking/i.test(model);
}

function chat(): ChatOpenAI {
  if (_chat) return _chat;
  const model = config.llm.model;
  const params: ConstructorParameters<typeof ChatOpenAI>[0] = {
    apiKey: config.llm.apiKey(),
    model,
    timeout: config.llm.timeoutMs,
    maxRetries: 2,
    configuration: { baseURL: config.llm.baseUrl },
  };
  if (isFixedTempModel(model)) {
    params.topP = 0.95;
  } else {
    params.temperature = 0.2;
  }
  _chat = new ChatOpenAI(params);
  return _chat;
}

export async function chatText(args: { system: string; user: string }): Promise<string> {
  const res = await chat().invoke([
    { role: "system", content: args.system },
    { role: "user", content: args.user },
  ]);
  const content = res.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "string" ? p : "text" in p ? p.text : ""))
      .join("\n");
  }
  return "";
}

/**
 * Ask the model to return JSON matching `schema`. We instruct strictly and
 * strip ```json fences if the model still wraps the answer.
 */
export async function chatJSON<T>(args: {
  system: string;
  user: string;
  schema: ZodTypeAny;
  label?: string;
}): Promise<T> {
  const sys = `${args.system}\n\nReturn ONLY a valid JSON object. No prose, no markdown fences.`;
  const raw = await chatText({ system: sys, user: args.user });
  const cleaned = stripFences(raw).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    logger.warn({ label: args.label, raw: cleaned.slice(0, 500) }, "llm JSON parse failed");
    throw new Error(`LLM JSON parse failed (${args.label ?? "unnamed"}): ${(err as Error).message}`);
  }
  const result = (args.schema as ZodTypeAny).safeParse(parsed);
  if (!result.success) {
    logger.warn({ label: args.label, issues: result.error.issues }, "llm JSON schema failed");
    throw new Error(`LLM JSON schema failed (${args.label ?? "unnamed"})`);
  }
  return result.data as T;
}

function stripFences(s: string): string {
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/m;
  const m = s.trim().match(fence);
  return m && m[1] ? m[1] : s;
}

export { z };
