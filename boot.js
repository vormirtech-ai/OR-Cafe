// boot.js: start-up watchdog (classic script, so it runs even if the app's modules fail to load).
// A spinner that never ends is the worst failure message: after 6s it says WHICH file is missing,
// after 25s that start-up is stuck. The files to check are listed on the script tag (data-files).
(function () {
  const files = (document.currentScript?.dataset.files || '').split(/\s+/).filter(Boolean);
  const show = (html) => {
    const el = document.getElementById('app');
    if (!el || window.__booted) return;
    el.innerHTML = '<div class="card"><h2>The app didn\'t start</h2>' + html + '<p><button id="boot-reload">Reload</button></p></div>';
    document.getElementById('boot-reload').onclick = () => location.reload();
  };
  if (location.protocol === 'file:') {
    setTimeout(() => show('<p>This page was opened as a file, and browsers block apps opened that way. Double-click <b>start.bat</b> (Windows) or <b>start.command</b> (Mac) instead, or use the website address.</p>'), 50);
    return;
  }
  setTimeout(async () => {
    if (window.__booted) return;
    const missing = [];
    for (const f of files) {
      try { const r = await fetch(f, { cache: 'no-store' }); if (!r.ok) missing.push(f + ' (' + r.status + ')'); }
      catch { missing.push(f + ' (no answer)'); }
    }
    if (window.__booted) return;
    show(missing.length
      ? '<p>These files could not be loaded:</p><ul><li>' + missing.join('</li><li>') + '</li></ul><p>If the site was just updated, wait a minute and reload.</p>'
      : '<p>Still starting… if this stays, reload the page.</p>');
  }, 6000);
  setTimeout(() => show('<p>Start-up is stuck. Close other tabs of this app (an old version can block the database upgrade), then reload.</p>'), 25000);
})();
