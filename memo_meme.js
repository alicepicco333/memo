/* ══════════════════════════════════════════════════════════════════════════
   memo_meme.js — site-wide meme touches (loaded on every page)
   · "Random meme" button in the navbar → a meme card with its name and
     properties on white, plus Another / Open
   · Caption banners: page titles become white Impact "top text" over a strip
     of real memes from the corpus
   Reads memes_lite.json (a small index built by build_memes_lite.py).
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var CDN = 'https://i.kym-cdn.com/';
  var memesPromise = null;
  var BANNER_SELECTOR = [
    '#viz-opener h1',            // written as a banner in visualizations.html: only its strip is filled
    '#page-about .page-inner > h1',
    '#page-dataset .page-inner > h1',
    '.th-title h1',
    '.editor-title'
  ].join(',');

  function loadMemes() {
    if (!memesPromise) {
      memesPromise = fetch('memes_lite.json')
        .then(function(r) { return r.ok ? r.json() : []; })
        .catch(function() { return []; });
    }
    return memesPromise;
  }
  function imgUrl(m) { return /^https?:/.test(m.i) ? m.i : CDN + m.i; }
  function nameOf(slug) {
    // some slugs keep the URL encoding of their title: decode it, and leave out emoji
    var s = String(slug || '').replace(/^_+/, '');
    try { s = decodeURIComponent(s); } catch (e) { /* not encoded: keep as is */ }
    s = s.replace(/[\p{Extended_Pictographic}‍️]/gu, '');
    return s.split('-').filter(Boolean).map(function(w) {
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pick(list, n) {
    var out = [], used = {};
    while (out.length < Math.min(n, list.length)) {
      var k = Math.floor(Math.random() * list.length);
      if (used[k]) continue;
      used[k] = 1;
      out.push(list[k]);
    }
    return out;
  }
  function memeHref(slug) {
    var onViz = /visualizations(\.html)?$/.test(location.pathname);
    return (onViz ? '' : 'visualizations.html') + '#meme/' + encodeURIComponent(slug);
  }

  /* ── Random meme card ─────────────────────────────────────────────────── */
  var card, btn, pool = null, current = null;

  function buildButton() {
    var nav = document.querySelector('.topnav');
    if (!nav || nav.querySelector('.rm-btn')) return;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rm-btn';
    btn.setAttribute('aria-label', 'Random meme');   // the label is hidden on narrow screens, the name stays
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'rm-card');
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/>' +
      '<circle cx="8" cy="8" r="1.4"/><circle cx="16" cy="8" r="1.4"/><circle cx="12" cy="12" r="1.4"/>' +
      '<circle cx="8" cy="16" r="1.4"/><circle cx="16" cy="16" r="1.4"/></svg><span>Random meme</span>';
    btn.addEventListener('click', function() { card && card.classList.contains('open') ? closeCard() : openCard(); });
    nav.appendChild(btn);
    // phones: the links scroll inside the bar; bring the current page's into view
    var links = nav.querySelector('.topnav-links');
    function showCurrent() {
      var on = links.querySelector('.active');
      if (on) links.scrollLeft = on.offsetLeft - links.offsetLeft - 8;
    }
    showCurrent();
    new MutationObserver(showCurrent).observe(links, { subtree: true, attributeFilter: ['class'] });

    // the links go away on the way down and come back after a short way up (meme_viz.css, .nav-away)
    var root = document.documentElement, scroller = null, last = 0, up = 0;
    document.addEventListener('scroll', function(e) {
      var el = e.target === document ? document.scrollingElement : e.target;
      if (e.target !== document && !el.classList.contains('page')) return;      // a list inside the page
      var y = Math.max(0, Math.min(el.scrollTop, el.scrollHeight - el.clientHeight));
      if (el !== scroller) { scroller = el; last = 0; }
      var by = y - last;
      last = y;
      up = by < 0 ? up - by : 0;
      if (y < 80 || up > 24) root.classList.remove('nav-away');
      else if (by > 0 && btn.getAttribute('aria-expanded') !== 'true') root.classList.add('nav-away');
    }, { capture: true, passive: true });
    window.addEventListener('hashchange', function() { root.classList.remove('nav-away'); });

    // the doge turns once when clicked, then goes home; on the home page it goes back to the top
    var doge = document.querySelector('.topnav-brand');
    doge.addEventListener('click', function(e) {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;      // a new tab or window, as usual
      var home = doge.hasAttribute('aria-current');
      var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (calm && !home) return;
      e.preventDefault();
      if (home) window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
      if (calm || doge.dataset.turning) return;
      doge.dataset.turning = '1';
      doge.firstElementChild.animate({ rotate: ['0deg', '360deg'] }, { duration: 500, easing: 'cubic-bezier(.45, 0, .2, 1)' });
      setTimeout(function() {
        delete doge.dataset.turning;
        if (!home) location.href = doge.href;
      }, 480);
    });

    card = document.createElement('div');
    card.className = 'rm-card';
    card.id = 'rm-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Random meme');
    card.innerHTML =
      '<div class="rm-figure"><img alt="" id="rm-img"/></div>' +
      '<p class="rm-name" id="rm-name"></p>' +
      '<div class="rm-meta" id="rm-meta"></div>' +
      '<div class="rm-actions"><button type="button" class="rm-again">Another one</button>' +
      '<a class="rm-open" id="rm-open" href="#">Open entry →</a></div>';
    document.body.appendChild(card);
    card.querySelector('.rm-again').addEventListener('click', showRandom);
    card.querySelector('#rm-open').addEventListener('click', closeCard);
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') closeCard(); });
    document.addEventListener('click', function(e) {
      if (!card.classList.contains('open')) return;
      if (card.contains(e.target) || btn.contains(e.target)) return;
      closeCard();
    });
  }

  function openCard() {
    card.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    showRandom();
  }
  function closeCard() {
    if (!card) return;
    card.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  }
  function showRandom() {
    card.classList.add('loading');
    loadMemes().then(function(list) {
      if (!pool) pool = list.filter(function(m) { return m.v > 20000; });  // the recognisable ones
      if (!pool.length) pool = list;
      if (!pool.length) return;
      var m;
      do { m = pool[Math.floor(Math.random() * pool.length)]; } while (pool.length > 1 && m === current);
      current = m;
      var pigments = ['--blue', '--amber', '--plum', '--green', '--teal'];
      card.style.setProperty('--c', 'var(' + pigments[Math.floor(Math.random() * pigments.length)] + ')');
      var img = document.getElementById('rm-img');
      img.onload = function() { card.classList.remove('loading'); };
      img.onerror = function() { card.classList.remove('loading'); };
      img.src = imgUrl(m);
      img.alt = nameOf(m.s);
      document.getElementById('rm-name').textContent = nameOf(m.s);
      document.getElementById('rm-meta').innerHTML =
        [['hasFormat', m.f], ['created', m.y], ['hasImageType', m.t], ['views', m.v ? Number(m.v).toLocaleString('en') : null]]
          .filter(function(x) { return x[1]; }).map(function(x) { return '<span>' + x[0] + ' ' + esc(String(x[1])) + '</span>'; }).join('');
      document.getElementById('rm-open').href = memeHref(m.s);
    });
  }

  /* ── Caption banners ──────────────────────────────────────────────────── */
  function fillStrip(strip) {
    strip.setAttribute('data-filled', '');
    loadMemes().then(function(list) {
      var pics = list.filter(function(m) { return !m.a && m.v > 5000; });
      pick(pics.length ? pics : list, 14).forEach(function(m) {
        var img = document.createElement('img');
        img.src = 'img/wall/m-' + String(m.s).toLowerCase().replace(/[^a-z0-9_-]/g, '_') + '.webp';   // the small local copy
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.onerror = function() { img.remove(); };
        strip.appendChild(img);
      });
    });
  }

  function decorate(root) {
    var titles = (root || document).querySelectorAll ? (root || document).querySelectorAll(BANNER_SELECTOR) : [];
    Array.prototype.forEach.call(titles, function(h) {
      var banner = h.closest('.meme-banner');
      if (banner) {
        // a banner already in the page's markup (the visualizations opener): fill its strip once
        var own = banner.querySelector('.meme-banner-strip');
        if (own && !own.hasAttribute('data-filled')) fillStrip(own);
        return;
      }
      var wrap = document.createElement('div');
      wrap.className = 'meme-banner';
      var strip = document.createElement('div');
      strip.className = 'meme-banner-strip';
      strip.setAttribute('aria-hidden', 'true');
      h.parentNode.insertBefore(wrap, h);
      wrap.appendChild(strip);
      wrap.appendChild(h);
      h.classList.add('meme-caption');
      fillStrip(strip);
    });
  }

  function init() {
    buildButton();
    decorate(document);
    // the About title is rendered later by meme_viz.js
    if ('MutationObserver' in window) {
      var queued = false;
      new MutationObserver(function() {
        if (queued) return;
        queued = true;
        requestAnimationFrame(function() { queued = false; decorate(document); });
      }).observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
