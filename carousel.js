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
const MIN_W = 0.12; // the smallest photo, in slide heights
const PAD = 16; // px of background either side of the strip
const EDGE = 48; // px: dragging a photo this close to a side scrolls the strip
const EDGE_SPEED = 10; // px per frame at the very edge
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
// you drag with one finger and resize by a corner or with two fingers. A
// grey slide at the end adds a slide; × on a slide's number deletes it.
export class CarouselEditor {
  // host: {
  //   prepare() -> Promise<[{ id, canvas }]> or null: every carousel photo, developed small
  //   pick(): opens the photo picker; the app then calls addItems
  //   edit(id): opens the photo in the editor (the carousel is hidden meanwhile)
  //   drop(ids) -> undo function: the photos leave the carousel
  //   toast(text, undo), leave(), save(lay)
  // }
  constructor(els, host) {
    this.els = els;
    this.host = host;
    this.pics = new Map(); // id -> working canvas (the app's), also the one on the strip
    this.lay = null; // null until a carousel starts; kept while editing a photo
    this.all = [];
    this.sel = null;
    this.scroll = 0;
    this.u = 1;
    this.pointers = new Map();
    this.mode = null;
    this.build();
  }

  // Starts a carousel, or comes back to it after editing a photo.
  async open() {
    const list = await this.host.prepare();
    if (!list) return false;
    this.pics = new Map(list.map((p) => [p.id, p.canvas]));
    const ars = new Map(list.map((p) => [p.id, p.canvas.width / p.canvas.height]));
    this.all = list.map((p) => ({ id: p.id, ar: ars.get(p.id) }));
    if (this.lay) {
      // Back from editing: same places; a new crop may change a photo's shape.
      this.lay.items = this.lay.items.filter((it) => ars.has(it.id)).map((it) => ({ ...it, ar: ars.get(it.id) }));
    } else {
      const count = defaultCount(list.length);
      this.lay = { count, shape: '4:5', ratio: 4 / 5, bg: COLOURS[0], border: false, items: autoLayout(this.all, count, 4 / 5) };
      this.scroll = 0;
      this.sel = null;
    }
    if (this.sel) this.sel = this.lay.items.find((it) => it.id === this.sel.id) || null;
    this.pickColours();
    this.els.root.hidden = false;
    this.layoutStrip();
    return true;
  }

  // Hidden while one of its photos is being edited.
  hide() {
    this.showSheet(null);
    this.els.root.hidden = true;
  }

  // Ends the carousel.
  end() {
    this.els.root.hidden = true;
    this.showSheet(null);
    this.els.view.hidden = true;
    this.els.strip.innerHTML = '';
    this.pics = new Map();
    this.lay = null;
    this.all = [];
    this.sel = null;
  }

  // The fixed colours, then up to three from the photos, unlike any already there.
  pickColours() {
    this.colours = [...COLOURS];
    for (const c of this.pics.values()) {
      const a = average(c);
      if (this.colours.length < COLOURS.length + 3 && this.colours.every((x) => distance(x, a) > 48)) this.colours.push(a);
    }
    if (this.lay && !this.colours.includes(this.lay.bg)) this.colours.push(this.lay.bg);
  }

  // New photos land in the middle of the slide on screen, a little apart.
  addItems(list) {
    const { ratio, count } = this.lay;
    const k = clamp(Math.floor((this.scroll + this.els.stage.clientWidth / 2 - PAD) / (ratio * this.u)), 0, count - 1);
    let last = null;
    list.forEach((p, i) => {
      this.pics.set(p.id, p.canvas);
      const ar = p.canvas.width / p.canvas.height;
      this.all.push({ id: p.id, ar });
      let h = 0.5;
      let w = h * ar;
      if (w > ratio * 0.9) {
        w = ratio * 0.9;
        h = w / ar;
      }
      const off = (i - (list.length - 1) / 2) * 0.05;
      last = { id: p.id, ar, x: (k + 0.5) * ratio - w / 2 + off, y: 0.5 - h / 2 + off, w };
      this.lay.items.push(last);
    });
    this.pickColours();
    this.sel = last;
    this.render();
  }

  // ---------- building ----------

  build() {
    const e = this.els;
    e.close.addEventListener('click', () => {
      if (confirm('Close this carousel? Its layout isn’t kept.')) this.host.leave();
    });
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
    e.add.addEventListener('click', () => this.host.pick());
    e.edit.addEventListener('click', () => this.sel && this.host.edit(this.sel.id));
    e.done.addEventListener('click', () => this.select(null));
    e.remove.addEventListener('click', () => {
      if (this.sel) this.takeOut([this.sel], 'Photo removed from the carousel');
    });
    for (const b of e.root.querySelectorAll('[data-layers]')) b.addEventListener('click', () => this.showSheet(e.layers));
    for (const b of e.root.querySelectorAll('[data-style]')) b.addEventListener('click', () => this.showSheet(e.style));
    e.layersDone.addEventListener('click', () => this.showSheet(null));
    e.styleDone.addEventListener('click', () => this.showSheet(null));
    e.arrange.addEventListener('click', () => {
      const lay = this.snapshot();
      this.lay.items = autoLayout(this.all, this.lay.count, this.lay.ratio);
      this.sel = null;
      this.render();
      this.host.toast('Photos laid out again', () => {
        this.lay = lay;
        this.sel = null;
        this.layoutStrip();
      });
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
    // The stage changes size on rotation and when a side sheet opens on a wide screen.
    new ResizeObserver(() => {
      if (e.root.hidden) return;
      this.layoutStrip();
      this.liftToast();
    }).observe(st);
  }

  snapshot() {
    return { ...this.lay, items: this.lay.items.map(({ el, ...it }) => ({ ...it })) };
  }

  // Takes photos off the strip, and out of the carousel, with Undo.
  takeOut(items, text, change = () => {}) {
    const lay = this.snapshot();
    const all = this.all.slice();
    const ids = items.map((it) => it.id);
    this.lay.items = this.lay.items.filter((it) => !items.includes(it));
    this.all = this.all.filter((p) => !ids.includes(p.id));
    change();
    this.sel = null;
    this.render();
    const back = ids.length ? this.host.drop(ids) : () => {};
    this.host.toast(text, () => {
      back();
      this.lay = lay;
      this.all = all;
      this.sel = null;
      this.layoutStrip();
    });
  }

  // Adds a slide at the end, shows it with a short glow, and says so (Undo).
  addSlide() {
    const lay = this.snapshot();
    const n = this.lay.count + 1;
    this.setCount(n);
    this.setScroll(this.scroll + this.lay.ratio * this.u);
    const { ratio } = this.lay;
    const g = document.createElement('div');
    g.className = 'cflash';
    g.style.left = `${(n - 1) * ratio * this.u}px`;
    g.style.width = `${ratio * this.u}px`;
    g.addEventListener('animationend', () => g.remove());
    this.els.strip.append(g);
    this.host.toast(`Slide ${n} added`, () => {
      this.lay = lay;
      this.sel = null;
      this.layoutStrip();
    });
  }

  // Deletes slide k: photos centred on it leave; later ones move up a slide.
  deleteSlide(k) {
    const { ratio } = this.lay;
    const centre = (it) => (it.x + it.w / 2) / ratio;
    const gone = this.lay.items.filter((it) => Math.floor(centre(it)) === k);
    this.takeOut(gone, `Slide ${k + 1} deleted`, () => {
      for (const it of this.lay.items) if (centre(it) >= k + 1) it.x -= ratio;
      this.lay.count--;
    });
    this.layoutStrip();
  }

  syncPanel() {
    const e = this.els;
    const { count, shape } = this.lay;
    e.count.textContent = `${count} slides`;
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
        this.render();
      });
      e.colours.append(b);
    }
    // Photo actions replace the carousel's while a photo is selected.
    e.actsAll.hidden = !!this.sel;
    e.actsSel.hidden = !this.sel;
  }

  setCount(n) {
    this.lay.count = clamp(n, MIN_SLIDES, MAX_SLIDES);
    this.layoutStrip();
  }

  // A new slide shape keeps each photo in the same place on its slide.
  setShape(s) {
    const k = s.ratio / this.lay.ratio;
    for (const it of this.lay.items) it.x = (it.x + it.w / 2) * k - it.w / 2;
    this.lay.shape = s.id;
    this.lay.ratio = s.ratio;
    this.layoutStrip();
  }

  // ---------- the strip on screen ----------

  // Sizes the strip so about two slides show at once.
  layoutStrip() {
    const st = this.els.stage.getBoundingClientRect();
    const { ratio } = this.lay;
    this.u = Math.max(80, Math.min(st.height - 40, (st.width * 0.56) / ratio));
    this.render();
    this.setScroll(this.scroll);
  }

  // The strip and, while there's room for more, the grey slide that adds one.
  trackWidth() {
    const { count, ratio } = this.lay;
    return (count + (count < MAX_SLIDES ? 1 : 0)) * ratio * this.u;
  }

  setScroll(v) {
    const sw = this.els.stage.clientWidth;
    const w = this.trackWidth();
    this.scroll = clamp(v, 0, Math.max(0, w + 2 * PAD - sw));
    const left = w + 2 * PAD < sw ? (sw - w) / 2 : PAD - this.scroll;
    this.els.track.style.transform = `translate(${left}px, -50%)`;
  }

  render() {
    const { strip, track } = this.els;
    const { count, ratio, bg, border, items } = this.lay;
    const u = this.u;
    const sw = count * ratio * u;
    track.style.width = `${this.trackWidth()}px`;
    track.style.height = `${u}px`;
    strip.style.width = `${sw}px`;
    strip.style.height = `${u}px`;
    strip.style.background = bg;
    strip.innerHTML = '';
    for (const it of items) {
      const d = document.createElement('div');
      d.className = 'citem';
      place(d, it, u);
      if (border) d.style.boxShadow = `0 0 0 ${BORDER * u}px #fff`;
      const pic = this.pics.get(it.id);
      if (pic) d.append(pic);
      for (const c of ['tl', 'tr', 'br', 'bl']) {
        const h = document.createElement('div');
        h.className = `chandle ${c}`;
        h.dataset.corner = c;
        d.append(h);
      }
      it.el = d;
      strip.append(d);
    }
    for (let i = 0; i < count; i++) {
      const n = document.createElement('div');
      n.className = 'cnum';
      n.style.left = `${i * ratio * u + 6}px`;
      n.innerHTML = `<span>${i + 1}</span>`;
      if (count > MIN_SLIDES) {
        const x = document.createElement('span');
        x.className = 'cdel';
        x.dataset.del = String(i);
        x.setAttribute('aria-label', `Delete slide ${i + 1}`);
        x.textContent = '×';
        n.append(x);
      }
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
    const add = this.els.addSlide;
    add.hidden = count >= MAX_SLIDES;
    add.style.left = `${sw}px`;
    add.style.width = `${ratio * u}px`;
    add.style.height = `${u}px`;
    this.renderLayers();
    this.select(this.sel);
  }

  // ---------- layers ----------

  // Shows one sheet over the panel (Layers or Style), or none.
  showSheet(sheet) {
    for (const s of [this.els.layers, this.els.style]) s.hidden = s !== sheet;
    this.liftToast();
    this.renderLayers();
  }

  // The Undo toast moves up to sit above an open bottom sheet (a side sheet,
  // on a wide screen, leaves it alone: the CSS there ignores --sheet-h).
  liftToast() {
    const sheet = [this.els.layers, this.els.style].find((s) => !s.hidden);
    document.documentElement.style.setProperty('--sheet-h', `${sheet ? sheet.getBoundingClientRect().height : 0}px`);
  }

  // One row per photo, front first: a thumbnail, the slides it's on and a
  // handle. Tap a row to select the photo; drag the handle to move it.
  renderLayers() {
    const list = this.els.layerList;
    if (this.els.layers.hidden) return;
    list.innerHTML = '';
    const { ratio } = this.lay;
    const rows = this.lay.items.slice().reverse();
    rows.forEach((it, i) => {
      const r = document.createElement('div');
      r.className = 'lrow';
      r.classList.toggle('on', it === this.sel);
      const t = document.createElement('canvas');
      t.width = t.height = 88;
      const pic = this.pics.get(it.id);
      if (pic) {
        const s = Math.min(pic.width, pic.height);
        t.getContext('2d').drawImage(pic, (pic.width - s) / 2, (pic.height - s) / 2, s, s, 0, 0, 88, 88);
      }
      const a = clamp(Math.floor(it.x / ratio), 0, this.lay.count - 1) + 1;
      const b = clamp(Math.floor((it.x + it.w - 0.001) / ratio), 0, this.lay.count - 1) + 1;
      const label = document.createElement('span');
      label.textContent = (a === b ? `Slide ${a}` : `Slides ${a}–${b}`) + (i === 0 ? ' · front' : i === rows.length - 1 ? ' · back' : '');
      const h = document.createElement('div');
      h.className = 'lhandle';
      h.setAttribute('aria-label', 'Drag to move');
      h.textContent = '≡';
      r.append(t, label, h);
      r.addEventListener('click', (ev) => {
        if (ev.target === h) return;
        this.select(it);
        this.reveal(it);
        this.renderLayers();
      });
      h.addEventListener('pointerdown', (ev) => this.dragRow(ev, r, i, rows));
      list.append(r);
    });
  }

  // Drags a layer row up or down; on release the photo takes its new place.
  dragRow(ev, row, from, rows) {
    ev.preventDefault();
    const h = ev.currentTarget;
    h.setPointerCapture(ev.pointerId);
    const all = [...this.els.layerList.children];
    const step = row.offsetHeight + 6;
    const y0 = ev.clientY;
    let to = from;
    row.classList.add('lift');
    const move = (e) => {
      const dy = e.clientY - y0;
      to = clamp(from + Math.round(dy / step), 0, rows.length - 1);
      row.style.transform = `translateY(${dy}px)`;
      all.forEach((x, j) => {
        if (x === row) return;
        const shift = j > from && j <= to ? -step : j < from && j >= to ? step : 0;
        x.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.removeEventListener('pointercancel', up);
      if (to !== from) {
        const order = rows.slice();
        const [it] = order.splice(from, 1);
        order.splice(to, 0, it);
        this.lay.items = order.reverse();
        this.render();
      } else this.renderLayers();
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  }

  // Scrolls the strip so a photo is in view.
  reveal(it) {
    const sw = this.els.stage.clientWidth;
    const mid = (it.x + it.w / 2) * this.u + PAD;
    this.setScroll(mid - sw / 2);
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
    for (const [i, r] of [...this.els.layerList.children].entries()) r.classList.toggle('on', this.lay.items[this.lay.items.length - 1 - i] === it);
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
      const handle = ev.target.closest('.chandle');
      const el = ev.target.closest('.citem');
      const it = el && this.lay.items.find((x) => x.el === el);
      this.moved = false;
      this.target = ev.target;
      this.start = { cx: ev.clientX, cy: ev.clientY, scroll: this.scroll };
      if (handle && it === this.sel) {
        // Resize from a corner: the opposite corner stays put.
        const c = handle.dataset.corner;
        const h = it.w / it.ar;
        this.mode = 'corner';
        this.start.corner = c;
        this.start.anchor = { x: c.includes('l') ? it.x + it.w : it.x, y: c.includes('t') ? it.y + h : it.y };
      } else if (it) {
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
    if (Math.abs(ev.clientX - (this.start?.cx ?? ev.clientX)) > 4 || Math.abs(ev.clientY - (this.start?.cy ?? ev.clientY)) > 4) this.moved = true;
    const it = this.sel;
    if (this.mode === 'pan') {
      this.setScroll(this.start.scroll - (ev.clientX - this.start.cx));
      const dt = Math.max(1, ev.timeStamp - this.last.t);
      this.vel = 0.8 * ((this.last.x - ev.clientX) / dt) + 0.2 * this.vel;
      this.last = { x: ev.clientX, t: ev.timeStamp };
    } else if (this.mode === 'drag') {
      this.finger = { x: ev.clientX, y: ev.clientY };
      this.dragTo();
      this.edgeScroll();
    } else if (this.mode === 'corner') {
      this.cornerTo(it, this.at(ev));
      place(it.el, it, this.u);
    } else if (this.mode === 'pinch') {
      const [a, b] = [...this.pointers.values()];
      const m = this.at({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      const s0 = this.start;
      const k = clamp(Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, s0.d), MIN_W / s0.it.w, this.maxW() / s0.it.w);
      it.w = s0.it.w * k;
      it.x = m.x - (s0.m.x - s0.it.x) * k;
      it.y = m.y - (s0.m.y - s0.it.y) * k;
      place(it.el, it, this.u);
    }
  }

  // Puts the dragged photo under the finger, counting any scroll since the
  // drag began (the strip may have moved under a still finger).
  dragTo() {
    const it = this.sel;
    const s = this.start;
    it.x = s.it.x + (this.finger.x - s.cx + this.scroll - s.scroll) / this.u;
    it.y = s.it.y + (this.finger.y - s.cy) / this.u;
    this.snapMove(it);
    place(it.el, it, this.u);
  }

  // While a photo is dragged near a side of the stage, the strip scrolls that
  // way (faster closer to the edge) and the photo goes along.
  edgeScroll() {
    const r = this.els.stage.getBoundingClientRect();
    const x = this.finger.x;
    const d = x < r.left + EDGE ? x - (r.left + EDGE) : x > r.right - EDGE ? x - (r.right - EDGE) : 0;
    this.edgeV = (clamp(d / EDGE, -1, 1)) * EDGE_SPEED;
    if (!this.edgeV || this.edgeLoop) return;
    const step = () => {
      if (this.mode !== 'drag' || !this.edgeV) {
        this.edgeLoop = 0;
        return;
      }
      const before = this.scroll;
      this.setScroll(this.scroll + this.edgeV);
      if (this.scroll !== before) this.dragTo();
      this.edgeLoop = requestAnimationFrame(step);
    };
    this.edgeLoop = requestAnimationFrame(step);
  }

  up(ev) {
    if (!this.pointers.delete(ev.pointerId)) return;
    if (this.mode === 'pan' && this.pointers.size === 0) {
      if (this.moved) this.coast();
      else this.tap(this.target);
    }
    if (this.pointers.size === 0 || this.mode === 'pinch') this.mode = null;
    this.hideGuides();
  }

  // A tap on the background: the grey slide adds a slide, × deletes one,
  // anywhere else lets go of the selected photo.
  tap(target) {
    const del = target?.closest?.('[data-del]');
    if (del) this.deleteSlide(Number(del.dataset.del));
    else if (target?.closest?.('.cadd')) this.addSlide();
    else this.select(null);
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

  maxW() {
    return this.lay.count * this.lay.ratio * 1.5;
  }

  // Lines a photo's edges snap to: slide lines and middles, the strip's top,
  // middle and bottom, and the edges of the other photos.
  lines(it) {
    const { count, ratio } = this.lay;
    const xs = [];
    const ys = [0, 0.5, 1];
    for (let k = 0; k <= count; k++) xs.push(k * ratio);
    for (let k = 0; k < count; k++) xs.push((k + 0.5) * ratio);
    for (const o of this.lay.items) {
      if (o === it) continue;
      xs.push(o.x, o.x + o.w);
      ys.push(o.y, o.y + o.w / o.ar);
    }
    return { xs, ys };
  }

  // The nearest line to any of the edges, within snapping distance.
  nearest(edges, lines) {
    const t = SNAP_PX / this.u;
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
  }

  snapMove(it) {
    const { xs, ys } = this.lines(it);
    const h = it.w / it.ar;
    const bx = this.nearest([it.x, it.x + it.w / 2, it.x + it.w], xs);
    const by = this.nearest([it.y, it.y + h / 2, it.y + h], ys);
    if (bx.d !== null) it.x += bx.d;
    if (by.d !== null) it.y += by.d;
    this.showGuides(bx.at, by.at);
  }

  // Resizes from the dragged corner to p, keeping the shape; the moving
  // edge snaps to a line when close.
  cornerTo(it, p) {
    const { corner, anchor: a } = this.start;
    const left = corner.includes('l');
    const top = corner.includes('t');
    let w = clamp(Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y) * it.ar), MIN_W, this.maxW());
    const { xs, ys } = this.lines(it);
    const bx = this.nearest([left ? a.x - w : a.x + w], xs);
    let gx = null;
    let gy = null;
    if (bx.d !== null) {
      w = Math.abs(bx.at - a.x);
      gx = bx.at;
    } else {
      const by = this.nearest([top ? a.y - w / it.ar : a.y + w / it.ar], ys);
      if (by.d !== null) {
        w = Math.abs(by.at - a.y) * it.ar;
        gy = by.at;
      }
    }
    w = clamp(w, MIN_W, this.maxW());
    it.w = w;
    it.x = left ? a.x - w : a.x;
    it.y = top ? a.y - w / it.ar : a.y;
    this.showGuides(gx, gy);
  }

  showGuides(x, y) {
    this.guideX.hidden = x === null;
    this.guideY.hidden = y === null;
    if (x !== null) this.guideX.style.left = `${x * this.u}px`;
    if (y !== null) this.guideY.style.top = `${y * this.u}px`;
  }

  hideGuides() {
    if (this.guideX) this.guideX.hidden = this.guideY.hidden = true;
  }

  // ---------- preview ----------

  // The slides as Instagram shows them: one at a time, swiping across.
  async preview() {
    const e = this.els;
    e.view.style.setProperty('--ar', this.lay.ratio);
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
