(function () {
  'use strict';
  var section = document.createElement('section');
  section.id = 'details';
  section.setAttribute('aria-label', 'Order details');
  section.innerHTML = '<h2>Order details</h2><button type="button" id="hide">Hide details</button>';
  document.getElementById('slot').appendChild(section);
  window.__bench2RenderedAt = Date.now();
})();
