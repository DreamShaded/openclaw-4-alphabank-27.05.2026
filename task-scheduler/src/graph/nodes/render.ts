import { config } from "../../config.js";
import type { PlanState } from "../state.js";
import { formatLocalIso, dateKeyInTz } from "../../scheduler/time-zone.js";

function fmt(ms: number): string {
  const local = formatLocalIso(ms, config.userTimezone);
  // YYYY-MM-DDTHH:MM → красивее: "DD.MM HH:MM"
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return local;
  return `${m[3]}.${m[2]} ${m[4]}:${m[5]}`;
}

export function renderNode(state: PlanState): Partial<PlanState> {
  const c = state.classified;
  if (!c) return { planMd: "_классификация не удалась_" };

  const lines: string[] = [];
  lines.push(`# План: ${c.title}`);
  lines.push("");
  lines.push(`_категория: ${c.category} · сложность: ${c.complexity}_`);
  if (state.resolvedDeadlineMs) {
    lines.push(`_дедлайн: ${fmt(state.resolvedDeadlineMs)} (${config.userTimezone})_`);
  }
  lines.push("");
  lines.push(`**Суть:** ${c.summary}`);
  lines.push("");

  if (state.gaps.length > 0) {
    lines.push("> ⚠ Замечания:");
    for (const g of state.gaps) lines.push(`> - ${g}`);
    lines.push("");
  }

  lines.push("## Подзадачи");
  for (const t of state.subtasks) {
    const h = Math.floor(t.estimateMinutes / 60);
    const m = t.estimateMinutes % 60;
    const dur = h > 0 ? `${h}ч${m > 0 ? ` ${m}м` : ""}` : `${m}м`;
    const notes = t.notes ? ` — _${t.notes}_` : "";
    lines.push(`- **${t.id}**. ${t.title} (${dur})${notes}`);
  }
  lines.push("");

  lines.push("## Расписание");
  if (state.placed.length === 0) {
    lines.push("_не удалось разместить — см. unplaced ниже._");
  } else {
    // группируем по дате
    const byDay = new Map<string, typeof state.placed>();
    for (const p of state.placed) {
      const k = dateKeyInTz(p.startMs, config.userTimezone);
      const arr = byDay.get(k) ?? [];
      arr.push(p);
      byDay.set(k, arr);
    }
    const days = [...byDay.keys()].sort();
    for (const day of days) {
      lines.push(`### ${day}`);
      const items = (byDay.get(day) ?? []).sort((a, b) => a.startMs - b.startMs);
      for (const p of items) {
        lines.push(`- ${fmt(p.startMs)} → ${fmt(p.endMs)} · **${p.title}** _(${p.subtaskId})_`);
      }
    }
  }
  lines.push("");

  if (state.unplaced.length > 0) {
    lines.push("## ⚠ Не размещены");
    for (const t of state.unplaced) {
      lines.push(`- ${t.id}. ${t.title} (${t.estimateMinutes}м)`);
    }
    lines.push("");
    lines.push(
      "_Варианты: сдвинуть дедлайн, разрешить выходные/праздники, разбить крупные подзадачи._",
    );
  }

  return { planMd: lines.join("\n") };
}
