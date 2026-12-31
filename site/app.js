/* ============================================================
   For Gold & Glory - single-page reader
   Static SPA: loads data/{meta,index,pages}.json, renders a
   collapsible TOC, instant index search with in-text match
   highlighting, hash routing (#/page/N#anchor), dark mode.
   ============================================================ */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  var state = {
    meta: null,
    entries: [],          // [{t,l,p,id,c,s}]
    pages: [],            // [htmlString] indexed by pdf page - 1
    entryById: {},
    rendered: {},         // pdfPage -> true once DOM block exists
    current: 1,           // current top visible pdf page
    activeId: null
  };

  /* ---------------- utilities ---------------- */

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function debounce(fn, ms) {
    var t; return function () {
      var a = arguments, self = this;
      clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms);
    };
  }

  /* ---------------- hash routing ---------------- */

  // #/page/12             -> jump to pdf page 12
  // #/page/12#section-id  -> jump to page then anchor
  // #section-id           -> resolve via index, then jump
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    if (!h) return null;
    var m = h.match(/^page\/(\d+)(?:[#/](.+))?$/);
    if (m) return { page: +m[1], anchor: m[2] || null };
    return { anchor: decodeURIComponent(h) };
  }

  function gotoEntry(e, pushHash) {
    ensurePageRendered(e.p);
    if (pushHash !== false) {
      history.replaceState(null, '', '#/page/' + e.p + '#' + e.id);
    }
    requestAnimationFrame(function () {
      var el = document.getElementById(e.id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setActiveToc(e.id);
    });
  }

  function gotoPage(n, pushHash) {
    n = Math.max(1, Math.min(state.meta.npages, n));
    ensurePageRendered(n);
    if (pushHash !== false) history.replaceState(null, '', '#/page/' + n);
    var block = pageBlock(n);
    if (block) {
      var y = block.getBoundingClientRect().top + window.scrollY - headerOffset() - 6;
      window.scrollTo({ top: y, behavior: 'auto' });
    }
  }

  function headerOffset() { return $('.masthead').offsetHeight || 64; }

  function handleHash() {
    var r = parseHash();
    if (!r) return;
    if (r.anchor && state.entryById[r.anchor]) {
      gotoEntry(state.entryById[r.anchor], false);
    } else if (r.page) {
      gotoPage(r.page, false);
      if (r.anchor) {
        var el = document.getElementById(r.anchor);
        if (el) el.scrollIntoView({ block: 'start' });
      }
    } else if (r.anchor) {
      var target = document.getElementById(r.anchor);
      if (target) target.scrollIntoView({ block: 'start' });
    }
  }

  /* ---------------- rendering ---------------- */

  function pageBlock(n) { return document.getElementById('pg-' + n); }

  function makeBlock(i) {
    var div = document.createElement('div');
    div.className = 'page-block';
    div.id = 'pg-' + i;
    var folio = i - state.meta.offset;
    var label = folio >= 1 ? 'Book Page ' + folio : 'Front Matter';
    div.innerHTML =
      '<div class="page-rule"><span class="folio">' + label + '</span>' +
      '<span>PDF ' + i + ' / ' + state.meta.npages + '</span></div>' +
      state.pages[i - 1];
    return div;
  }

  function ensurePageRendered(n) {
    var host = $('#pages');
    // Render the target page plus one neighbor on each side so that
    // anchors near page breaks and scrolling feel continuous.
    for (var i = Math.max(1, n - 1); i <= Math.min(state.meta.npages, n + 1); i++) {
      if (state.rendered[i]) continue;
      insertBlock(makeBlock(i));
      state.rendered[i] = true;
    }
  }

  // Insert a page block keeping #pages sorted by page number, without
  // re-appending existing nodes (that would break scroll position).
  function insertBlock(block) {
    var host = $('#pages');
    var num = +block.id.slice(3);
    var sib = host.firstElementChild;
    while (sib && +sib.id.slice(3) < num) sib = sib.nextElementSibling;
    host.insertBefore(block, sib || null);
  }

  /* ---------------- TOC ---------------- */

  function buildToc() {
    var groups = {}; var cur = null;
    state.entries.forEach(function (e) {
      if (e.l === 0) { cur = e.id; groups[cur] = []; return; }
      if (cur) groups[cur].push(e);
    });

    var out = ''; var n = 0;
    state.entries.filter(function (e) { return e.l === 0; }).forEach(function (ch) {
      n++;
      var kids = groups[ch.id] || [];
      out += '<div class="toc-chapter" data-id="' + ch.id + '">' +
        '<button class="toc-h" aria-expanded="false" data-goto="' + ch.id + '">' +
        '<span class="num">' + n + '</span>' +
        '<span class="name">' + esc(ch.t) + '</span>' +
        '<span class="caret">\u25B8</span></button>';
      out += '<ul class="toc-sub">';
      out += '<li><a href="#' + ch.id + '" data-goto="' + ch.id + '">' +
        '<span class="pg">' + (ch.p - state.meta.offset) + '</span>' +
        '<em>Begin chapter</em></a></li>';
      kids.forEach(function (e) {
        out += '<li><a href="#' + e.id + '" data-goto="' + e.id + '"' +
          (e.l === 2 ? ' class="lvl2"' : '') + '>' +
          '<span class="pg">' + (e.p - state.meta.offset) + '</span>' +
          esc(e.t) + '</a></li>';
      });
      out += '</ul></div>';
    });
    $('#toc').innerHTML = out;

    $('#toc').addEventListener('click', function (ev) {
      var head = ev.target.closest('.toc-h');
      if (head) {
        var chap = head.parentElement;
        var open = chap.classList.toggle('open');
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        var gid = head.getAttribute('data-goto');
        if (gid && state.entryById[gid]) gotoEntry(state.entryById[gid]);
        closeDrawerIfMobile();
        return;
      }
      var link = ev.target.closest('a[data-goto]');
      if (link) {
        ev.preventDefault();
        var e = state.entryById[link.getAttribute('data-goto')];
        if (e) { gotoEntry(e); closeDrawerIfMobile(); }
      }
    });
  }

  function setActiveToc(id) {
    state.activeId = id;
    document.querySelectorAll('.toc-sub a.active').forEach(function (a) {
      a.classList.remove('active');
    });
    var link = document.querySelector('.toc-sub a[data-goto="' + id + '"]');
    if (link) {
      link.classList.add('active');
      var chap = link.closest('.toc-chapter');
      if (chap && !chap.classList.contains('open')) {
        chap.classList.add('open');
        var btn = chap.querySelector('.toc-h');
        if (btn) btn.setAttribute('aria-expanded', 'true');
      }
    }
  }

  function closeDrawerIfMobile() {
    if (window.innerWidth <= 900) setDrawer(false);
  }

  function setDrawer(open) {
    document.body.classList.toggle('nav-open', open);
    $('#scrim').hidden = !open;
    $('#btn-menu').setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  /* ---------------- search ---------------- */

  function scoreEntry(e, tokens) {
    var title = e.t.toLowerCase(), hay = (e.s || '').toLowerCase(),
        chap = (e.c || '').toLowerCase();
    var score = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      var ti = title.indexOf(tk);
      var hi = hay.indexOf(tk);
      var ci = chap.indexOf(tk);
      if (ti < 0 && hi < 0 && ci < 0) return 0;   // all tokens must match
      if (ti === 0) score += 60;
      else if (ti > 0) score += 30;
      if (title === tk) score += 50;
      if (hi === 0) score += 15;
      else if (hi > 0) score += 8;
      if (ci >= 0) score += 5;
    }
    score += (2 - e.l) * 4;   // prefer chapters on ties
    return score;
  }

  function highlight(text, tokens) {
    var out = esc(text);
    tokens.slice().sort(function (a, b) { return b.length - a.length; })
      .forEach(function (tk) {
        var re = new RegExp('(' + escRe(esc(tk)) + ')', 'ig');
        out = out.replace(re, '\u0001$1\u0002');
      });
    return out.replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
  }

  var selIndex = -1, lastTokens = [];

  function runSearch(q) {
    var box = $('#search-results');
    $('#search-clear').hidden = !q;
    if (!q.trim()) { box.hidden = true; box.innerHTML = ''; selIndex = -1; return; }
    var tokens = q.toLowerCase().split(/\s+/).filter(Boolean);

    var hits = [];
    state.entries.forEach(function (e) {
      var s = scoreEntry(e, tokens);
      if (s > 0) hits.push([s, e]);
    });
    hits.sort(function (a, b) { return b[0] - a[0] || a[1].p - b[1].p; });

    var html = '';
    if (hits.length) {
      html += '<div class="sr-head">' + hits.length + ' indexed section' +
        (hits.length === 1 ? '' : 's') + '</div>';
      hits.slice(0, 40).forEach(function (h, i) {
        var e = h[1];
        html += '<button class="sr-item" role="option" data-idx="' + i +
          '" data-id="' + e.id + '">' +
          '<div class="sr-title"><span>' + highlight(e.t, tokens) +
          '</span><span class="pg">p. ' + (e.p - state.meta.offset) + '</span></div>' +
          (e.c ? '<div class="sr-chapter">' + esc(e.c) + '</div>' : '') +
          (e.s ? '<div class="sr-snippet">' + highlight(e.s.slice(0, 150), tokens) +
            (e.s.length > 150 ? '\u2026' : '') + '</div>' : '') +
          '</button>';
      });
    } else {
      html += '<div class="sr-empty">No indexed sections match \u201C' + esc(q) +
        '\u201D. Try fewer words.</div>';
    }
    box.innerHTML = html;
    box.hidden = false;
    selIndex = -1;
    lastTokens = tokens;
  }

  function moveSel(delta) {
    var items = document.querySelectorAll('#search-results .sr-item');
    if (!items.length) return;
    selIndex = (selIndex + delta + items.length + 1) % (items.length + 1);
    items.forEach(function (it, i) { it.classList.toggle('active', i === selIndex); });
    if (selIndex >= 0) items[selIndex].scrollIntoView({ block: 'nearest' });
  }

  function chooseSel() {
    var items = document.querySelectorAll('#search-results .sr-item');
    var pick = selIndex >= 0 ? items[selIndex] : items[0];
    if (!pick) return;
    var e = state.entryById[pick.getAttribute('data-id')];
    if (e) {
      gotoEntry(e);
      $('#search-results').hidden = true;
      $('#search-input').blur();
      highlightInPage(lastTokens);
    }
  }

  /* In-text highlighting of search terms within loaded pages */
  function clearMarks() {
    document.querySelectorAll('#pages mark.srch').forEach(function (m) {
      m.replaceWith(document.createTextNode(m.textContent));
    });
    var host = $('#pages');
    if (host) host.normalize();
  }

  function highlightInPage(tokens) {
    clearMarks();
    if (!tokens || !tokens.length) return;
    var re = new RegExp('(' + tokens.map(escRe).join('|') + ')', 'gi');
    var walker = document.createTreeWalker($('#pages'), NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var t = node.parentElement && node.parentElement.tagName;
        if (t === 'SCRIPT' || t === 'STYLE' || t === 'MARK') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      var v = node.nodeValue;
      re.lastIndex = 0;
      if (!re.test(v)) return;
      re.lastIndex = 0;
      var frag = document.createDocumentFragment(), last = 0, m;
      while ((m = re.exec(v))) {
        if (m.index > last) frag.appendChild(document.createTextNode(v.slice(last, m.index)));
        var mk = document.createElement('mark');
        mk.className = 'srch';
        mk.textContent = m[0];
        frag.appendChild(mk);
        last = m.index + m[0].length;
      }
      if (last < v.length) frag.appendChild(document.createTextNode(v.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
    var first = document.querySelector('#pages mark.srch');
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------------- infinite scroll / pager ---------------- */

  function lastRendered() {
    var ks = Object.keys(state.rendered).map(Number);
    return ks.length ? Math.max.apply(null, ks) : 0;
  }

  function onScroll() {
    var doc = document.documentElement;
    var nearBottom = window.innerHeight + window.scrollY >= doc.scrollHeight - 1400;
    if (nearBottom) ensurePageRendered(Math.min(state.meta.npages, lastRendered() + 2));

    var probe = headerOffset() + 40;
    var blocks = document.querySelectorAll('.page-block');
    var cur = 1;
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].getBoundingClientRect().top <= probe) cur = +blocks[i].id.slice(3);
      else break;
    }
    if (cur !== state.current) {
      state.current = cur;
      updatePager(cur);
      syncTocToPage(cur);
    }
  }

  function updatePager(cur) {
    var folio = Math.max(0, cur - state.meta.offset);
    $('#page-indicator').textContent =
      (folio >= 1 ? 'Book page ' + folio + ' \u00B7 ' : 'Front matter \u00B7 ') +
      'PDF ' + cur + ' / ' + state.meta.npages;
    $('#prev-page').disabled = cur <= 1;
    $('#next-page').disabled = cur >= state.meta.npages;
  }

  function syncTocToPage(page) {
    var best = null;
    state.entries.forEach(function (e) {
      if (e.p <= page && (!best || e.p > best.p)) best = e;
    });
    if (best) setActiveToc(best.id);
  }

  /* ---------------- theme ---------------- */

  function toggleTheme() {
    var html = document.documentElement;
    var next = html.dataset.theme === 'dark' ? 'light' : 'dark';
    html.dataset.theme = next;
    try { localStorage.setItem('fgg-theme', next); } catch (e) {}
  }

  /* ---------------- boot ---------------- */

  function loadJson(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + ' \u2192 HTTP ' + r.status);
      return r.json();
    });
  }

  function stepPage(d) {
    var n = Math.max(1, Math.min(state.meta.npages, state.current + d));
    gotoPage(n); clearMarks();
  }

  function wireUi() {
    $('#btn-theme').addEventListener('click', toggleTheme);
    $('#btn-menu').addEventListener('click', function () {
      setDrawer(!document.body.classList.contains('nav-open'));
    });
    $('#scrim').addEventListener('click', function () { setDrawer(false); });

    var input = $('#search-input');
    input.addEventListener('input', debounce(function () { runSearch(input.value); }, 120));
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); moveSel(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveSel(-1); }
      else if (ev.key === 'Enter') { ev.preventDefault(); chooseSel(); }
      else if (ev.key === 'Escape') {
        $('#search-results').hidden = true; clearMarks(); input.blur();
      }
    });
    $('#search-results').addEventListener('mousedown', function (ev) {
      var item = ev.target.closest('.sr-item');
      if (item) {
        ev.preventDefault();
        var e = state.entryById[item.getAttribute('data-id')];
        if (e) {
          gotoEntry(e);
          $('#search-results').hidden = true;
          highlightInPage(lastTokens);
        }
      }
    });
    $('#search-clear').addEventListener('click', function () {
      input.value = ''; runSearch(''); clearMarks(); input.focus();
    });

    $('#page-go').addEventListener('click', function () {
      var n = parseInt($('#page-input').value, 10);
      if (!isNaN(n)) { gotoPage(n); clearMarks(); }
    });
    $('#page-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') $('#page-go').click();
    });

    $('#prev-page').addEventListener('click', function () { stepPage(-1); });
    $('#next-page').addEventListener('click', function () { stepPage(1); });

    document.addEventListener('keydown', function (ev) {
      var tag = (ev.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || ev.target.isContentEditable;
      if (ev.key === '/' && !typing) { ev.preventDefault(); input.focus(); return; }
      if (typing) return;
      if (ev.key === 'Escape' && document.body.classList.contains('nav-open')) {
        setDrawer(false);
      } else if (ev.key === 'PageDown') { ev.preventDefault(); stepPage(1); }
      else if (ev.key === 'PageUp') { ev.preventDefault(); stepPage(-1); }
      else if (ev.altKey && ev.key === 'ArrowRight') { ev.preventDefault(); stepPage(1); }
      else if (ev.altKey && ev.key === 'ArrowLeft') { ev.preventDefault(); stepPage(-1); }
    });

    window.addEventListener('scroll', debounce(onScroll, 80), { passive: true });
    window.addEventListener('hashchange', handleHash);
    onScroll();
  }

  function boot() {
    Promise.all([
      loadJson('data/meta.json'),
      loadJson('data/index.json'),
      loadJson('data/pages.json')
    ]).then(function (res) {
      state.meta = res[0];
      state.entries = res[1];
      state.pages = res[2];
      state.entries.forEach(function (e) { state.entryById[e.id] = e; });

      buildToc();
      $('#page-input').max = state.meta.npages;

      var start = parseHash();
      if (start && start.anchor && state.entryById[start.anchor]) {
        gotoEntry(state.entryById[start.anchor], false);
      } else if (start && start.page) {
        gotoPage(start.page, false);
        if (start.anchor) {
          var el = document.getElementById(start.anchor);
          if (el) el.scrollIntoView({ block: 'start' });
        }
      } else {
        ensurePageRendered(1);
        window.scrollTo(0, 0);
      }
      state.current = 1;
      updatePager(1);
      wireUi();
    }).catch(function (err) {
      $('#reader').innerHTML = '<p class="fatal">Could not load book data: ' +
        esc(String(err.message || err)) + '. Serve this folder over HTTP ' +
        '(e.g. <code>python3 -m http.server</code>) and reload.</p>';
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else { boot(); }
})();
