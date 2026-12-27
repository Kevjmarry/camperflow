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
 *   data-view      voucher: open on the gift voucher order form (when the company sells vouchers in the widget)
 *   data-label     button / tab text
 *   data-position  right (default) | left, for tab and floating
 *   data-target    CSS selector of the element to put an inline widget or popup button in
 *
 * Analytics (opt-in, nothing happens without these):
 *   data-analytics       datalayer: push each booking step into window.dataLayer (Google Tag Manager),
 *                          e.g. { event: 'camperflow_request_sent', camperflow_vehicle, camperflow_from,
 *                          camperflow_to, camperflow_nights, camperflow_value, camperflow_currency }
 *                        gtag: gtag('event', 'camperflow_request_sent', { vehicle_id, from_date, to_date,
 *                          nights, value, currency }) when gtag is already on the page
 *   data-ads-conversion  AW-123456789/AbC-label: on request_sent also send this Google Ads conversion
 *                        (with value and currency) through the page's gtag
 * Events: widget_opened, dates_selected, request_sent, enquiry_sent. They never carry guest personal
 * data. No tracking script or cookie is added inside the widget: tracking runs on this page, under
 * this page's own consent settings (Consent Mode).
 *
 * Request source (only after the visitor's marketing consent on this page):
 *   CamperFlow.consent(true)   call from the cookie banner once marketing consent is given (or set
 *                              window.camperflowConsent = true before this script loads). The ad-click
 *                              ids (gclid, gbraid, wbraid, fbclid) and utm_* values in this page's
 *                              address are then kept for the visit (sessionStorage of this page) and
 *                              passed to the widget, which sends them with a booking request.
 *   CamperFlow.consent(false)  forgets them. Without consent nothing is read or kept.
 *
 * Several widgets on one page work. The script only reacts to messages from the CamperFlow
 * origin and from its own iframes. Plain DOM, no dependencies; it sends nothing anywhere itself.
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
  if (attr('view') === 'voucher') params.push('view=voucher');
  var src = origin + '/' + lang + '/widget/' + company + (params.length ? '?' + params.join('&') : '');

  // ── Analytics forwarding (opt-in per embed) ────────────────────────────────
  var analytics = ['datalayer', 'gtag'].indexOf(attr('analytics').toLowerCase()) >= 0 ? attr('analytics').toLowerCase() : '';
  var adsConversion = /^AW-\d{4,20}\/[A-Za-z0-9_-]{1,100}$/.test(attr('ads-conversion')) ? attr('ads-conversion') : '';
  var EVENTS = ['widget_opened', 'dates_selected', 'request_sent', 'enquiry_sent', 'search_done'];
  var myFrames = [];

  // ── Request source, after consent (one shared API for every widget on the page) ──
  var ATTR_KEYS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  var STORE = 'camperflow_attribution';
  if (window.camperflowConsent === true && window.__camperflowConsent === undefined) window.__camperflowConsent = true;
  function attribution() {
    if (window.__camperflowConsent !== true) return null;
    var out = {}, n = 0, k, v, i;
    try {
      var saved = JSON.parse(window.sessionStorage.getItem(STORE) || '{}') || {};
      for (i = 0; i < ATTR_KEYS.length; i++) { k = ATTR_KEYS[i]; if (typeof saved[k] === 'string' && saved[k].length <= 200) { out[k] = saved[k]; n++; } }
    } catch (e) { /* storage blocked: use this page's address only */ }
    try {
      var p = new URLSearchParams(window.location.search);
      var landed = false;
      for (i = 0; i < ATTR_KEYS.length; i++) { if (p.get(ATTR_KEYS[i])) landed = true; }
      if (landed) { out = {}; n = 0; } // a new ad click or campaign replaces the earlier one
      for (i = 0; i < ATTR_KEYS.length; i++) { k = ATTR_KEYS[i]; v = p.get(k); if (v && v.length <= 200) { out[k] = v; n++; } }
    } catch (e) { /* old browser */ }
    if (!n) return null;
    try { window.sessionStorage.setItem(STORE, JSON.stringify(out)); } catch (e) { /* storage blocked */ }
    return out;
  }
  window.CamperFlow = window.CamperFlow || {};
  if (typeof window.CamperFlow.consent !== 'function') {
    window.CamperFlow.consent = function (granted) {
      window.__camperflowConsent = granted === true;
      if (!window.__camperflowConsent) { try { window.sessionStorage.removeItem(STORE); } catch (e) { /* nothing kept */ } return; }
      var a = attribution();
      if (!a) return;
      var frames = document.querySelectorAll('iframe[data-camperflow-widget]');
      for (var i = 0; i < frames.length; i++) {
        try { frames[i].contentWindow.postMessage({ type: 'camperflow-attribution', attribution: a }, frames[i].getAttribute('data-cf-origin')); } catch (e) { /* frame gone */ }
      }
    };
  }
  if (window.__camperflowConsent === true) attribution(); // keep the landing page's values for the visit

  window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || d.type !== 'camperflow-widget-event' || e.origin !== origin || EVENTS.indexOf(d.event) < 0) return;
      var mine = false;
      for (var i = 0; i < myFrames.length; i++) if (myFrames[i].contentWindow === e.source) mine = true;
      if (!mine) return;
      // The widget just opened: give it the request source if the visitor consented.
      if (d.event === 'widget_opened') {
        var a = attribution();
        if (a) { try { e.source.postMessage({ type: 'camperflow-attribution', attribution: a }, origin); } catch (err) { /* frame gone */ } }
      }
      if (!analytics && !adsConversion) return;
      var str = function (v, re) { return typeof v === 'string' && re.test(v) ? v : undefined; };
      var vehicle = str(d.vehicleId, UUID);
      var from = str(d.from, /^\d{4}-\d{2}-\d{2}$/);
      var to = str(d.to, /^\d{4}-\d{2}-\d{2}$/);
      var nights = typeof d.nights === 'number' && d.nights > 0 ? d.nights : undefined;
      var currency = str(d.currency, /^[A-Z]{3}$/);
      var value = currency && typeof d.value === 'number' && isFinite(d.value) && d.value >= 0 ? d.value : undefined;
      if (value === undefined) currency = undefined;
      var name = 'camperflow_' + d.event;
      var gtag = typeof window.gtag === 'function' ? window.gtag : null;
      try {
        if (analytics === 'datalayer') {
          // Every key is set on every push, so values from an earlier step never linger in Tag Manager.
          window.dataLayer = window.dataLayer || [];
          window.dataLayer.push({ event: name, camperflow_vehicle: vehicle, camperflow_from: from, camperflow_to: to,
            camperflow_nights: nights, camperflow_value: value, camperflow_currency: currency });
        } else if (analytics === 'gtag' && gtag) {
          var p = {};
          if (vehicle) p.vehicle_id = vehicle;
          if (from) p.from_date = from;
          if (to) p.to_date = to;
          if (nights) p.nights = nights;
          if (value !== undefined) { p.value = value; p.currency = currency; }
          gtag('event', name, p);
        }
        if (adsConversion && d.event === 'request_sent' && gtag) {
          var c = { send_to: adsConversion };
          if (value !== undefined) { c.value = value; c.currency = currency; }
          gtag('event', 'conversion', c);
        }
      } catch (e) { /* the page's analytics failed: never break the widget */ }
  });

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
    // 2026-12-26: the frame is as tall as the widget, so the page scrolls, not the widget. A link
    // inside it ("See details", "Back to dates") asks the page to scroll to a point in the frame.
    window.addEventListener('message', function (e) {
      if (!e.data || e.data.type !== 'camperflow-widget-scroll') return;
      var frames = document.querySelectorAll('iframe[data-camperflow-widget="inline"]');
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (f.contentWindow === e.source && f.getAttribute('data-cf-origin') === e.origin) {
          var top = Number(e.data.top);
          if (!(top >= 0 && top < 20000)) return;
          var y = f.getBoundingClientRect().top + window.pageYOffset + top - 16;
          var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          try { window.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' }); } catch (err) { window.scrollTo(0, Math.max(0, y)); }
          try { e.source.postMessage({ type: 'camperflow-widget-scroll-ack' }, e.origin); } catch (err) { /* frame gone */ }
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
    myFrames.push(f);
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
