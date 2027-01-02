/* ══════════════════════════════════════════════════════════════════════════
   pile.js: the home page's first screen. Meme cutouts fall and stack on the
   ground line; they can be grabbed and thrown, and a click opens the meme.
   Shapes come from img/cutouts/cutouts.json (build_cutouts.py), the physics
   from vendor/planck (Box2D in JavaScript, MIT).
   The title block lies over the pile: cutouts fall and rest behind it.
   Exposes window.memoPile: at(event) for the hover label (index.html), spots() for title_graph.js.
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var layer = document.getElementById('pile');
  var button = document.getElementById('pile-btn');
  if (!layer || !window.planck) return;

  var PX = 60;                 // pixels in a metre
  var STEP = 1 / 60;
  var DROP_EVERY = 0.05;       // seconds between two cutouts
  var MOST = 80;               // cutouts at once, for slower computers
  var FIRST = 5;               // the best-known cutouts lead the file and are always in the pile
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');

  var shapes = [], world, ground, items = [], queue = [];
  var W = 0, H = 0, clock = 0, spare = 0, last = 0, frame = 0, onScreen = true;
  var drag = null, quiet = 0, hops = 0, limit = 0;  // quiet: seconds since the last drop or grab

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  /* ── The room: floor and walls ── */
  function buildRoom() {
    W = layer.clientWidth;
    H = layer.clientHeight;
    world = new planck.World({ gravity: { x: 0, y: 32 }, allowSleep: true });
    ground = world.createBody();
    function wall(x, y, w, h) {
      ground.createFixture(new planck.Box(w / 2 / PX, h / 2 / PX, { x: (x + w / 2) / PX, y: (y + h / 2) / PX }, 0),
        { friction: 0.7 });
    }
    wall(-2000, H, W + 4000, 400);
    wall(-400, -9000, 400, 9400 + H);
    wall(W, -9000, 400, 9400 + H);
    // nothing rests behind the page's button (a pointed roof sends cutouts down its sides; on a phone there is no
    // room beside it, and the heap stays below) or behind the tab in the corner
    var c = boxOf(layer.parentNode.querySelector('.hero-cta')), mid = (c.l + c.r) / 2;
    if (c.l > sizeOf() * 3.6) shape([[c.l - 10, c.b + 8], [c.l - 10, c.t], [mid, c.t - (c.r - c.l) * 0.35], [c.r + 10, c.t], [c.r + 10, c.b + 8]]);
    limit = c.b + 8;
    button.hidden = false;
    var b = boxOf(button);
    shape([[b.l - 24, H], [b.l, b.t - 4], [W, b.t - 34], [W, H]]);
  }
  function boxOf(el) {
    var r = el.getBoundingClientRect(), o = layer.getBoundingClientRect();
    return { l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, b: r.bottom - o.top };
  }
  function shape(pts) {
    ground.createFixture(new planck.Polygon(pts.map(function(p) { return { x: p[0] / PX, y: p[1] / PX }; })), { friction: 0.1 });
  }

  /* ── How many, how large, and where they fall ── */
  function sizeOf() { return Math.max(66, Math.min(Math.sqrt(W * H) * 0.095, 150)); }
  function plan() {
    var size = sizeOf();   // side of a square with the cutout's area
    // cutout surface: a heap that fills the paper under the button, whatever the window
    var cta = layer.parentNode.querySelector('.hero-cta');
    var room = H - (cta.getBoundingClientRect().bottom - layer.getBoundingClientRect().top) - 24;
    var area = W * Math.max(Math.min(room * 0.7, H * 0.42), 110) * 0.6;
    var count = Math.round(area / (size * size));
    count = Math.min(count, MOST);
    size = Math.sqrt(area / count);                      // a very large screen gets larger cutouts, not more
    // every cutout once before any comes back, so two copies rarely land side by side
    var picks = shuffle(shuffle(shapes.slice(0, FIRST)).concat(shuffle(shapes.slice(FIRST))).slice(0, Math.max(FIRST, count)));
    while (picks.length < count) picks = picks.concat(shuffle(shapes.slice()));
    picks = picks.slice(0, Math.max(FIRST, count));
    // the drops go round every part of the floor before coming back to one, so the heap stays level
    var lanes = Math.max(3, Math.round(W / (size * 1.5))), round = [];
    queue = picks.map(function(s, i) {
      if (!round.length) round = shuffle(Array.from({ length: lanes }, function(_, n) { return n; }));
      var lane = (round.pop() + Math.random()) / lanes;
      var k = size * (0.84 + Math.random() * 0.36) / Math.sqrt(s.a);
      k = Math.min(k, size * 1.75 / Math.max(s.w, s.h));
      var w = s.w * k, h = s.h * k, pad = Math.hypot(w, h) / 2;
      return { shape: s, k: k, w: w, h: h, x: pad + lane * Math.max(0, W - 2 * pad),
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
      type: 'dynamic', position: { x: q.x / PX, y: q.y / PX }, angle: (Math.random() - 0.5) * 0.9,
      linearVelocity: { x: (Math.random() - 0.5) * 2, y: 6 }, angularVelocity: (Math.random() - 0.5) * 2,
      linearDamping: 0.05, angularDamping: 0.5
    });
    q.shape.p.forEach(function(p) {
      var pts = [];
      for (var i = 0; i < p.length; i += 2) {
        pts.push({ x: (p[i] - q.shape.w / 2) * q.k / PX, y: (p[i + 1] - q.shape.h / 2) * q.k / PX });
      }
      body.createFixture(new planck.Polygon(pts), {
        density: 1, friction: 0.55, restitution: 0.1
      });
    });
    var item = { body: body, el: makeElement(q), w: q.w, h: q.h, ox: q.x, oy: q.y, oa: body.getAngle() };
    layer.appendChild(item.el);
    items.push(item);
  }

  function step() {
    clock += STEP;
    quiet = drag ? 0 : quiet + STEP;
    while (queue.length && queue[0].at <= clock) {
      drop(queue.shift());
      quiet = 0;
    }
    for (var i = 0; i < items.length; i++) {
      var it = items[i], p = it.body.getPosition();
      it.ox = p.x * PX;
      it.oy = p.y * PX;
      it.oa = it.body.getAngle();
    }
    world.step(STEP, 6, 2);
    if (quiet > 1.2 && hops < 8 && !queue.length && !drag) hopDown();
    if (quiet > 3.5) items.forEach(function(it) { it.body.setAwake(false); });   // end the last small shivers
  }

  // a cutout that came to rest beside the button or the title hops to where the heap is lowest on its side
  function hopDown() {
    var size = sizeOf(), cols = Math.max(3, Math.round(W / size)), tops = Array(cols).fill(H), high = null;
    items.forEach(function(it) {
      var p = it.body.getPosition(), x = p.x * PX, top = p.y * PX - Math.min(it.w, it.h) / 2;
      var c = Math.max(0, Math.min(cols - 1, Math.floor(x / W * cols)));
      tops[c] = Math.min(tops[c], top);
      if (top < limit && (!high || top < high.top)) high = { it: it, x: x, top: top };
    });
    if (!high) return;
    var best = -1;
    for (var c = 0; c < cols; c++) {
      var x = (c + 0.5) * W / cols;
      if ((x < W / 2) === (high.x < W / 2) && (best < 0 || tops[c] > tops[best])) best = c;
    }
    if (best < 0) return;
    hops++;
    quiet = 0;
    high.it.body.setAwake(true);
    high.it.body.setLinearVelocity({ x: ((best + 0.5) * W / cols - high.x) / PX / 0.7, y: -5 });
  }

  // between two physics steps, draw the position in between: smooth at any refresh rate
  function draw(mix) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i], p = it.body.getPosition();
      var x = it.ox + (p.x * PX - it.ox) * mix, y = it.oy + (p.y * PX - it.oy) * mix;
      var a = it.oa + (it.body.getAngle() - it.oa) * mix;
      it.el.style.transform = 'translate3d(' + (x - it.w / 2).toFixed(2) + 'px,' + (y - it.h / 2).toFixed(2) + 'px,0) rotate(' + a.toFixed(4) + 'rad)';
    }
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
    clock = spare = quiet = hops = 0;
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
    },
    // enlarge the cutouts with these keys, and put the others back
    mark: function(keys) {
      items.forEach(function(it) { it.el.classList.toggle('linked', keys.indexOf(it.el.dataset.key) > -1); });
    },
    // where every cutout is now, in the layer's pixels (title_graph.js draws lines to them)
    spots: function() {
      return items.map(function(it) {
        var p = it.body.getPosition();
        return { key: it.el.dataset.key, x: p.x * PX, y: p.y * PX, r: Math.min(it.w, it.h) / 2 };
      });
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

  // the drop waits for the images, but not for a slow one
  function soon(promise, ms) { return Promise.race([promise, new Promise(function(r) { setTimeout(r, ms); })]); }
  fetch('img/cutouts/cutouts.json').then(function(r) { return r.json(); }).then(function(rows) {
    var ready = rows.map(function(s) {
      var img = new Image();
      img.src = 'img/cutouts/' + s.s + '.webp';
      return img.decode().catch(function() {});
    });
    return soon(Promise.all(ready), 2500).then(function() {
      shapes = rows;
      start(still.matches);
    });
  }).catch(function(err) { console.warn('pile:', err); });   // without it the title stands alone
})();
