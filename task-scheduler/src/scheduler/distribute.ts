import { dateKeyInTz } from "./time-zone.js";
import type { FreeSlot } from "./slots.js";

export type Subtask = {
  id: string;
  title: string;
  estimateMinutes: number; // уже с буфером
  notes?: string;
};

export type PlacedSlot = {
  subtaskId: string;
  title: string;
  startMs: number;
  endMs: number;
  notes?: string;
};

export type DistributionMode = "even" | "blocks";

// Склейка подряд идущих слотов в один блок ≥ нужной длительности.
function findContiguousBlock(
  slots: FreeSlot[],
  startIdx: number,
  needMs: number,
  slotMs: number,
): { startIdx: number; endIdxExclusive: number } | null {
  for (let i = startIdx; i < slots.length; i += 1) {
    const first = slots[i]!;
    let totalMs = first.endMs - first.startMs;
    let j = i;
    while (totalMs < needMs && j + 1 < slots.length) {
      const next = slots[j + 1]!;
      if (next.startMs !== slots[j]!.endMs) break; // разрыв
      totalMs += next.endMs - next.startMs;
      j += 1;
    }
    if (totalMs >= needMs) return { startIdx: i, endIdxExclusive: j + 1 };
    // если блок прерван разрывом — двигаемся на следующий "стартовый" слот
    if (i < j) i = j; // skip the partial run, loop will i+=1
    void slotMs;
  }
  return null;
}

// Режим "blocks": для каждой подзадачи ищем смежный блок свободного времени
// нужной длины (с округлением вверх до кратности slotMinutes).
function distributeBlocks(args: {
  subtasks: Subtask[];
  slots: FreeSlot[];
  slotMinutes: number;
}): { placed: PlacedSlot[]; unplaced: Subtask[] } {
  const slotMs = args.slotMinutes * 60_000;
  const slots = [...args.slots];
  const placed: PlacedSlot[] = [];
  const unplaced: Subtask[] = [];

  for (const t of args.subtasks) {
    const needMs = Math.ceil((t.estimateMinutes * 60_000) / slotMs) * slotMs;
    const found = findContiguousBlock(slots, 0, needMs, slotMs);
    if (!found) {
      unplaced.push(t);
      continue;
    }
    const startMs = slots[found.startIdx]!.startMs;
    const endMs = startMs + needMs;
    placed.push({ subtaskId: t.id, title: t.title, startMs, endMs, notes: t.notes });

    // вырезаем потреблённый кусок из массива слотов
    const consumedTill = endMs;
    const newSlots: FreeSlot[] = [];
    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i]!;
      if (s.endMs <= startMs) {
        newSlots.push(s);
        continue;
      }
      if (s.startMs >= consumedTill) {
        newSlots.push(s);
        continue;
      }
      if (s.startMs < startMs) newSlots.push({ startMs: s.startMs, endMs: startMs });
      if (s.endMs > consumedTill) newSlots.push({ startMs: consumedTill, endMs: s.endMs });
    }
    slots.splice(0, slots.length, ...newSlots);
  }

  return { placed, unplaced };
}

// Режим "even": равномерно распределяем подзадачи по дням до дедлайна.
// Бьём подзадачу на N равных кусков и кладём по одному в день, по одному слоту,
// если в день уже есть кусок другой задачи и режим one-task-per-day — пропускаем.
function distributeEven(args: {
  subtasks: Subtask[];
  slots: FreeSlot[];
  slotMinutes: number;
  deadlineMs: number;
  tz: string;
}): { placed: PlacedSlot[]; unplaced: Subtask[] } {
  const slotMs = args.slotMinutes * 60_000;
  const totalNeedMs = args.subtasks.reduce(
    (acc, t) => acc + Math.ceil((t.estimateMinutes * 60_000) / slotMs) * slotMs,
    0,
  );
  const totalFreeMs = args.slots.reduce((acc, s) => acc + (s.endMs - s.startMs), 0);

  if (totalNeedMs === 0) return { placed: [], unplaced: [] };
  if (totalFreeMs === 0) return { placed: [], unplaced: [...args.subtasks] };

  // Сколько слотов на каждую подзадачу — пропорционально оценке.
  // Затем "размазываем" слоты подзадачи по дням равномерно.
  const slotsByDay = new Map<string, FreeSlot[]>();
  for (const s of args.slots) {
    const key = dateKeyInTz(s.startMs, args.tz);
    const arr = slotsByDay.get(key) ?? [];
    arr.push(s);
    slotsByDay.set(key, arr);
  }
  const days = [...slotsByDay.keys()].sort();
  if (days.length === 0) return { placed: [], unplaced: [...args.subtasks] };

  const placed: PlacedSlot[] = [];
  const unplaced: Subtask[] = [];
  const usedSlotKey = new Set<string>();

  for (const t of args.subtasks) {
    const slotsNeeded = Math.ceil((t.estimateMinutes * 60_000) / slotMs);
    // Шаг по дням
    const step = Math.max(1, Math.floor(days.length / slotsNeeded));
    let placedCount = 0;
    for (let i = 0; i < slotsNeeded; i += 1) {
      const dayIdx = Math.min(i * step, days.length - 1);
      // ищем первый свободный слот этого дня (по возрастанию), пропускаем уже занятые в этой итерации
      let found = false;
      for (let probe = dayIdx; probe < days.length && !found; probe += 1) {
        const day = days[probe]!;
        const slots = slotsByDay.get(day) ?? [];
        for (const s of slots) {
          if (s.endMs > args.deadlineMs) break;
          const k = `${s.startMs}`;
          if (usedSlotKey.has(k)) continue;
          usedSlotKey.add(k);
          placed.push({
            subtaskId: t.id,
            title: t.title,
            startMs: s.startMs,
            endMs: s.endMs,
            notes: t.notes,
          });
          placedCount += 1;
          found = true;
          break;
        }
      }
      if (!found) break;
    }
    if (placedCount < slotsNeeded) {
      // частично размещена — оставляем что есть, но помечаем нехватку
      // (для простоты считаем "размещённой", если хотя бы 1 слот; иначе — unplaced)
      if (placedCount === 0) unplaced.push(t);
    }
  }

  return { placed, unplaced };
}

export function distribute(args: {
  subtasks: Subtask[];
  slots: FreeSlot[];
  slotMinutes: number;
  mode: DistributionMode;
  deadlineMs: number;
  tz: string;
}): { placed: PlacedSlot[]; unplaced: Subtask[] } {
  if (args.mode === "even") {
    return distributeEven({
      subtasks: args.subtasks,
      slots: args.slots,
      slotMinutes: args.slotMinutes,
      deadlineMs: args.deadlineMs,
      tz: args.tz,
    });
  }
  return distributeBlocks({
    subtasks: args.subtasks,
    slots: args.slots,
    slotMinutes: args.slotMinutes,
  });
}
