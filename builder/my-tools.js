/* Marc's private "My tools" bar — shared by Menu Snap and Photo Studio.
   Add or change a tool here once and it updates on every page that loads this file.
   <script src="https://webescapade.com/builder/my-tools.js" defer></script> */
(function () {
  'use strict';
  var TOOLS = [
    ['Menu Snap', 'https://webescapade.com/builder/menu-snap.html', '/builder/menu-snap'],
    ['Photo Studio', 'https://webescapade.com/photo-studio/photo-studio.html', '/photo-studio/'],
    ['Site Builder', 'https://webescapade.com/builder/', '/builder/index'],
    ['CRM', 'https://webescapade.com/CRM/venue-crm.html', '/CRM/venue-crm']
  ];
  function build() {
    if (document.getElementById('we-mytools')) return;
    var here = location.pathname.replace(/\/$/, '/index');
    var css = document.createElement('style');
    css.textContent =
      '#we-mytools{position:relative;z-index:50;display:flex;align-items:center;gap:6px;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:8px 12px;background:#0b0b14;border-bottom:1px solid #26263a;font:600 13px/1 Inter,system-ui,-apple-system,sans-serif;scrollbar-width:none}' +
      '#we-mytools::-webkit-scrollbar{display:none}' +
      '#we-mytools b{color:#8c8aa8;font-weight:600;margin-right:4px;white-space:nowrap;letter-spacing:.04em;text-transform:uppercase;font-size:11px}' +
      '#we-mytools a{color:#dcdcee;text-decoration:none;padding:8px 12px;border-radius:999px;white-space:nowrap;border:1px solid #2a2a3e}' +
      '#we-mytools a:hover{background:#1c1c2c}' +
      '#we-mytools a.on{background:linear-gradient(120deg,#8b5cf6,#3b82f6 55%,#22d3ee);border-color:transparent;color:#fff}';
    document.head.appendChild(css);
    var bar = document.createElement('nav');
    bar.id = 'we-mytools';
    bar.setAttribute('aria-label', 'My tools');
    bar.innerHTML = '<b>My tools</b>' + TOOLS.map(function (t) {
      var on = here.indexOf(t[2]) === 0 || (t[2] === '/builder/index' && /\/builder\/(index\.html)?$/.test(location.pathname));
      return '<a href="' + t[1] + '"' + (on ? ' class="on" aria-current="page"' : '') + '>' + t[0] + '</a>';
    }).join('');
    document.body.insertBefore(bar, document.body.firstChild);
  }
  if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
