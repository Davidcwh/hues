import { Engine } from './engine.js';
import { LOOKS, GROUPS } from './looks.js';
import { FRAMES, frameGeom, compose } from './frame.js';
import { Viewport } from './zoom.js';
import * as people from './flash.js';

const PREVIEW_MAX = 2048; // longest side of the working preview copy
const EXPORT_MAX_PX = 16_000_000; // iOS Safari canvas limit is 16,777,216
const MAX_PHOTOS = 20; // per batch, to stay within the phone's memory when saving all
const THUMB = 200; // px, square thumbnails for the photo strip and review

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
// A photo's own edits (its date and grain pattern are kept separately).
const EDIT_KEYS = ['look', 'strength', 'userEv', 'userTemp', 'grain', 'grainSize', 'halation', 'vignette', 'flash', 'flashAmt', 'frame', 'stamp'];
const ORIGINAL = LOOKS.find((l) => l.id === 'none');
const FLASHES = [
  { id: 'none', name: 'Off' },
  { id: 'flash', name: 'Flash' },
  { id: 'night', name: 'Night flash' },
];
const FLASH_AMT = 0.8; // starting flash strength
const NO_EFFECTS = { flash: 'none', flashAmt: FLASH_AMT, frame: 'none', stamp: false };

const $ = (id) => document.getElementById(id);
const els = {
  view: $('view'), detail: $('detail'), stage: $('stage'), empty: $('empty'), hint: $('hint'),
  orig: $('orig'), sharpening: $('sharpening'), stageBusy: $('stageBusy'),
  controls: $('controls'), looks: $('looks'), groups: $('groups'), about: $('about'), tools: $('tools'),
  slider: $('slider'), sliderValue: $('sliderValue'), resetOne: $('resetOne'), frames: $('frames'),
  flashes: $('flashes'), flashAmt: $('flashAmt'), flashAmtValue: $('flashAmtValue'), flashNote: $('flashNote'),
  stampOn: $('stampOn'), stampDate: $('stampDate'), file: $('file'),
  open: $('open'), openCount: $('openCount'), save: $('save'), pick: $('pick'), photoStrip: $('photoStrip'),
  photoBar: $('photoBar'), resetPhoto: $('resetPhoto'), applyAll: $('applyAll'), toast: $('toast'), toastText: $('toastText'), toastUndo: $('toastUndo'),
  review: $('review'), reviewTitle: $('reviewTitle'), reviewGrid: $('reviewGrid'),
  reviewAdd: $('reviewAdd'), reviewUse: $('reviewUse'), reviewCancel: $('reviewCancel'),
  saveChoice: $('saveChoice'), saveOne: $('saveOne'), saveAll: $('saveAll'), saveCancel: $('saveCancel'),
  sheet: $('sheet'), result: $('result'), resultGrid: $('resultGrid'), sheetNote: $('sheetNote'),
  share: $('share'), done: $('done'),
  busy: $('busy'), busyText: $('busyText'), error: $('error'),
};

// The edits of the photo on screen. Each photo keeps its own copy (photo.edits);
// these are saved back to it before switching or saving.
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
  flash: 'none',
  flashAmt: FLASH_AMT,
  frame: 'none',
  stamp: false,
  date: '',
  tool: 'strength',
  compare: false,
};
applyLookDefaults();

let engine = null;
let img = null; // the current photo, decoded at full size
let preview = null; // canvas, at most PREVIEW_MAX on its longest side
let output = null; // { files, thumbs, url } of the last save
let pending = false;

// mask/found: where the people are, for Flash (found false: nobody, so a centre spot).
// flashState: 'loading', 'finding' or 'failed' while that mask is on its way.
let photos = []; // { id, file, thumb, date, seed, edits, failed, mask, found, maskJob, flashState }
let currentId = 0;
let staged = null; // the list being reviewed while the review sheet is open
let nextId = 1;
let loadToken = 0;

let viewBase = { x: 0, y: 0, w: 1, h: 1 }; // where #view sits in the stage at normal size
let viewGeom = null; // frame geometry of what #view holds
let sharp = null; // full-resolution render for zooming: { key, out, g, iw, ih, s }
let sharpTimer = 0;
let detailPending = false;

try {
  engine = new Engine();
} catch (e) {
  showError(`Hues needs WebGL2, which this browser doesn't offer. (${e.message})`);
}

const viewport = new Viewport(els.stage, {
  base: () => viewBase,
  maxZoom,
  onChange: syncZoom,
  onHold: setCompare,
  onSettle: scheduleSharp,
});

buildLooks();
buildTools();
buildFrames();
buildFlashes();
wire();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function params(look = state.look, overrides = {}) {
  return editParams({ ...state, look }, state.seed, overrides);
}

// Engine numbers for a set of edits.
function editParams(e, seed, overrides = {}) {
  return {
    ...e.look,
    strength: e.strength,
    userEv: e.userEv,
    userTemp: e.userTemp,
    grain: e.grain,
    grainSize: e.grainSize,
    halation: e.halation,
    vignette: Math.min(1, e.vignette + (e.flash === 'none' ? 0 : 0.2 * e.flashAmt)),
    flash: flashParams(e),
    seed,
    ...overrides,
  };
}

// Engine numbers for Flash and Night flash, scaled by the flash strength.
function flashParams(e) {
  if (!e.flash || e.flash === 'none') return null;
  const a = e.flashAmt;
  const night = e.flash === 'night';
  const mix = (x, y) => x + (y - x) * a;
  return {
    subjEv: (night ? 0.9 : 0.8) * a,
    bgEv: (night ? -4.8 : -3) * a,
    lift: (night ? 2.2 : 2) * a,
    bgSat: 1 - (night ? 0.4 : 0.25) * a,
    bgTint: night ? [mix(1, 0.8), mix(1, 0.94), mix(1, 1.15)] : [mix(1, 0.86), mix(1, 0.96), mix(1, 1.1)], // cool, dim room
    wb: [1 - 0.02 * a, 1, 1 + 0.03 * a], // flash light is cooler than most room light
    neutral: Math.min(1, a * 0.9), // how far the lit whites are corrected to white
    sat: 1 + 0.05 * a,
  };
}

function editsOf(src) {
  return Object.fromEntries(EDIT_KEYS.map((k) => [k, src[k]]));
}

// No film look, frame or stamp: the photo as it came.
function originalEdits() {
  return { look: ORIGINAL, strength: 1, userEv: 0, userTemp: 0, ...Object.fromEntries(LOOK_DEFAULTS.map((k) => [k, ORIGINAL[k]])), ...NO_EFFECTS };
}

// The starting edits before any photo is open: the first film look.
function defaultEdits() {
  const look = LOOKS[0];
  return { look, strength: 1, userEv: 0, userTemp: 0, ...Object.fromEntries(LOOK_DEFAULTS.map((k) => [k, look[k]])), ...NO_EFFECTS };
}

// Writes the on-screen edits back to the current photo.
function saveEdits() {
  const p = currentPhoto();
  if (p) p.edits = editsOf(state);
}

function useEdits(e) {
  Object.assign(state, editsOf(e));
  state.group = state.look.group;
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

function buildFlashes() {
  for (const f of FLASHES) {
    const b = document.createElement('button');
    b.textContent = f.name;
    b.dataset.id = f.id;
    b.addEventListener('click', () => {
      state.flash = f.id;
      syncControls();
      requestRender();
      prepareFlash();
    });
    els.flashes.append(b);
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
  syncFlash();
}

function syncFlash() {
  for (const b of els.flashes.children) {
    b.setAttribute('aria-pressed', String(b.dataset.id === state.flash));
  }
  const on = state.flash !== 'none';
  els.flashAmt.parentElement.hidden = !on;
  els.flashAmt.value = state.flashAmt;
  els.flashAmtValue.textContent = pct(state.flashAmt);
  const p = currentPhoto();
  let note = 'Lights up the people and what is in front of them, like a camera flash, and dims the room while its lights keep glowing.';
  const status = p?.flashState;
  if (on) {
    if (status === 'loading') note = 'Getting Flash ready. The first time it downloads about 45 MB; after that it works offline.';
    else if (status === 'finding') note = 'Finding people and working out what is near…';
    else if (status === 'failed') note = "Flash couldn't load. It needs a connection the first time; try again when you're online.";
    else if (p?.mask && !p.found) note = 'No one found, so the flash lights the middle of the photo.';
    else if (p?.mask) note = state.flash === 'night' ? 'People lit, room dark, lights glowing.' : 'People lit, room dimmed.';
  }
  els.flashNote.textContent = note;
}

function wire() {
  els.pick.addEventListener('click', () => {
    staged = [];
    els.file.click();
  });
  els.open.addEventListener('click', () => {
    staged = photos.slice();
    openReview();
  });
  els.file.addEventListener('change', () => {
    const files = [...els.file.files];
    els.file.value = '';
    if (!files.length) return;
    if (!staged) staged = photos.slice();
    addFiles(files);
    openReview();
  });
  els.reviewAdd.addEventListener('click', () => els.file.click());
  els.resetPhoto.addEventListener('click', resetPhoto);
  els.applyAll.addEventListener('click', applyToAll);
  els.toastUndo.addEventListener('click', undo);
  els.reviewCancel.addEventListener('click', closeReview);
  els.reviewUse.addEventListener('click', useStaged);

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
      for (const id of ['adjust', 'flash', 'frame']) $(`panel-${id}`).hidden = tab.dataset.tab !== id;
    });
  }

  els.flashAmt.addEventListener('input', () => {
    state.flashAmt = Number(els.flashAmt.value);
    els.flashAmtValue.textContent = pct(state.flashAmt);
    requestRender();
  });

  els.stampOn.addEventListener('change', () => {
    state.stamp = els.stampOn.checked;
    syncControls();
    requestRender();
  });
  els.stampDate.addEventListener('input', () => {
    state.date = els.stampDate.value;
    const p = currentPhoto();
    if (p) p.date = state.date;
    requestRender();
  });

  // While zoomed, one finger moves the photo, so the original has its own button.
  els.orig.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    setCompare(true);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
    els.orig.addEventListener(ev, () => setCompare(false));
  }
  els.orig.addEventListener('contextmenu', (e) => e.preventDefault());

  els.save.addEventListener('click', () => {
    if (photos.length > 1) {
      els.saveAll.textContent = `Save all ${photos.length}`;
      els.saveChoice.hidden = false;
    } else {
      exportImage();
    }
  });
  els.saveOne.addEventListener('click', () => {
    els.saveChoice.hidden = true;
    exportImage();
  });
  els.saveAll.addEventListener('click', () => {
    els.saveChoice.hidden = true;
    exportAll();
  });
  els.saveCancel.addEventListener('click', () => (els.saveChoice.hidden = true));
  els.share.addEventListener('click', shareOutput);
  els.done.addEventListener('click', closeSheet);

  new ResizeObserver(() => requestRender()).observe(els.stage);
}

// ---------- per-photo edits ----------

let undoSnap = null; // Map of photo id -> edits before the last reset or apply-to-all
let toastTimer = 0;

function setEditsOf(p, e) {
  p.edits = { ...e };
  if (p.id === currentId) {
    useEdits(p.edits);
    syncControls();
    requestRender();
    prepareFlash();
  }
}

function resetPhoto() {
  const p = currentPhoto();
  if (!p) return;
  saveEdits();
  undoSnap = new Map([[p.id, { ...p.edits }]]);
  setEditsOf(p, originalEdits());
  showToast('Photo reset to the original');
}

function applyToAll() {
  const p = currentPhoto();
  if (!p || photos.length < 2) return;
  saveEdits();
  undoSnap = new Map(photos.map((x) => [x.id, { ...x.edits }]));
  for (const x of photos) if (x !== p) x.edits = { ...p.edits };
  showToast(`These edits are now on all ${photos.length} photos`);
}

function undo() {
  if (!undoSnap) return;
  saveEdits();
  for (const [id, e] of undoSnap) {
    const p = photos.find((x) => x.id === id);
    if (p) setEditsOf(p, e);
  }
  undoSnap = null;
  els.toast.hidden = true;
}

function showToast(text) {
  els.toastText.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
    undoSnap = null;
  }, 6000);
}

// ---------- choosing photos ----------

function currentPhoto() {
  return photos.find((p) => p.id === currentId) || null;
}

const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;

function addFiles(files) {
  saveEdits();
  const start = currentPhoto()?.edits || defaultEdits();
  const have = new Set(staged.map((p) => fileKey(p.file)));
  let left = 0;
  for (const file of files) {
    if (have.has(fileKey(file))) continue;
    if (staged.length >= MAX_PHOTOS) {
      left++;
      continue;
    }
    have.add(fileKey(file));
    staged.push({ id: nextId++, file, thumb: null, date: null, seed: (Math.random() * 2 ** 31) | 0, edits: { ...start }, failed: false });
  }
  if (left) showError(`Hues takes up to ${MAX_PHOTOS} photos at a time, so ${left} ${left === 1 ? 'was' : 'were'} left out.`);
}

function openReview() {
  els.review.hidden = false;
  renderReview();
  fillThumbs();
}

function closeReview() {
  staged = null;
  els.review.hidden = true;
}

function renderReview() {
  if (!staged) return;
  const usable = staged.filter((p) => !p.failed).length;
  els.reviewTitle.textContent = staged.length ? `${staged.length} photo${staged.length === 1 ? '' : 's'}` : 'No photos';
  els.reviewGrid.innerHTML = '';
  if (!staged.length) {
    const p = document.createElement('p');
    p.className = 'empty-note';
    p.textContent = 'Nothing selected. Tap Add more to choose photos.';
    els.reviewGrid.append(p);
  }
  for (const p of staged) {
    const tile = document.createElement('div');
    tile.className = 'rtile';
    if (p.thumb) {
      const im = document.createElement('img');
      im.src = p.thumb;
      im.alt = p.file.name;
      tile.append(im);
    } else {
      const w = document.createElement('div');
      w.className = 'wait';
      w.textContent = p.failed ? "Can't open this one" : '…';
      tile.append(w);
    }
    const rm = document.createElement('button');
    rm.className = 'remove';
    rm.type = 'button';
    rm.setAttribute('aria-label', `Remove ${p.file.name}`);
    rm.innerHTML = '<span aria-hidden="true">×</span>';
    rm.addEventListener('click', () => {
      staged = staged.filter((x) => x !== p);
      renderReview();
    });
    tile.append(rm);
    els.reviewGrid.append(tile);
  }
  if (usable) els.reviewUse.textContent = `Use ${usable} photo${usable === 1 ? '' : 's'}`;
  else els.reviewUse.textContent = photos.length ? 'Remove all' : 'Use';
  els.reviewUse.disabled = !usable && !photos.length;
}

function useStaged() {
  const list = (staged || []).filter((p) => !p.failed);
  closeReview();
  photos = list;
  if (!photos.length) {
    clearPhotos();
    return;
  }
  syncStrip();
  if (!currentPhoto()) loadPhoto(photos[0].id);
  fillThumbs();
}

function clearPhotos() {
  loadToken++;
  photos = [];
  currentId = 0;
  if (img) URL.revokeObjectURL(img.src);
  img = null;
  if (preview) preview.width = preview.height = 0;
  preview = null;
  dropSharp();
  viewport.reset();
  syncZoom();
  for (const el of [els.view, els.controls, els.open, els.save, els.hint, els.stageBusy, els.toast]) el.hidden = true;
  els.empty.hidden = false;
  syncStrip();
}

// Makes thumbnails (and reads dates) one photo at a time, so only one
// full-size photo is decoded at once.
let filling = false;
async function fillThumbs() {
  if (filling) return;
  filling = true;
  try {
    for (;;) {
      // Wait while a photo opens or saves, so two big photos aren't decoded at once.
      while (!els.stageBusy.hidden || !els.busy.hidden) await new Promise((r) => setTimeout(r, 150));
      const p = [...(staged || []), ...photos].find((x) => !x.thumb && !x.failed);
      if (!p) break;
      try {
        if (!p.date) p.date = await photoDate(p.file);
        p.thumb = await makeThumb(p.file);
      } catch {
        p.failed = true;
      }
      renderReview();
      syncStrip();
    }
  } finally {
    filling = false;
  }
}

async function makeThumb(file) {
  const im = await decode(file);
  try {
    const w = im.naturalWidth;
    const h = im.naturalHeight;
    const m = Math.min(w, h);
    const c = canvas(THUMB, THUMB);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(im, (w - m) / 2, (h - m) / 2, m, m, 0, 0, THUMB, THUMB);
    const url = c.toDataURL('image/jpeg', 0.8);
    c.width = c.height = 0;
    return url;
  } finally {
    release(im);
  }
}

async function decode(file) {
  const im = new Image();
  im.src = URL.createObjectURL(file);
  try {
    await im.decode();
  } catch (e) {
    release(im);
    throw e;
  }
  return im;
}

function release(im) {
  URL.revokeObjectURL(im.src);
  im.src = '';
}

async function photoDate(file) {
  return (await readExifDate(file)) || isoDate(new Date(file.lastModified || Date.now()));
}

function syncStrip() {
  els.openCount.textContent = photos.length > 1 ? String(photos.length) : '';
  els.photoBar.hidden = !photos.length || !preview;
  els.applyAll.hidden = photos.length < 2;
  els.photoStrip.hidden = photos.length < 2;
  els.photoStrip.innerHTML = '';
  if (photos.length < 2) return;
  for (const p of photos) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(p.id === currentId));
    b.setAttribute('aria-label', p.file.name);
    if (p.thumb) b.innerHTML = `<img src="${p.thumb}" alt="">`;
    b.addEventListener('click', () => {
      if (p.id !== currentId) loadPhoto(p.id);
    });
    els.photoStrip.append(b);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'add';
  add.textContent = '+';
  add.setAttribute('aria-label', 'Add photos');
  add.addEventListener('click', () => {
    staged = photos.slice();
    els.file.click();
  });
  els.photoStrip.append(add);
  els.photoStrip.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- loading ----------

// Opens a photo from the batch. Tapping another photo while one is still
// opening drops the first.
async function loadPhoto(id) {
  if (!engine) return;
  const p = photos.find((x) => x.id === id);
  if (!p) return;
  const token = ++loadToken;
  if (id !== currentId) saveEdits();
  currentId = id;
  useEdits(p.edits);
  syncControls();
  syncStrip();
  els.stageBusy.hidden = false;
  try {
    const next = await decode(p.file);
    if (!p.date) p.date = await photoDate(p.file);
    if (token !== loadToken) {
      release(next);
      return;
    }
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

    state.seed = p.seed;
    state.date = p.date;
    dropSharp();
    viewport.reset();
    syncZoom();
    els.empty.hidden = true;
    els.view.hidden = false;
    els.controls.hidden = false;
    els.open.hidden = false;
    els.save.hidden = false;
    syncStrip();
    if (!loadPhoto.hinted) {
      loadPhoto.hinted = true;
      els.hint.hidden = false;
      setTimeout(() => (els.hint.hidden = true), 3500);
    }
    syncControls();
    renderThumbs();
    requestRender();
    prepareFlash();
    els.looks.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  } catch (e) {
    if (token === loadToken) showError(`Couldn't open that photo. ${e.message || ''}`);
  } finally {
    if (token === loadToken) els.stageBusy.hidden = true;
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
  if (!state.compare || viewport.zoomed) {
    engine.setMask(flashMask(currentPhoto(), state));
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
  const cssW = g.outW * scale;
  const cssH = g.outH * scale;
  view.style.width = `${cssW}px`;
  view.style.height = `${cssH}px`;
  const ctx = view.getContext('2d');
  ctx.clearRect(0, 0, view.width, view.height);
  const plain = state.compare && !viewport.zoomed;
  compose(ctx, src, g, iw, ih, state.frame, state.stamp && !plain ? state.date : null);

  viewGeom = { g, iw, ih };
  viewBase = { x: (box.width - cssW) / 2, y: (box.height - cssH) / 2, w: cssW, h: cssH };
  viewport.clamp();
  if (viewport.zoomed) {
    drawDetail();
    scheduleSharp();
  }
}

function renderThumbs() {
  const size = 160;
  const s = size / Math.min(preview.width, preview.height);
  const tw = Math.max(size, Math.round(preview.width * s));
  const th = Math.max(size, Math.round(preview.height * s));
  engine.setMask(flashMask(currentPhoto(), state));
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

function setCompare(on) {
  if (!preview || state.compare === on) return;
  state.compare = on;
  els.hint.hidden = true;
  if (viewport.zoomed) drawDetail();
  else requestRender();
}

// ---------- zoom ----------

// Everything that changes the developed photo; a full-size render made for
// zooming is reused only while this stays the same.
function renderKey() {
  return JSON.stringify([currentId, state.look.id, state.strength, state.userEv, state.userTemp, state.grain,
    state.grainSize, state.halation, state.vignette, state.seed, state.frame, state.stamp, state.date,
    state.flash, state.flashAmt, !!currentPhoto()?.mask]);
}

// The scale (of the full photo) a save would use, so zooming never shows
// more detail than the saved photo has.
function exportScale(w, h, frame = state.frame) {
  const g0 = frameGeom(frame, w, h);
  return Math.min(1, engine.maxSize / Math.max(w, h), Math.sqrt(EXPORT_MAX_PX / (g0.outW * g0.outH)));
}

function maxZoom() {
  if (!img) return 1;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const fullW = frameGeom(state.frame, w, h).outW * exportScale(w, h);
  return Math.min(10, Math.max(2, (fullW * 2) / (viewBase.w * dpr)));
}

function syncZoom() {
  const z = viewport.zoomed;
  els.detail.hidden = !z;
  els.view.style.visibility = z ? 'hidden' : '';
  els.orig.hidden = !z;
  if (!z) {
    if (state.compare) setCompare(false);
    dropSharp();
    els.sharpening.hidden = true;
    return;
  }
  drawDetail();
}

function drawDetail() {
  if (detailPending) return;
  detailPending = true;
  requestAnimationFrame(() => {
    detailPending = false;
    paintDetail();
  });
}

function paintDetail() {
  if (!viewport.zoomed || !viewGeom) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = els.stage.clientWidth;
  const H = els.stage.clientHeight;
  const c = els.detail;
  const cw = Math.round(W * dpr);
  const ch = Math.round(H * dpr);
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  c.style.width = `${W}px`;
  c.style.height = `${H}px`;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);
  ctx.imageSmoothingQuality = 'high';
  const r = viewport.rect;
  const src = sharp && sharp.key === renderKey() ? sharp : { out: els.view, ...viewGeom };
  drawPart(ctx, src.out, r, dpr, W, H);
  if (state.compare && (img || preview)) {
    const k = r.w / src.out.width;
    drawPart(ctx, img || preview, { x: r.x + src.g.x * k, y: r.y + src.g.y * k, w: src.iw * k, h: src.ih * k }, dpr, W, H);
  }
}

// Draws the part of src that falls on screen, where src as a whole covers rect r.
function drawPart(ctx, src, r, dpr, W, H) {
  const sw = src.naturalWidth || src.width;
  const sh = src.naturalHeight || src.height;
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(W, r.x + r.w);
  const y1 = Math.min(H, r.y + r.h);
  if (x1 <= x0 || y1 <= y0) return;
  ctx.drawImage(
    src,
    ((x0 - r.x) / r.w) * sw, ((y0 - r.y) / r.h) * sh, ((x1 - x0) / r.w) * sw, ((y1 - y0) / r.h) * sh,
    x0 * dpr, y0 * dpr, (x1 - x0) * dpr, (y1 - y0) * dpr,
  );
}

function scheduleSharp() {
  clearTimeout(sharpTimer);
  if (viewport.zoomed && img) sharpTimer = setTimeout(buildSharp, 250);
}

// Once a gesture settles, develops the photo at the resolution the zoom needs
// (up to the size a save would have), so grain and detail show as saved.
async function buildSharp() {
  if (!viewport.zoomed || !img || viewport.pts.size) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const cap = exportScale(w, h);
  const need = Math.min(cap, ((viewport.rect.w * dpr) / frameGeom(state.frame, w, h).outW) * 1.25);
  const key = renderKey();
  if (sharp && sharp.key === key && sharp.s >= Math.min(need, cap) * 0.95) return;
  const token = loadToken;
  els.sharpening.hidden = false;
  await nextFrame();
  try {
    if (token !== loadToken || key !== renderKey() || !viewport.zoomed) return;
    const d = develop(img, { date: state.date, seed: state.seed, mask: currentPhoto()?.mask }, need);
    dropSharp();
    sharp = { key, ...d };
  } catch {
    // Keep showing the softer preview.
  } finally {
    if (preview) engine.setSource(preview);
    els.sharpening.hidden = true;
  }
  drawDetail();
}

function dropSharp() {
  clearTimeout(sharpTimer);
  if (sharp) sharp.out.width = sharp.out.height = 0;
  sharp = null;
}

// ---------- flash ----------

// The people mask to use for these edits, or null for no flash.
function flashMask(p, e) {
  return p && e.flash !== 'none' ? p.mask || null : null;
}

// Finds the people in photo p (from image, any size) once, and keeps the mask
// with the photo. Calls for the same photo share one search.
function maskFor(p, image) {
  if (p.mask) return Promise.resolve(p.mask);
  if (!p.maskJob) {
    // Copy it small now: the preview canvas may be replaced while the model loads.
    const sw = image.naturalWidth || image.width;
    const sh = image.naturalHeight || image.height;
    const k = Math.min(1, 512 / Math.max(sw, sh));
    const copy = canvas(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)));
    const ctx = copy.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, copy.width, copy.height);
    p.maskJob = people
      .findPeople(copy)
      .then(({ mask, found }) => {
        p.mask = mask;
        p.found = found;
        return mask;
      })
      .finally(() => {
        p.maskJob = null;
        copy.width = copy.height = 0;
      });
  }
  return p.maskJob;
}

// Gets the current photo's mask ready when its flash is on, showing progress
// in the Flash panel.
async function prepareFlash() {
  const p = currentPhoto();
  if (!p || !preview || state.flash === 'none' || p.mask || p.maskJob) return;
  const set = (s) => {
    p.flashState = s;
    if (p.id === currentId) syncFlash();
  };
  const source = preview;
  set(people.isReady() ? 'finding' : 'loading');
  try {
    if (!people.isReady()) {
      await people.prepare();
      set('finding');
      await nextFrame();
    }
    // Switched to another photo while the model loaded: that one has its own search.
    if (p.id !== currentId || preview !== source) return set('');
    await maskFor(p, preview);
    set('');
  } catch {
    set('failed');
  }
  if (p.id === currentId) {
    renderThumbs();
    requestRender();
  }
}

// ---------- saving ----------

// Develops image with the current settings at scale (of its full size), capped
// at what iOS can hold. Leaves the engine on this photo: callers put the
// preview back.
function develop(image, { date, seed, edits = editsOf(state), mask = null }, scale = 1) {
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  const s = Math.min(scale, exportScale(w, h, edits.frame));
  let iw = Math.max(1, Math.round(w * s));
  let ih = Math.max(1, Math.round(h * s));

  let tmp = canvas(iw, ih);
  const tctx = tmp.getContext('2d');
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(image, 0, 0, iw, ih);
  engine.setSource(tmp);
  engine.setMask(edits.flash === 'none' ? null : mask);
  tmp.width = tmp.height = 0;
  tmp = null;

  const got = engine.render(editParams(edits, seed), iw, ih);
  iw = got.w;
  ih = got.h;
  const g = frameGeom(edits.frame, iw, ih);
  const out = canvas(g.outW, g.outH);
  compose(out.getContext('2d'), engine.canvas, g, iw, ih, edits.frame, edits.stamp ? date : null);
  return { out, g, iw, ih, s };
}

function toJpeg(c) {
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('The browser could not encode the photo.'))), 'image/jpeg', 0.92),
  );
}

function fileName(date, n, look = state.look) {
  return `hues-${date || isoDate(new Date())}-${look.id}${n ? `-${n}` : ''}.jpg`;
}

async function exportImage() {
  if (!img) return;
  setBusy('Developing at full size…');
  await nextFrame();
  try {
    const p = currentPhoto();
    if (state.flash !== 'none' && p) await maskFor(p, preview);
    const { out } = develop(img, { date: state.date, seed: state.seed, mask: p?.mask });
    const blob = await toJpeg(out);
    out.width = out.height = 0;
    setOutput([new File([blob], fileName(state.date), { type: 'image/jpeg' })], null);
  } catch (e) {
    showError(`Saving failed. ${e.message || ''}`);
  } finally {
    engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
}

// Saves every photo in the batch, each with its own edits.
async function exportAll() {
  saveEdits();
  const list = photos.slice();
  const files = [];
  const thumbs = [];
  try {
    for (const [i, p] of list.entries()) {
      setBusy(`Developing ${i + 1} of ${list.length}…`);
      await nextFrame();
      const isCurrent = p.id === currentId && img;
      const im = isCurrent ? img : await decode(p.file);
      try {
        if (!p.date) p.date = await photoDate(p.file);
        if (p.edits.flash !== 'none') await maskFor(p, isCurrent ? preview : im);
        const { out } = develop(im, { date: p.date, seed: p.seed, edits: p.edits, mask: p.mask });
        const blob = await toJpeg(out);
        const t = canvas(240, Math.max(1, Math.round((240 * out.height) / out.width)));
        t.getContext('2d').drawImage(out, 0, 0, t.width, t.height);
        thumbs.push(t.toDataURL('image/jpeg', 0.8));
        t.width = t.height = out.width = out.height = 0;
        files.push(new File([blob], fileName(p.date, i + 1, p.edits.look), { type: 'image/jpeg' }));
      } finally {
        if (!isCurrent) release(im);
      }
    }
    setOutput(files, thumbs);
  } catch (e) {
    showError(`Saving failed at photo ${files.length + 1}. ${e.message || ''}`);
  } finally {
    engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
}

function setOutput(files, thumbs) {
  closeSheet();
  const single = files.length === 1 && !thumbs;
  output = { files, url: single ? URL.createObjectURL(files[0]) : null };
  els.result.hidden = !single;
  els.resultGrid.hidden = single;
  els.resultGrid.innerHTML = '';
  if (single) {
    els.result.src = output.url;
    els.sheetNote.innerHTML = 'Long-press the photo and tap <b>Save to Photos</b>, or use the button.';
    els.share.textContent = 'Save or share';
  } else {
    for (const t of thumbs) {
      const tile = document.createElement('div');
      tile.className = 'rtile';
      tile.innerHTML = `<img src="${t}" alt="">`;
      els.resultGrid.append(tile);
    }
    els.sheetNote.innerHTML = `Tap <b>Save all</b>, then <b>Save ${files.length} Images</b>.`;
    els.share.textContent = `Save all ${files.length}`;
  }
  els.sheet.hidden = false;
}

async function shareOutput() {
  if (!output) return;
  const data = { files: output.files };
  if (navigator.canShare && navigator.canShare(data)) {
    try {
      await navigator.share(data);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  // No share sheet (most desktop browsers): download the files instead.
  for (const f of output.files) {
    const url = URL.createObjectURL(f);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function closeSheet() {
  els.sheet.hidden = true;
  if (output?.url) URL.revokeObjectURL(output.url);
  output = null;
  els.result.removeAttribute('src');
  els.resultGrid.innerHTML = '';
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
