import { config } from "../config.js";
import {
  addDaysInTz,
  dateKeyInTz,
  startOfDayInTz,
  utcMsFromTzWall,
  tzPartsFromUtc,
  weekdayInTz,
} from "./time-zone.js";

export type BusyInterval = { startMs: number; endMs: number };

export type SchedulingPolicy = {
  category: "work" | "personal";
  includeWeekends: boolean;
  includeHolidays: boolean;
  windowStart: { h: number; m: number };
  windowEnd: { h: number; m: number };
  slotMinutes: number;
  tz: string;
};

export type FreeSlot = { startMs: number; endMs: number };

export function policyFromCategory(category: "work" | "personal", overrides: {
  includeWeekends?: boolean;
  includeHolidays?: boolean;
  workStart?: { h: number; m: number };
  workEnd?: { h: number; m: number };
}): SchedulingPolicy {
  const isWork = category === "work";
  return {
    category,
    includeWeekends: overrides.includeWeekends ?? !isWork,
    includeHolidays: overrides.includeHolidays ?? !isWork,
    windowStart: overrides.workStart ?? (isWork ? config.workHoursStart : config.personalHoursStart),
    windowEnd: overrides.workEnd ?? (isWork ? config.workHoursEnd : config.personalHoursEnd),
    slotMinutes: config.slotMinutes,
    tz: config.userTimezone,
  };
}

function minutesOfDay(t: { h: number; m: number }): number {
  return t.h * 60 + t.m;
}

function isWeekend(utcMs: number, tz: string): boolean {
  const w = weekdayInTz(utcMs, tz);
  return w === 0 || w === 6;
}

// Объединение перекрывающихся busy-интервалов.
export function mergeBusy(intervals: BusyInterval[]): BusyInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  const out: BusyInterval[] = [];
  let cur = { ...sorted[0]! };
  for (let i = 1; i < sorted.length; i += 1) {
    const it = sorted[i]!;
    if (it.startMs <= cur.endMs) {
      cur.endMs = Math.max(cur.endMs, it.endMs);
    } else {
      out.push(cur);
      cur = { ...it };
    }
  }
  out.push(cur);
  return out;
}

// Генерирует свободные слоты в окне [fromMs, toMs] с учётом политики.
// holidayDates — Set дат вида YYYY-MM-DD в tz пользователя.
export function generateFreeSlots(args: {
  fromMs: number;
  toMs: number;
  busy: BusyInterval[];
  holidayDates: Set<string>;
  policy: SchedulingPolicy;
}): FreeSlot[] {
  const { policy } = args;
  const tz = policy.tz;
  const slotMs = policy.slotMinutes * 60_000;
  const wStart = minutesOfDay(policy.windowStart);
  const wEnd = minutesOfDay(policy.windowEnd);
  if (wEnd <= wStart) return [];

  const busy = mergeBusy(args.busy);
  let bi = 0;

  const out: FreeSlot[] = [];
  let dayStart = startOfDayInTz(args.fromMs, tz);

  while (dayStart < args.toMs) {
    const dateKey = dateKeyInTz(dayStart, tz);
    const skipWeekend = !policy.includeWeekends && isWeekend(dayStart, tz);
    const skipHoliday = !policy.includeHolidays && args.holidayDates.has(dateKey);
    if (skipWeekend || skipHoliday) {
      dayStart = addDaysInTz(dayStart, 1, tz);
      continue;
    }

    const p = tzPartsFromUtc(dayStart, tz);
    const winStart = utcMsFromTzWall(
      { ...p, h: policy.windowStart.h, mi: policy.windowStart.m },
      tz,
    );
    const winEnd = utcMsFromTzWall({ ...p, h: policy.windowEnd.h, mi: policy.windowEnd.m }, tz);

    let cursor = Math.max(winStart, args.fromMs);
    const dayEnd = Math.min(winEnd, args.toMs);

    while (cursor + slotMs <= dayEnd) {
      const slotEnd = cursor + slotMs;
      while (bi < busy.length && busy[bi]!.endMs <= cursor) bi += 1;
      const collides = bi < busy.length && busy[bi]!.startMs < slotEnd;
      if (!collides) {
        out.push({ startMs: cursor, endMs: slotEnd });
        cursor = slotEnd;
      } else {
        cursor = busy[bi]!.endMs;
      }
    }

    dayStart = addDaysInTz(dayStart, 1, tz);
  }

  return out;
}
