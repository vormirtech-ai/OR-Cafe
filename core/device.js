// core/device.js: a stable id for this browser, recorded on visits and audit entries
// so "which counter phone did this?" has an answer.

import { uid } from './crypto.js';

export function deviceId() {
  try {
    let id = localStorage.getItem('ll_device');
    if (!id) { id = uid(6); localStorage.setItem('ll_device', id); }
    return id;
  } catch { return 'unknown'; }
}
export const deviceTag = () => deviceId().slice(-2).toUpperCase();
