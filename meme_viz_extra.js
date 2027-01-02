/* ══════════════════════════════════════════════════════════════════════════
   INTERACTIVE EXPLORATIONS
   Loaded after meme_viz.js; reuses its globals (DATA, D0_DATA, VARIANTS_DATA,
   TRANSFORM_MAP, showTip/moveTip/hideTip, openPanel, openDetail, escHtml…).
   Each visualization is built lazily the first time its section nears the
   viewport, and rebuilt on resize.
   ══════════════════════════════════════════════════════════════════════════ */
(function() {
  'use strict';

  const EXTENT_ORDER = ['Minimal', 'Moderate', 'Substantial'];   // no annotated variant is a Parody
  // EXTENT_COLOR (rings, frames) and EXTENT_TEXT (labels), TICK_PX, LABEL_PX, MUTED_INK, titleInset()
  // and textWidth() come from meme_viz.js
  const DIM_ORDER = ['CaptionChange', 'VisualSubstrate', 'MediumShift', 'StyleShift',
                     'CompositionShift', 'CrossoverMerge', 'LanguageShift', 'Localization'];
  /* Wikidata items as they appear in meme_ontology.ttl (wdp:P123 / wdp:P495) */
  const PLATFORM_QID = {
    TwitterX: 'Q918', TikTok: 'Q48938223', YouTube: 'Q866', Reddit: 'Q1136', Instagram: 'Q209330',
    Facebook: 'Q355', Tumblr: 'Q384060', '4chan': 'Q238330', iFunny: 'Q97573363', Twitch: 'Q4555537',
    Vine: 'Q3700238', Imgur: 'Q355022', DeviantArt: 'Q46523', Discord: 'Q22907849', '9gag': 'Q277421',
    FunnyJunk: 'Q63891999', Snapchat: 'Q333618', SomethingAwful: 'Q1048635', KnowYourMeme: 'Q2071334'
  };
  const REGION_QID = {
    UnitedStates: 'wd:Q30', Japan: 'wd:Q17', UnitedKingdom: 'wd:Q145', Worldwide: 'memo:Worldwide',
    China: 'wd:Q148', Brazil: 'wd:Q155', India: 'wd:Q668', France: 'wd:Q142',
    SouthKorea: 'wd:Q884', Russia: 'wd:Q159', Mexico: 'wd:Q96'
  };

  const built = {};
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DUR = reduceMotion ? 0 : 1;

  /* ── Shared helpers ────────────────────────────────────────────────────── */
  function memes() { return (DATA && DATA.memes) ? DATA.memes : {}; }
  function memeImg(m) { return m ? memeThumb(m) : ''; }
  function yearOf(m) {
    const y = parseInt(m && m.year, 10);
    return Number.isFinite(y) ? y : null;
  }
  function wrapSize(wrap, fallbackH) {
    const r = wrap.getBoundingClientRect();
    return { W: Math.max(280, r.width || 900), H: Math.max(260, r.height || fallbackH || 560) };
  }
  function makeCanvas(wrap, W, H) {
    const dpr = window.devicePixelRatio || 1;
    const c = document.createElement('canvas');
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    c.style.width = W + 'px';
    c.style.height = H + 'px';
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    wrap.appendChild(c);
    return { canvas: c, ctx };
  }
  function tipWithImage(m, extra) {
    const src = escHtml(memeImg(m));
    return (src ? `<img class="tip-thumb" src="${src}" alt="">` : '') +
      `<b>${escHtml(slugToName(m.slug))}</b>` + (extra ? `<br>${extra}` : '');
  }
  function sparqlHref(query) { return 'sparql.html?q=' + encodeURIComponent(query); }
  // canvas text in the same face as the SVG chart text (the page's interface font)
  let fontFamily = null;
  function chartFont() {
    if (!fontFamily) fontFamily = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
    return fontFamily;
  }
  const SPARQL_PREFIXES =
    'PREFIX memo: <https://purl.org/memo#>\n' +
    'PREFIX wdp:  <http://www.wikidata.org/prop/direct/>\n' +
    'PREFIX wd:   <http://www.wikidata.org/entity/>\n' +
    'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n\n';

  function lazyBuild(id, fn) {
    const section = document.getElementById(id);
    if (!section) return;
    const obs = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      obs.disconnect();
      built[id] = fn;
      try { fn(); } catch (err) { console.error('[extra] ' + id, err); }
    }, { rootMargin: '300px 0px' });
    obs.observe(section);
  }

  let started = false;
  window.buildExtraGraphs = function() {
    if (started || !DATA) return;
    started = true;
    lazyBuild('sec-family', buildFamilyTree);
    lazyBuild('sec-spectrum', buildSpectrum);
    lazyBuild('sec-walk', buildGraphWalk);
    lazyBuild('sec-confidence', buildConfidence);
    lazyBuild('sec-flow', buildFlow);
    lazyBuild('sec-references', buildReferences);
    lazyBuild('sec-platform-time', buildPlatformChapters);
  };

  // A tooltip left open by a hovered chart shouldn't follow the page as it scrolls
  window.addEventListener('scroll', () => { if (typeof hideTip === 'function' && tip) hideTip(); }, { passive: true });

  let resizeT;
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => {
      if (Math.abs(window.innerWidth - lastW) < 40) return; // ignore mobile URL-bar jitter
      lastW = window.innerWidth;
      Object.keys(built).forEach(id => {
        if (id === 'sec-walk') return; // keeps its own state; svg scales via viewBox
        try { built[id](); } catch (err) { console.error(err); }
      });
    }, 300);
  });

  function controlBtn(label, onClick, extraClass) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'viz-btn' + (extraClass ? ' ' + extraClass : '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  function setActive(container, btn) {
    container.querySelectorAll('.viz-btn[data-group]').forEach(b => {
      if (b.dataset.group !== btn.dataset.group) return;
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));   // the selected choice is only a change of face: say it
    });
  }

  /* ═════════════════════════════════════════════════════════════════════════
     1. VARIANT FAMILY TREE — radial: rings = extent, sectors = dimension
     ═════════════════════════════════════════════════════════════════════════ */
  let familyCurrent = null;

  function familyGroups() {
    const varById = {};
    (VARIANTS_DATA || []).forEach(v => { varById[String(v.photo_id)] = v; });
    const groups = {};
    Object.values(TRANSFORM_MAP).forEach(a => {
      const slug = (a.memeConceptIRI || '').split('#')[1] || '';
      const g = groups[a.memeName] || (groups[a.memeName] = { name: a.memeName, slug, variants: [], seen: {} });
      const key = String(a.captionText || '').toLowerCase().replace(/\s+/g, ' ').trim() || a.imageURL || a.photoId;
      if (g.seen[key]) return;
      g.seen[key] = true;
      const v = varById[String(a.photoId)];
      g.variants.push({
        id: String(a.photoId),
        title: a.variantTitle || (v && v.title) || 'Variant',
        extent: EXTENT_ORDER.includes(a.transformationExtent) ? a.transformationExtent : 'Moderate',
        dims: Array.isArray(a.transformationDimension) ? a.transformationDimension : [a.transformationDimension].filter(Boolean),
        type: a.variantImageType || '',
        img: variantThumb(a.photoId)
      });
    });
    return Object.values(groups).sort((a, b) => a.name.localeCompare(b.name));
  }

  function buildFamilyTree() {
    const wrap = document.getElementById('graph-family');
    const bar = document.getElementById('family-controls');
    if (!wrap || !bar) return;
    const groups = familyGroups();
    if (!groups.length) {
      wrap.innerHTML = '<p class="viz-empty">No annotated variants available.</p>';
      return;
    }
    if (!familyCurrent || !groups.find(g => g.name === familyCurrent)) familyCurrent = groups[0].name;

    bar.innerHTML = '';
    const label = document.createElement('span');
    label.className = 'viz-controls-label';
    label.textContent = 'Meme';
    bar.appendChild(label);
    groups.forEach(g => {
      const b = controlBtn(g.name, () => {
        if (familyCurrent === g.name) return;
        familyCurrent = g.name;
        setActive(bar, b);
        drawFamily(wrap, groups.find(x => x.name === familyCurrent), true);
      });
      b.dataset.group = 'meme';
      b.classList.toggle('active', g.name === familyCurrent);
      b.setAttribute('aria-pressed', String(g.name === familyCurrent));
      bar.appendChild(b);
    });
    const legend = document.createElement('span');
    legend.className = 'viz-legend';
    legend.innerHTML = EXTENT_ORDER.map(e =>
      `<span><i style="background:${EXTENT_COLOR[e]}"></i>${e}</span>`).join('') +
      '<span class="viz-legend-note">Ring: extent. Sector: main dimension.</span>';
    bar.appendChild(legend);

    drawFamily(wrap, groups.find(g => g.name === familyCurrent), false);
  }

  function drawFamily(wrap, group, animateOut) {
    const render = () => renderFamily(wrap, group);
    const old = wrap.querySelector('svg');
    if (animateOut && old && DUR) {
      d3.select(old).selectAll('.fam-node, .fam-link, .fam-sector')
        .transition().duration(260).style('opacity', 0)
        .end().then(render, render);
    } else {
      render();
    }
  }

  function renderFamily(wrap, group) {
    const { W, H } = wrapSize(wrap, 620);
    // room outside the rings for two rows of sector labels, and under them for the caption
    const side = isMobile() ? 44 : 64;
    const R = Math.min(W / 2 - side, H / 2 - side - 24);
    const ringR = { Minimal: R * 0.5, Moderate: R * 0.75, Substantial: R };
    const coreR = R * 0.24;

    wrap.innerHTML = '';
    const svg = d3.select(wrap).append('svg')
      .attr('viewBox', `${-W / 2} ${-H / 2} ${W} ${H}`)
      .attr('class', 'fam-svg')
      .attr('role', 'img')
      .attr('aria-label', `Variant family tree for ${group.name}`);

    // Variant circles 56 px across (smaller on small charts). The top of the circle stays free for the
    // ring labels, so the sectors share what is left of the turn.
    let thumbR = Math.max(12, Math.min(28, R * 0.12));
    const gapHalf = Math.min(0.6, d3.max(EXTENT_ORDER, e =>
      Math.asin(Math.min(1, (textWidth(svg.node(), [e], LABEL_PX) / 2 + 8 + thumbR + 2.5) / ringR[e]))));

    // Sectors: primary dimension of each variant; angular span ∝ count
    const bySector = {};
    group.variants.forEach(v => {
      const dim = DIM_ORDER.find(d => v.dims.includes(d)) || v.dims[0] || 'Other';
      (bySector[dim] || (bySector[dim] = [])).push(v);
    });
    const sectors = Object.keys(bySector)
      .sort((a, b) => DIM_ORDER.indexOf(a) - DIM_ORDER.indexOf(b))
      .map(dim => ({ dim, items: bySector[dim].sort((a, b) => EXTENT_ORDER.indexOf(a.extent) - EXTENT_ORDER.indexOf(b.extent)) }));
    const total = group.variants.length;
    let a0 = gapHalf;
    sectors.forEach(s => {
      s.start = a0;
      s.span = (Math.PI * 2 - 2 * gapHalf) * (s.items.length / total);
      s.mid = s.start + s.span / 2;
      s.items.forEach((v, k) => {
        v.angle = s.start + s.span * (k + 0.5) / s.items.length;
        v.r = ringR[v.extent];
        v.sector = s;
      });
      a0 += s.span;
    });
    const polar = (ang, r) => [r * Math.sin(ang), -r * Math.cos(ang)];
    // smaller circles only where two would touch
    let gap = Infinity;
    group.variants.forEach((a, i) => group.variants.slice(i + 1).forEach(b => {
      const [ax, ay] = polar(a.angle, a.r), [bx, by] = polar(b.angle, b.r);
      gap = Math.min(gap, Math.hypot(ax - bx, ay - by));
    }));
    thumbR = Math.max(12, Math.min(thumbR, (gap - 6) / 2 - 2.5));

    const defs = svg.append('defs');
    defs.append('clipPath').attr('id', 'fam-clip').attr('clipPathUnits', 'objectBoundingBox')
      .append('circle').attr('cx', .5).attr('cy', .5).attr('r', .5);

    // Rings
    const ringG = svg.append('g').attr('class', 'fam-rings');
    EXTENT_ORDER.forEach(e => {
      ringG.append('circle').attr('r', ringR[e]).attr('fill', 'none')
        .attr('stroke', EXTENT_COLOR[e]).attr('stroke-opacity', .35).attr('stroke-dasharray', '3 5');
      ringG.append('text').attr('y', -ringR[e] - 5).attr('text-anchor', 'middle')
        .attr('class', 'fam-ring-label').attr('fill', EXTENT_TEXT[e])
        .style('font-size', LABEL_PX + 'px').style('letter-spacing', '0').text(e);
    });

    // Sector labels follow the circle; where one would run into its neighbour it moves out a row
    const labelRows = [];
    sectors.forEach(s => {
      s.label = `${s.dim} (${s.items.length})`;
      const w = textWidth(svg.node(), [s.label], LABEL_PX) / 2 + 6;
      let row = 0;
      for (; row < 2; row++) {
        const r = R + (isMobile() ? 20 : 34) + row * 16;
        const span = [s.mid - w / r, s.mid + w / r];
        const taken = labelRows[row] || (labelRows[row] = []);
        if (!taken.some(([a, b]) => span[0] < b && a < span[1])) { taken.push(span); break; }
      }
      s.labelR = R + (isMobile() ? 20 : 34) + Math.min(row, 1) * 16;
    });

    // Sector dividers + labels
    const sectG = svg.append('g');
    sectors.concat({ start: Math.PI * 2 - gapHalf, end: true }).forEach(s => {
      const [x1, y1] = polar(s.start, coreR + 6);
      const [x2, y2] = polar(s.start, R + 14);
      sectG.append('line').attr('class', 'fam-sector').attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2);
      if (s.end) return;
      const [lx, ly] = polar(s.mid, s.labelR);
      const deg = s.mid * 180 / Math.PI;
      const flip = deg > 90 && deg < 270;
      sectG.append('text').attr('class', 'fam-sector fam-sector-label')
        .attr('transform', `translate(${lx},${ly}) rotate(${flip ? deg - 180 : deg})`)
        .attr('text-anchor', 'middle').attr('dy', '.35em')
        .style('font-size', LABEL_PX + 'px').style('fill', MUTED_INK)
        .text(s.label);
    });

    // Branches: core → sector hub → variant
    const link = d3.linkRadial().angle(d => d[0]).radius(d => d[1]);
    const linkG = svg.append('g');
    const links = linkG.selectAll('path').data(group.variants).join('path')
      .attr('class', 'fam-link')
      .attr('d', v => {
        const hub = link({ source: [v.sector.mid, coreR], target: [v.sector.mid, coreR + (R - coreR) * 0.22] });
        const twig = link({ source: [v.sector.mid, coreR + (R - coreR) * 0.22], target: [v.angle, v.r - thumbR] });
        return hub + twig.replace(/^M/, 'L');
      })
      .attr('stroke', v => EXTENT_COLOR[v.extent]);
    links.each(function() {
      const len = this.getTotalLength();
      d3.select(this).attr('stroke-dasharray', len).attr('stroke-dashoffset', DUR ? len : 0);
    });
    links.transition().delay(v => DUR * (120 + EXTENT_ORDER.indexOf(v.extent) * 160))
      .duration(DUR * 650).ease(d3.easeCubicOut).attr('stroke-dashoffset', 0);

    // Core: original (bottom) + hovered variant (top, cross-fades)
    const m = memes()[group.slug];
    const core = svg.append('g').attr('class', 'fam-core');
    core.append('circle').attr('r', coreR + 3).attr('fill', '#111');
    const coreImg = core.append('image').attr('x', -coreR).attr('y', -coreR)
      .attr('width', coreR * 2).attr('height', coreR * 2)
      .attr('clip-path', 'url(#fam-clip)').attr('preserveAspectRatio', 'xMidYMid slice')
      .attr('href', memeImg(m));
    const hoverImg = core.append('image').attr('x', -coreR).attr('y', -coreR)
      .attr('width', coreR * 2).attr('height', coreR * 2)
      .attr('clip-path', 'url(#fam-clip)').attr('preserveAspectRatio', 'xMidYMid slice')
      .style('opacity', 0);
    // The caption names the centre image (or the hovered variant) under the outer ring and its labels,
    // where no variant circle can reach it; it sits on a paper halo.
    const sectBox = sectG.node().getBBox();
    const capTop = Math.min(Math.max(R + 14, sectBox.y + sectBox.height) + 8, H / 2 - TICK_PX - 6);
    const caption = svg.append('text').attr('class', 'fam-caption')
      .attr('x', 0).attr('y', capTop).attr('dy', '.71em').attr('text-anchor', 'middle')
      .style('font-size', TICK_PX + 'px').style('letter-spacing', '0').style('text-transform', 'none')
      .style('paint-order', 'stroke').style('stroke', 'var(--bg, #f7f5f0)').style('stroke-width', '4px')
      .style('stroke-linejoin', 'round').style('pointer-events', 'none')
      .text('Original: ' + group.name);
    core.style('cursor', 'pointer').on('click', () => {
      if (group.slug && memes()[group.slug]) openDetail(group.slug);
    });
    if (!m) coreImg.remove();

    // Variant nodes
    const nodes = svg.append('g').selectAll('g').data(group.variants).join('g')
      .attr('class', 'fam-node')
      .attr('transform', v => { const [x, y] = polar(v.angle, v.r); return `translate(${x},${y})`; })
      .attr('tabindex', 0)
      .attr('role', 'link')
      .attr('aria-label', v => `${v.title}: ${v.extent}, ${v.dims.join(', ')}`)
      .style('opacity', 0);
    nodes.append('circle').attr('r', thumbR + 2.5).attr('fill', v => EXTENT_COLOR[v.extent]);
    nodes.append('image').attr('x', -thumbR).attr('y', -thumbR).attr('width', thumbR * 2).attr('height', thumbR * 2)
      .attr('clip-path', 'url(#fam-clip)').attr('preserveAspectRatio', 'xMidYMid slice')
      .attr('href', v => v.img);
    nodes.transition().delay(v => DUR * (500 + EXTENT_ORDER.indexOf(v.extent) * 160))
      .duration(DUR * 380).style('opacity', 1);
    caption.raise();

    function focus(v, on) {
      nodes.classed('dim', on ? (d => d !== v) : false);
      links.classed('hot', on ? (d => d === v) : false).classed('dim', on ? (d => d !== v) : false);
      if (on) {
        hoverImg.attr('href', v.img).interrupt().transition().duration(DUR * 220).style('opacity', 1);
        caption.text(v.extent + ': ' + v.dims.join(' + '));
      } else {
        hoverImg.interrupt().transition().duration(DUR * 220).style('opacity', 0);
        caption.text('Original: ' + group.name);
      }
    }
    nodes
      .on('mouseenter focus', (e, v) => {
        focus(v, true);
        showTip(`<b>${escHtml(v.title)}</b><br>${escHtml(v.extent)}: ${escHtml(v.dims.join(', '))}` +
          (v.type ? `<br><small>variant image type: ${escHtml(v.type)}</small>` : '') +
          '<br><small>Click to open</small>', e.clientX != null ? e : { clientX: innerWidth / 2, clientY: innerHeight / 2 });
      })
      .on('mousemove', moveTip)
      .on('mouseleave blur', (e, v) => { focus(v, false); hideTip(); })
      .on('click', (e, v) => { hideTip(); location.hash = '#variant/' + encodeURIComponent(v.id); })
      .on('keydown', (e, v) => { if (e.key === 'Enter') location.hash = '#variant/' + encodeURIComponent(v.id); });
  }

  /* ═════════════════════════════════════════════════════════════════════════
     2. COLOUR SPECTRUM — every meme as its average colour (Manovich-style)
     ═════════════════════════════════════════════════════════════════════════ */
  let COLOR_DATA = null;
  let colorPromise = null;
  const spectrum = { mode: 'year', upTo: null, items: null, playing: null };

  function loadColors() {
    if (!colorPromise) {
      colorPromise = fetch('color_data.json').then(r => r.ok ? r.json() : {}).catch(() => ({}))
        .then(d => (COLOR_DATA = d));
    }
    return colorPromise;
  }

  function buildSpectrum() {
    const wrap = document.getElementById('graph-spectrum');
    const bar = document.getElementById('spectrum-controls');
    if (!wrap || !bar) return;
    if (!COLOR_DATA) {
      wrap.innerHTML = '<p class="viz-empty">Loading colour data…</p>';
      loadColors().then(buildSpectrum);
      return;
    }
    if (!spectrum.items) {
      // the squares sit on the page paper: the ones too close to it (contrast under 1.35:1) get a faint outline
      const lum = c => { const { r, g, b } = d3.rgb(c); return [r, g, b].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; })
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0); };
      const paper = lum(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#f7f5f0');
      spectrum.items = Object.keys(memes()).filter(s => COLOR_DATA[s]).map(slug => {
        const m = memes()[slug];
        const c = COLOR_DATA[slug];
        const fill = `hsl(${c.h},${c.s}%,${c.l}%)`, L = lum(fill);
        return { slug, m, h: +c.h || 0, s: +c.s || 0, l: +c.l || 0, year: yearOf(m),
                 fill, pale: (Math.max(L, paper) + .05) / (Math.min(L, paper) + .05) < 1.35, x: 0, y: 0, size: 0 };
      });
    }
    const items = spectrum.items;
    const years = items.map(d => d.year).filter(y => y && y >= 1990);
    const yMin = Math.max(1995, d3.min(years) || 1995);
    const yMax = d3.max(years) || 2026;
    if (spectrum.upTo == null) spectrum.upTo = yMax;

    // ── controls
    if (!bar.dataset.ready) {
      bar.dataset.ready = '1';
      const lab = document.createElement('span');
      lab.className = 'viz-controls-label';
      lab.textContent = 'Arrange by';
      bar.appendChild(lab);
      [['year', 'Year grid'], ['time', 'Hue over time'], ['wheel', 'Colour wheel'], ['plane', 'Hue × lightness']]
        .forEach(([mode, text]) => {
          const b = controlBtn(text, () => { spectrum.mode = mode; setActive(bar, b); layoutSpectrum(true); });
          b.dataset.group = 'mode';
          b.classList.toggle('active', mode === spectrum.mode);
          b.setAttribute('aria-pressed', String(mode === spectrum.mode));
          bar.appendChild(b);
        });
      const slider = document.createElement('label');
      slider.className = 'viz-slider';
      slider.innerHTML = `<span>Up to <b id="spectrum-year">${spectrum.upTo}</b></span>` +
        `<input type="range" id="spectrum-range" min="${yMin}" max="${yMax}" step="1" value="${spectrum.upTo}" aria-label="Show memes up to year">`;
      bar.appendChild(slider);
      const play = controlBtn('▶ Play', () => togglePlay(play, yMin, yMax), 'viz-btn-play');
      bar.appendChild(play);
      slider.querySelector('input').addEventListener('input', e => {
        spectrum.upTo = +e.target.value;
        document.getElementById('spectrum-year').textContent = spectrum.upTo;
        drawSpectrum();
      });
      const note = document.createElement('span');
      note.className = 'viz-note';
      note.id = 'spectrum-note';
      bar.appendChild(note);
    }

    // Data-driven caption: average saturation early vs recent
    const avgSat = (a, b) => d3.mean(items.filter(d => d.year >= a && d.year <= b), d => d.s);
    const early = avgSat(1995, 2011), late = avgSat(2018, 2026);
    const noteEl = document.getElementById('spectrum-note');
    if (noteEl && early != null && late != null) {
      noteEl.textContent = `Avg. saturation ${Math.round(early)}% (≤2011) → ${Math.round(late)}% (2018+)`;
    }

    wrap.innerHTML = '';
    const { W, H } = wrapSize(wrap, 560);
    const { canvas, ctx } = makeCanvas(wrap, W, H);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Every meme drawn as its average colour');
    spectrum.ctx = ctx; spectrum.W = W; spectrum.H = H; spectrum.yMin = yMin; spectrum.yMax = yMax;
    spectrum.labels = [];
    layoutSpectrum(false);

    canvas.addEventListener('mousemove', e => {
      if (!spectrum.tree) return;
      const r = canvas.getBoundingClientRect();
      const d = spectrum.tree.find(e.clientX - r.left, e.clientY - r.top, 14);
      canvas.style.cursor = d ? 'pointer' : 'default';
      if (d) {
        showTip(tipWithImage(d.m, `${d.year || 'year unknown'}, hsl(${Math.round(d.h)}°, ${Math.round(d.s)}%, ${Math.round(d.l)}%)`), e);
      } else hideTip();
    });
    canvas.addEventListener('mouseleave', hideTip);
    canvas.addEventListener('click', e => {
      if (!spectrum.tree) return;
      const r = canvas.getBoundingClientRect();
      const d = spectrum.tree.find(e.clientX - r.left, e.clientY - r.top, 14);
      if (d) { hideTip(); openDetail(d.slug); }
    });
  }

  function togglePlay(btn, yMin, yMax) {
    if (spectrum.playing) {
      clearInterval(spectrum.playing);
      spectrum.playing = null;
      btn.textContent = '▶ Play';
      return;
    }
    const input = document.getElementById('spectrum-range');
    let y = Math.max(yMin, 2004);
    btn.textContent = '❚❚ Pause';
    spectrum.playing = setInterval(() => {
      spectrum.upTo = y;
      input.value = y;
      document.getElementById('spectrum-year').textContent = y;
      drawSpectrum();
      if (++y > yMax) { clearInterval(spectrum.playing); spectrum.playing = null; btn.textContent = '▶ Play'; }
    }, 380);
  }

  function layoutSpectrum(animate) {
    const { W, H, items } = spectrum;
    if (!spectrum.ctx) return;
    // the widest left label (a year, 300°, L100) starts on the box's left edge, the title edge; the count
    // of memes sits above the squares
    spectrum.ctx.font = `${TICK_PX}px ${chartFont()}`;
    const labelW = d3.max(['0000', '300°', 'L100', 'n/a'], s => spectrum.ctx.measureText(s).width);
    const pad = { l: Math.ceil(labelW) + 6, r: 16, t: 28, b: 30 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const known = y => y && y >= 1990;
    items.forEach(d => { d.px = d.x; d.py = d.y; d.psize = d.size; });
    spectrum.labels = [];

    if (spectrum.mode === 'year') {
      const sorted = items.slice().sort((a, b) =>
        (known(a.year) ? a.year : 9999) - (known(b.year) ? b.year : 9999) || a.h - b.h);
      const cell = Math.max(3, Math.floor(Math.sqrt((iw * ih) / sorted.length)));
      const cols = Math.max(1, Math.floor(iw / cell));
      let lastYear = null;
      sorted.forEach((d, i) => {
        d.x = pad.l + (i % cols) * cell + cell / 2;
        d.y = pad.t + Math.floor(i / cols) * cell + cell / 2;
        d.size = cell - 1;
        const yLabel = known(d.year) ? d.year : 'n/a';
        if (yLabel !== lastYear && (i % cols) < cols) {
          if (!spectrum.labels.length || d.y - spectrum.labels[spectrum.labels.length - 1].y > TICK_PX + 3) {
            spectrum.labels.push({ x: pad.l - 6, y: d.y, text: String(yLabel), align: 'right' });
          }
          lastYear = yLabel;
        }
      });
    } else if (spectrum.mode === 'time') {
      const x = d3.scaleLinear().domain([spectrum.yMin - 0.5, spectrum.yMax + 0.5]).range([pad.l, pad.l + iw]);
      const y = d3.scaleLinear().domain([0, 360]).range([pad.t, pad.t + ih]);
      const bw = iw / (spectrum.yMax - spectrum.yMin + 1);
      items.forEach(d => {
        const yr = known(d.year) ? Math.max(spectrum.yMin, d.year) : spectrum.yMax;
        d.x = x(yr) + (hash(d.slug) - .5) * bw * .8;
        d.y = y(d.h);
        d.size = known(d.year) ? 3 : 0; // undated memes have no place on a time axis
      });
      x.ticks(Math.min(12, Math.floor(iw / 70))).forEach(t => spectrum.labels.push({ x: x(t), y: H - 10, text: String(t), align: 'center' }));
      [0, 60, 120, 180, 240, 300].forEach(h => spectrum.labels.push({ x: pad.l - 6, y: y(h), text: h + '°', align: 'right' }));
    } else if (spectrum.mode === 'wheel') {
      const cx = pad.l + iw / 2, cy = pad.t + ih / 2, R = Math.min(iw, ih) / 2;
      items.forEach(d => {
        const a = (d.h - 90) * Math.PI / 180;
        const r = R * Math.sqrt(d.s / 100);
        d.x = cx + r * Math.cos(a) + (hash(d.slug) - .5) * 3;
        d.y = cy + r * Math.sin(a) + (hash(d.slug + 'y') - .5) * 3;
        d.size = 3.2;
      });
      spectrum.labels.push({ x: cx, y: cy + 4, text: 'grey', align: 'center' });
      spectrum.labels.push({ x: cx, y: pad.t + 10, text: 'saturated →', align: 'center', rim: true });
    } else {
      const x = d3.scaleLinear().domain([0, 360]).range([pad.l, pad.l + iw]);
      const y = d3.scaleLinear().domain([100, 0]).range([pad.t, pad.t + ih]);
      items.forEach(d => {
        d.x = x(d.h) + (hash(d.slug) - .5) * 2;
        d.y = y(d.l) + (hash(d.slug + 'l') - .5) * 2;
        d.size = 3;
      });
      [0, 60, 120, 180, 240, 300, 360].forEach(h => spectrum.labels.push({ x: x(h), y: H - 10, text: h + '°', align: 'center' }));
      [0, 50, 100].forEach(l => spectrum.labels.push({ x: pad.l - 6, y: y(l), text: 'L' + l, align: 'right' }));
    }

    spectrum.tree = null;
    if (spectrum.timer) spectrum.timer.stop();
    if (!animate || !DUR || !items[0].psize) {
      items.forEach(d => { d.cx = d.x; d.cy = d.y; d.csize = d.size; });
      drawSpectrum();
      spectrum.tree = d3.quadtree(items.filter(d => d.size > 0), d => d.cx, d => d.cy);
      return;
    }
    const n = items.length;
    const order = new Map(items.slice().sort((a, b) => a.h - b.h).map((d, i) => [d, i / n]));
    const total = 1100;
    spectrum.timer = d3.timer(elapsed => {
      items.forEach(d => {
        const t = d3.easeCubicInOut(Math.max(0, Math.min(1, (elapsed - order.get(d) * 350) / (total - 350))));
        d.cx = d.px + (d.x - d.px) * t;
        d.cy = d.py + (d.y - d.py) * t;
        d.csize = d.psize + (d.size - d.psize) * t;
      });
      drawSpectrum();
      if (elapsed > total) {
        spectrum.timer.stop();
        spectrum.tree = d3.quadtree(items.filter(d => d.size > 0), d => d.cx, d => d.cy);
      }
    });
  }

  function drawSpectrum() {
    const { ctx, W, H, items, upTo } = spectrum;
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);   // drawn on the page paper
    let shown = 0;
    ctx.strokeStyle = 'rgba(103,98,90,.45)';
    ctx.lineWidth = 1;
    items.forEach(d => {
      const visible = !d.year || d.year < 1990 || d.year <= upTo;
      if (visible) shown++;
      ctx.globalAlpha = visible ? 1 : 0.1;
      ctx.fillStyle = d.fill;
      const s = d.csize;
      if (s < 0.3) return;
      ctx.fillRect(d.cx - s / 2, d.cy - s / 2, s, s);
      if (d.pale && visible) {
        if (s >= 4) ctx.strokeRect(d.cx - s / 2 + .5, d.cy - s / 2 + .5, s - 1, s - 1);
        else ctx.strokeRect(d.cx - s / 2, d.cy - s / 2, s, s);
      }
    });
    ctx.globalAlpha = 1;
    ctx.fillStyle = MUTED_INK;
    ctx.font = `${TICK_PX}px ${chartFont()}`;
    ctx.textBaseline = 'middle';
    // labels inside the field (the wheel's "grey", "saturated →") sit on a paper halo over the squares
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#f7f5f0';
    spectrum.labels.forEach(l => {
      ctx.textAlign = l.align === 'right' ? 'right' : 'center';
      ctx.strokeText(l.text, l.x, l.y);
      ctx.fillText(l.text, l.x, l.y);
    });
    ctx.textAlign = 'right';
    ctx.fillStyle = '#141414';
    ctx.font = `${LABEL_PX}px ${chartFont()}`;
    ctx.fillText(`${shown.toLocaleString()} memes`, W - 12, 12);
  }

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 10000) / 10000;
  }

  /* ═════════════════════════════════════════════════════════════════════════
     3. KNOWLEDGE-GRAPH WALK — expand a meme into its properties and back
     ═════════════════════════════════════════════════════════════════════════ */
  // `text`: the pill's label colour, ink or white, whichever reads at 4.5:1 or more on that fill
  const PROP_FIELDS = {
    hasFormat:          { label: 'format',       color: '#c8742a', text: '#141414' },   /* 3:1 on paper, like the ontology graph */
    hasOriginPlatform:  { label: 'platform',     color: '#3a8fd8', text: '#141414' },
    hasImageType:       { label: 'image type',   color: '#8e5cc9', text: '#fff' },
    hasTimePeriod:      { label: 'period',       color: '#2a9d6f', text: '#141414' },
    hasSubjectMatter:   { label: 'subject',      color: '#b03a4b', text: '#fff' },
    hasRegion:          { label: 'region',       color: '#7a7a2e', text: '#fff' }
  };
  const MAX_NODES = 140;
  let walk = null;

  // a property value as shown (platform names as people write them); the data value stays for queries
  function valueLabel(field, value) { return field === 'hasOriginPlatform' ? platformLabel(value) : value; }

  function propValues(m, field) {
    const v = m[field];
    const arr = Array.isArray(v) ? v : [v];
    return arr.filter(x => x && x !== 'Unknown');
  }

  function propIndex() {
    if (walk && walk.index) return walk.index;
    const idx = {};
    Object.keys(PROP_FIELDS).forEach(f => { idx[f] = {}; });
    Object.values(memes()).forEach(m => {
      Object.keys(PROP_FIELDS).forEach(f => {
        propValues(m, f).forEach(v => { (idx[f][v] || (idx[f][v] = [])).push(m.slug); });
      });
    });
    Object.values(idx).forEach(byVal => Object.values(byVal).forEach(list =>
      list.sort((a, b) => (memes()[b].popularityViews || 0) - (memes()[a].popularityViews || 0))));
    return idx;
  }

  function propSparql(field, value) {
    const local = String(value).replace(/\s+/g, '_');
    let triple = null;
    if (field === 'hasFormat') triple = `wdp:P2283 memo:${local}`;
    else if (field === 'hasImageType') triple = `memo:hasImageType memo:${local}`;
    else if (field === 'hasTimePeriod') triple = `wdp:P2408 memo:${local}`;
    else if (field === 'hasSubjectMatter') triple = `memo:hasSubjectMatter memo:${local}`;
    else if (field === 'hasOriginPlatform' && PLATFORM_QID[value]) triple = `wdp:P123 wd:${PLATFORM_QID[value]}`;
    else if (field === 'hasRegion' && REGION_QID[value]) triple = `wdp:P495 ${REGION_QID[value]}`;
    if (!triple) return null;
    return SPARQL_PREFIXES +
      `SELECT ?meme ?label ?views WHERE {\n  ?meme a memo:MemeConcept ;\n        ${triple} ;\n        rdfs:label ?label .\n` +
      `  OPTIONAL { ?meme memo:views ?views }\n}\nORDER BY DESC(?views)\nLIMIT 50`;
  }
  function memeSparql(slug) {
    return SPARQL_PREFIXES + `SELECT ?property ?value WHERE {\n  <https://purl.org/memo#${slug}> ?property ?value .\n}`;
  }

  function buildGraphWalk() {
    const wrap = document.getElementById('graph-walk');
    const bar = document.getElementById('walk-controls');
    if (!wrap || !bar) return;
    walk = { index: propIndex(), nodes: [], links: [], byId: new Map(), trail: [] };

    bar.innerHTML = '';
    const form = document.createElement('form');
    form.className = 'viz-search';
    form.innerHTML = '<input type="search" placeholder="Start from a meme…" aria-label="Start the walk from a meme" list="walk-suggest">' +
      '<datalist id="walk-suggest"></datalist>';
    const input = form.querySelector('input');
    const list = form.querySelector('datalist');
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      if (q.length < 2) { list.innerHTML = ''; return; }
      list.innerHTML = Object.keys(memes()).filter(s => s.includes(q.replace(/\s+/g, '-'))).slice(0, 12)
        .map(s => `<option value="${escHtml(slugToName(s))}">`).join('');
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const q = input.value.trim().toLowerCase().replace(/\s+/g, '-');
      const slug = memes()[q] ? q : Object.keys(memes()).find(s => s.includes(q));
      if (slug) startWalk(slug);
    });
    bar.appendChild(form);
    bar.appendChild(controlBtn('Random start', () => startWalk(randomSeed())));
    const trail = document.createElement('div');
    trail.className = 'walk-trail';
    trail.id = 'walk-trail';
    bar.appendChild(trail);

    const { W, H } = wrapSize(wrap, 600);
    wrap.innerHTML = '';
    const svg = d3.select(wrap).append('svg').attr('viewBox', `${-W / 2} ${-H / 2} ${W} ${H}`)
      .attr('class', 'walk-svg').attr('role', 'img').attr('aria-label', 'Knowledge graph walk');
    svg.append('defs').append('clipPath').attr('id', 'walk-clip').attr('clipPathUnits', 'objectBoundingBox')
      .append('circle').attr('cx', .5).attr('cy', .5).attr('r', .5);
    const zoomG = svg.append('g');
    // Plain wheel keeps scrolling the page; Ctrl/⌘ + wheel zooms
    svg.call(d3.zoom().scaleExtent([0.3, 3])
      .filter(e => e.type === 'wheel' ? (e.ctrlKey || e.metaKey) : !e.button)
      .on('zoom', e => zoomG.attr('transform', e.transform)));
    walk.svg = svg;
    walk.linkG = zoomG.append('g').attr('class', 'walk-links');
    walk.nodeG = zoomG.append('g');

    const card = document.createElement('div');
    card.className = 'walk-card';
    card.id = 'walk-card';
    wrap.appendChild(card);
    const hint = document.createElement('div');
    hint.className = 'walk-hint';
    hint.textContent = 'Click a meme to reveal its properties. Click a property to pull in more memes that share it. Drag to move. Ctrl/⌘ + scroll to zoom.';
    wrap.appendChild(hint);

    // meme nodes 76 px across (48 on phones), with room around them
    walk.r = isMobile() ? 24 : 38;
    walk.sim = d3.forceSimulation(walk.nodes)
      .force('link', d3.forceLink(walk.links).id(d => d.id).distance(walk.r * 2 + (isMobile() ? 30 : 56)).strength(.7))
      .force('charge', d3.forceManyBody().strength(isMobile() ? -340 : -560))
      .force('collide', d3.forceCollide(d => d.type === 'meme' ? walk.r + 6 : isMobile() ? 30 : 46))
      .force('x', d3.forceX(isMobile() ? 0 : 70).strength(.04))
      .force('y', d3.forceY(0).strength(.06))
      .on('tick', walkTick);

    startWalk(randomSeed());
  }

  /* A start with something to see: the meme, its properties, and memes that share its format and its platform */
  function seedNeighbours(n) {
    const near = [];
    ['hasFormat', 'hasOriginPlatform'].forEach(f => {
      const v = propValues(n.m, f)[0];
      if (!v) return;
      const p = walk.byId.get('p:' + f + ':' + v);
      const pool = (walk.index[f][v] || []).filter(s => !walk.byId.has('m:' + s)).slice(0, 40);
      for (let i = 0; i < (isMobile() ? 2 : 4) && pool.length; i++) {
        const s = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
        const m = addMemeNode(s, p.x, p.y);
        addLink(p, m);
        near.push(m);
      }
    });
    near.forEach(m => Object.keys(PROP_FIELDS).forEach(f => propValues(m.m, f).forEach(v => {      // and what else they share
      const p = walk.byId.get('p:' + f + ':' + v);
      if (p) addLink(m, p);
    })));
  }

  function randomSeed() {
    const top = Object.values(memes()).filter(m => m.hasOriginPlatform && (m.hasFormat || []).length)
      .sort((a, b) => (b.popularityViews || 0) - (a.popularityViews || 0)).slice(0, 250);
    return top[Math.floor(Math.random() * top.length)].slug;
  }

  function startWalk(slug) {
    walk.nodes.length = 0;
    walk.links.length = 0;
    walk.byId.clear();
    walk.trail = [];
    const n = addMemeNode(slug, 0, 0);
    expandMeme(n);
    seedNeighbours(n);
    walkRender();
  }

  function addMemeNode(slug, x, y) {
    const id = 'm:' + slug;
    if (walk.byId.has(id)) return walk.byId.get(id);
    const n = { id, type: 'meme', slug, m: memes()[slug], x: x + (Math.random() - .5) * 20, y: y + (Math.random() - .5) * 20 };
    walk.nodes.push(n);
    walk.byId.set(id, n);
    return n;
  }
  function addPropNode(field, value, x, y) {
    const id = 'p:' + field + ':' + value;
    if (walk.byId.has(id)) return walk.byId.get(id);
    const n = { id, type: 'prop', field, value, offset: 0, x: x + (Math.random() - .5) * 20, y: y + (Math.random() - .5) * 20 };
    walk.nodes.push(n);
    walk.byId.set(id, n);
    return n;
  }
  function addLink(a, b) {
    const key = [a.id, b.id].sort().join('|');
    if (walk.links.some(l => l.key === key)) return;
    walk.links.push({ key, source: a, target: b });
  }

  function expandMeme(n) {
    n.expanded = true;
    Object.keys(PROP_FIELDS).forEach(f => propValues(n.m, f).forEach(v => {
      if (walk.nodes.length >= MAX_NODES) return;
      addLink(n, addPropNode(f, v, n.x, n.y));
    }));
    pushTrail(n);
    selectNode(n);
    walkRender();
  }

  function expandProp(n) {
    const pool = (walk.index[n.field][n.value] || []).filter(s => !walk.byId.has('m:' + s));
    const take = pool.slice(0, 6);
    take.forEach(s => {
      if (walk.nodes.length >= MAX_NODES) return;
      addLink(n, addMemeNode(s, n.x, n.y));
    });
    n.expanded = true;
    pushTrail(n);
    selectNode(n);
    walkRender();
  }

  function pushTrail(n) {
    walk.trail.push(n);
    const el = document.getElementById('walk-trail');
    if (!el) return;
    if (walk.trail.length < 2) { el.innerHTML = ''; return; }      // a trail starts with the second step
    el.innerHTML = walk.trail.slice(-6).map((t, i, arr) =>
      `<span class="walk-step walk-step-${t.type}"${t.type === 'prop' ? ` style="--c:${PROP_FIELDS[t.field].color}"` : ''}>` +
      escHtml(t.type === 'meme' ? slugToName(t.slug) : valueLabel(t.field, t.value)) + '</span>' + (i < arr.length - 1 ? '<span class="walk-arrow">→</span>' : '')).join('');
  }

  function selectNode(n) {
    walk.selected = n;
    const card = document.getElementById('walk-card');
    if (!card) return;
    if (n.type === 'meme') {
      const m = n.m;
      card.innerHTML =
        `<img src="${escHtml(memeImg(m))}" alt="">` +
        `<div class="walk-card-body"><b>${escHtml(slugToName(n.slug))}</b>` +
        `<small>${(m.popularityViews || 0).toLocaleString()} views, ${m.year ? 'from ' + escHtml(m.year) : 'year unknown'}</small>` +
        `<div class="walk-card-actions"><a href="#meme/${encodeURIComponent(n.slug)}">Open meme</a>` +
        `<a href="${sparqlHref(memeSparql(n.slug))}" target="_blank" rel="noopener">SPARQL ↗</a></div></div>`;
    } else {
      const total = (walk.index[n.field][n.value] || []).length;
      const q = propSparql(n.field, n.value);
      card.innerHTML =
        `<div class="walk-card-body"><small>${escHtml(PROP_FIELDS[n.field].label)}</small><b>${escHtml(valueLabel(n.field, n.value))}</b>` +
        `<small>${total.toLocaleString()} memes share this</small>` +
        `<div class="walk-card-actions"><button type="button" id="walk-more">Pull in 6 more</button>` +
        (q ? `<a href="${sparqlHref(q)}" target="_blank" rel="noopener">SPARQL ↗</a>` : '') + '</div></div>';
      card.querySelector('#walk-more').addEventListener('click', () => expandProp(n));
    }
    card.classList.add('show');
    walk.nodeG && walk.nodeG.selectAll('.walk-node').classed('selected', d => d === n);
  }

  function walkRender() {
    const drag = d3.drag()
      .on('start', (e, d) => { if (!e.active) walk.sim.alphaTarget(.2).restart(); d.fx = d.x; d.fy = d.y; })
      .on('drag', (e, d) => { d.fx = e.x; d.fy = e.y; })
      .on('end', (e, d) => { if (!e.active) walk.sim.alphaTarget(0); d.fx = null; d.fy = null; });

    walk.linkG.selectAll('line').data(walk.links, l => l.key).join(
      enter => enter.append('line').attr('stroke-opacity', 0).call(s => s.transition().duration(DUR * 400).attr('stroke-opacity', .5))
    );

    walk.nodeG.selectAll('.walk-node').data(walk.nodes, d => d.id).join(enter => {
      const g = enter.append('g').attr('class', d => 'walk-node walk-' + d.type)
        .attr('tabindex', 0).style('cursor', 'pointer').style('opacity', 0).call(drag);
      g.transition().duration(DUR * 400).style('opacity', 1);
      const memeG = g.filter(d => d.type === 'meme');
      const r = walk.r;
      memeG.append('circle').attr('r', r);
      memeG.append('image').attr('x', 2 - r).attr('y', 2 - r).attr('width', 2 * r - 4).attr('height', 2 * r - 4)
        .attr('clip-path', 'url(#walk-clip)').attr('preserveAspectRatio', 'xMidYMid slice')
        .attr('href', d => memeImg(d.m));
      const propG = g.filter(d => d.type === 'prop');
      propG.append('rect').attr('rx', 13).attr('height', 26).attr('y', -13)
        .attr('fill', d => PROP_FIELDS[d.field].color);
      propG.append('text').attr('dy', '.35em').attr('text-anchor', 'middle')
        .style('font-size', LABEL_PX + 'px').style('fill', d => PROP_FIELDS[d.field].text).text(d => valueLabel(d.field, d.value));
      propG.each(function() {
        const t = d3.select(this).select('text').node();
        const w = Math.max(40, t.getComputedTextLength() + 18);
        d3.select(this).select('rect').attr('x', -w / 2).attr('width', w);
      });
      g.on('click', (e, d) => {
        if (e.defaultPrevented) return;
        if (d.type === 'meme') { d.expanded ? selectNode(d) : expandMeme(d); }
        else expandProp(d);
      })
        .on('keydown', (e, d) => { if (e.key === 'Enter') d.type === 'meme' ? expandMeme(d) : expandProp(d); })
        .on('mouseenter', (e, d) => showTip(d.type === 'meme'
          ? tipWithImage(d.m, `${(d.m.popularityViews || 0).toLocaleString()} views`)
          : `<small>${escHtml(PROP_FIELDS[d.field].label)}</small><br><b>${escHtml(valueLabel(d.field, d.value))}</b>`, e))
        .on('mousemove', moveTip)
        .on('mouseleave', hideTip);
      return g;
    });
    walk.nodeG.selectAll('.walk-node').classed('expanded', d => !!d.expanded).classed('selected', d => d === walk.selected);

    walk.sim.nodes(walk.nodes);
    walk.sim.force('link').links(walk.links);
    walk.sim.alpha(.9).restart();
  }

  function walkTick() {
    if (walk.nodes.length < 30) {        // a small graph stays in view, and clear of the card in its corner
      const [x0, y0, w, h] = walk.svg.attr('viewBox').split(' ').map(Number), phone = isMobile();
      walk.nodes.forEach(n => {
        const p = n.type === 'meme' ? walk.r + 4 : 60;
        n.x = Math.max(x0 + p, Math.min(x0 + w - p, n.x));
        n.y = Math.max(y0 + Math.min(p, walk.r + 4), Math.min(y0 + h - walk.r - 44, n.y));
        if (!phone && n.x < x0 + 250 + p && n.y < y0 + 270 + walk.r) {
          if (x0 + 250 + p - n.x < y0 + 270 + walk.r - n.y) n.x = x0 + 250 + p; else n.y = y0 + 270 + walk.r;
        }
      });
    }
    walk.linkG.selectAll('line')
      .attr('x1', l => l.source.x).attr('y1', l => l.source.y)
      .attr('x2', l => l.target.x).attr('y2', l => l.target.y);
    walk.nodeG.selectAll('.walk-node').attr('transform', d => `translate(${d.x},${d.y})`);
  }

  /* ═════════════════════════════════════════════════════════════════════════
     4. PLATFORM CHAPTERS — the four periods in words; opening one picks out its ribbon in the platform chart
     ═════════════════════════════════════════════════════════════════════════ */
  const PERIODS = { 'Pre2010': 'Pre2010', '2010-2015': 'Period2010to2015', '2016-2020': 'Period2016to2020', '2021-present': 'Period2021toPresent' };
  const PERIOD_NAME = { 'Pre2010': 'Before 2010', '2010-2015': '2010 to 2015', '2016-2020': '2016 to 2020', '2021-present': '2021 to now' };

  function buildPlatformChapters() {
    const box = document.getElementById('platform-chapters');
    const periods = ((DATA.graphs || {}).platformTime || {}).periods || [];
    if (!box || box.dataset.ready || !periods.length) return;
    box.dataset.ready = '1';
    const shares = periods.map(p => {
      const s = {};
      (p.segments || []).forEach(d => { if (d.platform !== 'Other') s[d.platform] = d.ratio; });
      return s;
    });
    const pct = v => Math.round((v || 0) * 100) + '%';
    const above = new Set([...document.querySelectorAll('#sec-platform-time .viz-finding-memes img')].map(i => i.alt));      // not the same pictures twice
    periods.forEach((p, i) => {
      const now = shares[i], before = shares[i - 1] || {};
      const byShare = Object.keys(now).sort((a, b) => now[b] - now[a]);
      let hero = byShare[0];
      let text = `${platformLabel(byShare[0])} (${pct(now[byShare[0]])}) and ${platformLabel(byShare[1])} (${pct(now[byShare[1]])}) lead.`;
      if (i) {
        const change = k => (now[k] || 0) - (before[k] || 0);
        const all = [...new Set(Object.keys(now).concat(Object.keys(before)))].sort((a, b) => change(b) - change(a));
        const up = all[0], down = all[all.length - 1];
        hero = up;
        text = `${platformLabel(up)} grows the most, from ${pct(before[up])} to ${pct(now[up])}. ` +
          `${platformLabel(down)} loses the most, from ${pct(before[down])} to ${pct(now[down])}.`;
      }
      const best = Object.values(memes())
        .filter(m => m.hasOriginPlatform === hero && m.hasTimePeriod === PERIODS[p.period] && !above.has(slugToName(m.slug)))
        .sort((a, b) => (b.popularityViews || 0) - (a.popularityViews || 0)).slice(0, 4);
      const item = document.createElement('div');
      item.className = 'chapter';
      item.innerHTML =
        `<button type="button" aria-expanded="false" aria-controls="chapter-${i}">${PERIOD_NAME[p.period] || p.period}</button>` +
        `<div class="chapter-body" id="chapter-${i}" hidden><p>${escHtml(text)}</p>` +
        `<div class="chapter-pics">${best.map(m => `<a href="#meme/${encodeURIComponent(m.slug)}" title="${escHtml(slugToName(m.slug))}">${memeImgTag(m, slugToName(m.slug))}</a>`).join('')}</div></div>`;
      item.querySelector('button').addEventListener('click', () => open(item, hero));
      box.appendChild(item);
    });
    function open(item, hero) {
      const was = item.classList.contains('open');
      box.querySelectorAll('.chapter').forEach(c => {
        const on = c === item && !was;
        c.classList.toggle('open', on);
        c.querySelector('button').setAttribute('aria-expanded', String(on));
        c.querySelector('.chapter-body').hidden = !on;
      });
      pinPlatform(was ? null : hero);
    }
  }

  /* ═════════════════════════════════════════════════════════════════════════
     5. YOU AGAINST THE CLASSIFIER — guess an image type, then see CLIP's answer and how sure it was;
        under it one meme for each type and score, from a guess to certain
     ═════════════════════════════════════════════════════════════════════════ */
  const TYPES = ['Cartoon', 'Photograph', 'Drawing', 'Illustration', 'Painting'];
  const game = { played: 0, same: 0, current: null, seen: new Set() };

  function scored() {
    if (!game.items) {
      game.items = Object.values(memes())
        .filter(m => TYPES.includes(m.hasImageType) && m.clipImageTypeScore != null)
        .map(m => ({ m, type: m.hasImageType, score: +m.clipImageTypeScore }))
        .sort((a, b) => (b.m.popularityViews || 0) - (a.m.popularityViews || 0));
    }
    return game.items;
  }

  function buildConfidence() {
    const wrap = document.getElementById('graph-confidence');
    if (!wrap) return;
    const items = scored();
    const mobile = isMobile();
    const step = mobile ? 0.125 : 0.05, first = 0.25, n = Math.round((1 - first) / step);
    const binOf = s => Math.max(0, Math.min(n - 1, Math.floor((s - first) / step + 1e-9)));
    Object.assign(game, { binOf });

    if (!wrap.querySelector('.guess')) {
      wrap.innerHTML = '<div class="guess"></div><div class="sure"></div>';
      nextGuess(wrap);
    }
    const sure = wrap.querySelector('.sure');
    sure.style.setProperty('--bins', n);
    let html = '<div class="sure-scale"><span></span>' +
      d3.range(n).map(b => `<span>${mobile && b % 2 ? '' : (first + b * step).toFixed(2)}</span>`).join('') + '</div>';
    TYPES.forEach(type => {
      const all = items.filter(d => d.type === type);
      const total = Object.values(memes()).filter(m => m.hasImageType === type && m.clipImageTypeScore != null);
      html += `<div class="sure-row" data-type="${type}"><div class="sure-name"><b>${type}</b>` +
        `<span>${total.length.toLocaleString()} memes, mean ${d3.mean(total, m => +m.clipImageTypeScore).toFixed(2)}</span></div>`;
      d3.range(n).forEach(b => {
        const list = all.filter(d => binOf(d.score) === b);
        html += list.length
          ? `<button type="button" class="sure-cell" data-type="${type}" data-bin="${b}" aria-label="${type}, scores from ${(first + b * step).toFixed(2)}: ${list.length} memes">${memeImgTag(list[0].m, '')}</button>`
          : '<span class="sure-none"></span>';
      });
      html += '</div>';
    });
    html += '<div class="sure-ends"><span>CLIP is guessing</span><span>CLIP is certain</span></div>';
    sure.innerHTML = html;
    sure.querySelectorAll('.sure-cell').forEach(cell => {
      const list = items.filter(d => d.type === cell.dataset.type && binOf(d.score) === +cell.dataset.bin);
      cell.addEventListener('mouseenter', e => showTip(tipWithImage(list[0].m,
        `${list[0].type}, score <b>${list[0].score.toFixed(2)}</b><br><small>${list.length === 1 ? 'The only meme here' : 'Most viewed of ' + list.length.toLocaleString() + ' memes here. Click to browse'}</small>`), e));
      cell.addEventListener('mousemove', moveTip);
      cell.addEventListener('mouseleave', hideTip);
      cell.addEventListener('click', () => {
        hideTip();
        openPanel(`${cell.dataset.type}, score ${(first + cell.dataset.bin * step).toFixed(2)} and up`, list.map(d => d.m.slug), 'classifier', 'score');
      });
    });
    markGuess(wrap);
  }

  function nextGuess(wrap) {
    // every score is as likely as any other, so the unsure labels come up as often as the easy ones
    const pool = scored().slice(0, 2500).filter(d => !game.seen.has(d.m.slug));
    const aim = 0.3 + Math.random() * 0.7;
    const near = pool.filter(d => Math.abs(d.score - aim) < 0.04);
    const pick = (near.length ? near : pool)[Math.floor(Math.random() * (near.length || pool.length))];
    game.current = pick;
    game.answer = null;
    game.seen.add(pick.m.slug);
    const box = wrap.querySelector('.guess');
    box.innerHTML =
      `<div class="guess-pic">${memeImgTag(pick.m, 'The meme to label')}</div>` +
      '<div class="guess-side"><p class="guess-q">What kind of image is this?</p>' +
      `<div class="guess-choices">${TYPES.map(t => `<button type="button" data-type="${t}">${t}</button>`).join('')}</div>` +
      '<div class="guess-reply" aria-live="polite"></div></div>';
    box.querySelectorAll('.guess-choices button').forEach(b => b.addEventListener('click', () => answer(wrap, b.dataset.type)));
    markGuess(wrap);
  }

  function answer(wrap, type) {
    if (game.answer) return;
    const { m, type: clip, score } = game.current;
    game.answer = type;
    game.played++;
    if (type === clip) game.same++;
    const box = wrap.querySelector('.guess');
    box.querySelectorAll('.guess-choices button').forEach(b => {
      b.disabled = true;
      b.classList.toggle('you', b.dataset.type === type);
      b.classList.toggle('clip', b.dataset.type === clip);
    });
    const how = score >= 0.85 ? 'and it is certain' : score >= 0.6 ? 'and it is fairly sure' : 'but it is guessing';
    const reply = box.querySelector('.guess-reply');
    reply.innerHTML =
      `<p class="guess-clip">CLIP says ${clip}, ${how}: ${score.toFixed(2)}.</p>` +
      `<p>${type === clip ? 'You agree.' : `You say ${type}.`} So far you agree on ${game.same} of ${game.played}. ` +
      `<a href="#meme/${encodeURIComponent(m.slug)}">Open ${escHtml(slugToName(m.slug))}</a></p>` +
      '<button type="button" class="play-btn">Next meme</button>';
    const next = reply.querySelector('.play-btn');
    next.addEventListener('click', () => { nextGuess(wrap); wrap.querySelector('.guess-choices button').focus({ preventScroll: true }); });
    next.focus({ preventScroll: true });
    markGuess(wrap);
  }

  /* where the meme just played sits on the scale */
  function markGuess(wrap) {
    wrap.querySelectorAll('.sure-cell.here').forEach(c => c.classList.remove('here'));
    if (!game.answer || !game.binOf) return;
    const c = wrap.querySelector(`.sure-cell[data-type="${game.current.type}"][data-bin="${game.binOf(game.current.score)}"]`);
    if (c) c.classList.add('here');
  }

  /* ═════════════════════════════════════════════════════════════════════════
     6. MEME SLOT MACHINE — a pull picks a random meme's platform, format, image type and text; the four reels stop
        on memes that share all four. A combination only one meme has stops on the same picture four times.
     ═════════════════════════════════════════════════════════════════════════ */
  const REELS = [
    { name: 'platform', any: 'Any platform', none: 'No platform', get: m => m.hasOriginPlatform || '', label: v => platformLabel(v) },
    { name: 'format', any: 'Any format', none: 'No format', get: m => (m.hasFormat || []).find(f => f && f !== 'Unknown') || '', label: v => v.replace(/([a-z])([A-Z])/g, '$1 $2') },
    { name: 'image type', any: 'Any image type', none: 'Unknown type', get: m => m.hasImageType || '', label: v => v },
    { name: 'text', any: 'Text or no text', none: 'Text unknown', get: m => m.hasTextPresence || '', label: v => v === 'ContainsText' ? 'With text' : 'No text' }
  ];
  const slot = { at: null, busy: false, shown: [] };

  function buildFlow() {
    const wrap = document.getElementById('graph-flow');
    if (!wrap || slot.at) return;      // plain HTML: it follows the window by itself
    const all = Object.values(memes());
    REELS.forEach(r => {
      const count = d3.rollup(all, v => v.length, r.get);
      r.values = [null].concat([...count].filter(d => d[0]).sort((a, b) => b[1] - a[1]).map(d => d[0]), count.has('') ? [''] : []);
      r.text = v => v === null ? r.any : v === '' ? r.none : r.label(v);
    });
    slot.at = ['TwitterX', 'Catchphrase', 'Cartoon', 'ContainsText'].map((v, i) => REELS[i].values.indexOf(v));
    // the pictures that rush past: the most viewed memes, the same few for every pull, so they load once
    slot.rush = d3.shuffle(all.slice().sort((a, b) => (b.popularityViews || 0) - (a.popularityViews || 0)).slice(0, 60)).slice(0, 26);
    wrap.innerHTML =
      '<div class="slot"><div class="slot-windows">' + REELS.map(() => '<div class="slot-window"><div class="slot-strip"></div></div>').join('') + '</div>' +
      '<button type="button" class="slot-lever"><span class="slot-stick" aria-hidden="true"></span><span class="slot-pull">Pull</span></button>' +
      '<div class="slot-values">' + REELS.map((r, i) =>
        `<label><span>${r.name}</span><select>${r.values.map((v, k) => `<option value="${k}">${escHtml(r.text(v))}</option>`).join('')}</select></label>`).join('') + '</div>' +
      '<div class="slot-result" aria-live="polite"></div></div>';
    slot.strips = [...wrap.querySelectorAll('.slot-strip')];
    slot.selects = [...wrap.querySelectorAll('select')];
    slot.selects.forEach((s, i) => s.addEventListener('change', () => { slot.at[i] = +s.value; roll(wrap, 3); }));
    wrap.querySelector('.slot-lever').addEventListener('click', () => {
      if (slot.busy) return;
      const m = all[Math.floor(Math.random() * all.length)];
      slot.at = REELS.map(r => r.values.indexOf(r.get(m)));
      roll(wrap, 11);
    });
    roll(wrap, 0);
  }

  const slotCell = m => m ? `<a href="#meme/${encodeURIComponent(m.slug)}" title="${escHtml(slugToName(m.slug))}" draggable="false">${memeImgTag(m, slugToName(m.slug)).replace(' loading="lazy"', '')}</a>` : '<span>?</span>';

  /* Stop the reels on memes that have the four chosen values, after `laps` pictures have gone past. */
  async function roll(wrap, laps) {
    slot.busy = true;
    const turn = slot.turn = (slot.turn || 0) + 1;
    const box = wrap.querySelector('.slot'), out = wrap.querySelector('.slot-result');
    box.classList.toggle('pulled', laps > 5);
    box.classList.remove('jackpot');
    const all = Object.values(memes());
    const hit = all.filter(m => REELS.every((r, i) => r.values[slot.at[i]] === null || r.get(m) === r.values[slot.at[i]]))
      .sort((a, b) => (b.popularityViews || 0) - (a.popularityViews || 0));
    const pool = d3.shuffle(hit.slice(0, 24));
    const land = REELS.map((r, i) => pool.length ? pool[i % pool.length] : null);
    const near = REELS.map(() => d3.shuffle(slot.rush.slice()).slice(0, 2));
    slot.selects.forEach((s, i) => { s.value = slot.at[i]; });
    if (laps) {         // the pictures it stops on are ready before it slows down, but a slow one is not waited for
      const ready = land.filter(Boolean).map(m => { const im = new Image(); im.src = memeThumb(m); return im.decode().catch(() => {}); });
      await Promise.race([Promise.all(ready), new Promise(r => setTimeout(r, 1200))]);
      if (turn !== slot.turn) return;
    }
    await Promise.all(slot.strips.map((strip, i) => {
      const rest = [near[i][0], land[i], near[i][1]];
      const settle = () => { strip.innerHTML = rest.map(slotCell).join(''); strip.style.transform = 'translateY(-33.333%)'; slot.shown[i] = rest; };
      strip.getAnimations().forEach(a => a.cancel());
      if (!laps || !DUR || !slot.shown[i]) { settle(); return null; }
      const past = d3.shuffle(slot.rush.slice()).slice(0, laps + i * (laps > 5 ? 4 : 1));
      const cells = rest.concat(past, slot.shown[i]), n = cells.length;
      strip.innerHTML = cells.map(slotCell).join('');
      const end = `translateY(${-100 / n}%)`;
      strip.style.transform = end;
      return strip.animate([{ transform: `translateY(${-100 * (n - 2) / n}%)` }, { transform: end }],
        { duration: laps > 5 ? 1300 + i * 450 : 420 + i * 60, easing: laps > 5 ? 'cubic-bezier(.2, .55, .25, 1.012)' : 'cubic-bezier(.23, 1, .32, 1)' })
        .finished.then(settle, () => {});
    }));
    if (turn !== slot.turn) return;
    slot.busy = false;
    box.classList.remove('pulled');
    const one = hit.length === 1;
    box.classList.toggle('jackpot', one && !!land[0]);
    out.innerHTML = `<p><b>${one ? 'Jackpot' : hit.length.toLocaleString()}</b> ` +
      (one ? 'The only meme with this combination.'
        : hit.length === all.length ? 'memes: the whole dataset.'
        : hit.length ? `memes share this combination, 1 in ${Math.round(all.length / hit.length).toLocaleString()}.`
        : 'memes. Nobody has made this one yet.') + '</p>' +
      (hit.length > 1 ? '<button type="button" class="text-btn">See them all</button>' : '');
    const more = out.querySelector('.text-btn');
    if (more) more.addEventListener('click', () => openPanel(REELS.map((r, i) => r.text(r.values[slot.at[i]])).join(', '), hit.map(m => m.slug), 'slot machine', ''));
  }

  /* ═════════════════════════════════════════════════════════════════════════
     7. WHAT MEMES REFER TO — the 50 sampled memes beside an index of everything they refer to
     ═════════════════════════════════════════════════════════════════════════ */
  const REF_CLASS = { WebCulture: 'Web culture', SocialPhenomenon: 'Social phenomena', MediaProperty: 'Films, games and brands',
    PublicFigure: 'Public figures', PoliticalEvent: 'Political events', HistoricalEvent: 'Historical events' };

  function buildReferences() {
    const wrap = document.getElementById('graph-references');
    if (!wrap || wrap.dataset.ready) return;
    const list = Object.values(CULTURAL_MAP || {}).filter(a => (a.references || []).length);
    if (!list.length) return;
    wrap.dataset.ready = '1';
    const entries = {};
    list.forEach(a => a.references.forEach(r => {
      const id = r.class + '|' + r.label;
      (entries[id] || (entries[id] = { id, cls: r.class, label: r.label, slugs: [] })).slugs.push(a.slug);
    }));
    const byClass = d3.group(Object.values(entries), e => e.cls);
    const size = c => d3.sum(byClass.get(c), e => e.slugs.length);
    const classes = [...byClass.keys()].sort((a, b) => size(b) - size(a));
    list.sort((a, b) => b.references.length - a.references.length || a.slug.localeCompare(b.slug));
    wrap.innerHTML =
      '<div class="refs"><aside class="refs-menu" aria-label="Memes"><div class="refs-head" aria-live="polite"></div><ul class="refs-list">' +
      list.map((a, i) => {
        const name = escHtml(slugToName(a.slug));
        return `<li data-slug="${escHtml(a.slug)}"><button type="button" aria-expanded="false" aria-controls="refs-${i}">${memeImgTag(memes()[a.slug] || { slug: a.slug }, '')}<span>${name}</span></button>` +
          `<div class="refs-notes" id="refs-${i}" hidden>` + a.references.map(r => `<p><b>${escHtml(r.label)}</b><br>${escHtml(r.note || '')}</p>`).join('') +
          `<p><a href="#meme/${encodeURIComponent(a.slug)}" aria-label="Open ${name}">Open meme</a></p></div></li>`;
      }).join('') + '</ul></aside>' +
      '<div class="refs-index">' + classes.map(c =>
        `<details${isMobile() ? '' : ' open'}><summary>${REF_CLASS[c] || c} <span>${size(c)}</span></summary><ul>` +
        byClass.get(c).sort((a, b) => b.slugs.length - a.slugs.length || a.label.localeCompare(b.label)).map(e =>
          `<li><button type="button" aria-pressed="false" data-id="${escHtml(e.id)}">${escHtml(e.label)}${e.slugs.length > 1 ? ` <i>${e.slugs.length}</i>` : ''}</button></li>`).join('') +
        '</ul></details>').join('') + '</div></div>';
    const rows = [...wrap.querySelectorAll('.refs-list li')], words = [...wrap.querySelectorAll('.refs-index button')];
    const head = wrap.querySelector('.refs-head'), menu = wrap.querySelector('.refs-list');
    let entry = null, open = null;
    const ids = slug => CULTURAL_MAP[slug].references.map(r => r.class + '|' + r.label);
    // underlined in the index: the chosen reference and everything the open (or pointed at) meme refers to
    const mark = slug => {
      const on = slug ? ids(slug) : [];
      words.forEach(b => b.classList.toggle('on', on.includes(b.dataset.id) || !!entry && entry.id === b.dataset.id));
    };
    const openRow = slug => {
      open = slug;
      rows.forEach(li => {
        const on = li.dataset.slug === slug;
        li.querySelector('button').setAttribute('aria-expanded', String(on));
        li.querySelector('.refs-notes').hidden = !on;
      });
      mark(open);
    };
    // the menu lists the memes of one reference, or all of them
    const choose = e => {
      entry = e;
      rows.forEach(li => { li.hidden = !!e && !e.slugs.includes(li.dataset.slug); });
      words.forEach(b => b.setAttribute('aria-pressed', String(!!e && e.id === b.dataset.id)));
      head.innerHTML = e
        ? `<p>${escHtml(e.label)}</p><span>${e.slugs.length === 1 ? '1 meme refers' : e.slugs.length + ' memes refer'} to it</span><button type="button" class="text-btn">Show all ${list.length}</button>`
        : `<p>${list.length} memes</p>`;
      if (e) head.querySelector('button').addEventListener('click', () => { choose(null); menu.querySelector('button').focus({ preventScroll: true }); });
      menu.scrollTop = 0;
      openRow(e && e.slugs.length === 1 ? e.slugs[0] : null);
    };
    rows.forEach(li => {
      li.querySelector('button').addEventListener('click', () => {
        openRow(open === li.dataset.slug ? null : li.dataset.slug);
        const d = li.getBoundingClientRect().top - menu.getBoundingClientRect().top;      // a row closing above must not push this one out of sight
        if (d < 0) menu.scrollTop += d;
      });
      li.addEventListener('pointerenter', ev => { if (ev.pointerType === 'mouse') mark(li.dataset.slug); });
      li.addEventListener('pointerleave', () => mark(open));
    });
    words.forEach(b => b.addEventListener('click', () => {
      const e = entries[b.dataset.id];
      if (isMobile()) return openPanel(e.label, e.slugs, 'references', REF_CLASS[e.cls] || e.cls);      // the menu is out of sight there
      choose(entry === e ? null : e);
    }));
    choose(null);
    openRow(list[0].slug);
  }
})();
