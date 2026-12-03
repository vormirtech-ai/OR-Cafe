// services/export.js: spreadsheets the cafe can open in Excel, written without a library.
// Invariant: CSV starts with a UTF-8 BOM (or Excel shows Hindi names as garbage) and every cell
// is quoted when it holds a comma, quote or line break. Cells starting with = + - @ are prefixed
// with ' so a customer named "=HYPERLINK(...)" can't run a formula in the owner's Excel.

export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toCsv = (header, rows) => '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

export function customersCsv(summaries) {
  return toCsv(
    ['Name', 'Mobile', 'Points', 'Visits', 'Badges', 'Offers opt-in', 'Status', 'Joined', 'Last visit'],
    summaries.map((c) => [c.name, c.mobile || c.id, c.points, c.visits, c.badges.map((b) => b.name).join('; '), c.marketing ? 'yes' : 'no', c.status, (c.createdAt || '').slice(0, 10), (c.lastVisitAt || '').slice(0, 16).replace('T', ' ')]),
  );
}

export function historyCsv(ledger, namesByMobile) {
  return toCsv(
    ['Date', 'Customer', 'Mobile', 'Change', 'Type', 'Reason', 'By'],
    [...ledger].sort((a, b) => String(a.at).localeCompare(String(b.at))).map((l) => [String(l.at).slice(0, 16).replace('T', ' '), namesByMobile.get(l.mobile) || '', l.mobile, l.delta, l.kind, l.reason, l.by]),
  );
}
