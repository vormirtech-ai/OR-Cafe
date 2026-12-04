// core/dom.js: small DOM helpers shared by views.
// Invariant: every value that came from a person (names, offers, notes) goes through esc() before innerHTML.

// Only pictures we made ourselves (compressed posters) are shown as data URLs.
export const safeImgSrc = (s) => (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(String(s || '')) ? s : '');

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—';

let toastTimer;
export function toast(message, isError = false) {
  $('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' err' : '');
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.textContent = message;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), isError ? 6000 : 4000);
}

// Scroll to the element a refusal message is about, and make it obvious.
export function highlight(target) {
  const el = typeof target === 'string' ? $(target) : target;
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  if (el.focus && /INPUT|TEXTAREA|SELECT/.test(el.tagName)) el.focus({ preventScroll: true });
  setTimeout(() => el.classList.remove('flash'), 2000);
}

// Wires a form: collects fields, disables the submit button while working, shows errors as plain sentences.
// A thrown Error with .field = 'name' highlights that input.
export function onSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit], button:not([type])');
    const data = Object.fromEntries(new FormData(form));
    $$('input[type=checkbox]', form).forEach((c) => { if (c.name) data[c.name] = c.checked; });
    if (btn) btn.disabled = true;
    try { await handler(data); }
    catch (err) {
      console.error(err);
      toast(err.message || 'Something went wrong.', true);
      if (err.field) highlight(form.querySelector(`[name="${err.field}"]`));
    } finally { if (btn) btn.disabled = false; }
  });
}

export function fieldError(field, message) {
  const e = new Error(message);
  e.field = field;
  return e;
}

export function download(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
