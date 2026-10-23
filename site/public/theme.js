// Light/dark: follows the system until the visitor picks one; the choice is remembered on this device only.
(function () {
  var root = document.documentElement;
  var stored = null;
  try { stored = localStorage.getItem('bz-theme'); } catch (e) { /* storage blocked: follow the system */ }
  if (stored === 'dark' || stored === 'light') root.classList.add(stored);
  document.addEventListener('DOMContentLoaded', function () {
    var button = document.getElementById('theme-toggle');
    if (!button) return;
    button.hidden = false;
    button.addEventListener('click', function () {
      var dark = root.classList.contains('dark') ||
        (!root.classList.contains('light') && window.matchMedia('(prefers-color-scheme: dark)').matches);
      root.classList.remove('dark', 'light');
      root.classList.add(dark ? 'light' : 'dark');
      try { localStorage.setItem('bz-theme', dark ? 'light' : 'dark'); } catch (e) { /* not remembered */ }
    });
  });
})();
