/* ══════════════════════════════════════════════════════════════════════════
   title_graph.js: hovering the title on the home page draws the graph behind it.
   Thin lines grow from the pointer to three properties (hasFormat, created,
   hasImageType), on to their values, and down to the cutouts in the pile that
   have them (memes_lite.json). Leaving the title draws them back in.
   On touch screens a tap on the title shows or hides it.
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var hero = document.querySelector('.home-hero .hero-content');
  var title = document.querySelector('.home-hero .hero-title');
  var pile = document.getElementById('pile');
  if (!hero || !title || !pile) return;

  var TAN = '#9c8b73', LINE = '#b8ab97', FINE = '#c9c3b8';
  var GROW = 1500, SHRINK = 450;            // ms for the whole graph to appear and to go
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var canvas = document.createElement('canvas');
  canvas.className = 'title-graph';
  canvas.setAttribute('aria-hidden', 'true');
  hero.insertBefore(canvas, hero.firstChild);
  var ctx = canvas.getContext('2d');

  var facts = null, props = [], values = [], edges = [];
  var W = 0, H = 0, on = false, t = 0, last = 0, frame = 0;
  var root = { x: 0, y: 0 }, aim = { x: 0, y: 0 };

  function load() {
    if (!facts) facts = fetch('memes_lite.json').then(function(r) { return r.json(); }).then(function(rows) {
      var by = {};
      rows.forEach(function(m) { by['meme:' + m.s] = [m.f, m.y, m.t]; });
      return by;
    });
    return facts;
  }

  // free paper: not under the letters, the tagline, the button or the pile
  function freeSpots(n, top) {
    var box = hero.getBoundingClientRect(), spots = [], tries = 0;
    var taken = Array.prototype.map.call(hero.querySelectorAll('.hero-title, .hero-tagline, .hero-cta'), function(el) {
      var r = el.getBoundingClientRect();
      return [r.left - box.left - 12, r.top - box.top - 10, r.right - box.left + 12, r.bottom - box.top + 10];
    });
    var apart = Math.sqrt(W * top / n) * 0.75;
    while (spots.length < n && tries++ < 6000) {
      if (tries % 300 === 0) apart *= 0.85;
      var x = 14 + Math.random() * (W - 28), y = 12 + Math.random() * (top - 24);
      if (taken.some(function(r) { return x > r[0] && x < r[2] && y > r[1] && y < r[3]; })) continue;
      if (spots.some(function(s) { return Math.hypot(s.x - x, s.y - y) < apart; })) continue;
      spots.push({ x: x, y: y });
    }
    return spots;
  }

  function build(by) {
    W = hero.clientWidth;
    H = hero.clientHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var spots = window.memoPile ? window.memoPile.spots() : [], found = {}, top = H;
    spots.forEach(function(s) { if (s.y > H * 0.4) top = Math.min(top, s.y); });
    props = [0, 1, 2].map(function() { return { x: 0, y: 0 }; });
    values = [];
    edges = [];
    spots.forEach(function(s, i) {
      (by[s.key] || []).forEach(function(v, p) {
        if (!v) return;
        var id = p + '|' + v, node = found[id];
        if (!node) {
          node = found[id] = { p: p, memes: [], sum: 0, turn: Math.random() * 6.28, rate: 0.5 + Math.random() * 0.5 };
          values.push(node);
        }
        node.memes.push(i);
        node.sum += s.x;
      });
    });
    // each value takes the free spot nearest above its own memes, so the lines run down and cross less
    var free = freeSpots(values.length + 6, Math.max(top - 20, H * 0.5));
    values.sort(function(a, b) { return b.memes.length - a.memes.length; });
    values = values.filter(function(v) {
      if (!free.length) return false;
      var x = v.sum / v.memes.length, best = 0;
      free.forEach(function(s, i) { if (Math.abs(s.x - x) < Math.abs(free[best].x - x)) best = i; });
      var spot = free.splice(best, 1)[0];
      v.hx = spot.x;
      v.hy = spot.y;
      return true;
    });
    props.forEach(function(p, k) {          // a property sits between the pointer and the middle of its values
      var mine = values.filter(function(v) { return v.p === k; });
      if (!mine.length) { p.none = true; return; }
      p.hx = mine.reduce(function(s, v) { return s + v.hx; }, 0) / mine.length;
      p.hy = mine.reduce(function(s, v) { return s + v.hy; }, 0) / mine.length;
      edges.push({ a: root, b: p, from: 0, to: 0.18, color: TAN });
    });
    values.forEach(function(v) {
      var start = 0.16 + Math.random() * 0.14;
      edges.push({ a: props[v.p], b: v, from: start, to: start + 0.3, color: LINE });
      v.memes.forEach(function(i) {
        var s = start + 0.28 + Math.random() * 0.1;
        edges.push({ a: v, meme: i, from: s, to: Math.min(1, s + 0.32), color: FINE });
      });
    });
  }

  function ease(k) { return k <= 0 ? 0 : k >= 1 ? 1 : 1 - Math.pow(1 - k, 3); }

  function paint(now) {
    var spots = window.memoPile ? window.memoPile.spots() : [], i, e, b, k;
    var drift = calm.matches ? 0 : 5;
    root.x += (aim.x - root.x) * 0.09;
    root.y += (aim.y - root.y) * 0.09;
    for (i = 0; i < props.length; i++) if (!props[i].none) {
      props[i].x = props[i].hx + (root.x - props[i].hx) * 0.45;
      props[i].y = props[i].hy + (root.y - props[i].hy) * 0.45;
    }
    for (i = 0; i < values.length; i++) {
      values[i].x = values[i].hx + Math.cos(now / 1000 * values[i].rate + values[i].turn) * drift;
      values[i].y = values[i].hy + Math.sin(now / 1100 * values[i].rate + values[i].turn) * drift;
      values[i].seen = 0;
    }
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = calm.matches ? t : 1;
    ctx.lineWidth = 0.75;
    for (i = 0; i < edges.length; i++) {
      e = edges[i];
      b = e.b || spots[e.meme];
      if (!b) continue;
      k = calm.matches ? 1 : ease((t - e.from) / (e.to - e.from));
      if (!k) continue;
      if (e.b) e.b.seen = k;
      ctx.strokeStyle = e.color;
      ctx.beginPath();
      ctx.moveTo(e.a.x, e.a.y);
      ctx.lineTo(e.a.x + (b.x - e.a.x) * k, e.a.y + (b.y - e.a.y) * k);
      ctx.stroke();
    }
    ctx.fillStyle = TAN;
    for (i = 0; i < values.length; i++) if (values[i].seen > 0.85) {
      ctx.beginPath();
      ctx.arc(values[i].x, values[i].y, 1.6 + Math.min(2, values[i].memes.length * 0.2), 0, 6.2832);
      ctx.fill();
    }
  }

  function tick(now) {
    frame = 0;
    var dt = Math.min(now - last, 50);
    last = now;
    t = Math.max(0, Math.min(1, t + (on ? dt / (calm.matches ? 200 : GROW) : -dt / (calm.matches ? 200 : SHRINK))));
    if (!on && t === 0) { ctx.clearRect(0, 0, W, H); return; }     // nothing runs while it is hidden
    paint(now);
    frame = requestAnimationFrame(tick);
  }

  function place(e) {
    var r = hero.getBoundingClientRect();
    aim.x = e.clientX - r.left;
    aim.y = e.clientY - r.top;
  }
  function show(e) {
    place(e);
    on = true;
    load().then(function(by) {
      if (!on || frame && t > 0) return;    // gone already, or still drawing back in: just grow again
      root.x = aim.x;
      root.y = aim.y;
      build(by);
      last = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    }).catch(function() { facts = null; });
  }
  function hide() { on = false; }

  title.addEventListener('pointerenter', function(e) { if (e.pointerType === 'mouse') show(e); });
  title.addEventListener('pointermove', function(e) { if (on) place(e); });
  title.addEventListener('pointerleave', function(e) { if (e.pointerType === 'mouse') hide(); });
  title.addEventListener('click', function(e) {
    if (e.pointerType && e.pointerType !== 'mouse') { if (on) hide(); else show(e); }
  });
  window.addEventListener('resize', hide);
})();
