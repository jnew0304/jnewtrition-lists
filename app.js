/*
 * J.Newtrition tap-to-check grocery list.
 *
 * Two kinds of link:
 *   long   "#v1." + base64url(raw DEFLATE(JSON)): the whole list travels in the link (PDF buttons use these).
 *   short  "#K7mQ2xPa9L": a 10-character code the page looks up in the grocery link store, J.Newtrition's own
 *          Google Apps Script (tools/grocery-link/apps-script/Code.gs). Chat messages use these. The page keeps
 *          a copy of each list it opened, so it opens again with no signal in the store.
 * Browsers never send the #fragment to this site. Ticks are saved in this phone's localStorage, one entry per
 * list, keyed by the list itself, so a long and a short link to the same list share their check marks.
 *
 * JSON (compact keys, made by tools/grocery-link/grocery_link.py):
 *   n  first name           w  week label          t  title (optional)
 *   s  [[aisle, [[name, amount, swap?], ...]], ...]
 *   p  [[name, amount?], ...]   "Check your pantry" items
 *   f  footer note (optional)
 */
(function (root) {
  'use strict';

  var isNode = typeof module !== 'undefined' && module.exports;
  var Inflate = isNode ? require('./inflate.js') : root.JNInflate;

  // Same numbers as LIMITS in tools/grocery-link/grocery_link.py (items has headroom here).
  var LIMITS = { name: 160, amount: 220, swap: 160, aisle: 60, n: 40, w: 40, t: 40, f: 300, sections: 30, items: 400 };

  // The grocery link store's web app (STORE in grocery_link.py and the coach skill's make_list.py match it).
  var STORE = 'https://script.google.com/macros/s/AKfycbywz35_CWEEeW7sULhBoHG2fgGvSvEYcpLBW6jvazYs2P1cywfacS_-frWCIiycAeuN/exec';
  var CODE_RE = /^[A-Za-z][A-Za-z0-9]{9}$/;

  function b64urlToBytes(s) {
    if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('bad characters');
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }

  function clip(v, max) {
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  }

  // Turn the decoded JSON into a clean, size-limited list. Anything odd is dropped, never shown raw.
  function clean(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a list');
    var list = { n: clip(raw.n, LIMITS.n), w: clip(raw.w, LIMITS.w), t: clip(raw.t, LIMITS.t), f: clip(raw.f, LIMITS.f), s: [], p: [] };
    var count = 0;
    (Array.isArray(raw.s) ? raw.s : []).slice(0, LIMITS.sections).forEach(function (sec) {
      if (!Array.isArray(sec) || !Array.isArray(sec[1])) return;
      var items = [];
      sec[1].forEach(function (it) {
        if (!Array.isArray(it) || count >= LIMITS.items) return;
        var name = clip(it[0], LIMITS.name);
        if (!name) return;
        items.push([name, clip(it[1], LIMITS.amount), clip(it[2], LIMITS.swap)]);
        count++;
      });
      if (items.length) list.s.push([clip(sec[0], LIMITS.aisle) || 'Other', items]);
    });
    (Array.isArray(raw.p) ? raw.p : []).forEach(function (it) {
      if (!Array.isArray(it) || count >= LIMITS.items) return;
      var name = clip(it[0], LIMITS.name);
      if (!name) return;
      list.p.push([name, clip(it[1], LIMITS.amount), '']);
      count++;
    });
    if (!count) throw new Error('empty list');
    return list;
  }

  // A list's JSON text -> { key, list }. The key comes from the list itself, so the long and the short link
  // to the same list share their check marks.
  function fromText(json) {
    if (typeof json !== 'string') throw new Error('not a list');
    return { key: 'jnl:' + fnv1a(json), list: clean(JSON.parse(json)) };
  }

  // "#v1.<payload>" -> { key, list }      "#<10-character code>" -> { code }
  function parse(hash) {
    var h = String(hash || '').replace(/^#/, '');
    if (CODE_RE.test(h)) return { code: h };
    var dot = h.indexOf('.');
    if (dot < 1) throw new Error('no list in link');
    var version = h.slice(0, dot), payload = h.slice(dot + 1);
    if (version !== 'v1') throw new Error('unknown version');
    return fromText(utf8(Inflate.inflateRaw(b64urlToBytes(payload))));
  }

  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  }

  if (isNode) {
    module.exports = { parse: parse, clean: clean, fnv1a: fnv1a, fromText: fromText, STORE: STORE };
    return;
  }
  root.JNList = { parse: parse };

  // ---------- page ----------

  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode: ticks last for this visit */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function $(id) { return document.getElementById(id); }

  // Keep the 15 most recent entries of a kind (check marks in 'jnl:index', copies of short-link lists in
  // 'jnl:texts') and drop older ones.
  function remember(key, index) {
    index = index || 'jnl:index';
    var idx = store.get(index) || [];
    idx = idx.filter(function (k) { return k !== key; });
    idx.unshift(key);
    idx.slice(15).forEach(store.del);
    store.set(index, idx.slice(0, 15));
  }

  function showMessage(title, text) {
    $('bar').hidden = true;
    $('who').textContent = '';
    var box = el('div', 'msg');
    box.appendChild(el('p', 'msg-title', title));
    box.appendChild(el('p', 'msg-text', text));
    $('list').textContent = '';
    $('list').appendChild(box);
  }

  function start() {
    if (!location.hash || location.hash.length < 4) {
      showMessage('Your list lives in your link', 'Open your grocery list from the link your coach sent you in the J.Newtrition app.');
      return;
    }
    var parsed;
    try {
      parsed = parse(location.hash);
    } catch (e) {
      showMessage('This link looks incomplete', 'Ask your coach to send your grocery list link again.');
      return;
    }
    if (parsed.code) openCode(parsed.code);
    else show(parsed);
  }

  // Short link: the list's JSON text from the store, or this phone's copy from an earlier visit.
  function fetchList(code) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
    return fetch(STORE + '?code=' + encodeURIComponent(code), {
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('store ' + res.status);
      return res.json();
    }).then(function (data) {
      clearTimeout(timer);
      if (!data || data.ok !== true || typeof data.list !== 'string') {
        var err = new Error((data && data.error) || 'not found');
        err.missing = true;
        throw err;
      }
      return data.list;
    }, function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  function openCode(code) {
    var textKey = 'jnl:text:' + code;
    var copy = store.get(textKey);
    if (typeof copy === 'string') {
      try {
        var mine = fromText(copy);
        remember(textKey, 'jnl:texts');
        show(mine);
        return;
      } catch (e) {
        store.del(textKey);
      }
    }
    fetchList(code).then(function (json) {
      var parsed;
      try {
        parsed = fromText(json);
      } catch (e) {
        e.bad = true;
        throw e;
      }
      store.set(textKey, json);
      remember(textKey, 'jnl:texts');
      show(parsed);
    }).catch(function (e) {
      if (e && e.bad) showMessage('This link looks incomplete', 'Ask your coach to send your grocery list link again.');
      else if (e && e.missing) showMessage("We can't find this list", 'Ask your coach to send your grocery list link again.');
      else showMessage('No signal right now', 'Open this link again once you have signal. After that it opens in the store even without signal.');
    });
  }

  function show(parsed) {
    var list = parsed.list, key = parsed.key;
    var saved = store.get(key) || {};
    var checked = {};
    (saved.c || []).forEach(function (id) { checked[id] = true; });
    var hide = !!saved.h;

    document.title = (list.n ? list.n + "'s " : '') + (list.t || 'Grocery List') + ' | J.Newtrition';
    $('title').textContent = list.t || 'Grocery List';
    $('who').textContent = [list.n, list.w].filter(Boolean).join('  \u00b7  ');
    $('note').textContent = list.f || 'Exact portions and recipes are in the J.Newtrition app.';
    remember(key);

    var rows = [], sections = [];
    var wrap = $('list');
    wrap.textContent = '';

    function addSection(title, sub, items, prefix) {
      var sec = el('section');
      var h = el('h2');
      h.appendChild(el('span', '', title));
      var cnt = el('span', 'count');
      h.appendChild(cnt);
      sec.appendChild(h);
      if (sub) sec.appendChild(el('p', 'sub', sub));
      var mine = [];
      items.forEach(function (it, i) {
        var id = prefix + '.' + i;
        var b = el('button', 'item');
        b.type = 'button';
        var box = el('span', 'box');
        box.setAttribute('aria-hidden', 'true');
        b.appendChild(box);
        var txt = el('span', 'txt');
        txt.appendChild(el('span', 'name', it[0]));
        if (it[1]) txt.appendChild(el('span', 'amt', it[1]));
        if (it[2]) txt.appendChild(el('span', 'swap', 'Swap: ' + it[2]));
        b.appendChild(txt);
        var row = { id: id, btn: b };
        b.addEventListener('click', function () { toggle(row); });
        rows.push(row);
        mine.push(row);
        sec.appendChild(b);
      });
      sections.push({ el: sec, count: cnt, rows: mine });
      wrap.appendChild(sec);
    }

    list.s.forEach(function (sec, si) { addSection(sec[0], '', sec[1], 's' + si); });
    if (list.p.length) {
      addSection('Check your pantry', 'Already have it? Tap it off. Out of it? Grab it at the store.', list.p, 'p');
    }

    var done = el('p', 'done', "That's everything on the list \ud83d\ude4c\ud83c\udffc");
    done.hidden = true;
    wrap.appendChild(done);

    function save() {
      store.set(key, { c: Object.keys(checked), h: hide ? 1 : 0, t: Date.now() });
    }

    function paint(row) {
      var on = !!checked[row.id];
      row.btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      row.btn.classList.toggle('gone', hide && on);
    }

    function totals() {
      var n = 0;
      rows.forEach(function (r) { if (checked[r.id]) n++; });
      $('progress').textContent = n + ' of ' + rows.length + ' checked off';
      $('fill').style.transform = 'scaleX(' + (rows.length ? n / rows.length : 0) + ')';
      sections.forEach(function (s) {
        var k = 0;
        s.rows.forEach(function (r) { if (checked[r.id]) k++; });
        s.count.textContent = k + '/' + s.rows.length;
        s.el.classList.toggle('complete', k === s.rows.length);
      });
      done.hidden = n !== rows.length;
      $('hide').textContent = hide ? 'Show checked' : 'Hide checked';
      $('hide').setAttribute('aria-pressed', hide ? 'true' : 'false');
    }

    function toggle(row) {
      if (checked[row.id]) delete checked[row.id];
      else checked[row.id] = true;
      row.btn.setAttribute('aria-pressed', checked[row.id] ? 'true' : 'false');
      if (hide && checked[row.id]) {
        setTimeout(function () { paint(row); }, 450); // let them see the tick first
      } else {
        paint(row);
      }
      save();
      totals();
    }

    $('hide').addEventListener('click', function () {
      hide = !hide;
      rows.forEach(paint);
      save();
      totals();
    });

    $('reset').addEventListener('click', function () {
      if (!window.confirm('Clear every check mark on this list?')) return;
      checked = {};
      rows.forEach(paint);
      save();
      totals();
      window.scrollTo(0, 0);
    });

    rows.forEach(paint);
    totals();
    $('bar').hidden = false;
  }

  window.addEventListener('hashchange', function () { location.reload(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline copy is a bonus */ });
    });
  }
})(typeof self !== 'undefined' ? self : this);
