// core/session.js: who is signed in on this tab.
// Invariant: repositories call requireSignedIn()/requireAdmin() on every write and the router guards
// routes by role. Each backs the other; the screen is not a security boundary.

const KEY = 'll_session';

export function current() {
  try { return JSON.parse(sessionStorage.getItem(KEY)); } catch { return null; }
}
export function signIn({ username, name, role }) {
  sessionStorage.setItem(KEY, JSON.stringify({ username, name, role }));
}
export function signOut() {
  sessionStorage.removeItem(KEY);
}
export function requireSignedIn() {
  const s = current();
  if (!s) throw new Error('Please sign in first.');
  return s;
}
export function requireAdmin() {
  const s = requireSignedIn();
  if (s.role !== 'admin') throw new Error('Only an admin can do this.');
  return s;
}
export const who = () => current()?.username || 'system';
