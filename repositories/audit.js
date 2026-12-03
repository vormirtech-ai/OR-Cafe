// repositories/audit.js: read side of the audit log. Entries are written inside each operation's
// own transaction (see the other repositories), so an action and its audit line can't come apart.

import * as db from '../db/idb.js';
import { requireAdmin } from '../core/session.js';

export async function recentAudit(limit = 300) {
  requireAdmin();
  return (await db.getAll('audit')).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}
