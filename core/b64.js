// core/b64.js: URL-safe base64 for QR and link payloads.
// Invariant: handles any Unicode (names in Hindi, emoji offers); plain btoa() does not.

export function b64u(text) {
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(s) {
  const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export const encodeJson = (value) => b64u(JSON.stringify(value));
export const decodeJson = (s) => JSON.parse(unb64u(s));
