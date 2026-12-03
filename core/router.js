// core/router.js: hash routing (#/screen/arg), so the app runs unchanged at a GitHub Pages
// sub-path, a custom domain or localhost. Each route declares the role it needs; the guard
// function supplied by app.js decides.

const routes = new Map();
let cleanups = [];
let guard = async () => true;
let renderError = (err) => console.error(err);

export function addRoute(name, role, view) { routes.set(name, { role, view }); }
export const onLeave = (fn) => cleanups.push(fn);
export const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
export const baseUrl = () => location.origin + location.pathname.replace(/index\.html$/, '');

export function parseHash(hash = location.hash) {
  const [name = '', ...args] = hash.replace(/^#\/?/, '').split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  return { name, args };
}

export async function render() {
  for (const fn of cleanups) { try { fn(); } catch {} }
  cleanups = [];
  const { name, args } = parseHash();
  const r = routes.get(name) || routes.get('');
  try {
    const verdict = await guard(r.role, name);
    if (verdict !== true) return verdict();
    await r.view(...args);
  } catch (err) { renderError(err); }
}

export function startRouter({ guardFn, onError }) {
  guard = guardFn;
  renderError = onError;
  window.addEventListener('hashchange', render);
  return render();
}
