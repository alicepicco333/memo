/* ══════════════════════════════════════════════════════════════════════════
   pile.js: the home page's first screen. Meme cutouts fall and stack on the
   ground line; they can be grabbed and thrown, and a click opens the meme.
   Shapes come from img/cutouts/cutouts.json (build_cutouts.py), the physics
   from vendor/planck (Box2D in JavaScript, MIT).
   The title block lies over the pile: cutouts fall and rest behind it. A few
   land on top of the title, and so does one thrown above it. The button sorts
   the heap into stacks by year of origin, then offers another drop.
   Exposes window.memoPile: at(event) for the hover label (index.html).
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  var layer = document.getElementById('pile');
  var front = document.getElementById('pile-front');
  var years = document.getElementById('pile-years');
  var button = document.getElementById('pile-btn');
  if (!layer || !window.planck) return;

  var PX = 60;                 // pixels in a metre
  var STEP = 1 / 60;
  var DROP_EVERY = 0.05;       // seconds between two cutouts
  var MOST = 80;               // cutouts at once, for slower computers
  var FIRST = 5;               // the best-known cutouts lead the file and are always in the pile
  // who touches whom: [own group, the groups it touches]
  var ROOM = 1, LOOSE = 2, SORTED = 4, FENCE = 8, LEDGE = 16, ROOF = 32, SITTER = 64;
  var AS = {
    loose: [LOOSE, ROOM | LOOSE | ROOF | SITTER],
    sitter: [SITTER, ROOM | LOOSE | ROOF | SITTER | LEDGE],
    flying: [SORTED, 0],
    held: [SORTED, ROOM],        // picked out of its stack
    sorted: [SORTED, ROOM | SORTED | FENCE]
  };
  var STACKS = [[2013, '2006-2013'], [2017, '2014-2017'], [2019, '2018-2019'], [2021, '2020-2021'], [9999, '2022-2025']];
  var STACKS_PHONE = [[2015, '2006-2015'], [2019, '2016-2019'], [9999, '2020-2025']];
  var FLIGHT = 0.5;            // seconds a cutout travels to its stack
  // the compositions to choose from: how large a cutout is, how much of the room the heap fills
  var LOOK = { a: { size: 0.115, fill: 0.62 }, b: { size: 0.17, fill: 0.62, narrow: 0.55 }, c: { size: 0.15, fill: 0.72, narrow: 0.42 } }[document.documentElement.dataset.hero];
  var SCALES = [1.75, 0.8, 1.25, 0.65, 1.45, 0.9, 1.05, 0.6];      // large beside small
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');

  var shapes = [], world, ground, items = [], queue = [];
  var W = 0, H = 0, clock = 0, spare = 0, last = 0, frame = 0, onScreen = true;
  var drag = null, quiet = 0, hops = 0, limit = 0;  // quiet: seconds since the last drop or grab
  var ledge = null, stacks = null, sorted = false, shrink = 1;  // ledge: the top of the title's first line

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
    if (LOOK) {
      fitTitle();
      // a: the floor is the top of the capitals
      if (LOOK === looks('a')) layer.style.bottom = front.style.bottom = (layer.parentNode.clientHeight - topOfTitle()) + 'px';
    }
    W = layer.clientWidth;
    H = layer.clientHeight;
    world = new planck.World({ gravity: { x: 0, y: 32 }, allowSleep: true });
    ground = world.createBody();
    function wall(x, y, w, h) {
      ground.createFixture(new planck.Box(w / 2 / PX, h / 2 / PX, { x: (x + w / 2) / PX, y: (y + h / 2) / PX }, 0),
        { friction: 0.7, filterCategoryBits: ROOM });
    }
    wall(-2000, H, W + 4000, 400);
    wall(-400, -9000, 400, 9400 + H);
    wall(W, -9000, 400, 9400 + H);
    if (LOOK) {
      limit = -1e6;
      ledge = null;
      return;
    }
    // nothing rests behind the page's button (a pointed roof sends cutouts down its sides; on a phone there is no
    // room beside it, and the heap stays below)
    var c = boxOf(layer.parentNode.querySelector('.hero-cta')), mid = (c.l + c.r) / 2;
    if (c.l > sizeOf() * 3.6) shape([[c.l - 10, c.b + 8], [c.l - 10, c.t], [mid, c.t - (c.r - c.l) * 0.35], [c.r + 10, c.t], [c.r + 10, c.b + 8]]);
    limit = c.b + 8;
    ledge = capLine();
    if (ledge.t < sizeOf() * 1.3) ledge = null;      // no room to sit under the menu
    else shape([[ledge.l, ledge.t], [ledge.r, ledge.t], [ledge.r, ledge.b], [ledge.l, ledge.b]], LEDGE, 0.9);
  }
  function looks(name) { return document.documentElement.dataset.hero === name ? LOOK : null; }
  // a: each line of the title runs exactly from margin to margin
  function fitTitle() {
    var title = layer.parentNode.querySelector('.hero-title'), css = getComputedStyle(layer.parentNode);
    if (!looks('a')) return;
    var full = layer.parentNode.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    title.style.fontSize = '';
    var lines = innerWidth <= 768 ? [].slice.call(title.querySelectorAll('span')) : [title];
    lines.forEach(function(line) {
      line.style.fontSize = '';
      if (line !== title) line.style.width = 'max-content';
      var size = parseFloat(getComputedStyle(line).fontSize);
      line.style.fontSize = size * full / line.getBoundingClientRect().width + 'px';
    });
  }
  function topOfTitle() {
    var hero = layer.parentNode.getBoundingClientRect().top, was = layer.getBoundingClientRect().top;
    return capLine().t + was - hero;
  }
  // the top of the capitals in the title's first line, from left to right
  function capLine() {
    var words = [].slice.call(layer.parentNode.querySelectorAll('.hero-title b')).map(boxOf);
    var title = layer.parentNode.querySelector('.hero-title'), css = getComputedStyle(title);
    var mark = document.createElement('i');          // an empty inline block stands on the baseline
    mark.style.cssText = 'display:inline-block;width:0;height:0';
    title.querySelector('b').appendChild(mark);
    var base = boxOf(mark).b;
    mark.remove();
    var pen = document.createElement('canvas').getContext('2d');
    css = getComputedStyle(title.querySelector('b'));
    pen.font = css.fontSize + ' ' + css.fontFamily;
    var line = words.filter(function(w) { return Math.abs(w.t - words[0].t) < 8; });
    return { t: base - pen.measureText('H').actualBoundingBoxAscent, b: base, l: line[0].l, r: line[line.length - 1].r, words: line };
  }
  function boxOf(el) {
    var r = el.getBoundingClientRect(), o = layer.getBoundingClientRect();
    return { l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, b: r.bottom - o.top };
  }
  function shape(pts, group, friction) {
    ground.createFixture(new planck.Polygon(pts.map(function(p) { return { x: p[0] / PX, y: p[1] / PX }; })),
      { friction: friction || 0.1, filterCategoryBits: group || ROOF });
  }

  /* ── How many, how large, and where they fall ── */
  function sizeOf() { if (LOOK) return Math.max(64, Math.sqrt(W * H) * LOOK.size); return Math.max(60, Math.min(Math.sqrt(W * H) * 0.084, 140)); }
  function plan() {
    var size = sizeOf();   // side of a square with the cutout's area
    // cutout surface: a heap that fills the paper under the button, whatever the window
    var cta = layer.parentNode.querySelector('.hero-cta');
    var room = H - (cta.getBoundingClientRect().bottom - layer.getBoundingClientRect().top) - 24;
    var area = W * Math.max(Math.min(room * 0.7, H * 0.34), 110) * 0.6;
    var count = Math.round(area / (size * size));
    count = Math.min(count, MOST);
    var scales = null;
    if (LOOK) {
      area = W * H * (innerWidth <= 768 && LOOK.narrow || LOOK.fill) * 0.62;
      scales = [];
      for (var sum = 0; sum < area && scales.length < shapes.length; sum += size * size * Math.pow(scales[scales.length - 1], 2)) scales.push(SCALES[scales.length % SCALES.length]);
      size *= Math.sqrt(area / sum);
      count = scales.length;
    } else size = Math.sqrt(area / count);               // a very large screen gets larger cutouts, not more
    // every cutout once before any comes back, so two copies rarely land side by side
    // and no stack gets so many that it would grow up to the page's button
    var spans = W < 700 ? STACKS_PHONE : STACKS, full = {}, most = Math.ceil(count / spans.length * 1.3), rest = [];
    var picks = shuffle(shapes.slice(0, FIRST)).concat(shuffle(shapes.slice(FIRST))).filter(function(s) {
      var n = spans.findIndex(function(span) { return s.y <= span[0]; });
      full[n] = (full[n] || 0) + 1;
      return full[n] <= most - (n === (spans.length - 1) / 2 ? 1 : 0) || !rest.push(s);      // the button is over the middle one
    });
    picks = shuffle(picks.concat(rest).slice(0, Math.max(FIRST, count)));
    while (picks.length < count) picks = picks.concat(shuffle(shapes.slice()));
    picks = picks.slice(0, Math.max(FIRST, count));
    // the drops go round every part of the floor before coming back to one, so the heap stays level
    var lanes = Math.max(3, Math.round(W / (size * 1.5))), round = [];
    queue = picks.map(function(s, i) {
      var big = scales ? scales[i] : W > 700 && i < 2 ? 1.4 : 1;          // two large ones fall first and lie low in the heap
      if (!round.length) round = shuffle(Array.from({ length: lanes }, function(_, n) { return n; }));
      var lane = (round.pop() + Math.random()) / lanes;
      var k = big * size * (scales ? 1 : 0.84 + Math.random() * 0.36) / Math.sqrt(s.a);
      k = Math.min(k, big * size * 1.75 / Math.max(s.w, s.h));
      var w = s.w * k, h = s.h * k, pad = Math.hypot(w, h) / 2;
      return { shape: s, k: k, w: w, h: h, x: pad + lane * Math.max(0, W - 2 * pad),
        y: -pad - 20, at: i * DROP_EVERY };
    });
    // b: nothing falls over the title or the page's button, which stand at the top
    if (looks('b') && W > 768) {
      var l = boxOf(layer.parentNode.querySelector('.hero-title')).r + 16, r = boxOf(cta).l - 16;
      queue.forEach(function(q) {
        var half = Math.hypot(q.w, q.h) / 2;
        q.x = l + half + q.x / W * Math.max(0, r - l - 2 * half);
      });
    }
    // a cutout waits until the one above its place has fallen clear
    if (LOOK) queue.forEach(function(q, i) {
      for (var j = 0; j < i; j++) {
        var far = (Math.hypot(q.w, q.h) + Math.hypot(queue[j].w, queue[j].h)) / 2;
        if (Math.abs(queue[j].x - q.x) < far) q.at = Math.max(q.at, queue[j].at + (Math.sqrt(6 * 6 + 64 * far / PX) - 6) / 32);
      }
    });
    if (LOOK) queue.sort(function(a, b) { return a.at - b.at; });
    // the last ones land on the title, one on a word, once the others have passed
    if (ledge) queue.slice(-ledge.words.length).forEach(function(q, i) {
      var word = ledge.words[i], slack = Math.max(0, word.r - word.l - q.w) / 2;
      q.sit = true;
      q.x = (word.l + word.r) / 2 + (Math.random() * 2 - 1) * slack * 0.7;
      q.at += 0.5 + i * 0.12;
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
      type: 'dynamic', position: { x: q.x / PX, y: q.y / PX }, angle: (Math.random() - 0.5) * (q.sit ? 0.1 : 0.9),
      linearVelocity: { x: q.sit ? 0 : (Math.random() - 0.5) * 2, y: 6 }, angularVelocity: q.sit ? 0 : (Math.random() - 0.5) * 2,
      linearDamping: 0.05, angularDamping: q.sit ? 4 : 0.5
    });
    outline(body, q.shape, q.k, q.sit ? 0 : 0.1);
    var item = { body: body, el: makeElement(q), year: q.shape.y, shape: q.shape, k: q.k, scale: 1, was: 1, w: q.w, h: q.h, ox: q.x, oy: q.y, oa: body.getAngle() };
    touch(item, q.sit ? 'sitter' : 'loose');
    items.push(item);
  }

  function outline(body, shape, k, bounce) {
    shape.p.forEach(function(p) {
      var pts = [];
      for (var i = 0; i < p.length; i += 2) pts.push({ x: (p[i] - shape.w / 2) * k / PX, y: (p[i + 1] - shape.h / 2) * k / PX });
      body.createFixture(new planck.Polygon(pts), { density: 1, friction: 0.55, restitution: bounce });
    });
  }

  // what a cutout touches, and whether it is drawn before or behind the title
  function touch(item, as) {
    item.as = as;
    for (var f = item.body.getFixtureList(); f; f = f.getNext()) {
      f.setFilterData({ groupIndex: 0, categoryBits: AS[as][0], maskBits: AS[as][1] });
    }
    var home = as === 'sitter' ? front : layer;
    if (item.el.parentNode !== home) home.appendChild(item.el);
  }

  /* ── Sorting: each cutout travels to the stack of its years, oldest first, and drops onto it ── */
  function sort() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    stacks = (W < 700 ? STACKS_PHONE : STACKS).map(function(s, i, all) {
      return { upTo: s[0], label: s[1], l: i * W / all.length, w: W / all.length, n: 0, filled: 0 };
    });
    years.textContent = '';
    stacks.forEach(function(s, i) {
      years.appendChild(document.createElement('span')).textContent = s.label;
      if (i) ground.createFixture(new planck.Box(1 / PX, H / 2 / PX, { x: s.l / PX, y: H / 2 / PX }, 0),
        { friction: 0.1, filterCategoryBits: FENCE });
    });
    years.hidden = false;
    sorted = true;
    // the tallest stack must fit the room: if it would not, every cutout gets smaller by the same amount on its way
    shrink = 1;
    if (LOOK) {
      items.forEach(function(it) { stackOf(it).n += it.w * it.h; });
      var most = Math.max.apply(null, stacks.map(function(s) { return s.n; }));
      shrink = Math.min(1, Math.sqrt(H * 0.8 * stacks[0].w * 0.72 / most), stacks[0].w * 0.94 / Math.max.apply(null, items.map(function(it) { return it.w; })));
      stacks.forEach(function(s) { s.n = 0; });
    }
    quiet = 0;
    items.slice().sort(function(a, b) { return a.year - b.year; }).forEach(function(it, i) { it.leaves = clock + i * 0.045; });
  }
  function stackOf(it) {
    for (var i = 0; i < stacks.length; i++) if (it.year <= stacks[i].upTo) return stacks[i];
  }
  function send(it) {
    var s = stackOf(it), to = it.scale === shrink ? 1 : shrink, w = it.w * to, h = it.h * to, size = Math.sqrt(w * h), p = it.body.getPosition(), a = it.body.getAngle();
    var row = Math.max(1, Math.round(s.w / (sizeOf() * shrink * 1.15))), slot = s.n++ % row;
    var rim = Math.hypot(w, h) / 2, pad = Math.min(w / 2 + 4, s.w / 2);
    s.filled += w * h / s.w;
    it.leaves = null;
    // it stops just above its stack, under the page's button, and falls the rest
    it.trip = { t: 0, from: it.scale, to: shrink, x: p.x * PX, y: p.y * PX, a: a,
      tx: Math.max(s.l + pad, Math.min(s.l + s.w - pad, s.l + (slot + 0.5) * s.w / row)),
      ty: Math.max(limit + rim, Math.min(H - s.filled - size * 0.7, H - rim)),
      ta: Math.round(a / (2 * Math.PI)) * 2 * Math.PI };
    touch(it, 'flying');
    it.body.setAwake(true);
    it.body.setGravityScale(0);
  }
  function travel(it) {
    var m = it.trip;
    m.t = Math.min(1, m.t + STEP / FLIGHT);
    var e = m.t < 0.5 ? 4 * m.t * m.t * m.t : 1 - Math.pow(2 - 2 * m.t, 3) / 2;
    it.scale = m.from + (m.to - m.from) * e;
    it.body.setTransform({ x: (m.x + (m.tx - m.x) * e) / PX, y: (m.y + (m.ty - m.y) * e) / PX }, m.a + (m.ta - m.a) * e);
    it.body.setLinearVelocity({ x: 0, y: 0 });
    it.body.setAngularVelocity(0);
    if (m.t < 1) return;
    it.trip = null;
    if (m.from !== m.to) {
      for (var f = it.body.getFixtureList(), next; f; f = next) {
        next = f.getNext();
        it.body.destroyFixture(f);
      }
      outline(it.body, it.shape, it.k * m.to, 0.1);
      it.w *= m.to / m.from;
      it.h *= m.to / m.from;
    }
    it.body.setGravityScale(1);
    touch(it, 'sorted');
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
      it.was = it.scale;
      it.ox = p.x * PX;
      it.oy = p.y * PX;
      it.oa = it.body.getAngle();
      var held = drag && drag.item === it;
      if (it.leaves != null && it.leaves <= clock && !held) send(it);
      if (it.trip) {
        travel(it);
        quiet = 0;
      }
      // one thrown above the title may land on it
      if (it.thrown && ledge && !held && it.oy + Math.min(it.w, it.h) / 2 < ledge.t) {
        it.thrown = false;
        touch(it, 'sitter');
      }
    }
    world.step(STEP, 6, 2);
    if (!sorted && quiet > 1.2 && hops < 8 && !queue.length && !drag) hopDown();
    if (quiet > (sorted ? 1.6 : 3.5)) items.forEach(function(it) { it.body.setAwake(false); });   // end the last small shivers
  }

  // a cutout that came to rest beside the button or the title hops to where the heap is lowest on its side
  function hopDown() {
    var size = sizeOf(), cols = Math.max(3, Math.round(W / size)), tops = Array(cols).fill(H), high = null;
    items.forEach(function(it) {
      var p = it.body.getPosition(), x = p.x * PX, top = p.y * PX - Math.min(it.w, it.h) / 2;
      var c = Math.max(0, Math.min(cols - 1, Math.floor(x / W * cols)));
      if (ledge && p.y * PX < ledge.t) return;       // it sits on the title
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
      it.el.style.transform = 'translate3d(' + (x - it.shape.w * it.k / 2).toFixed(2) + 'px,' + (y - it.shape.h * it.k / 2).toFixed(2) + 'px,0) rotate(' + a.toFixed(4) + 'rad)' +
        (it.scale === 1 ? '' : ' scale(' + (it.was + (it.scale - it.was) * mix).toFixed(4) + ')');
    }
  }

  function resting() {
    return !queue.length && !drag && items.every(function(it) { return it.leaves == null && !it.trip && !it.body.isAwake(); });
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

  // the button stops the movement while it lasts (the pile jumps to its rest), then offers the sort, then another drop
  var falling = false;
  function label(on) {
    falling = on;
    button.hidden = false;
    button.textContent = on ? 'Stop the memes' : sorted ? 'Drop them again' : 'Sort by year';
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
    if (falling) return finish();
    if (sorted) return start(still.matches);
    sort();
    if (still.matches) return finish();
    label(true);
    last = performance.now();
    run();
  });

  function start(settled) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    layer.textContent = front.textContent = '';
    items = [];
    sorted = false;
    years.hidden = true;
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
    if (item.trip) return;                            // on its way to a stack
    item.body.setAwake(true);
    if (sorted) touch(item, 'held');
    else if (item.as === 'sitter') touch(item, 'loose');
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
    if (sorted && d.item.leaves == null) send(d.item);      // back to its years
    else if (d.moved) d.item.thrown = true;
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
      var again = sorted;
      start(true);
      if (again) {
        sort();
        finish();
      }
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
    // the title lands first (meme_viz.css); the room is measured once nothing in it moves
    var title = layer.parentNode.getAnimations ? layer.parentNode.getAnimations({ subtree: true }) : [];
    title = Promise.all(title.map(function(a) { return a.finished.catch(function() {}); }));
    return Promise.all([soon(Promise.all(ready), 2500), soon(title, 2500)]).then(function() {
      shapes = rows.filter(function(s) { return s.y; });     // the year is what the heap is sorted by
      start(still.matches);
    });
  }).catch(function(err) { console.warn('pile:', err); });   // without it the title stands alone
})();
