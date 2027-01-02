/* ══════════════════════════════════════════════════════════════════════════
   title_graph.js: hovering the title on the home page shows one fact of the graph.
   One property and its value ("hasFormat Character") appear on the clear paper by the
   button, with thin lines down to the fallen cutouts that share it (memes_lite.json).
   Each hover shows another fact. On touch screens a tap shows one and the next tap
   changes it; a tap anywhere else puts it away.
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var hero = document.querySelector('.home-hero .hero-content');
  var title = document.querySelector('.home-hero .hero-title');
  var cta = document.querySelector('.home-hero .hero-cta');
  var tagline = document.querySelector('.home-hero .hero-tagline');
  var pile = document.getElementById('pile');
  if (!hero || !title || !cta || !pile) return;

  var TAN = '#9c8b73', INK = '#141414', PAPER = '#f7f5f0';
  var GROW = 700, SHRINK = 220;
  var FONT = 14;
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var canvas = document.createElement('canvas');
  canvas.className = 'title-graph';
  canvas.setAttribute('aria-hidden', 'true');
  hero.insertBefore(canvas, hero.firstChild);
  var ctx = canvas.getContext('2d');
  var mono = getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace';

  var facts = null, seen = {}, fact0 = '', fact = null, next = null;
  var W = 0, H = 0, on = false, t = 0, last = 0, frame = 0;

  function load() {
    if (!facts) facts = fetch('memes_lite.json').then(function(r) { return r.json(); }).then(function(rows) {
      var by = {};
      rows.forEach(function(m) { by['meme:' + m.s] = { hasFormat: m.f, created: m.y }; });
      return by;
    });
    return facts;
  }
  function spots() { return window.memoPile ? window.memoPile.spots() : []; }

  // the facts that two to seven different cutouts on the floor share; one not shown yet, at random
  function choose(by) {
    var found = {};
    spots().forEach(function(s) {
      var m = by[s.key] || {};
      Object.keys(m).forEach(function(p) {
        if (!m[p] || m[p] === 'Unknown') return;
        var id = p + ' ' + m[p], f = found[id] || (found[id] = { id: id, prop: p, value: String(m[p]), keys: [] });
        if (f.keys.indexOf(s.key) < 0) f.keys.push(s.key);
      });
    });
    var all = Object.keys(found).map(function(k) { return found[k]; })
      .filter(function(f) { return f.keys.length > 1 && f.keys.length < 8; });
    var fresh = all.filter(function(f) { return !seen[f.id]; });
    if (!fresh.length) { seen = {}; fresh = all.filter(function(f) { return !fact || f.id !== fact.id; }); }
    var turn = fresh.filter(function(f) { return !fact0 || f.prop !== fact0; });      // a format, then a year
    if (turn.length) fresh = turn;
    var f = fresh[Math.floor(Math.random() * fresh.length)];
    if (f) fact0 = f.prop;
    if (f) seen[f.id] = true;
    return f;
  }

  // the clearest paper below the tagline: beside the button, or between it and the pile on a phone
  function place(f) {
    W = hero.clientWidth;
    H = hero.clientHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = FONT + 'px ' + mono;
    f.w = ctx.measureText(f.prop + ' ' + f.value).width;
    f.propW = ctx.measureText(f.prop + ' ').width;
    var box = hero.getBoundingClientRect(), b = cta.getBoundingClientRect(), g = tagline.getBoundingClientRect();
    var button = { l: b.left - box.left - 20, r: b.right - box.left + 20, t: b.top - box.top - 12, b: b.bottom - box.top + 12 };
    var half = f.w / 2 + 10, top = g.bottom - box.top + 22, best = null, all = spots();
    for (var y = top; y < Math.min(H * 0.72, button.b + 90); y += 10) {
      for (var x = half + 16; x <= W - half - 16; x += 20) {
        if (x + half > button.l && x - half < button.r && y + 14 > button.t && y - 14 < button.b) continue;
        var near = 1e9;
        for (var i = 0; i < all.length; i++) {
          var dx = Math.max(0, Math.abs(all[i].x - x) - half), dy = all[i].y - y;
          near = Math.min(near, Math.hypot(dx, dy) - all[i].r);
        }
        // clear paper first, then close to the button
        var score = Math.min(near, 60) - Math.abs(x - W / 2) * 0.03 - Math.abs(y - (button.t + button.b) / 2) * 0.05;
        if (!best || score > best.score) best = { x: x, y: y, score: score };
      }
    }
    if (!best) return false;
    f.x = best.x;
    f.y = best.y;
    return true;
  }

  function ease(k) { return k <= 0 ? 0 : k >= 1 ? 1 : 1 - Math.pow(1 - k, 3); }

  function paint() {
    ctx.clearRect(0, 0, W, H);
    if (!fact) return;
    var fade = calm.matches || !on ? t : Math.min(1, t * 4), grow = calm.matches || !on ? 1 : ease((t - 0.1) / 0.9);
    ctx.globalAlpha = fade;
    ctx.strokeStyle = TAN;
    ctx.lineWidth = 1;
    var all = spots(), x0 = fact.x, y0 = fact.y + 14, done = {};
    all.forEach(function(s) {
      if (fact.keys.indexOf(s.key) < 0 || done[s.key] || s.y < y0) return;     // lines only go down: never over the tagline
      done[s.key] = true;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + (s.x - x0) * grow, y0 + (s.y - y0) * grow);
      ctx.stroke();
    });
    ctx.fillStyle = PAPER;
    ctx.fillRect(x0 - fact.w / 2 - 8, fact.y - 12, fact.w + 16, 25);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = FONT + 'px ' + mono;
    ctx.fillStyle = '#6b6254';
    ctx.fillText(fact.prop, x0 - fact.w / 2, fact.y);
    ctx.fillStyle = INK;
    ctx.fillText(fact.value, x0 - fact.w / 2 + fact.propW, fact.y);
    ctx.beginPath();
    ctx.arc(x0, y0, 2.5, 0, 6.2832);
    ctx.fillStyle = TAN;
    ctx.fill();
  }

  function tick(now) {
    frame = 0;
    var dt = Math.max(0, Math.min(now - last, 50)), up = on && !next;
    last = now;
    t = Math.max(0, Math.min(1, t + (up ? dt / (calm.matches ? 200 : GROW) : -dt / SHRINK)));
    if (t === 0 && !up) {
      ctx.clearRect(0, 0, W, H);
      fact = next;
      next = null;
      if (!fact || !on) { fact = null; return; }     // nothing runs while it is hidden
    }
    paint();
    frame = requestAnimationFrame(tick);
  }

  function mark(keys) { if (window.memoPile) window.memoPile.mark(keys); }
  function show() {
    on = true;
    load().then(function(by) {
      if (!on) return;
      var f = choose(by);
      if (!f || !place(f)) return;
      if (fact && t > 0) next = f;      // the old one leaves first
      else { fact = f; t = 0; }
      mark(f.keys);
      last = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    }).catch(function() { facts = null; });
  }
  function hide() { on = false; mark([]); }

  title.addEventListener('pointerenter', function(e) { if (e.pointerType === 'mouse') show(); });
  title.addEventListener('pointerleave', function(e) { if (e.pointerType === 'mouse') hide(); });
  title.addEventListener('click', function(e) { if (e.pointerType && e.pointerType !== 'mouse') show(); });
  document.addEventListener('pointerdown', function(e) {
    if (on && e.pointerType !== 'mouse' && !title.contains(e.target)) hide();
  });
  window.addEventListener('resize', hide);
})();
