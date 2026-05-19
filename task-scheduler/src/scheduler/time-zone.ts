// Минимальная работа с локальной таймзоной через Intl без библиотек.
// ВАЖНО: все слоты считаются в пользовательской tz; на провод уходит UTC ISO.

type Parts = { y: number; mo: number; d: number; h: number; mi: number };

export function tzPartsFromUtc(utcMs: number, tz: string): Parts {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const get = (t: string) => Number.parseInt(parts.find((p) => p.type === t)?.value ?? "0", 10);
  let h = get("hour");
  if (h === 24) h = 0; // edge при hour12:false
  return { y: get("year"), mo: get("month"), d: get("day"), h, mi: get("minute") };
}

// Возвращает UTC-миллисекунды для wall-clock времени в заданной tz.
// Алгоритм: двухходовая коррекция оффсета (хватает для гражданских tz).
export function utcMsFromTzWall(p: Parts, tz: string): number {
  const naiveUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, 0, 0);
  const offset1 = offsetMinutesAt(naiveUtc, tz);
  const guess = naiveUtc - offset1 * 60_000;
  const offset2 = offsetMinutesAt(guess, tz);
  if (offset2 === offset1) return guess;
  return naiveUtc - offset2 * 60_000;
}

function offsetMinutesAt(utcMs: number, tz: string): number {
  const p = tzPartsFromUtc(utcMs, tz);
  const asUtcOfWall = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, 0, 0);
  return Math.round((asUtcOfWall - utcMs) / 60_000);
}

export function startOfDayInTz(utcMs: number, tz: string): number {
  const p = tzPartsFromUtc(utcMs, tz);
  return utcMsFromTzWall({ ...p, h: 0, mi: 0 }, tz);
}

export function addDaysInTz(utcMs: number, days: number, tz: string): number {
  const p = tzPartsFromUtc(utcMs, tz);
  return utcMsFromTzWall({ ...p, d: p.d + days, h: 0, mi: 0 }, tz);
}

// 0=Sun..6=Sat
export function weekdayInTz(utcMs: number, tz: string): number {
  const p = tzPartsFromUtc(utcMs, tz);
  // Date.UTC возвращает день недели "как UTC"; для wall-clock это и нужно.
  return new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay();
}

export function dateKeyInTz(utcMs: number, tz: string): string {
  const p = tzPartsFromUtc(utcMs, tz);
  const mm = String(p.mo).padStart(2, "0");
  const dd = String(p.d).padStart(2, "0");
  return `${p.y}-${mm}-${dd}`;
}

export function formatLocalIso(utcMs: number, tz: string): string {
  const p = tzPartsFromUtc(utcMs, tz);
  const mo = String(p.mo).padStart(2, "0");
  const d = String(p.d).padStart(2, "0");
  const h = String(p.h).padStart(2, "0");
  const mi = String(p.mi).padStart(2, "0");
  return `${p.y}-${mo}-${d}T${h}:${mi}`;
}
