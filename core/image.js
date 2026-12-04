// core/image.js: shrink a photo on the phone before it is uploaded.
// Invariant: a poster is never stored bigger than POSTER.maxBytes. A 6 MB camera photo becomes
// ~150–300 KB, so cards load quickly on mobile data and the free database lasts years.

import { POSTER } from '../config/defaults.js';

export async function compressPoster(file, { maxWidth = POSTER.maxWidth, maxBytes = POSTER.maxBytes } = {}) {
  if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('Choose a picture (JPG or PNG).');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("This picture format can't be read here. Save it as JPG or PNG and try again."); }
  // Base64 adds a third, so compare the data URL length (what is actually stored) with the limit.
  for (const [width, quality] of [[maxWidth, 0.82], [maxWidth, 0.7], [900, 0.65], [760, 0.6], [640, 0.55]]) {
    const scale = Math.min(1, width / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';                     // transparent PNGs get a white background, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.length <= maxBytes) return url;
  }
  throw new Error('This picture is too detailed to shrink enough. Try a smaller or simpler image.');
}
