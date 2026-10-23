/**
 * Applies the visitor's theme before the first paint, so there is no flash.
 *
 * Deliberately tiny and dependency-free: it is loaded with a plain `<script src>`
 * because the site's CSP forbids inline JavaScript. It only sets the class —
 * the toggle button is React's job.
 */
(function () {
  var root = document.documentElement;
  var stored = null;
  try {
    stored = localStorage.getItem('bz-theme');
  } catch (e) {
    /* storage blocked: follow the system */
  }

  var dark = stored === 'dark' || (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.add(dark ? 'dark' : 'light');
})();
