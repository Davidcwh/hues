import { Engine } from './engine.js';
import { LOOKS, GROUPS } from './looks.js';
import { FRAMES, frameGeom, compose } from './frame.js';

const PREVIEW_MAX = 2048; // longest side of the working preview copy
const EXPORT_MAX_PX = 16_000_000; // iOS Safari canvas limit is 16,777,216

const TOOLS = [
  { key: 'strength', label: 'Strength', min: 0, max: 1, step: 0.01, fmt: pct },
  { key: 'userEv', label: 'Exposure', min: -2, max: 2, step: 0.05, fmt: (v) => signed(v.toFixed(1)) },
  { key: 'userTemp', label: 'Warmth', min: -1, max: 1, step: 0.01, fmt: (v) => signed(Math.round(v * 100)) },
  { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01, fmt: pct },
  { key: 'grainSize', label: 'Grain size', min: 0, max: 1, step: 0.01, fmt: pct },
  { key: 'halation', label: 'Halation', min: 0, max: 1, step: 0.01, fmt: pct },
  { key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.01, fmt: pct },
];
const LOOK_DEFAULTS = ['grain', 'grainSize', 'halation', 'vignette'];

const $ = (id) => document.getElementById(id);
const els = {
  view: $('view'), stage: $('stage'), empty: $('empty'), hint: $('hint'),
  controls: $('controls'), looks: $('looks'), groups: $('groups'), about: $('about'), tools: $('tools'),
  slider: $('slider'), sliderValue: $('sliderValue'), resetOne: $('resetOne'), frames: $('frames'),
  stampOn: $('stampOn'), stampDate: $('stampDate'), file: $('file'),
  open: $('open'), save: $('save'), pick: $('pick'), sheet: $('sheet'),
  result: $('result'), share: $('share'), done: $('done'),
  busy: $('busy'), busyText: $('busyText'), error: $('error'),
};

const state = {
  look: LOOKS[0],
  group: LOOKS[0].group,
  strength: 1,
  userEv: 0,
  userTemp: 0,
  grain: 0,
  grainSize: 0,
  halation: 0,
  vignette: 0,
  seed: 1,
  frame: 'none',
  stamp: false,
  date: '',
  tool: 'strength',
  compare: false,
};
applyLookDefaults();

let engine = null;
let img = null; // the full-size decoded photo
let preview = null; // canvas, at most PREVIEW_MAX on its longest side
let output = null; // { file, url } of the last save
let pending = false;

try {
  engine = new Engine();
} catch (e) {
  showError(`Hues needs WebGL2, which this browser doesn't offer. (${e.message})`);
}

buildLooks();
buildTools();
buildFrames();
wire();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function params(look = state.look, overrides = {}) {
  return {
    ...look,
    strength: state.strength,
    userEv: state.userEv,
    userTemp: state.userTemp,
    grain: state.grain,
    grainSize: state.grainSize,
    halation: state.halation,
    vignette: state.vignette,
    seed: state.seed,
    ...overrides,
  };
}

function applyLookDefaults() {
  for (const k of LOOK_DEFAULTS) state[k] = state.look[k];
}

// ---------- building the controls ----------

function buildLooks() {
  for (const g of GROUPS) {
    const b = document.createElement('button');
    b.textContent = g.name;
    b.dataset.group = g.id;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      state.group = g.id;
      els.looks.scrollLeft = 0;
      syncControls();
    });
    els.groups.append(b);
  }
  els.looks.innerHTML = '';
  for (const look of LOOKS) {
    const b = document.createElement('button');
    b.className = 'look';
    b.setAttribute('role', 'option');
    b.dataset.id = look.id;
    b.dataset.group = look.group;
    b.title = look.name;
    b.innerHTML = `<canvas width="160" height="160"></canvas><span>${look.short || look.name}</span>`;
    b.addEventListener('click', () => {
      state.look = look;
      applyLookDefaults();
      syncControls();
      requestRender();
    });
    els.looks.append(b);
  }
}

function buildTools() {
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.textContent = t.label;
    b.dataset.key = t.key;
    b.addEventListener('click', () => {
      state.tool = t.key;
      syncControls();
    });
    els.tools.append(b);
  }
  const reset = document.createElement('button');
  reset.textContent = 'Reset';
  reset.className = 'reset';
  reset.addEventListener('click', () => {
    state.strength = 1;
    state.userEv = 0;
    state.userTemp = 0;
    applyLookDefaults();
    syncControls();
    requestRender();
  });
  els.tools.append(reset);
}

function buildFrames() {
  for (const f of FRAMES) {
    const b = document.createElement('button');
    b.textContent = f.name;
    b.dataset.id = f.id;
    b.addEventListener('click', () => {
      state.frame = f.id;
      syncControls();
      requestRender();
    });
    els.frames.append(b);
  }
}

// Starting value of a setting: the look's own for grain, size, halation and
// vignette; full strength; no exposure or warmth change.
function defaultFor(key) {
  if (LOOK_DEFAULTS.includes(key)) return state.look[key];
  return key === 'strength' ? 1 : 0;
}

function syncResetOne() {
  const changed = Math.abs(state[state.tool] - defaultFor(state.tool)) > 1e-6;
  els.resetOne.classList.toggle('shown', changed);
  els.resetOne.tabIndex = changed ? 0 : -1;
  els.resetOne.setAttribute('aria-hidden', String(!changed));
}

function syncControls() {
  for (const b of els.groups.children) {
    b.setAttribute('aria-selected', String(b.dataset.group === state.group));
  }
  for (const b of els.looks.children) {
    b.setAttribute('aria-selected', String(b.dataset.id === state.look.id));
    b.hidden = b.dataset.group !== state.group;
  }
  els.about.textContent = state.look.about;
  for (const b of els.tools.querySelectorAll('[data-key]')) {
    b.setAttribute('aria-pressed', String(b.dataset.key === state.tool));
  }
  for (const b of els.frames.children) {
    b.setAttribute('aria-pressed', String(b.dataset.id === state.frame));
  }
  const t = TOOLS.find((x) => x.key === state.tool);
  els.slider.min = t.min;
  els.slider.max = t.max;
  els.slider.step = t.step;
  els.slider.value = state[t.key];
  els.slider.setAttribute('aria-label', t.label);
  els.sliderValue.textContent = t.fmt(state[t.key]);
  syncResetOne();
  els.stampOn.checked = state.stamp;
  els.stampDate.value = state.date;
  els.stampDate.disabled = !state.stamp;
}

function wire() {
  els.pick.addEventListener('click', () => els.file.click());
  els.open.addEventListener('click', () => els.file.click());
  els.file.addEventListener('change', () => {
    const f = els.file.files[0];
    els.file.value = '';
    if (f) loadFile(f);
  });

  els.slider.addEventListener('input', () => {
    const t = TOOLS.find((x) => x.key === state.tool);
    state[t.key] = Number(els.slider.value);
    els.sliderValue.textContent = t.fmt(state[t.key]);
    syncResetOne();
    requestRender();
  });
  // Puts just the selected setting back to its starting value.
  els.resetOne.addEventListener('click', () => {
    state[state.tool] = defaultFor(state.tool);
    syncControls();
    requestRender();
  });

  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tabs button')) {
        t.setAttribute('aria-selected', String(t === tab));
      }
      $('panel-adjust').hidden = tab.dataset.tab !== 'adjust';
      $('panel-frame').hidden = tab.dataset.tab !== 'frame';
    });
  }

  els.stampOn.addEventListener('change', () => {
    state.stamp = els.stampOn.checked;
    syncControls();
    requestRender();
  });
  els.stampDate.addEventListener('input', () => {
    state.date = els.stampDate.value;
    requestRender();
  });

  // Hold the photo to see the original.
  const hold = (on) => () => {
    if (!preview || state.compare === on) return;
    state.compare = on;
    els.hint.hidden = true;
    requestRender();
  };
  els.view.addEventListener('pointerdown', hold(true));
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
    els.view.addEventListener(ev, hold(false));
  }
  els.view.addEventListener('contextmenu', (e) => e.preventDefault());

  els.save.addEventListener('click', exportImage);
  els.share.addEventListener('click', shareOutput);
  els.done.addEventListener('click', closeSheet);

  new ResizeObserver(() => requestRender()).observe(els.stage);
}

// ---------- loading ----------

async function loadFile(file) {
  if (!engine) return;
  setBusy('Opening…');
  try {
    const url = URL.createObjectURL(file);
    const next = new Image();
    next.src = url;
    await next.decode();
    if (img) URL.revokeObjectURL(img.src);
    img = next;

    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const s = Math.min(1, PREVIEW_MAX / Math.max(w, h), engine.maxSize / Math.max(w, h));
    if (preview) preview.width = preview.height = 0;
    preview = canvas(Math.round(w * s), Math.round(h * s));
    const ctx = preview.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, preview.width, preview.height);
    engine.setSource(preview);

    state.seed = (Math.random() * 2 ** 31) | 0;
    state.date = (await readExifDate(file)) || isoDate(new Date(file.lastModified || Date.now()));
    els.empty.hidden = true;
    els.view.hidden = false;
    els.controls.hidden = false;
    els.open.hidden = false;
    els.save.hidden = false;
    els.hint.hidden = false;
    setTimeout(() => (els.hint.hidden = true), 3500);
    syncControls();
    renderThumbs();
    requestRender();
  } catch (e) {
    showError(`Couldn't open that photo. ${e.message || ''}`);
  } finally {
    setBusy(null);
  }
}

// ---------- rendering ----------

function requestRender() {
  if (pending || !preview) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    renderPreview();
  });
}

function renderPreview() {
  const box = els.stage.getBoundingClientRect();
  const availW = box.width - 24;
  const availH = box.height - 8;
  if (availW <= 0 || availH <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);

  // Fit the framed photo into the stage.
  const g0 = frameGeom(state.frame, preview.width, preview.height);
  const fit = Math.min(availW / g0.outW, availH / g0.outH);
  let iw = Math.round(preview.width * fit * dpr);
  let ih = Math.round(preview.height * fit * dpr);
  const cap = Math.min(1, Math.sqrt(4_000_000 / (iw * ih)), engine.maxSize / Math.max(iw, ih));
  iw = Math.max(1, Math.round(iw * cap));
  ih = Math.max(1, Math.round(ih * cap));

  let src = preview;
  if (!state.compare) {
    const got = engine.render(params(), iw, ih);
    iw = got.w;
    ih = got.h;
    src = engine.canvas;
  }
  const g = frameGeom(state.frame, iw, ih);
  const view = els.view;
  if (view.width !== g.outW || view.height !== g.outH) {
    view.width = g.outW;
    view.height = g.outH;
  }
  const scale = Math.min(availW / g.outW, availH / g.outH);
  view.style.width = `${g.outW * scale}px`;
  view.style.height = `${g.outH * scale}px`;
  const ctx = view.getContext('2d');
  ctx.clearRect(0, 0, view.width, view.height);
  compose(ctx, src, g, iw, ih, state.frame, state.stamp && !state.compare ? state.date : null);
}

function renderThumbs() {
  const size = 160;
  const s = size / Math.min(preview.width, preview.height);
  const tw = Math.max(size, Math.round(preview.width * s));
  const th = Math.max(size, Math.round(preview.height * s));
  for (const b of els.looks.children) {
    const look = LOOKS.find((l) => l.id === b.dataset.id);
    engine.render(
      params(look, { strength: 1, userEv: 0, userTemp: 0, grain: look.grain, grainSize: look.grainSize, halation: look.halation, vignette: look.vignette }),
      tw,
      th,
    );
    const ctx = b.querySelector('canvas').getContext('2d');
    ctx.drawImage(engine.canvas, (tw - size) / 2, (th - size) / 2, size, size, 0, 0, size, size);
  }
}

// ---------- saving ----------

async function exportImage() {
  if (!img) return;
  setBusy('Developing at full size…');
  await nextFrame();
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const g0 = frameGeom(state.frame, w, h);
    const s = Math.min(1, engine.maxSize / Math.max(w, h), Math.sqrt(EXPORT_MAX_PX / (g0.outW * g0.outH)));
    let iw = Math.round(w * s);
    let ih = Math.round(h * s);

    let tmp = canvas(iw, ih);
    const tctx = tmp.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(img, 0, 0, iw, ih);
    engine.setSource(tmp);
    tmp.width = tmp.height = 0;
    tmp = null;

    const got = engine.render(params(), iw, ih);
    iw = got.w;
    ih = got.h;
    const g = frameGeom(state.frame, iw, ih);
    const out = canvas(g.outW, g.outH);
    compose(out.getContext('2d'), engine.canvas, g, iw, ih, state.frame, state.stamp ? state.date : null);
    const blob = await new Promise((res, rej) =>
      out.toBlob((b) => (b ? res(b) : rej(new Error('The browser could not encode the photo.'))), 'image/jpeg', 0.92),
    );
    out.width = out.height = 0;

    if (output) URL.revokeObjectURL(output.url);
    const name = `hues-${state.date || isoDate(new Date())}-${state.look.id}.jpg`;
    output = { file: new File([blob], name, { type: 'image/jpeg' }), url: URL.createObjectURL(blob) };
    els.result.src = output.url;
    els.sheet.hidden = false;
  } catch (e) {
    showError(`Saving failed. ${e.message || ''}`);
  } finally {
    engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
}

async function shareOutput() {
  if (!output) return;
  const data = { files: [output.file] };
  if (navigator.canShare && navigator.canShare(data)) {
    try {
      await navigator.share(data);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = output.url;
  a.download = output.file.name;
  document.body.append(a);
  a.click();
  a.remove();
}

function closeSheet() {
  els.sheet.hidden = true;
}

// ---------- photo date ----------

// Reads DateTimeOriginal (or DateTime) from a JPEG's EXIF. Returns 'YYYY-MM-DD' or null.
async function readExifDate(file) {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      if ((marker & 0xff00) !== 0xff00) return null;
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
        const t = off + 10;
        const le = v.getUint16(t) === 0x4949;
        const u16 = (o) => v.getUint16(t + o, le);
        const u32 = (o) => v.getUint32(t + o, le);
        const find = (ifd, tag) => {
          const n = u16(ifd);
          for (let i = 0; i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12;
          return -1;
        };
        const ascii = (e) => {
          let s = '';
          const at = t + u32(e + 8);
          for (let i = 0; i < 19 && at + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(at + i));
          return s;
        };
        const ifd0 = u32(4);
        let str = null;
        const exifPtr = find(ifd0, 0x8769);
        if (exifPtr >= 0) {
          const d = find(u32(exifPtr + 8), 0x9003);
          if (d >= 0) str = ascii(d);
        }
        if (!str) {
          const d = find(ifd0, 0x0132);
          if (d >= 0) str = ascii(d);
        }
        const m = str && str.match(/^(\d{4}):(\d{2}):(\d{2})/);
        return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}` : null;
      }
      off += 2 + len;
    }
  } catch {
    // Not a JPEG we can read; fall back to the file date.
  }
  return null;
}

// ---------- helpers ----------

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function pct(v) {
  return `${Math.round(v * 100)}`;
}

function signed(v) {
  return Number(v) > 0 ? `+${v}` : `${v}`;
}

function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
}

function setBusy(text) {
  els.busy.hidden = !text;
  if (text) els.busyText.textContent = text;
}

let errorTimer = 0;
function showError(msg) {
  els.error.textContent = msg;
  els.error.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => (els.error.hidden = true), 6000);
}
