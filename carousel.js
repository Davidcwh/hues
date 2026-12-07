// IG carousel: one long picture across several slides, like SCRL. Photos sit
// anywhere on a strip and may cross the lines between slides; saving cuts the
// strip into slides, so a swipe on Instagram runs straight on.
//
// Positions are in units of a slide's height: a slide is `ratio` wide and 1
// tall, the strip count * ratio wide. An item is { id, ar, x, y, w } (ar =
// width / height, so its height is w / ar).

export const SHAPES = [
  { id: '4:5', ratio: 4 / 5 },
  { id: '1:1', ratio: 1 },
  { id: '3:4', ratio: 3 / 4 },
];
export const SLIDE_PX = 1080; // Instagram's own width, so it doesn't recompress
const MIN_SLIDES = 2;
const MAX_SLIDES = 10;
const BORDER = 0.018; // of a slide's height
const SNAP_PX = 8;
const PAD = 16; // px of background either side of the strip
const COLOURS = ['#ffffff', '#f3ece3', '#111111'];

export function defaultCount(n) {
  return clamp(n <= 1 ? 3 : n + 1, MIN_SLIDES, MAX_SLIDES);
}

// A starting layout: one photo fills the strip; several alternate big and
// small, spread evenly, so most cross a line between slides.
export function autoLayout(list, count, ratio) {
  const W = count * ratio;
  if (list.length === 1) {
    const it = list[0];
    let w = W;
    if (w / it.ar < 1) w = it.ar;
    return [{ ...it, x: (W - w) / 2, y: (1 - w / it.ar) / 2, w }];
  }
  const gap = W / list.length;
  return list.map((it, k) => {
    const big = k % 2 === 0;
    let h = big ? 0.74 : 0.54;
    let w = h * it.ar;
    if (w > gap * 0.94) {
      w = gap * 0.94;
      h = w / it.ar;
    }
    const y = big ? (1 - h) / 2 : k % 4 === 1 ? 0.1 : 0.9 - h;
    return { ...it, x: gap * (k + 0.5) - w / 2, y, w };
  });
}

// The slides, slideW px wide. source(item, pxW) resolves to { canvas,
// done? } holding the item's picture, drawn pxW wide.
export async function renderSlides(lay, slideW, source) {
  const { count, ratio, bg, border, items } = lay;
  const u = slideW / ratio; // px per unit
  const slideH = Math.round(u);
  const slides = [];
  for (let i = 0; i < count; i++) {
    const c = document.createElement('canvas');
    c.width = slideW;
    c.height = slideH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, slideW, slideH);
    ctx.imageSmoothingQuality = 'high';
    slides.push(c);
  }
  const b = border ? BORDER : 0;
  for (const it of items) {
    const h = it.w / it.ar;
    const first = Math.max(0, Math.floor((it.x - b) / ratio));
    const last = Math.min(count - 1, Math.floor((it.x + it.w + b) / ratio));
    if (first > last || it.y + h + b < 0 || it.y - b > 1) continue;
    const src = await source(it, Math.round(it.w * u));
    for (let s = first; s <= last; s++) {
      const ctx = slides[s].getContext('2d');
      const ox = (it.x - s * ratio) * u;
      const oy = it.y * u;
      if (b) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(ox - b * u, oy - b * u, (it.w + 2 * b) * u, (h + 2 * b) * u);
      }
      ctx.drawImage(src.canvas, ox, oy, it.w * u, h * u);
    }
    src.done?.();
  }
  return slides;
}

// The editor: a strip you scroll with one finger on the background, photos
// you drag with one finger and resize with two.
export class CarouselEditor {
  // host: { prepare() -> Promise<[{ id, canvas }]> or null, save(lay) }
  constructor(els, host) {
    this.els = els;
    this.host = host;
    this.pics = new Map(); // id -> working canvas, also the one on the strip
    this.lay = null;
    this.key = '';
    this.sel = null;
    this.scroll = 0;
    this.u = 1;
    this.pointers = new Map();
    this.mode = null;
    this.build();
  }

  async open() {
    const list = await this.host.prepare();
    if (!list) return;
    this.pics = new Map(list.map((p) => [p.id, p.canvas]));
    const key = list.map((p) => p.id).join(',');
    const ars = new Map(list.map((p) => [p.id, p.canvas.width / p.canvas.height]));
    if (this.lay && key === this.key) {
      // Same photos: keep the layout; edits may have changed their shapes.
      this.lay.items = this.lay.items.filter((it) => ars.has(it.id)).map((it) => ({ ...it, ar: ars.get(it.id) }));
    } else {
      const count = defaultCount(list.length);
      this.lay = { count, shape: '4:5', ratio: 4 / 5, bg: COLOURS[0], border: false, items: [] };
      this.lay.items = autoLayout(list.map((p) => ({ id: p.id, ar: ars.get(p.id) })), count, this.lay.ratio);
    }
    this.key = key;
    this.all = list.map((p) => ({ id: p.id, ar: ars.get(p.id) }));
    // The fixed colours, then up to three from the photos, unlike any already there.
    this.colours = [...COLOURS];
    for (const p of list) {
      const c = average(p.canvas);
      if (this.colours.length < COLOURS.length + 3 && this.colours.every((x) => distance(x, c) > 48)) this.colours.push(c);
    }
    this.sel = null;
    this.scroll = 0;
    this.els.root.hidden = false;
    this.syncPanel();
    this.layoutStrip();
  }

  close() {
    this.els.root.hidden = true;
    this.els.view.hidden = true;
    this.els.strip.innerHTML = '';
    for (const c of this.pics.values()) c.width = c.height = 0;
    this.pics.clear();
  }

  // ---------- building ----------

  build() {
    const e = this.els;
    e.close.addEventListener('click', () => this.close());
    e.less.addEventListener('click', () => this.setCount(this.lay.count - 1));
    e.more.addEventListener('click', () => this.setCount(this.lay.count + 1));
    for (const s of SHAPES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = s.id;
      b.dataset.id = s.id;
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => this.setShape(s));
      e.shapes.append(b);
    }
    e.border.addEventListener('change', () => {
      this.lay.border = e.border.checked;
      this.render();
    });
    e.front.addEventListener('click', () => {
      const i = this.lay.items.indexOf(this.sel);
      if (i < 0) return;
      this.lay.items.splice(i, 1);
      this.lay.items.push(this.sel);
      this.render();
    });
    e.remove.addEventListener('click', () => {
      this.lay.items = this.lay.items.filter((it) => it !== this.sel);
      this.select(null);
      this.render();
    });
    e.arrange.addEventListener('click', () => {
      this.lay.items = autoLayout(this.all, this.lay.count, this.lay.ratio);
      this.select(null);
      this.render();
    });
    e.previewBtn.addEventListener('click', () => this.preview());
    e.viewDone.addEventListener('click', () => {
      e.view.hidden = true;
      e.slides.innerHTML = '';
    });
    e.slides.addEventListener('scroll', () => this.syncDots(), { passive: true });
    e.save.addEventListener('click', () => this.host.save(this.snapshot()));
    const st = e.stage;
    st.addEventListener('pointerdown', (ev) => this.down(ev));
    st.addEventListener('pointermove', (ev) => this.move(ev));
    st.addEventListener('pointerup', (ev) => this.up(ev));
    st.addEventListener('pointercancel', (ev) => this.up(ev));
    st.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      this.setScroll(this.scroll + (Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY));
    }, { passive: false });
    addEventListener('resize', () => {
      if (!e.root.hidden) this.layoutStrip();
    });
  }

  snapshot() {
    return { ...this.lay, items: this.lay.items.map((it) => ({ ...it })) };
  }

  syncPanel() {
    const e = this.els;
    const { count, shape } = this.lay;
    e.count.textContent = `${count} slides`;
    e.less.disabled = count <= MIN_SLIDES;
    e.more.disabled = count >= MAX_SLIDES;
    for (const b of e.shapes.children) b.setAttribute('aria-selected', String(b.dataset.id === shape));
    e.border.checked = this.lay.border;
    e.colours.innerHTML = '';
    for (const c of this.colours) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = c;
      b.setAttribute('aria-label', `Background ${c}`);
      b.setAttribute('aria-pressed', String(c === this.lay.bg));
      b.addEventListener('click', () => {
        this.lay.bg = c;
        this.syncPanel();
        this.render();
      });
      e.colours.append(b);
    }
    e.front.disabled = e.remove.disabled = !this.sel;
  }

  setCount(n) {
    this.lay.count = clamp(n, MIN_SLIDES, MAX_SLIDES);
    this.syncPanel();
    this.layoutStrip();
  }

  // A new slide shape keeps each photo in the same place on its slide.
  setShape(s) {
    const k = s.ratio / this.lay.ratio;
    for (const it of this.lay.items) it.x = (it.x + it.w / 2) * k - it.w / 2;
    this.lay.shape = s.id;
    this.lay.ratio = s.ratio;
    this.syncPanel();
    this.layoutStrip();
  }

  // ---------- the strip on screen ----------

  // Sizes the strip so about two slides show at once.
  layoutStrip() {
    const st = this.els.stage.getBoundingClientRect();
    const { ratio } = this.lay;
    this.u = Math.max(80, Math.min(st.height - 40, (st.width * 0.56) / ratio));
    this.setScroll(this.scroll);
    this.render();
  }

  maxScroll() {
    const w = this.lay.count * this.lay.ratio * this.u + 2 * PAD;
    return Math.max(0, w - this.els.stage.clientWidth);
  }

  setScroll(v) {
    this.scroll = clamp(v, 0, this.maxScroll());
    const w = this.lay.count * this.lay.ratio * this.u;
    const left = w + 2 * PAD < this.els.stage.clientWidth ? (this.els.stage.clientWidth - w) / 2 : PAD - this.scroll;
    this.els.strip.style.transform = `translate(${left}px, -50%)`;
  }

  render() {
    const { strip } = this.els;
    const { count, ratio, bg, border, items } = this.lay;
    const u = this.u;
    strip.style.width = `${count * ratio * u}px`;
    strip.style.height = `${u}px`;
    strip.style.background = bg;
    strip.innerHTML = '';
    for (const it of items) {
      const d = document.createElement('div');
      d.className = 'citem';
      d.dataset.id = it.id;
      place(d, it, u);
      if (border) d.style.boxShadow = `0 0 0 ${BORDER * u}px #fff`;
      if (it === this.sel) d.classList.add('on');
      const pic = this.pics.get(it.id);
      if (pic) d.append(pic);
      it.el = d;
      strip.append(d);
    }
    for (let i = 0; i < count; i++) {
      const n = document.createElement('div');
      n.className = 'cnum';
      n.textContent = String(i + 1);
      n.style.left = `${i * ratio * u + 6}px`;
      strip.append(n);
      if (i) {
        const s = document.createElement('div');
        s.className = 'cseam';
        s.style.left = `${i * ratio * u}px`;
        strip.append(s);
      }
    }
    this.guideX = this.guide('v');
    this.guideY = this.guide('h');
    this.syncPanel();
  }

  guide(kind) {
    const g = document.createElement('div');
    g.className = `cguide ${kind}`;
    g.hidden = true;
    this.els.strip.append(g);
    return g;
  }

  select(it) {
    this.sel = it;
    for (const x of this.lay.items) x.el?.classList.toggle('on', x === it);
    this.syncPanel();
  }

  // ---------- touch ----------

  at(ev) {
    const r = this.els.strip.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / this.u, y: (ev.clientY - r.top) / this.u };
  }

  down(ev) {
    this.els.stage.setPointerCapture(ev.pointerId);
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    cancelAnimationFrame(this.glide);
    if (this.pointers.size === 1) {
      const el = ev.target.closest('.citem');
      const it = el && this.lay.items.find((x) => x.el === el);
      this.moved = false;
      this.start = { cx: ev.clientX, cy: ev.clientY, scroll: this.scroll };
      if (it) {
        this.select(it);
        this.mode = 'drag';
        this.start.it = { x: it.x, y: it.y };
      } else {
        this.mode = 'pan';
        this.vel = 0;
        this.last = { x: ev.clientX, t: ev.timeStamp };
      }
    } else if (this.pointers.size === 2 && this.sel) {
      const [a, b] = [...this.pointers.values()];
      this.mode = 'pinch';
      this.start = {
        d: Math.hypot(a.x - b.x, a.y - b.y),
        m: this.at({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 }),
        it: { x: this.sel.x, y: this.sel.y, w: this.sel.w },
      };
      this.hideGuides();
    } else {
      this.mode = null;
    }
  }

  move(ev) {
    if (!this.pointers.has(ev.pointerId)) return;
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.mode === 'pan') {
      const dx = ev.clientX - this.start.cx;
      if (Math.abs(dx) > 4) this.moved = true;
      this.setScroll(this.start.scroll - dx);
      const dt = Math.max(1, ev.timeStamp - this.last.t);
      this.vel = 0.8 * ((this.last.x - ev.clientX) / dt) + 0.2 * this.vel;
      this.last = { x: ev.clientX, t: ev.timeStamp };
    } else if (this.mode === 'drag') {
      const it = this.sel;
      it.x = this.start.it.x + (ev.clientX - this.start.cx) / this.u;
      it.y = this.start.it.y + (ev.clientY - this.start.cy) / this.u;
      this.snap(it);
      place(it.el, it, this.u);
    } else if (this.mode === 'pinch') {
      const [a, b] = [...this.pointers.values()];
      const m = this.at({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      const s0 = this.start;
      const k = clamp(Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, s0.d), 0.12 / s0.it.w, (this.lay.count * this.lay.ratio * 1.5) / s0.it.w);
      const it = this.sel;
      it.w = s0.it.w * k;
      it.x = m.x - (s0.m.x - s0.it.x) * k;
      it.y = m.y - (s0.m.y - s0.it.y) * k;
      place(it.el, it, this.u);
    }
  }

  up(ev) {
    if (!this.pointers.delete(ev.pointerId)) return;
    if (this.mode === 'pan' && this.pointers.size === 0) {
      if (!this.moved) this.select(null);
      else this.coast();
    }
    if (this.pointers.size === 0 || this.mode === 'pinch') this.mode = null;
    this.hideGuides();
  }

  // Keeps sliding a little after a flick.
  coast() {
    let v = this.vel * 16;
    const step = () => {
      if (Math.abs(v) < 0.5) return;
      this.setScroll(this.scroll + v);
      v *= 0.94;
      this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
  }

  // Pulls an edge or the middle of the photo onto a slide line, a slide's
  // middle, or the strip's top, middle or bottom, when close.
  snap(it) {
    const { count, ratio } = this.lay;
    const t = SNAP_PX / this.u;
    const h = it.w / it.ar;
    const xs = [];
    for (let k = 0; k <= count; k++) xs.push(k * ratio);
    for (let k = 0; k < count; k++) xs.push((k + 0.5) * ratio);
    const best = (edges, lines) => {
      let d = null;
      let at = null;
      for (const e of edges) {
        for (const l of lines) {
          if (Math.abs(l - e) <= t && (d === null || Math.abs(l - e) < Math.abs(d))) {
            d = l - e;
            at = l;
          }
        }
      }
      return { d, at };
    };
    const bx = best([it.x, it.x + it.w / 2, it.x + it.w], xs);
    const by = best([it.y, it.y + h / 2, it.y + h], [0, 0.5, 1]);
    if (bx.d !== null) it.x += bx.d;
    if (by.d !== null) it.y += by.d;
    this.guideX.hidden = bx.d === null;
    this.guideY.hidden = by.d === null;
    if (bx.d !== null) this.guideX.style.left = `${bx.at * this.u}px`;
    if (by.d !== null) this.guideY.style.top = `${by.at * this.u}px`;
  }

  hideGuides() {
    if (this.guideX) this.guideX.hidden = this.guideY.hidden = true;
  }

  // ---------- preview ----------

  // The slides as Instagram shows them: one at a time, swiping across.
  async preview() {
    const e = this.els;
    const w = Math.min(SLIDE_PX, Math.round(Math.min(innerWidth, 520) * (devicePixelRatio || 1)));
    const slides = await renderSlides(this.snapshot(), w, async (it) => ({ canvas: this.pics.get(it.id) }));
    e.slides.innerHTML = '';
    for (const c of slides) {
      const d = document.createElement('div');
      d.className = 'cslide';
      d.append(c);
      e.slides.append(d);
    }
    e.dots.innerHTML = '';
    for (let i = 0; i < slides.length; i++) e.dots.append(document.createElement('span'));
    e.view.hidden = false;
    e.slides.scrollLeft = 0;
    this.syncDots();
  }

  syncDots() {
    const { slides, dots } = this.els;
    const i = Math.round(slides.scrollLeft / Math.max(1, slides.clientWidth));
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
  }
}

function place(el, it, u) {
  el.style.left = `${it.x * u}px`;
  el.style.top = `${it.y * u}px`;
  el.style.width = `${it.w * u}px`;
  el.style.height = `${(it.w / it.ar) * u}px`;
}

// A photo's average colour, as a hex string.
function average(src) {
  // Shrunk to 32 x 32 and then averaged: shrinking straight to 1 px only
  // samples the middle.
  const n = 32;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
  return `#${sum.map((v) => Math.round(v / (n * n)).toString(16).padStart(2, '0')).join('')}`;
}

function distance(a, b) {
  const v = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [v(a), v(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
