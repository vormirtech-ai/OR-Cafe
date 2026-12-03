// core/mobile.js: one customer = one normalized mobile number.
// Invariant: the same phone typed three ways ("98765 43210", "+91 98765-43210", "0098765...")
// must produce one key, or a returning customer becomes a duplicate with zero points.

export function normalizeMobile(raw, countryCode = '') {
  const s = String(raw ?? '').trim();
  const digits = s.replace(/\D/g, '');
  const cc = String(countryCode).replace(/\D/g, '');
  let out;
  if (s.startsWith('+')) out = '+' + digits;
  else if (s.startsWith('00')) out = '+' + digits.slice(2);
  else if (cc && digits.replace(/^0+/, '').length <= 10) out = '+' + cc + digits.replace(/^0+/, '');
  else out = '+' + digits;
  const n = out.length - 1;
  if (n < 8 || n > 15) throw new Error('Please enter a valid mobile number.');
  return out;
}

export const waDigits = (mobile) => String(mobile).replace(/\D/g, '');
