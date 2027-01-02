/* ══════════════════════════════════════════════════════════════════════════
   pile.js: the home page's first screen. Meme cutouts fall and stack on the
   ground line; they can be grabbed and thrown, and a click opens the meme.
   Shapes come from img/cutouts/cutouts.json (build_cutouts.py), the physics
   from vendor/planck (Box2D in JavaScript, MIT).
   The title block is solid: cutouts drop behind it, then never cover it.
   Exposes window.memoPile.at(event) for the wall's hover graph (index.html).
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var layer = document.getElementById('pile');
  var textParts = document.querySelectorAll('.home-hero .hero-title, .home-hero .hero-tagline, .home-hero .hero-cta');
  var button = document.getElementById('pile-btn');
  if (!layer || !window.planck) return;

  var PX = 60;                 // pixels in a metre
  var STEP = 1 / 60;
  var DROP_EVERY = 0.1;        // seconds between two cutouts
  var TEXT = 2, MEME = 4;      // collision categories (1 is the floor and walls)
  var CLEAR = 16;              // px kept free around the title block
  var FIRST = 6;               // the best-known cutouts lead the file and are always in the pile
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');

  var shapes = [], world, ground, items = [], queue = [], blocks = [];
  var W = 0, H = 0, clock = 0, spare = 0, last = 0, frame = 0, onScreen = true;
  var drag = null, quiet = 0;  // quiet: seconds since the last drop or grab
  var sides = [];              // the free columns beside the title block: [from, to] in px, when a cutout fits

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  /* ── The room: floor, walls and the title block, measured from the page ── */
  function buildRoom() {
    var box = layer.getBoundingClientRect();
    W = layer.clientWidth;
    H = layer.clientHeight;
    world = new planck.World({ gravity: { x: 0, y: 32 }, allowSleep: true });
    ground = world.createBody();
    function wall(x, y, w, h, category) {
      ground.createFixture(new planck.Box(w / 2 / PX, h / 2 / PX, { x: (x + w / 2) / PX, y: (y + h / 2) / PX }, 0),
        { friction: 0.7, filterCategoryBits: category || 1 });
    }
    wall(-2000, H, W + 4000, 400);
    wall(-400, -9000, 400, 9400 + H);
    wall(W, -9000, 400, 9400 + H);
    // each line of the title block is solid from above the screen down to its foot
    blocks = Array.prototype.map.call(textParts, function(el) {
      var range = document.createRange();
      range.selectNodeContents(el);
      var r = el.classList.contains('hero-cta') ? el.getBoundingClientRect() : range.getBoundingClientRect();
      var b = { left: r.left - box.left - CLEAR, right: r.right - box.left + CLEAR, bottom: r.bottom - box.top + CLEAR };
      wall(b.left, -9000, b.right - b.left, 9000 + b.bottom, TEXT);
      return b;
    });
  }

  /* ── How many, how large, and where they fall ── */
  function plan() {
    var size = Math.max(72, Math.min(W * 0.085, 150));   // side of a square with the cutout's area
    var left = Math.min.apply(null, blocks.map(function(b) { return b.left; }));
    var right = Math.max.apply(null, blocks.map(function(b) { return b.right; }));
    var bottom = Math.max.apply(null, blocks.map(function(b) { return b.bottom; }));
    sides = [[0, left], [right, W]].filter(function(s) { return s[1] - s[0] > size * 1.6; });
    var beside = sides.reduce(function(sum, s) { return sum + s[1] - s[0]; }, 0) * H * 0.38;   // kept low: a narrow column would grow a tower
    var under = sides.length ? (right - left) * Math.max(0, H - bottom) * 1.1 : W * Math.max(0, H - bottom) * 0.8;
    var area = (under + beside) * 0.74;
    size = Math.max(size, Math.sqrt(area / shapes.length));   // a tall screen gets larger cutouts, not a thin pile
    var count = Math.round(area / (size * size));
    var picks = shuffle(shapes.slice(0, FIRST)).concat(shuffle(shapes.slice(FIRST)));
    picks = shuffle(picks.slice(0, Math.max(6, Math.min(count, picks.length))));
    queue = picks.map(function(s, i) {
      var k = size * (0.84 + Math.random() * 0.36) / Math.sqrt(s.a);
      k = Math.min(k, size * 1.75 / Math.max(s.w, s.h));
      var w = s.w * k, h = s.h * k, pad = Math.hypot(w, h) / 2;
      var from = pad, to = W - pad;                       // a narrow screen has no room beside the title
      if (sides.length) {
        var column = (i + 0.5) * under / (under + beside) % 1 < under / (under + beside) ? [left, right] : sides[i % sides.length];
        from = column[0] + pad;
        to = column[1] - pad;
      }
      return { shape: s, k: k, w: w, h: h, x: to > from ? from + Math.random() * (to - from) : (from + to) / 2,
        y: -pad - 20, at: i * DROP_EVERY };
    });
  }

  function makeElement(q) {
    var a = document.createElement('a');
    a.className = 'cutout';
    a.href = 'visualizations.html#meme/' + encodeURIComponent(q.shape.s);
    a.tabIndex = -1;                                // the dataset page is the keyboard's way to every meme
    a.dataset.key = 'meme:' + q.shape.s;
    a.style.width = q.w + 'px';
    a.style.height = q.h + 'px';
    var img = document.createElement('img');
    img.alt = '';
    img.width = q.shape.w;
    img.height = q.shape.h;
    img.src = 'img/cutouts/' + q.shape.s + '.webp';
    a.appendChild(img);
    return a;
  }

  function drop(q) {
    var body = world.createBody({
      type: 'dynamic', position: { x: q.x / PX, y: q.y / PX }, angle: (Math.random() - 0.5) * 1.2,
      linearVelocity: { x: (Math.random() - 0.5) * 3, y: 6 }, angularVelocity: (Math.random() - 0.5) * 4,
      linearDamping: 0.05, angularDamping: 0.5
    });
    q.shape.p.forEach(function(p) {
      var pts = [];
      for (var i = 0; i < p.length; i += 2) {
        pts.push({ x: (p[i] - q.shape.w / 2) * q.k / PX, y: (p[i + 1] - q.shape.h / 2) * q.k / PX });
      }
      body.createFixture(new planck.Polygon(pts), {
        density: 1, friction: 0.55, restitution: 0.16, filterCategoryBits: MEME, filterMaskBits: 1 | MEME
      });
    });
    var item = { body: body, el: makeElement(q), w: q.w, h: q.h, solid: false, ox: q.x, oy: q.y, oa: body.getAngle(), q: q, stuck: 0 };
    layer.appendChild(item.el);
    items.push(item);
  }

  // a cutout falls behind the title; once it is clear of it, the title block is solid for it
  function settleTitle(item) {
    if (item.solid) return;
    for (var f = item.body.getFixtureList(); f; f = f.getNext()) {
      var box = f.getAABB(0);
      if (!box) return;
      for (var i = 0; i < blocks.length; i++) {
        if (box.upperBound.x * PX > blocks[i].left && box.lowerBound.x * PX < blocks[i].right &&
            box.lowerBound.y * PX < blocks[i].bottom) return waitBehind(item);
      }
    }
    item.solid = true;
    for (f = item.body.getFixtureList(); f; f = f.getNext()) {
      f.setFilterData({ groupIndex: 0, categoryBits: MEME, maskBits: 1 | TEXT | MEME });
    }
  }

  // the pile is already up to the title: a cutout that stops behind it leaves, and falls again beside it
  function waitBehind(item) {
    var v = item.body.getLinearVelocity();
    item.stuck = Math.hypot(v.x, v.y) < 1 ? item.stuck + STEP : 0;
    if (item.stuck < 0.25) return;
    world.destroyBody(item.body);
    item.el.remove();
    items.splice(items.indexOf(item), 1);
    if (!sides.length) return;
    var s = sides[Math.floor(Math.random() * sides.length)], pad = Math.min(Math.hypot(item.w, item.h), s[1] - s[0]) / 2;
    item.q.x = s[0] + pad + Math.random() * (s[1] - s[0] - 2 * pad);
    item.q.at = clock;
    queue.push(item.q);
  }

  function step() {
    clock += STEP;
    quiet = drag ? 0 : quiet + STEP;
    while (queue.length && queue[0].at <= clock) {
      drop(queue.shift());
      quiet = 0;
    }
    items.forEach(function(it) {
      var p = it.body.getPosition();
      it.ox = p.x * PX;
      it.oy = p.y * PX;
      it.oa = it.body.getAngle();
    });
    world.step(STEP, 8, 4);
    items.slice().forEach(settleTitle);
    if (quiet > 5) items.forEach(function(it) { it.body.setAwake(false); });   // end the last small shivers
  }

  // between two physics steps, draw the position in between: smooth at any refresh rate
  function draw(mix) {
    items.forEach(function(it) {
      var p = it.body.getPosition();
      var x = it.ox + (p.x * PX - it.ox) * mix, y = it.oy + (p.y * PX - it.oy) * mix;
      var a = it.oa + (it.body.getAngle() - it.oa) * mix;
      it.el.style.transform = 'translate3d(' + (x - it.w / 2).toFixed(2) + 'px,' + (y - it.h / 2).toFixed(2) + 'px,0) rotate(' + a.toFixed(4) + 'rad)';
    });
  }

  function resting() {
    return !queue.length && !drag && items.every(function(it) { return !it.body.isAwake(); });
  }

  function tick(now) {
    frame = 0;
    spare += Math.min((now - last) / 1000, 0.05);
    last = now;
    while (spare >= STEP) {
      step();
      spare -= STEP;
    }
    draw(spare / STEP);
    if (!resting()) return run();
    draw(1);                        // a settled pile costs nothing
    label(false);
  }
  function run() {
    if (frame || !onScreen || !world) return;
    frame = requestAnimationFrame(function(now) {
      if (now - last > 200) last = now - 16;
      tick(now);
    });
  }

  // the button stops the fall while it lasts (the pile jumps to its rest), then offers another one
  var falling = false;
  function label(on) {
    falling = on;
    button.hidden = false;
    button.textContent = on ? 'Stop the memes' : 'Drop them again';
  }
  function finish() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (var i = 0; i < 900 && !(i > 60 && resting()); i++) step();
    items.forEach(function(it) { it.body.setAwake(false); });
    draw(1);
    label(false);
  }
  button.addEventListener('click', function() {
    if (falling) finish();
    else start(still.matches);
  });

  function start(settled) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    layer.textContent = '';
    items = [];
    drag = null;
    clock = spare = quiet = 0;
    buildRoom();
    plan();
    if (settled) return finish();
    label(true);
    last = performance.now();
    run();
  }

  /* ── Grab, throw, click ── */
  function point(e) {
    var r = layer.getBoundingClientRect();
    return { x: (e.clientX - r.left) / PX, y: (e.clientY - r.top) / PX };
  }
  function itemAt(e) {
    var p = point(e);
    for (var i = items.length - 1; i >= 0; i--) {     // the last one dropped is drawn on top
      for (var f = items[i].body.getFixtureList(); f; f = f.getNext()) if (f.testPoint(p)) return items[i];
    }
    return null;
  }

  layer.addEventListener('pointerdown', function(e) {
    if (e.button !== 0 || drag) return;
    var item = itemAt(e);
    if (!item) return;
    var p = point(e);
    item.body.setAwake(true);
    drag = { item: item, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false,
      joint: world.createJoint(new planck.MouseJoint({ maxForce: 900 * item.body.getMass(), frequencyHz: 6, dampingRatio: 0.8 }, ground, item.body, p)) };
    layer.setPointerCapture(e.pointerId);
    e.preventDefault();
    run();
  });
  layer.addEventListener('pointermove', function(e) {
    if (!drag) {
      if (e.pointerType === 'mouse') layer.style.cursor = itemAt(e) ? 'grab' : '';
      return;
    }
    if (e.pointerId !== drag.id) return;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true;
    layer.style.cursor = drag.moved ? 'grabbing' : 'grab';
    drag.joint.setTarget(point(e));
  });
  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var d = drag;
    drag = null;
    world.destroyJoint(d.joint);
    layer.style.cursor = '';
    if (e.type === 'pointerup' && !d.moved) {
      if (e.ctrlKey || e.metaKey) window.open(d.item.el.href, '_blank', 'noopener');
      else location.href = d.item.el.href;
    }
  }
  layer.addEventListener('pointerup', release);
  layer.addEventListener('pointercancel', release);

  window.memoPile = {
    at: function(e) {
      if (drag || !layer.contains(e.target)) return null;
      var item = itemAt(e);
      return item ? item.el : null;
    }
  };

  /* ── Start, pause off screen, rebuild when the room changes ── */
  new IntersectionObserver(function(entries) {
    onScreen = entries[entries.length - 1].isIntersecting;
    run();
  }).observe(layer);

  var timer = 0;
  window.addEventListener('resize', function() {
    clearTimeout(timer);
    timer = setTimeout(function() {
      if (!shapes.length || (layer.clientWidth === W && Math.abs(layer.clientHeight - H) < 2)) return;
      start(true);
    }, 200);
  });

  // the title is measured with its own font; the drop waits for the images, but not for a slow one
  function soon(promise, ms) { return Promise.race([promise, new Promise(function(r) { setTimeout(r, ms); })]); }
  fetch('img/cutouts/cutouts.json').then(function(r) { return r.json(); }).then(function(rows) {
    var ready = rows.map(function(s) {
      var img = new Image();
      img.src = 'img/cutouts/' + s.s + '.webp';
      return img.decode().catch(function() {});
    });
    return Promise.all([soon(document.fonts.ready, 1500), soon(Promise.all(ready), 2500)]).then(function() {
      shapes = rows;
      start(still.matches);
    });
  }).catch(function(err) { console.warn('pile:', err); });   // without it the title stands alone
})();
