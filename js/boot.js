/* Lyria 4 Studio 2.0 — runs in <head> before first paint.
 * Restores saved theme (defaults to dark Pro-Studio) and prevents icon ligature flashing.
 */
(function () {
  var root = document.documentElement;
  try {
    var saved = localStorage.getItem('l4_studio_theme');
    root.setAttribute('data-theme', saved === 'light' ? 'light' : 'dark');
  } catch (e) {
    root.setAttribute('data-theme', 'dark');
  }

  var FAMILY = 'Material Symbols Outlined';
  root.classList.add('icons-pending');
  if (!document.fonts) { root.classList.remove('icons-pending'); return; }
  function loaded() {
    var ok = false;
    try {
      document.fonts.forEach(function (f) {
        if (f.family.replace(/["']/g, '') === FAMILY && f.status === 'loaded') ok = true;
      });
    } catch (e) { /* ignore */ }
    return ok;
  }
  function check() {
    if (loaded()) {
      root.classList.remove('icons-pending');
      document.fonts.removeEventListener('loadingdone', check);
    }
  }
  document.fonts.addEventListener('loadingdone', check);
  try { document.fonts.load('20px "' + FAMILY + '"', 'home').then(check, function () {}); } catch (e) { /* ignore */ }
  document.fonts.ready.then(check);
})();
