// services/merge.js: what happens when a record from the shared database meets the local copy.
// Default is last-write-wins by the server's clock: the incoming row is newer, so it wins.
// Records that accumulate history are merged instead, because "whichever copy arrived last"
// would silently drop a customer's second phone or the date a badge was first earned.
//
// mergeIncoming(kind, local, incoming) → { record, changed }
//   record:  what to store locally
//   changed: true when record holds more than `incoming`. The caller then queues it back
//            up so the server and later devices converge. false means queue nothing (no ping-pong).

import { earliest, latest } from '../core/dates.js';

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const mergers = {
  // A customer gains card ids (new phones) and dates over time.
  customers(local, incoming) {
    const ids = [...new Set([...(incoming.ids || []), ...(local.ids || [])])];
    return {
      ...incoming,
      ids,
      createdAt: earliest(local.createdAt, incoming.createdAt),
      addedAt: earliest(local.addedAt, incoming.addedAt),
      lastVisitAt: latest(local.lastVisitAt, incoming.lastVisitAt),
      lastContactAt: latest(local.lastContactAt, incoming.lastContactAt),
    };
  },
  // A badge unlock keeps the first date it was earned.
  unlocks(local, incoming) {
    return { ...incoming, at: earliest(local.at, incoming.at) };
  },
  // Once accepted, a sign-up stays accepted.
  signups(local, incoming) {
    return { ...incoming, accepted: !!(local.accepted || incoming.accepted), acceptedAt: earliest(local.acceptedAt, incoming.acceptedAt) };
  },
};

export const isMergeKind = (kind) => kind in mergers;

export function mergeIncoming(kind, local, incoming) {
  if (!local || !mergers[kind]) return { record: incoming, changed: false };
  const record = mergers[kind](local, incoming);
  return { record, changed: !sameJson(stripMeta(record), stripMeta(incoming)) };
}

// _at (server time) is bookkeeping, not content.
export function stripMeta(record) {
  const { _at, ...rest } = record;
  return rest;
}
