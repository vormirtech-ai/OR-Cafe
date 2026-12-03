// core/dates.js: time rules, on UTC milliseconds.
// Invariant: rules compare instants, never calendar dates, so DST changes and leap days can't
// shift a cooldown or an expiry by an hour or a day.

export const HOUR = 3_600_000;
export const DAY = 86_400_000;

// Can a visit be counted now? A visit exactly at the boundary is allowed.
export function cooldown(lastVisitIso, hours, now = Date.now()) {
  if (!lastVisitIso || !(hours > 0)) return { allowed: true };
  const next = Date.parse(lastVisitIso) + hours * HOUR;
  return now >= next ? { allowed: true } : { allowed: false, nextAt: new Date(next).toISOString() };
}

// Have points expired after `days` without a visit? 0 days = never.
export function expired(lastActivityIso, days, now = Date.now()) {
  if (!(days > 0) || !lastActivityIso) return false;
  return now - Date.parse(lastActivityIso) >= days * DAY;
}

export const olderThan = (iso, ms, now = Date.now()) => !iso || now - Date.parse(iso) > ms;

export const earliest = (a, b) => (!a ? b : !b ? a : (a < b ? a : b));
export const latest = (a, b) => (!a ? b : !b ? a : (a > b ? a : b));
