/*
 * CamperFlow booking widget loader (widget embed options).
 *
 *   <script src="https://<camperflow>/widget.js" data-company="<company id>" async></script>
 *
 * Options (all optional except data-company):
 *   data-mode      inline (default) | popup (a button that opens the widget) | tab (side tab) | floating (corner button)
 *   data-lang      en | de | sk | pl | cs (default en)
 *   data-vehicles  comma-separated vehicle ids (narrows the company's widget vehicles)
 *   data-color     accent colour, 6-digit hex (e.g. #368F8B)
 *   data-header    0 hides the widget header, 1 shows it
 *   data-label     button / tab text
 *   data-position  right (default) | left, for tab and floating
 *   data-target    CSS selector of the element to put an inline widget or popup button in
 *
 * Several widgets on one page work. The script only reacts to messages from the CamperFlow
 * origin and from its own iframes. Plain DOM, no dependencies, nothing sent anywhere.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || script.getAttribute('data-cf-done')) return;
  script.setAttribute('data-cf-done', '1');

  var origin;
  try { origin = new URL(script.src).origin; } catch (e) { return; }

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var LANGS = ['en', 'de', 'sk', 'pl', 'cs'];
  var attr = function (n) { return (script.getAttribute('data-' + n) || '').trim(); };

  var company = attr('company');
  if (!UUID.test(company)) { if (window.console) console.warn('CamperFlow widget: data-company is missing or invalid'); return; }
  var lang = LANGS.indexOf(attr('lang').toLowerCase()) >= 0 ? attr('lang').toLowerCase() : 'en';
  var mode = ['inline', 'popup', 'tab', 'floating'].indexOf(attr('mode')) >= 0 ? attr('mode') : 'inline';
  var color = /^#?[0-9a-f]{6}$/i.test(attr('color')) ? '#' + attr('color').replace(/^#/, '') : '#368F8B';
  var position = attr('position') === 'left' ? 'left' : 'right';
  var labels = { en: 'Book now', de: 'Jetzt buchen', sk: 'Rezervovať', pl: 'Zarezerwuj', cs: 'Rezervovat' };
  var label = attr('label') || labels[lang];
  var closeLabels = { en: 'Close', de: 'Schließen', sk: 'Zavrieť', pl: 'Zamknij', cs: 'Zavřít' };

  var params = [];
  var vehicles = attr('vehicles').split(',').map(function (v) { return v.trim(); }).filter(function (v) { return UUID.test(v); });
  if (vehicles.length) params.push('vehicles=' + vehicles.join(','));
  if (/^#?[0-9a-f]{6}$/i.test(attr('color'))) params.push('color=' + color.slice(1));
  if (attr('header') === '0' || attr('header') === '1') params.push('header=' + attr('header'));
  var src = origin + '/' + lang + '/widget/' + company + (params.length ? '?' + params.join('&') : '');

  // One height listener for every inline widget on the page.
  if (!window.__camperflowWidgetListener) {
    window.__camperflowWidgetListener = true;
    window.addEventListener('message', function (e) {
      if (!e.data || e.data.type !== 'camperflow-widget-height') return;
      var frames = document.querySelectorAll('iframe[data-camperflow-widget="inline"]');
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (f.contentWindow === e.source && f.getAttribute('data-cf-origin') === e.origin) {
          var h = Number(e.data.height);
          if (h > 0 && h < 20000) f.style.height = h + 'px';
        }
      }
    });
  }

  function makeFrame(kind) {
    var f = document.createElement('iframe');
    f.src = src;
    f.title = label;
    f.setAttribute('data-camperflow-widget', kind);
    f.setAttribute('data-cf-origin', origin);
    f.setAttribute('loading', kind === 'inline' ? 'lazy' : 'eager');
    f.style.cssText = 'border:none;width:100%;display:block;' + (kind === 'inline' ? 'height:600px;border-radius:8px;' : 'height:100%;');
    return f;
  }

  var target = null;
  function place(el) {
    if (target) target.appendChild(el);
    else if (script.parentNode && script.parentNode !== document.head) script.parentNode.insertBefore(el, script.nextSibling);
    else document.body.appendChild(el);
  }

  // Wait for the page body when the script sits in <head>.
  function ready(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }

  ready(function () {
  if (attr('target')) { try { target = document.querySelector(attr('target')); } catch (e) { target = null; } }
  if (mode === 'inline') { place(makeFrame('inline')); return; }

  // ── Popup (button, side tab or floating button) ────────────────────────────
  var overlay = null, frame = null, lastFocus = null;

  function close() {
    if (!overlay) return;
    overlay.style.display = 'none';
    document.documentElement.style.overflow = overlay.getAttribute('data-prev-overflow') || '';
    document.removeEventListener('keydown', onKey, true);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function onKey(e) { if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); close(); } }

  function open() {
    lastFocus = document.activeElement;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('data-camperflow-overlay', '');
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', label);
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;';
      var box = document.createElement('div');
      box.style.cssText = 'position:relative;background:#fff;width:100%;max-width:960px;height:90vh;max-height:900px;border-radius:12px;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.3);';
      if (window.matchMedia && window.matchMedia('(max-width: 600px)').matches) {
        overlay.style.padding = '0';
        box.style.height = '100%';
        box.style.maxHeight = 'none';
        box.style.borderRadius = '0';
      }
      var x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('data-camperflow-close', '');
      x.setAttribute('aria-label', closeLabels[lang]);
      x.textContent = '×';
      x.style.cssText = 'position:absolute;top:8px;right:8px;z-index:1;width:40px;height:40px;border:none;border-radius:50%;background:rgba(255,255,255,.95);box-shadow:0 1px 4px rgba(0,0,0,.25);font:28px/40px system-ui,sans-serif;color:#333;cursor:pointer;padding:0;';
      x.addEventListener('click', close);
      frame = makeFrame('popup');
      box.appendChild(x);
      box.appendChild(frame);
      overlay.appendChild(box);
      overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
      document.body.appendChild(overlay);
    }
    overlay.setAttribute('data-prev-overflow', document.documentElement.style.overflow || '');
    document.documentElement.style.overflow = 'hidden';
    overlay.style.display = 'flex';
    document.addEventListener('keydown', onKey, true);
    var btn = overlay.querySelector('[data-camperflow-close]');
    if (btn) btn.focus();
  }

  var trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.textContent = label;
  trigger.setAttribute('data-camperflow-trigger', mode);
  trigger.setAttribute('aria-haspopup', 'dialog');
  var base = 'background:' + color + ';color:#fff;border:none;cursor:pointer;font:600 15px/1.2 system-ui,-apple-system,sans-serif;';
  if (mode === 'popup') {
    trigger.style.cssText = base + 'padding:12px 22px;border-radius:8px;';
    place(trigger);
  } else if (mode === 'tab') {
    trigger.style.cssText = base + 'position:fixed;top:50%;' + position + ':0;z-index:2147483645;padding:16px 10px;writing-mode:vertical-rl;' +
      'transform:translateY(-50%)' + (position === 'left' ? ' rotate(180deg)' : '') + ';border-radius:8px 0 0 8px;box-shadow:0 2px 8px rgba(0,0,0,.2);';
    document.body.appendChild(trigger);
  } else {
    trigger.style.cssText = base + 'position:fixed;bottom:20px;' + position + ':20px;z-index:2147483645;padding:14px 22px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.25);';
    document.body.appendChild(trigger);
  }
  trigger.addEventListener('click', open);
  });
})();
