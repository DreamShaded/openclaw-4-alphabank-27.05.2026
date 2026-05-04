import { chatText } from "../../llm.js";
import { RENDER_SYSTEM } from "../prompts.js";
import type { BriefState } from "../state.js";

export async function renderNode(state: BriefState): Promise<Partial<BriefState>> {
  const c = state.classified;
  if (!c) return { briefMd: "_Не удалось классифицировать запрос_" };

  const userPayload = {
    classified: c,
    gaps: state.gaps,
    facts: state.facts,
  };

  const md = await chatText({
    system: RENDER_SYSTEM,
    user: JSON.stringify(userPayload, null, 2),
  });

  return { briefMd: md.trim() };
}
