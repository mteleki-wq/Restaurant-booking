/* Webescapade AR — opens a dish on the customer's table.
   iPhone/iPad: Apple's built-in AR viewer (USDZ). Android: Google's (GLB). Computers: a 3D preview.
   WBAR.open({ glb, usdz, name }) — used by published sites, AR Studio and /ar-menu/. */
(function () {
  'use strict';
  if (window.WBAR) return;
  var MV = 'https://cdn.jsdelivr.net/npm/@google/model-viewer@4.0.0/dist/model-viewer.min.js';
  var ios = (function () { try { return document.createElement('a').relList.supports('ar'); } catch (e) { return false; } })();
  var android = /android/i.test(navigator.userAgent);
  function load() {
    if (window.customElements && customElements.get('model-viewer')) return Promise.resolve();
    if (!load.p) load.p = new Promise(function (ok, no) {
      var s = document.createElement('script'); s.type = 'module'; s.src = MV; s.onload = ok;
      s.onerror = function () { load.p = null; s.remove(); no(new Error('The 3D viewer could not load. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return load.p;
  }
  function quickLook(d) {
    var a = document.createElement('a'); a.rel = 'ar'; a.href = d.usdz + (/^blob:/.test(d.usdz) ? '' : '#allowsContentScaling=0');
    a.appendChild(document.createElement('img')); a.style.display = 'none'; document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 1000);
  }
  function overlay(d) {
    var back = document.activeElement, o = document.createElement('div');
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', (d.name || 'Dish') + ' in 3D');
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#15110f;color:#fff;display:flex;flex-direction:column;font:16px/1.4 system-ui,-apple-system,sans-serif';
    o.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px"><b data-n></b><button type="button" data-x style="min-width:44px;min-height:44px;border:0;border-radius:99px;background:#fff2;color:#fff;font:600 15px system-ui;padding:0 18px;cursor:pointer">Close</button></div><div data-v style="flex:1;min-height:0;display:grid;place-items:center">Loading the dish…</div><p data-h style="margin:0;padding:14px 16px 22px;text-align:center;font-size:15px;opacity:.85"></p>';
    o.querySelector('[data-n]').textContent = d.name || '';
    o.querySelector('[data-h]').textContent = android ? 'Tap the button, then point your camera at the table.' : 'Drag to turn the dish. Open this page on your phone to see it on your table.';
    function close() { document.removeEventListener('keydown', key); o.remove(); if (back && back.focus) back.focus(); }
    function key(e) { if (e.key === 'Escape') close(); }
    o.querySelector('[data-x]').onclick = close; document.addEventListener('keydown', key); document.body.appendChild(o); o.querySelector('[data-x]').focus();
    var box = o.querySelector('[data-v]');
    load().then(function () {
      var m = document.createElement('model-viewer');
      var at = { src: d.glb, alt: d.name || 'Dish in 3D', ar: '', 'ar-modes': 'scene-viewer webxr quick-look', 'ar-scale': 'fixed', 'camera-controls': '', 'touch-action': 'none', 'camera-orbit': '20deg 58deg 105%', 'shadow-intensity': '1', 'environment-image': 'neutral' };
      for (var k in at) m.setAttribute(k, at[k]);
      if (d.usdz) m.setAttribute('ios-src', d.usdz);
      if (!matchMedia('(prefers-reduced-motion:reduce)').matches) m.setAttribute('auto-rotate', '');
      m.style.cssText = 'width:100%;height:100%;background:transparent;--poster-color:transparent';
      m.innerHTML = '<button slot="ar-button" style="position:absolute;left:50%;bottom:12px;transform:translateX(-50%);min-height:52px;padding:0 26px;border:0;border-radius:99px;background:#fff;color:#15110f;font:700 16px system-ui;white-space:nowrap">See it on your table</button>';
      m.addEventListener('error', function () { box.textContent = 'This dish could not be loaded. Please try again.'; });
      box.textContent = ''; box.appendChild(m);
    }).catch(function (e) { box.textContent = e.message; });
  }
  window.WBAR = { load: load, open: function (d) { if (ios && d.usdz) quickLook(d); else overlay(d); }, native: ios };
})();
