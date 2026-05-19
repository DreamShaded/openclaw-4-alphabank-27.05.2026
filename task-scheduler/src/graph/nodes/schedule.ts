import { config } from "../../config.js";
import type { PlanState, DistributionMode } from "../state.js";
import { distribute } from "../../scheduler/distribute.js";
import { generateFreeSlots, policyFromCategory, type BusyInterval } from "../../scheduler/slots.js";
import { dateKeyInTz } from "../../scheduler/time-zone.js";

function busyIntervals(state: PlanState): BusyInterval[] {
  const out: BusyInterval[] = [];
  for (const e of state.busy) {
    if (!e.start || !e.end) continue;
    const s = Date.parse(e.start);
    const en = Date.parse(e.end);
    if (Number.isFinite(s) && Number.isFinite(en) && en > s) {
      out.push({ startMs: s, endMs: en });
    }
  }
  return out;
}

function holidayDateKeys(state: PlanState, tz: string): Set<string> {
  const out = new Set<string>();
  for (const h of state.holidays) {
    if (!h.start) continue;
    // Праздничные события в Google — обычно all-day, start = YYYY-MM-DD
    // Если ISO с временем — берём дату в tz пользователя.
    if (/^\d{4}-\d{2}-\d{2}$/.test(h.start)) {
      out.add(h.start);
    } else {
      const ms = Date.parse(h.start);
      if (Number.isFinite(ms)) out.add(dateKeyInTz(ms, tz));
    }
  }
  return out;
}

export function scheduleNode(state: PlanState): Partial<PlanState> {
  const c = state.classified;
  const deadlineMs = state.resolvedDeadlineMs;
  if (!c || !deadlineMs || state.subtasks.length === 0) {
    return { placed: [], unplaced: state.subtasks };
  }

  const category = c.category;
  const includeWeekends = state.input.includeWeekends ?? (category === "personal");
  const includeHolidays = state.input.includeHolidays ?? (category === "personal");

  const policy = policyFromCategory(category, {
    includeWeekends,
    includeHolidays,
    workStart: state.input.workHoursStart,
    workEnd: state.input.workHoursEnd,
  });

  const slots = generateFreeSlots({
    fromMs: Date.now(),
    toMs: deadlineMs,
    busy: busyIntervals(state),
    holidayDates: holidayDateKeys(state, policy.tz),
    policy,
  });

  const mode: DistributionMode = state.input.distribution ?? "blocks";
  const result = distribute({
    subtasks: state.subtasks,
    slots,
    slotMinutes: config.slotMinutes,
    mode,
    deadlineMs,
    tz: policy.tz,
  });

  const gaps: string[] = [];
  if (result.unplaced.length > 0) {
    const totalUnplacedMin = result.unplaced.reduce((a, t) => a + t.estimateMinutes, 0);
    gaps.push(
      `${result.unplaced.length} subtask(s) не вошли в дедлайн (нужно ~${totalUnplacedMin} мин). Свободных слотов не хватает или дедлайн слишком близкий.`,
    );
  }

  return { placed: result.placed, unplaced: result.unplaced, gaps };
}
