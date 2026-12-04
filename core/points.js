// core/points.js: points are whole numbers, always.
// Invariant: no float ever reaches a stored points value. Parsing rejects "2.5" rather than rounding it,
// because a silently rounded correction is a wrong balance nobody notices.

export function wholeNumber(value, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, label = 'Number' } = {}) {
  const s = String(value ?? '').trim();
  if (!/^[-+]?\d+$/.test(s)) throw new Error(`${label} must be a whole number.`);
  const n = Number(s);
  if (!Number.isSafeInteger(n)) throw new Error(`${label} is too large.`);
  if (n < min) throw new Error(`${label} must be at least ${min}.`);
  if (n > max) throw new Error(`${label} must be at most ${max}.`);
  return n;
}

// A synced record is data from another device: anything that isn't a whole number counts as 0,
// so a tampered row can neither inject text into a page nor turn a balance into a string.
export const safeInt = (v) => { const n = typeof v === 'number' ? v : Number(v); return Number.isSafeInteger(n) ? n : 0; };
export const sumDeltas = (entries) => entries.reduce((sum, e) => sum + safeInt(e.delta), 0);

// Integer ceiling division: Math.ceil(a / b) without trusting float division.
export function ceilDiv(a, b) {
  if (b <= 0) throw new Error('Divisor must be positive');
  return a <= 0 ? 0 : Math.floor((a + b - 1) / b);
}

export function progress(points, settings) {
  const threshold = settings.reward_threshold, perVisit = settings.points_per_visit;
  const remaining = Math.max(0, threshold - points);
  return {
    reward_name: settings.reward_name,
    reward_threshold: threshold,
    points_to_reward: remaining,
    visits_to_reward: perVisit > 0 ? ceilDiv(remaining, perVisit) : null,
    reward_available: threshold > 0 && points >= threshold,
    percent: threshold > 0 ? Math.max(0, Math.min(100, Math.floor((points * 100) / threshold))) : 0,
  };
}

export const fillTemplate = (template, vars) =>
  String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (key in vars ? String(vars[key]) : m));
