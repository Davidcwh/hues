import { Engine } from './engine.js';
import { LOOKS, GROUPS } from './looks.js';
import { FRAMES, THREE_TWO, frameGeom, compose, filmInfo } from './frame.js';
import { Viewport } from './zoom.js';
import * as Remove from './remove.js';
import * as Crop from './crop.js';
import * as Tone from './tone.js';
import { colourStats } from './match.js';
import { CarouselEditor, renderSlides, SLIDE_PX } from './carousel.js';
import { Clip, loadMedia, videoDate, saveVideo, clock } from './video.js';

const PREVIEW_MAX = 2048; // longest side of the working preview copy
const EXPORT_MAX_PX = 16_000_000; // iOS Safari canvas limit is 16,777,216
const MAX_PHOTOS = 20; // per batch, to stay within the phone's memory when saving all
const THUMB = 200; // px, square thumbnails for the photo strip and review

// The Edit tab: groups of sliders. Signed ones run -100..100 around 0.
const num = (v) => signed(Math.round(v * 100));
const both = { min: -1, max: 1, step: 0.01, fmt: num };
const up = { min: 0, max: 1, step: 0.01, fmt: (v) => String(Math.round(v * 100)) };
const EDIT_GROUPS = [
  { id: 'light', name: 'Light', tools: [
    { key: 'userEv', label: 'Exposure', min: -2, max: 2, step: 0.05, fmt: (v) => signed(v.toFixed(2)) },
    { key: 'userContrast', label: 'Contrast', ...both },
    { key: 'highlights', label: 'Highlights', ...both },
    { key: 'shadows', label: 'Shadows', ...both },
    { key: 'whites', label: 'Whites', ...both },
    { key: 'blacks', label: 'Blacks', ...both },
  ] },
  { id: 'color', name: 'Color', tools: [
    { key: 'userTemp', label: 'Temperature', ...both },
    { key: 'userTint', label: 'Tint', ...both },
    { key: 'vibrance', label: 'Vibrance', ...both },
    { key: 'userSat', label: 'Saturation', ...both },
  ] },
  { id: 'effects', name: 'Effects', tools: [
    { key: 'clarity', label: 'Clarity', ...both },
    { key: 'userFade', label: 'Fade', ...up },
    { key: 'vignette', label: 'Vignette', ...up },
    { key: 'grain', label: 'Grain', ...up },
    { key: 'grainSize', label: 'Grain size', ...up },
    { key: 'halation', label: 'Halation', ...up },
    { key: 'leak', label: 'Light leak', ...up, shuffle: true },
    { key: 'dust', label: 'Dust', ...up },
  ] },
  { id: 'detail', name: 'Detail', tools: [
    { key: 'sharpen', label: 'Sharpen', ...up },
  ] },
  { id: 'remove', name: 'Remove', tools: [] },
];
const TOOLS = EDIT_GROUPS.flatMap((g) => g.tools);
// The user's own edits, which start at 0 whatever the look.
const USER_ZERO = {
  userEv: 0, userContrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  userTemp: 0, userTint: 0, vibrance: 0, userSat: 0, clarity: 0, userFade: 0, sharpen: 0,
  leakSeed: 0, // Shuffle's count: which light leak shows
  curve: null, // tone curve points per channel (tone.js), null = straight
  hsl: null, // colour mixer: 24 numbers (tone.js), null = untouched
};
const USER_KEYS = Object.keys(USER_ZERO);
// Effects that start at the look's own value.
const LOOK_DEFAULTS = ['grain', 'grainSize', 'halation', 'vignette', 'leak', 'dust'];
// What a custom preset keeps: the look and every edit, not frame or stamp.
// match: a reference photo's colour stats (match.js), only with the Matched look.
const PRESET_KEYS = ['strength', 'match', ...USER_KEYS, ...LOOK_DEFAULTS];
// A photo's own edits (its date and grain pattern are kept separately).
const EDIT_KEYS = ['look', ...PRESET_KEYS, 'frame', 'stamp'];
const ORIGINAL = LOOKS.find((l) => l.id === 'none');
// Match colours: no look of its own, only the reference photo's colours.
const MATCH = { ...ORIGINAL, id: 'match', name: 'Matched', short: 'Match', group: 'style', about: 'Colours from your other photo' };
const lookById = (id) => (id === 'match' ? MATCH : LOOKS.find((l) => l.id === id));
const LOOK_GROUPS = [...GROUPS, { id: 'mine', name: 'Presets' }];
const EDIT_ICONS = {
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  color: '<path d="M10 4.5a2 2 0 0 1 4 0v9.3a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>',
  effects: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><ellipse cx="12" cy="12" rx="5.5" ry="4.5"/>',
  detail: '<path d="M12 4l8 15H4z"/>',
  remove: '<path d="M8.5 19.5h11"/><path d="M4.8 14.7l8.4-8.4a2 2 0 0 1 2.8 0l2.7 2.7a2 2 0 0 1 0 2.8l-7.3 7.3a2 2 0 0 1-1.4.6H8.4a2 2 0 0 1-1.4-.6l-2.2-2.2a1.5 1.5 0 0 1 0-2.2z"/><path d="M9.5 10l5.5 5.5"/>',
};
const PRESETS_KEY = 'hues.presets.v1';
const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
// The colour mixer's sliders, for the chosen colour.
const MIXER_TOOLS = [
  { key: 0, label: 'Hue', ...both },
  { key: 1, label: 'Saturation', ...both },
  { key: 2, label: 'Luminance', ...both },
];

const SHUFFLE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 3.8c1.1 1.6 2.3 2.6 4.3 2.6H21"/><path d="M3 17h3.5c1.4 0 2.4-.5 3.2-1.3M14.3 8.3c.8-.8 1.8-1.3 3.2-1.3H21"/><path d="M18.5 4.5L21 7l-2.5 2.5M18.5 14.5L21 17l-2.5 2.5"/></svg>';
const STRENGTH = { key: 'strength', min: 0, max: 1, fmt: pct };
const RESET_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const $ = (id) => document.getElementById(id);
const els = {
  view: $('view'), close: $('close'), detail: $('detail'), stage: $('stage'), empty: $('empty'), hint: $('hint'),
  orig: $('orig'), sharpening: $('sharpening'), stageBusy: $('stageBusy'),
  controls: $('controls'), looks: $('looks'), groups: $('groups'), about: $('about'),
  strengthRow: $('strengthRow'), strength: $('strength'), strengthValue: $('strengthValue'),
  editGroups: $('editGroups'), sliders: $('sliders'), resetEdits: $('resetEdits'), frames: $('frames'),
  presetMenu: $('presetMenu'), presetMenuTitle: $('presetMenuTitle'), presetRename: $('presetRename'),
  presetUpdate: $('presetUpdate'), presetDelete: $('presetDelete'), presetCancel: $('presetCancel'),
  stampOn: $('stampOn'), stampDate: $('stampDate'), file: $('file'), matchFile: $('matchFile'),
  open: $('open'), openCount: $('openCount'), save: $('save'), carBack: $('carBack'), pickCarousel: $('pickCarousel'), carFile: $('carFile'), pick: $('pick'), photoStrip: $('photoStrip'),
  photoBar: $('photoBar'), resetPhoto: $('resetPhoto'), applyAll: $('applyAll'), toast: $('toast'), looksBusy: $('looksBusy'), toastText: $('toastText'), toastUndo: $('toastUndo'),
  review: $('review'), reviewTitle: $('reviewTitle'), reviewGrid: $('reviewGrid'),
  reviewAdd: $('reviewAdd'), reviewUse: $('reviewUse'), reviewCancel: $('reviewCancel'),
  saveChoice: $('saveChoice'), saveOne: $('saveOne'), saveAll: $('saveAll'), saveCancel: $('saveCancel'),
  sheet: $('sheet'), result: $('result'), resultGrid: $('resultGrid'), sheetNote: $('sheetNote'),
  share: $('share'), done: $('done'),
  busy: $('busy'), busyText: $('busyText'), error: $('error'),
  removePanel: $('removePanel'), removeNote: $('removeNote'), brushSize: $('brushSize'), brushValue: $('brushValue'),
  removeUndo: $('removeUndo'), removeClear: $('removeClear'), brushLayer: $('brushLayer'),
  editHead: $('editHead'), curvePanel: $('curvePanel'), curveDone: $('curveDone'), curveChannels: $('curveChannels'),
  curveReset: $('curveReset'), curveLayer: $('curveLayer'), mixerPanel: $('mixerPanel'), mixerDone: $('mixerDone'),
  mixerHues: $('mixerHues'), mixerSliders: $('mixerSliders'),
  pickVideo: $('pickVideo'), videoFile: $('videoFile'), videoBar: $('videoBar'), vidPlay: $('vidPlay'), vidSeek: $('vidSeek'), vidTime: $('vidTime'),
  resultVideo: $('resultVideo'), busyCancel: $('busyCancel'),
  aspects: $('aspects'), cropRotate: $('cropRotate'), cropReset: $('cropReset'), cropSliders: $('cropSliders'), cropLayer: $('cropLayer'),
};

// The Crop tab's sliders; their values live in the photo's crop (crop.js).
const CROP_TOOLS = [
  { key: 'angle', label: 'Straighten', min: -45, max: 45, step: 0.1, fmt: (v) => `${signed(v.toFixed(1))}°` },
  { key: 'pv', label: 'Vertical', ...both },
  { key: 'ph', label: 'Horizontal', ...both },
];

// The edits of the photo on screen. Each photo keeps its own copy (photo.edits);
// these are saved back to it before switching or saving.
const state = {
  look: LOOKS[0],
  group: LOOKS[0].group,
  strength: 1,
  match: null,
  ...USER_ZERO,
  grain: 0,
  grainSize: 0,
  halation: 0,
  vignette: 0,
  leak: 0,
  dust: 0,
  seed: 1,
  frame: 'none',
  stamp: false,
  date: '',
  editGroup: 'light',
  editTool: null, // 'curve' or 'mixer' while one is open
  curveChannel: 'rgb',
  mixerHue: 0,
  tab: 'looks',
  compare: false,
};
applyLookDefaults();

let engine = null;
let img = null; // the current photo, decoded at full size
let preview = null; // canvas, at most PREVIEW_MAX on its longest side
let output = null; // { files, thumbs, url } of the last save
let pending = false;

let photos = []; // { id, file, thumb, peek, w, h, date, seed, edits, failed, removals, crop }
const FEATHER = 4; // px (of the 512 px patch) of soft edge around a removal
let stroke = null; // the Remove stroke being painted: { pts, r, screen, t, moved }
let cropDrag = null; // the crop box being moved or resized: { kind, p0, r }
let curveDrag = null; // the curve point being dragged: { i, gone }
let removing = false; // true while the model works
let currentId = 0;
let staged = null; // the list being reviewed while the review sheet is open
let carMode = false; // the open photos make a carousel (started from the second home button)
let clip = null; // the open video (started from the third home button); img is its frame on screen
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
  swipe: { can: swipeCan, move: swipeMove, end: swipeEnd, cancel: () => swipeEnd(0, 0) },
  base: () => viewBase,
  maxZoom,
  onChange: syncZoom,
  onHold: setCompare,
  onSettle: scheduleSharp,
  // One finger paints a Remove stroke, or moves the crop box.
  paint: {
    active: () => removeActive() || cropActive() || curveActive(),
    start: (p) => (state.tab === 'crop' ? cropDragStart(p) : curveActive() ? curveStart(p) : strokeStart(p)),
    move: (p) => (state.tab === 'crop' ? cropDragMove(p) : curveActive() ? curveMove(p) : strokeMove(p)),
    end: () => (state.tab === 'crop' ? cropDragEnd() : curveActive() ? curveEnd() : strokeEnd()),
    cancel: () => (state.tab === 'crop' ? cropDragEnd() : curveActive() ? curveEnd() : strokeCancel()),
  },
  // No zooming while cropping or drawing the curve: the whole photo shows.
  locked: () => state.tab === 'crop' || curveActive(),
});

let presets = loadPresets();
buildLooks();
buildTools();
buildToneTools();
buildCrop();
buildFrames();
wire();
if ('serviceWorker' in navigator) {
  // A page that already had a worker gets a new one only when Hues is updated.
  const updating = !!navigator.serviceWorker.controller;
  const reg = navigator.serviceWorker.register('sw.js').catch(() => null);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating) offerReload();
    else isolate();
  });
  // A Home Screen app is usually resumed rather than reopened, so look for
  // an update whenever it comes back to the screen.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') (await reg)?.update().catch(() => {});
  });
  isolate();
}

// A new version is ready: offer to reload (which closes open photos).
function offerReload() {
  const bar = $('update');
  bar.hidden = false;
  $('updateLater').onclick = () => (bar.hidden = true);
  $('updateReload').onclick = () => {
    if (photos.length && !confirm('Reloading closes your open photos. Reload now?')) return;
    location.reload();
  };
}

// Remove runs faster on several CPU cores, which needs cross-origin isolation.
// The service worker adds the headers, but only to pages it serves, so a page
// opened before it took over reloads once (only while no photo is open).
function isolate() {
  if (globalThis.crossOriginIsolated || photos.length || !navigator.serviceWorker.controller) return;
  const tries = Number(sessionStorage.getItem('hues.isolate') || 0);
  if (tries >= 2) return;
  sessionStorage.setItem('hues.isolate', String(tries + 1));
  location.reload();
}

function params(look = state.look, overrides = {}) {
  const frame = clip ? { grainSeed: grainSeed(state.seed, clip.frame()), grainFloor: GRAIN_FLOOR } : {};
  return editParams({ ...state, look }, state.seed, { ...frame, ...overrides });
}

// A video's grain and dust change every frame, like film's. Its grain is at
// least a pixel at 1080p: finer grain is smoothed away by the video encoder.
const grainSeed = (seed, n) => (seed + n * 7919) >>> 0;
const GRAIN_FLOOR = 1 / 1080;

// Engine numbers for a set of edits.
function editParams(e, seed, overrides = {}) {
  const p = { ...e.look, seed };
  for (const k of PRESET_KEYS) p[k] = e[k] ?? USER_ZERO[k] ?? 0;
  // Matching adapts to each photo: the preview's colours unless given. A
  // video is measured once, so its colours don't flicker from frame to frame.
  if (p.match && preview) p.matchSrc = clip ? clipStats() : colourStats(preview);
  return { ...p, ...overrides };
}

function editsOf(src) {
  return Object.fromEntries(EDIT_KEYS.map((k) => [k, src[k] ?? USER_ZERO[k]]));
}

// No film look, frame or stamp: the photo as it came.
function originalEdits() {
  return { look: ORIGINAL, strength: 1, match: null, ...USER_ZERO, ...Object.fromEntries(LOOK_DEFAULTS.map((k) => [k, ORIGINAL[k]])), frame: 'none', stamp: false };
}

// The starting edits before any photo is open: the photo as it came.
const defaultEdits = originalEdits;

// Writes the on-screen edits back to the current photo.
function saveEdits() {
  const p = currentPhoto();
  if (p) p.edits = editsOf(state);
}

function useEdits(e) {
  Object.assign(state, editsOf(e));
  if (state.group !== 'mine') state.group = state.look.group; // stay on Presets if open
}

function applyLookDefaults() {
  for (const k of LOOK_DEFAULTS) state[k] = state.look[k];
}

// ---------- building the controls ----------

function buildLooks() {
  for (const g of LOOK_GROUPS) {
    const b = document.createElement('button');
    b.textContent = g.name;
    b.dataset.group = g.id;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      state.group = g.id;
      els.looks.scrollLeft = els.looks.scrollTop = 0;
      syncControls();
    });
    els.groups.append(b);
  }
  buildLookTiles();
}

// The row of looks: film stocks, styles, then the Save tile and saved presets.
function buildLookTiles() {
  els.looks.innerHTML = '';
  for (const look of LOOKS) {
    const b = tile(look.short || look.name, look.group);
    b.dataset.id = look.id;
    b.title = look.name;
    b.addEventListener('click', () => {
      state.look = look;
      state.match = null;
      applyLookDefaults();
      syncControls();
      requestRender();
    });
    els.looks.append(b);
  }
  // Match: pick another photo and take on its colours.
  const m = tile('Match', 'style');
  m.classList.add('add');
  m.dataset.id = 'match';
  const eye = document.createElement('div');
  eye.className = 'add-icon';
  eye.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="13" height="13" rx="2"/><path d="M3 15l4-4 3 3 2-2 4 4"/><path d="M19 8v8M16.5 13.5 19 16l2.5-2.5"/></svg>';
  m.querySelector('canvas').replaceWith(eye);
  m.setAttribute('aria-label', 'Match the colours of another photo');
  m.addEventListener('click', () => els.matchFile.click());
  els.looks.append(m);
  const add = tile('Save', 'mine');
  add.classList.add('add');
  const icon = document.createElement('div');
  icon.className = 'add-icon';
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  add.querySelector('canvas').replaceWith(icon);
  add.setAttribute('aria-label', 'Save these settings as a preset');
  add.addEventListener('click', savePreset);
  els.looks.append(add);
  for (const pr of presets) {
    const b = tile(pr.name, 'mine');
    b.dataset.preset = pr.id;
    b.title = pr.name;
    b.addEventListener('click', () => {
      // The tap that ends a hold opens the menu, not the preset.
      if (b.dataset.held) {
        delete b.dataset.held;
        return;
      }
      usePreset(pr);
    });
    onHold(b, () => {
      b.dataset.held = '1';
      openPresetMenu(pr);
    });
    els.looks.append(b);
  }
}

function tile(name, group) {
  const b = document.createElement('button');
  b.className = 'look';
  b.type = 'button';
  b.setAttribute('role', 'option');
  b.dataset.group = group;
  b.innerHTML = '<canvas width="160" height="160"></canvas><span></span>';
  b.querySelector('span').textContent = name;
  return b;
}

// Calls fn once a finger has rested on el for half a second.
function onHold(el, fn) {
  let timer = 0;
  let start = null;
  el.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(fn, 500);
  });
  el.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(timer);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, () => clearTimeout(timer));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}


function buildTools() {
  for (const g of EDIT_GROUPS) {
    const b = document.createElement('button');
    b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${EDIT_ICONS[g.id]}</svg><span></span>`;
    b.querySelector('span').textContent = g.name;
    b.dataset.group = g.id;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      state.editGroup = g.id;
      els.sliders.scrollTop = 0;
      syncControls();
    });
    els.editGroups.append(b);
  }
  for (const g of EDIT_GROUPS) {
    for (const t of g.tools) {
      const row = document.createElement('div');
      row.className = 'srow';
      row.dataset.key = t.key;
      row.dataset.group = g.id;
      row.innerHTML = `<div class="shead"><span></span>${t.shuffle ? `<button class="sshuffle" type="button">${SHUFFLE_ICON}</button>` : ''}<button class="sreset" type="button">${RESET_ICON}</button><output></output></div>
        <input type="range" min="${t.min}" max="${t.max}" step="${t.step}">`;
      row.querySelector('span').textContent = t.label;
      const input = row.querySelector('input');
      input.setAttribute('aria-label', t.label);
      // Shuffle: a different light leak (it turns the leak on if it's off).
      row.querySelector('.sshuffle')?.addEventListener('click', () => {
        state.leakSeed = (state.leakSeed || 0) + 1;
        if (!state[t.key]) state[t.key] = 0.5;
        syncSlider(row, t);
        requestRender();
      });
      row.querySelector('.sshuffle')?.setAttribute('aria-label', 'Shuffle the light leak');
      input.addEventListener('input', () => {
        state[t.key] = Number(input.value);
        syncSlider(row, t);
        requestRender();
      });
      const reset = () => {
        state[t.key] = defaultFor(t.key);
        syncSlider(row, t);
        requestRender();
      };
      const resetBtn = row.querySelector('.sreset');
      resetBtn.setAttribute('aria-label', `Reset ${t.label}`);
      resetBtn.addEventListener('click', reset);
      // Double-tap the name or value to reset, as in Lightroom.
      let last = 0;
      row.querySelector('.shead').addEventListener('click', (e) => {
        if (e.target.closest('.sreset, .sshuffle')) return;
        if (e.timeStamp - last < 350) reset();
        last = e.timeStamp;
      });
      els.sliders.append(row);
    }
  }
}

function buildFrames() {
  for (const f of FRAMES) {
    const b = document.createElement('button');
    b.textContent = f.name;
    b.dataset.id = f.id;
    b.addEventListener('click', () => {
      const p = currentPhoto();
      const was = { frame: state.frame, crop: p?.crop || null };
      state.frame = f.id;
      syncControls();
      requestRender();
      // A 35 mm frame or slide holds a 3:2 photo: crop to it (the Crop tab can adjust).
      const r = img && cropSolve().rect;
      const ratio = r ? Math.max(r.w, r.h) / Math.min(r.w, r.h) : 1.5;
      if (p && img && THREE_TWO.includes(f.id) && Math.abs(ratio - 1.5) > 0.01) {
        setCropOf(p, { ...cropOf(p), aspect: r.w >= r.h ? '3:2' : '2:3', rect: null });
        undoFn = () => {
          state.frame = was.frame;
          saveEdits();
          syncControls();
          setCropOf(p, was.crop);
        };
        showToast('Cropped to 3:2 for this frame');
      }
    });
    els.frames.append(b);
  }
}

// Starting value of a setting: the look's own for grain, size, halation and
// vignette; full strength; 0 for the rest.
function defaultFor(key) {
  if (LOOK_DEFAULTS.includes(key)) return state.look[key];
  return key === 'strength' ? 1 : 0;
}


// Shows a slider's value, its reset button once changed, and a bright line
// from its starting point (0, or the left end) to the thumb.
function syncSlider(row, t, v = state[t.key], start = defaultFor(t.key)) {
  const input = row.querySelector('input');
  if (Number(input.value) !== v) input.value = v;
  row.querySelector('output').textContent = t.fmt(v);
  row.classList.toggle('changed', Math.abs(v - start) > 1e-6);
  const at = (x) => ((x - t.min) / (t.max - t.min)) * 100;
  const from = at(t.min < 0 ? 0 : t.min);
  input.style.setProperty('--a', `${Math.min(from, at(v))}%`);
  input.style.setProperty('--b', `${Math.max(from, at(v))}%`);
}

function syncControls() {
  for (const b of els.groups.children) {
    b.setAttribute('aria-selected', String(b.dataset.group === state.group));
  }
  const match = presets.find(matchesState)?.id;
  for (const b of els.looks.children) {
    const on = b.dataset.preset ? b.dataset.preset === match : !!b.dataset.id && b.dataset.id === state.look.id;
    b.setAttribute('aria-selected', String(on));
    b.hidden = b.dataset.group !== state.group;
  }
  if (state.group === 'mine') {
    els.about.textContent = presets.length ? 'Hold a preset to rename or delete it' : 'Save your look and edits to reuse';
  } else {
    els.about.textContent = state.look.about;
  }
  // Hidden but still taking its space, so the photo doesn't move.
  els.strengthRow.classList.toggle('off', state.look.id === 'none' || state.group === 'mine');
  syncSlider(els.strengthRow, STRENGTH);
  // No Remove for a video: its model takes seconds a frame.
  if (clip && state.editGroup === 'remove') state.editGroup = 'light';
  for (const b of els.editGroups.children) {
    b.setAttribute('aria-selected', String(b.dataset.group === state.editGroup));
    if (b.dataset.group === 'remove') b.hidden = Boolean(clip);
  }
  els.editGroups.style.gridTemplateColumns = clip ? 'repeat(4, minmax(0, 1fr))' : '';
  const removing = state.editGroup === 'remove';
  const tool = state.editTool;
  els.editHead.hidden = Boolean(tool);
  els.curvePanel.hidden = tool !== 'curve';
  els.mixerPanel.hidden = tool !== 'mixer';
  els.sliders.hidden = removing || Boolean(tool);
  els.removePanel.hidden = !removing || Boolean(tool);
  // Kept in place but hidden, so the group buttons don't move.
  els.resetEdits.style.visibility = removing ? 'hidden' : '';
  syncRemove();
  for (const row of els.sliders.children) {
    row.hidden = row.dataset.group !== state.editGroup;
    if (row.dataset.key) syncSlider(row, TOOLS.find((t) => t.key === row.dataset.key));
  }
  syncToneTools();
  for (const b of els.frames.children) {
    b.setAttribute('aria-pressed', String(b.dataset.id === state.frame));
  }
  els.stampOn.checked = state.stamp;
  els.stampDate.value = state.date;
  els.stampDate.disabled = !state.stamp;
  syncCrop();
}

// ---------- custom presets (kept on this phone) ----------

function loadPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.name) : [];
  } catch {
    return [];
  }
}

function storePresets() {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    showError("Couldn't keep presets on this phone (storage is full or turned off).");
  }
}

function presetOf(src, name, id = `p${Date.now().toString(36)}`) {
  const pr = { id, name, look: src.look.id };
  for (const k of PRESET_KEYS) pr[k] = src[k] ?? USER_ZERO[k] ?? 0;
  return pr;
}

// A preset's look and edits, filling anything it lacks with the defaults.
function presetEdits(pr) {
  const look = lookById(pr.look) || ORIGINAL;
  const e = { look };
  for (const k of PRESET_KEYS) {
    e[k] = pr[k] ?? (LOOK_DEFAULTS.includes(k) ? look[k] : k === 'strength' ? 1 : k === 'match' ? null : 0);
  }
  return e;
}

function matchesState(pr) {
  if (pr.look !== state.look.id) return false;
  return PRESET_KEYS.every((k) => same(pr[k], state[k]));
}

// Two setting values alike: numbers within a hair, curves and mixers by content.
function same(a, b) {
  if (!a && !b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  return JSON.stringify(a) === JSON.stringify(b);
}

function savePreset() {
  const name = (prompt('Name this preset', `Preset ${presets.length + 1}`) || '').trim().slice(0, 40);
  if (!name) return;
  const pr = presetOf(state, name);
  presets.push(pr);
  storePresets();
  refreshPresets();
  undoFn = () => {
    presets = presets.filter((x) => x !== pr);
    storePresets();
    refreshPresets();
  };
  showToast(`Saved "${name}"`);
}

function usePreset(pr) {
  Object.assign(state, presetEdits(pr));
  syncControls();
  requestRender();
}

let menuPreset = null;

function openPresetMenu(pr) {
  menuPreset = pr;
  els.presetMenuTitle.textContent = pr.name;
  els.presetMenu.hidden = false;
}

function presetMenuAction(action) {
  const pr = menuPreset;
  els.presetMenu.hidden = true;
  menuPreset = null;
  const i = presets.indexOf(pr);
  if (!pr || i < 0 || !action) return;
  if (action === 'rename') {
    const name = (prompt('Rename preset', pr.name) || '').trim().slice(0, 40);
    if (!name) return;
    presets[i] = { ...pr, name };
  } else if (action === 'update') {
    presets[i] = presetOf(state, pr.name, pr.id);
    undoFn = () => {
      const j = presets.findIndex((x) => x.id === pr.id);
      if (j >= 0) presets[j] = pr;
      storePresets();
      refreshPresets();
    };
    showToast(`"${pr.name}" now has these settings`);
  } else if (action === 'delete') {
    presets.splice(i, 1);
    undoFn = () => {
      presets.splice(Math.min(i, presets.length), 0, pr);
      storePresets();
      refreshPresets();
    };
    showToast(`Deleted "${pr.name}"`);
  }
  storePresets();
  refreshPresets();
}

function refreshPresets() {
  const { scrollLeft, scrollTop } = els.looks;
  buildLookTiles();
  syncControls();
  if (preview) renderThumbs();
  els.looks.scrollLeft = scrollLeft;
  els.looks.scrollTop = scrollTop;
}

function wire() {
  // Only the button opens the picker: on iOS 26 the picker's menu grows out
  // of whatever was tapped, and from the whole start screen that drew a
  // large glass circle.
  els.pick.addEventListener('click', () => {
    staged = [];
    els.file.click();
  });
  els.close.addEventListener('click', closePhotos);
  els.open.addEventListener('click', () => {
    staged = photos.slice();
    openReview();
  });
  els.pickCarousel.addEventListener('click', () => els.carFile.click());
  els.pickVideo.addEventListener('click', () => els.videoFile.click());
  els.videoFile.addEventListener('change', () => {
    const file = els.videoFile.files[0];
    els.videoFile.value = '';
    if (file) openVideo(file);
  });
  els.vidPlay.addEventListener('click', () => {
    if (!clip) return;
    if (!clip.playing) {
      viewport.reset();
      syncZoom();
      dropSharp();
    }
    clip.toggle();
    syncVideoBar();
  });
  els.vidSeek.addEventListener('input', () => {
    if (!clip) return;
    clip.pause();
    clip.seek(Number(els.vidSeek.value) * clip.duration).catch(() => {});
  });
  els.busyCancel.addEventListener('click', () => busyCancel?.());
  els.carFile.addEventListener('change', () => {
    const files = [...els.carFile.files];
    els.carFile.value = '';
    if (files.length) carouselFiles(files);
  });
  els.carBack.addEventListener('click', () => {
    saveEdits();
    carousel.open();
  });
  els.matchFile.addEventListener('change', async () => {
    const file = els.matchFile.files[0];
    els.matchFile.value = '';
    if (!file) return;
    let im;
    try {
      im = await decode(file);
      state.match = colourStats(im);
    } catch (e) {
      showError(`Couldn't open that photo. ${e.message || ''}`);
      return;
    } finally {
      if (im) release(im);
    }
    state.look = MATCH;
    applyLookDefaults();
    syncControls();
    requestRender();
  });
  els.file.addEventListener('change', () => {
    const files = [...els.file.files];
    els.file.value = '';
    if (!files.length) return;
    if (!staged) staged = photos.slice();
    addFiles(files);
    // Picked photos open straight away. The review screen (the Photos
    // button) is only for taking photos out or adding more.
    if (els.review.hidden) useStaged();
    else openReview();
  });
  els.reviewAdd.addEventListener('click', () => els.file.click());
  els.resetPhoto.addEventListener('click', resetPhoto);
  els.applyAll.addEventListener('click', applyToAll);
  els.toastUndo.addEventListener('click', undo);
  els.reviewCancel.addEventListener('click', closeReview);
  els.reviewUse.addEventListener('click', useStaged);

  els.strength.addEventListener('input', () => {
    state.strength = Number(els.strength.value);
    syncSlider(els.strengthRow, STRENGTH);
    requestRender();
  });
  let lastStrengthTap = 0;
  els.strengthRow.querySelector('.shead').addEventListener('click', (e) => {
    if (e.timeStamp - lastStrengthTap < 350) {
      state.strength = 1;
      syncSlider(els.strengthRow, STRENGTH);
      requestRender();
    }
    lastStrengthTap = e.timeStamp;
  });
  // Puts every Edit slider back to its starting value; the look stays.
  els.resetEdits.addEventListener('click', () => {
    saveEdits();
    const p = currentPhoto();
    if (p) undoFn = restoreEdits([p]);
    Object.assign(state, USER_ZERO);
    applyLookDefaults();
    syncControls();
    requestRender();
    if (p) showToast('Edits reset');
  });

  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tabs button')) {
        t.setAttribute('aria-selected', String(t === tab));
      }
      for (const id of ['looks', 'edit', 'crop', 'frame']) $(`panel-${id}`).hidden = tab.dataset.tab !== id;
      const was = state.tab;
      state.tab = tab.dataset.tab;
      els.hint.hidden = true;
      if (state.editTool) closeTool();
      syncRemove();
      // The Crop tab shows the whole turned photo, unzoomed, with the box on it.
      if ((was === 'crop') !== (state.tab === 'crop')) {
        viewport.reset();
        syncZoom();
        if (state.tab !== 'crop') els.cropLayer.hidden = true;
        requestRender();
      }
    });
  }

  els.brushSize.addEventListener('input', syncBrush);
  syncBrush();
  els.removeUndo.addEventListener('click', undoRemoval);
  els.removeClear.addEventListener('click', clearRemovals);
  els.cropRotate.addEventListener('click', () => {
    const c = cropOf();
    setCrop({ ...c, rot: ((c.rot || 0) + 1) % 4, aspect: Crop.turnAspect(c.aspect), rect: null });
  });
  els.cropReset.addEventListener('click', () => {
    const p = currentPhoto();
    if (!p?.crop) return;
    const was = p.crop;
    setCropOf(p, null);
    undoFn = () => setCropOf(p, was);
    showToast('Crop reset');
  });

  els.presetRename.addEventListener('click', () => presetMenuAction('rename'));
  els.presetUpdate.addEventListener('click', () => presetMenuAction('update'));
  els.presetDelete.addEventListener('click', () => presetMenuAction('delete'));
  els.presetCancel.addEventListener('click', () => presetMenuAction(null));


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
    if (clip) {
      exportVideo();
    } else if (photos.length > 1) {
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

let undoFn = null; // puts back what the last reset, apply-to-all or close changed
let toastTimer = 0;

function setEditsOf(p, e) {
  p.edits = { ...e };
  if (p.id === currentId) {
    useEdits(p.edits);
    syncControls();
    requestRender();
  }
}

function resetPhoto() {
  const p = currentPhoto();
  if (!p) return;
  saveEdits();
  const putBack = restoreEdits([p]);
  const removals = p.removals || [];
  const crop = p.crop || null;
  undoFn = () => {
    putBack();
    setRemovals(p, removals);
    setCropOf(p, crop);
  };
  setEditsOf(p, originalEdits());
  if (removals.length) setRemovals(p, []);
  if (crop) setCropOf(p, null);
  showToast('Photo reset to the original');
}

function applyToAll() {
  const p = currentPhoto();
  if (!p || photos.length < 2) return;
  saveEdits();
  undoFn = restoreEdits(photos);
  for (const x of photos) if (x !== p) x.edits = { ...p.edits };
  showToast(`These edits are now on all ${photos.length} photos`);
}

// Remembers the edits of these photos, to put them back on Undo.
function restoreEdits(list) {
  const snap = new Map(list.map((x) => [x.id, { ...x.edits }]));
  return () => {
    for (const [id, e] of snap) {
      const p = photos.find((x) => x.id === id);
      if (p) setEditsOf(p, e);
    }
  };
}

// Closes every photo and goes back to the home page; Undo reopens them
// with their edits.
function closePhotos() {
  if (!photos.length) return;
  saveEdits();
  const list = photos;
  const id = currentId;
  clearPhotos();
  undoFn = () => {
    photos = list;
    syncStrip();
    loadPhoto(id);
  };
  showToast(list[0]?.kind === 'video' ? 'Video closed' : list.length === 1 ? 'Photo closed' : `${list.length} photos closed`);
}

function undo() {
  if (!undoFn) return;
  saveEdits();
  const f = undoFn;
  undoFn = null;
  els.toast.hidden = true;
  f();
}

function showToast(text) {
  els.toastText.textContent = text;
  els.toastUndo.hidden = !undoFn; // a plain notice ("Photo saved") has nothing to undo
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
    undoFn = null;
  }, 6000);
}

// ---------- choosing photos ----------

function currentPhoto() {
  return photos.find((p) => p.id === currentId) || null;
}

const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;

function addFiles(files, start) {
  saveEdits();
  start ||= currentPhoto()?.edits || defaultEdits();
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
  closeClip();
  if (img) URL.revokeObjectURL(img.src);
  img = null;
  if (preview) preview.width = preview.height = 0;
  preview = null;
  dropSharp();
  viewport.reset();
  syncZoom();
  for (const el of [els.view, els.controls, els.close, els.open, els.save, els.carBack, els.hint, els.stageBusy, els.toast]) el.hidden = true;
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
        Object.assign(p, await makeThumb(p.file));
      } catch {
        p.failed = true;
      }
      renderReview();
      syncStrip();
      if (preview && !clip) preparePeeks();
    }
  } finally {
    filling = false;
  }
}

// The square strip thumbnail, and a small whole copy (peek) that a swipe
// develops to show the next photo sliding in while it opens.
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
    const thumb = c.toDataURL('image/jpeg', 0.8);
    const k = Math.min(1, PEEK / Math.max(w, h));
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const pctx = c.getContext('2d');
    pctx.imageSmoothingQuality = 'high';
    pctx.drawImage(im, 0, 0, c.width, c.height);
    const peek = c.toDataURL('image/jpeg', 0.85);
    c.width = c.height = 0;
    return { thumb, peek, w, h };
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
  els.videoBar.hidden = !clip;
  els.resetPhoto.textContent = clip ? 'Reset video' : 'Reset photo';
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
  if (!carMode) els.photoStrip.append(add); // a carousel adds photos itself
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
  looksBusy(true);
  try {
    const next = p.kind === 'video' ? await openClip(p, token) : await decode(p.file);
    if (!p.date) p.date = await photoDate(p.file);
    if (token !== loadToken) {
      if (p.kind !== 'video') release(next);
      return;
    }
    if (img) URL.revokeObjectURL(img.src);
    img = next;

    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const s = Math.min(1, PREVIEW_MAX / Math.max(w, h), engine.maxSize / Math.max(w, h));
    if (preview) preview.width = preview.height = 0;
    preview = canvas(Math.round(w * s), Math.round(h * s));
    drawPreview(p);

    state.seed = p.seed;
    state.date = p.date;
    dropSharp();
    viewport.reset();
    syncZoom();
    els.empty.hidden = true;
    els.view.hidden = false;
    els.controls.hidden = false;
    els.close.hidden = false;
    els.open.hidden = false;
    els.save.hidden = false;
    syncCarMode();
    if (clip) els.open.hidden = true; // a video is edited on its own
    syncStrip();
    syncVideoBar();
    if (!loadPhoto.hinted) {
      loadPhoto.hinted = true;
      els.hint.hidden = false;
      setTimeout(() => (els.hint.hidden = true), 3500);
    }
    syncControls();
    renderThumbs();
    requestRender();
    els.looks.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    preparePeeks();
  } catch (e) {
    if (token !== loadToken) return;
    // With no review step, a photo that can't be opened is dropped here.
    const i = photos.indexOf(p);
    photos = photos.filter((x) => x !== p);
    showError(`Couldn't open ${p.file.name}, so it was left out. ${e.message || ''}`);
    if (!photos.length) {
      clearPhotos();
      return;
    }
    currentId = 0;
    syncStrip();
    loadPhoto(photos[Math.min(i, photos.length - 1)].id);
  } finally {
    if (token === loadToken) {
      els.stageBusy.hidden = true;
      looksBusy(false);
    }
  }
}

// Until the new photo's look tiles are drawn, a spinner covers the old ones.
function looksBusy(on) {
  const b = els.looksBusy;
  if (on && !els.controls.hidden) {
    b.style.top = `${els.looks.offsetTop}px`;
    b.style.height = `${els.looks.offsetHeight}px`;
  }
  b.hidden = !on || els.controls.hidden;
}

// ---------- swiping between photos ----------

// A sideways drag on the photo (at normal size) slides it out and the next or
// previous photo in, as a small developed peek until the full photo opens.
const PEEK = 640; // px, longest side of a photo's peek
const peekImages = new Map(); // photo id -> decoded peek <img>
let swipe = null; // { dx, w, prev, next, landing } while a swipe is under way

function swipeCan() {
  return (
    photos.length > 1 && !clip && !swipe && Boolean(preview) && !els.view.hidden && els.stageBusy.hidden &&
    state.tab !== 'crop' && !(state.tab === 'edit' && state.editGroup === 'remove') && !curveActive()
  );
}

// Decodes the peeks either side of the open photo, so a swipe can show them at once.
async function preparePeeks() {
  const i = photos.findIndex((p) => p.id === currentId);
  const near = new Set([photos[i - 1], photos[i + 1]].filter(Boolean).map((p) => p.id));
  for (const id of peekImages.keys()) if (!near.has(id)) peekImages.delete(id);
  for (const id of near) {
    const p = photos.find((x) => x.id === id);
    if (!p?.peek || peekImages.has(id)) continue;
    const im = new Image();
    im.src = p.peek;
    try {
      await im.decode();
      peekImages.set(id, im);
    } catch {}
  }
}

// The neighbour's peek, developed with its own edits, as a canvas on the stage.
function peekCanvas(p) {
  if (!p) return null;
  const im = peekImages.get(p.id);
  if (!im || !p.w) return null;
  const k = im.naturalWidth / p.w;
  const crop = p.crop?.rect ? { ...p.crop, rect: { x: p.crop.rect.x * k, y: p.crop.rect.y * k, w: p.crop.rect.w * k, h: p.crop.rect.h * k } } : p.crop;
  let out;
  try {
    ({ out } = develop(im, { date: p.date, seed: p.seed, edits: p.edits, crop }));
  } catch {
    return null;
  } finally {
    engine.setSource(preview);
  }
  const box = els.stage.getBoundingClientRect();
  const fit = Math.min((box.width - 24) / out.width, (box.height - 8) / out.height);
  out.className = 'peek';
  out.style.width = `${out.width * fit}px`;
  out.style.height = `${out.height * fit}px`;
  out.style.left = `${(box.width - out.width * fit) / 2}px`;
  out.style.top = `${(box.height - out.height * fit) / 2}px`;
  els.stage.append(out);
  return out;
}

function swipeMove(dx) {
  if (!swipe) {
    saveEdits();
    const i = photos.findIndex((p) => p.id === currentId);
    const prev = photos[i - 1];
    const next = photos[i + 1];
    swipe = { w: els.stage.clientWidth, prevId: prev?.id, nextId: next?.id, prev: peekCanvas(prev), next: peekCanvas(next), landing: false };
    els.hint.hidden = true;
  }
  if (swipe.landing) return;
  // Past the first or last photo it gives a little, then stops.
  const has = dx > 0 ? swipe.prevId : swipe.nextId;
  swipe.dx = has ? dx : dx * 0.3;
  placeSwipe(false);
}

function placeSwipe(animate) {
  const { dx, w } = swipe;
  const t = animate ? 'translate 0.22s ease-out' : '';
  for (const [el, x] of [[els.view, dx], [swipe.prev, dx - w], [swipe.next, dx + w]]) {
    if (!el) continue;
    el.style.transition = t;
    el.style.translate = `${x}px 0`;
  }
}

async function swipeEnd(dx, v) {
  if (!swipe || swipe.landing) return;
  const dir = dx < 0 ? 1 : -1; // 1: on to the next photo
  const id = dir > 0 ? swipe.nextId : swipe.prevId;
  const go = id != null && (Math.abs(dx) > swipe.w / 3 || (Math.abs(dx) > 20 && Math.sign(v) === Math.sign(dx) && Math.abs(v) > 0.5));
  swipe.landing = true;
  swipe.dx = go ? -dir * swipe.w : 0;
  placeSwipe(true);
  await new Promise((r) => setTimeout(r, 230));
  const s = swipe;
  if (go) {
    // The peek holds the middle while the full photo opens.
    els.view.style.opacity = '0';
    els.view.style.transition = els.view.style.translate = '';
    await loadPhoto(id);
    await nextFrame();
    await nextFrame();
  }
  els.view.style.transition = els.view.style.translate = els.view.style.opacity = '';
  s.prev?.remove();
  s.next?.remove();
  if (swipe === s) swipe = null;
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

  // While cropping, the whole turned photo shows (no frame), with the box on
  // it; otherwise the cropped photo in its frame.
  const cropping = state.tab === 'crop';
  const s = cropSolve();
  const view = cropping ? s.box : s.rect;
  const frame = cropping ? 'none' : state.frame;

  // Fit the framed photo into the stage.
  const g0 = frameGeom(frame, view.w, view.h);
  const fit = Math.min(availW / g0.outW, availH / g0.outH);
  let iw = Math.round(view.w * fit * dpr);
  let ih = Math.round(view.h * fit * dpr);
  const cap = Math.min(1, Math.sqrt(4_000_000 / (iw * ih)), engine.maxSize / Math.max(iw, ih));
  iw = Math.max(1, Math.round(iw * cap));
  ih = Math.max(1, Math.round(ih * cap));

  const plain = state.compare && !viewport.zoomed && !cropping;
  const got = engine.render(params(state.look, { ...viewMap(s, view), outside: cropping, plain }), iw, ih);
  iw = got.w;
  ih = got.h;
  const src = engine.canvas;
  const g = frameGeom(frame, iw, ih);
  const viewEl = els.view;
  if (viewEl.width !== g.outW || viewEl.height !== g.outH) {
    viewEl.width = g.outW;
    viewEl.height = g.outH;
  }
  const scale = Math.min(availW / g.outW, availH / g.outH);
  const cssW = g.outW * scale;
  const cssH = g.outH * scale;
  viewEl.style.width = `${cssW}px`;
  viewEl.style.height = `${cssH}px`;
  const ctx = viewEl.getContext('2d');
  ctx.clearRect(0, 0, viewEl.width, viewEl.height);
  compose(ctx, src, g, iw, ih, frame, state.stamp && !plain && !cropping ? state.date : null, filmInfo(state.look, state.seed));

  viewGeom = { g, iw, ih, view };
  viewBase = { x: (box.width - cssW) / 2, y: (box.height - cssH) / 2, w: cssW, h: cssH };
  viewport.clamp();
  if (cropping) drawCropLayer();
  drawCurveLayer();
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
  for (const b of els.looks.children) {
    const canvasEl = b.querySelector('canvas');
    if (!canvasEl) continue;
    let p;
    if (b.dataset.preset) {
      const pr = presets.find((x) => x.id === b.dataset.preset);
      if (!pr) continue;
      p = editParams(presetEdits(pr), state.seed);
    } else {
      const look = LOOKS.find((l) => l.id === b.dataset.id);
      p = params(look, { strength: 1, match: null, ...USER_ZERO, ...Object.fromEntries(LOOK_DEFAULTS.map((k) => [k, look[k]])) });
    }
    engine.render(p, tw, th);
    const ctx = canvasEl.getContext('2d');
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
  const p = currentPhoto();
  return JSON.stringify([currentId, state.seed, state.date, p?.removals?.length || 0, p?.crop || null, ...EDIT_KEYS.map((k) => (k === 'look' ? state.look.id : state[k]))]);
}

// The scale (of the full photo) a save would use, so zooming never shows
// more detail than the saved photo has. s: the photo's solved crop. Both the
// framed result and the part of the photo it reads must fit iOS's canvas limit.
function exportScale(s, frame = state.frame) {
  const r = s.rect;
  const b = Crop.sourceBox(s, r);
  const g0 = frameGeom(frame, r.w, r.h);
  return Math.min(
    1,
    engine.maxSize / Math.max(r.w, r.h, b.w, b.h),
    Math.sqrt(EXPORT_MAX_PX / (g0.outW * g0.outH)),
    Math.sqrt(EXPORT_MAX_PX / (b.w * b.h)),
  );
}

function maxZoom() {
  if (!img) return 1;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const s = cropSolve();
  const fullW = frameGeom(state.frame, s.rect.w, s.rect.h).outW * exportScale(s);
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
    const s = cropSolve();
    // Uncropped, the full photo is sharpest; cropped, a plain render of what shows.
    let orig = img || preview;
    if (!s.none) {
      engine.render(params(state.look, { ...viewMap(s, s.rect), plain: true }), viewGeom.iw, viewGeom.ih);
      orig = engine.canvas;
    }
    drawPart(ctx, orig, { x: r.x + src.g.x * k, y: r.y + src.g.y * k, w: src.iw * k, h: src.ih * k }, dpr, W, H);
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
  const s = cropSolve();
  const cap = exportScale(s);
  const need = Math.min(cap, ((viewport.rect.w * dpr) / frameGeom(state.frame, s.rect.w, s.rect.h).outW) * 1.25);
  const key = renderKey();
  if (sharp && sharp.key === key && sharp.s >= Math.min(need, cap) * 0.95) return;
  const token = loadToken;
  els.sharpening.hidden = false;
  await nextFrame();
  try {
    if (token !== loadToken || key !== renderKey() || !viewport.zoomed) return;
    const d = develop(img, { date: state.date, seed: state.seed, removals: currentPhoto()?.removals, crop: currentPhoto()?.crop }, need);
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

// ---------- remove ----------

// A removal is a 512 px patch (the model's fill, with soft edges) and the
// square of the full-size photo it covers: { x, y, side, patch }. They are
// painted over the photo in order, at whatever size it's drawn.

function syncBrush() {
  const b = els.brushSize;
  els.brushValue.textContent = b.value;
  b.style.setProperty('--a', '0%');
  b.style.setProperty('--b', `${((b.value - b.min) / (b.max - b.min)) * 100}%`);
}

function removeActive() {
  return state.tab === 'edit' && state.editGroup === 'remove' && Boolean(img) && !removing;
}

function syncRemove() {
  const on = state.tab === 'edit' && state.editGroup === 'remove' && Boolean(img);
  els.stage.classList.toggle('painting', on);
  if (!on) clearBrush();
  const p = currentPhoto();
  const n = p?.removals?.length || 0;
  els.removeUndo.disabled = !n || removing;
  els.removeClear.disabled = !n || removing;
  els.removeNote.textContent = removing
    ? 'Removing…'
    : Remove.isReady()
      ? 'Paint over what to remove. Pinch with two fingers to zoom in.'
      : 'Paint over what to remove. The first time, Remove downloads 37 MB and takes a little longer.';
}

function drawPreview(p) {
  const ctx = preview.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, preview.width, preview.height);
  paintRemovals(ctx, p?.removals, preview.width / img.naturalWidth);
  engine.setSource(preview);
}

// Draws removals onto a copy of the photo made at scale k of its full size
// (offset by ox, oy full-size px when the copy is only part of the photo).
function paintRemovals(ctx, removals, k, ox = 0, oy = 0) {
  if (!removals?.length) return;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const r of removals) ctx.drawImage(r.patch, (r.x - ox) * k, (r.y - oy) * k, r.side * k, r.side * k);
  ctx.restore();
}

// Where the photo itself sits on screen now (stage CSS px), zoomed or not.
function photoBox() {
  if (!viewGeom) return null;
  const r = viewport.zoomed ? viewport.rect : viewBase;
  const { g, iw, ih } = viewGeom;
  const k = r.w / g.outW;
  return { x: r.x + g.x * k, y: r.y + g.y * k, w: iw * k, h: ih * k };
}

// The full-size photo px under a point on screen, through the crop.
function toPhoto(p) {
  const b = photoBox();
  const s = cropSolve();
  return Crop.toSource(s, s.rect, (p.x - b.x) / b.w, (p.y - b.y) / b.h);
}

function strokeStart(p) {
  if (!photoBox()) return;
  const b = photoBox();
  const r = (Number(els.brushSize.value) / 2) * (cropSolve().rect.w / b.w);
  stroke = { pts: [toPhoto(p)], r, screen: [p], t: performance.now(), moved: false };
  drawBrush();
}

function strokeMove(p) {
  if (!stroke) return;
  stroke.pts.push(toPhoto(p));
  stroke.screen.push(p);
  const o = stroke.screen[0];
  if (Math.hypot(p.x - o.x, p.y - o.y) > 4) stroke.moved = true;
  drawBrush();
}

function strokeCancel() {
  stroke = null;
  clearBrush();
}

function strokeEnd() {
  if (!stroke) return;
  const s = stroke;
  stroke = null;
  // A quick tap is more likely an accident than a dot to remove.
  if (!s.moved && performance.now() - s.t < 250) {
    clearBrush();
    return;
  }
  runRemoval(s);
}

// The red stroke on screen while painting and while the model works.
function drawBrush() {
  const c = els.brushLayer;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = els.stage.clientWidth;
  const H = els.stage.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    c.style.width = `${W}px`;
    c.style.height = `${H}px`;
  }
  c.hidden = false;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!stroke) return;
  g.save();
  g.scale(dpr, dpr);
  g.strokeStyle = g.fillStyle = 'rgba(255, 60, 50, 0.55)';
  g.lineWidth = Number(els.brushSize.value);
  g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  stroke.screen.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
  if (stroke.screen.length === 1) g.lineTo(stroke.screen[0].x + 0.1, stroke.screen[0].y);
  g.stroke();
  g.restore();
}

function clearBrush() {
  const c = els.brushLayer;
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
  c.hidden = true;
}

async function runRemoval(s) {
  const p = currentPhoto();
  if (!p || !img) return;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  // The painted area, then a square around it with as much context again.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of s.pts) {
    x0 = Math.min(x0, q.x - s.r); y0 = Math.min(y0, q.y - s.r);
    x1 = Math.max(x1, q.x + s.r); y1 = Math.max(y1, q.y + s.r);
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
  if (x1 <= x0 || y1 <= y0) {
    clearBrush();
    return;
  }
  const minSide = Math.min(W, H);
  const side = Math.round(Math.min(minSide, Math.max((x1 - x0) * 2, (y1 - y0) * 2, Math.min(384, minSide))));
  const x = Math.round(Math.min(Math.max((x0 + x1) / 2 - side / 2, 0), W - side));
  const y = Math.round(Math.min(Math.max((y0 + y1) / 2 - side / 2, 0), H - side));
  const S = Remove.SIZE;
  const k = S / side;

  // What the model sees: the area as it is now, earlier removals included.
  const area = canvas(S, S);
  const ag = area.getContext('2d');
  ag.imageSmoothingQuality = 'high';
  ag.drawImage(img, x, y, side, side, 0, 0, S, S);
  paintRemovals(ag, p.removals, k, x, y);

  // The hole: the stroke, grown by the soft edge so the edge is all new.
  const m = canvas(S, S);
  const mg = m.getContext('2d');
  mg.strokeStyle = '#fff';
  mg.lineCap = mg.lineJoin = 'round';
  mg.lineWidth = 2 * s.r * k + 2 * FEATHER;
  mg.beginPath();
  s.pts.forEach((q, i) => (i ? mg.lineTo((q.x - x) * k, (q.y - y) * k) : mg.moveTo((q.x - x) * k, (q.y - y) * k)));
  if (s.pts.length === 1) mg.lineTo((s.pts[0].x - x) * k + 0.1, (s.pts[0].y - y) * k);
  mg.stroke();
  const md = mg.getImageData(0, 0, S, S).data;
  const hole = new Uint8Array(S * S);
  for (let i = 0; i < hole.length; i++) hole[i] = md[i * 4 + 3] > 0 ? 1 : 0;
  m.width = m.height = 0;

  removing = true;
  syncRemove();
  const token = loadToken;
  try {
    if (!Remove.isReady()) await Remove.prepare((t) => setBusy(t));
    setBusy('Removing…');
    await nextFrame();
    const fill = await Remove.inpaint(area, hole);
    if (token !== loadToken || currentPhoto() !== p) return; // the photo changed meanwhile
    // Keep the fill only inside the hole, fading out over its edge.
    const fg = fill.getContext('2d');
    const im = fg.getImageData(0, 0, S, S);
    const a = softEdge(hole, S, FEATHER);
    for (let i = 0; i < a.length; i++) im.data[i * 4 + 3] = a[i];
    fg.putImageData(im, 0, 0);
    setRemovals(p, [...(p.removals || []), { x, y, side, patch: fill }]);
  } catch (e) {
    showError(`Remove didn't work. ${e.message || ''}`);
  } finally {
    area.width = area.height = 0;
    removing = false;
    setBusy(null);
    clearBrush();
    syncRemove();
  }
}

// Blurs a 0/1 mask into 0..255 alpha (two box blurs of radius r).
function softEdge(hole, S, r) {
  let a = Float32Array.from(hole, (v) => v * 255);
  const tmp = new Float32Array(a.length);
  const pass = (src, dst, dx, dy) => {
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let sum = 0, n = 0;
        for (let t = -r; t <= r; t++) {
          const xx = x + t * dx, yy = y + t * dy;
          if (xx < 0 || yy < 0 || xx >= S || yy >= S) continue;
          sum += src[yy * S + xx];
          n++;
        }
        dst[y * S + x] = sum / n;
      }
    }
  };
  for (let i = 0; i < 2; i++) {
    pass(a, tmp, 1, 0);
    pass(tmp, a, 0, 1);
  }
  // The hole itself stays fully filled; only the outside fades.
  return Uint8ClampedArray.from(a, (v, i) => (hole[i] ? 255 : v));
}

// Sets a photo's removals and shows the result if it's on screen.
function setRemovals(p, list) {
  p.removals = list;
  if (p.id === currentId && img && preview) {
    drawPreview(p);
    dropSharp();
    renderThumbs();
    requestRender();
  }
  syncRemove();
}

function undoRemoval() {
  const p = currentPhoto();
  if (!p?.removals?.length || removing) return;
  setRemovals(p, p.removals.slice(0, -1));
}

function clearRemovals() {
  const p = currentPhoto();
  if (!p?.removals?.length || removing) return;
  const list = p.removals;
  setRemovals(p, []);
  undoFn = () => setRemovals(p, list);
  showToast(list.length === 1 ? 'Removal cleared' : `${list.length} removals cleared`);
}

// ---------- tone curve and colour mixer ----------

function buildToneTools() {
  // Openers at the top of Light (curve) and Color (mixer).
  for (const [group, tool, label] of [['light', 'curve', 'Tone curve'], ['color', 'mixer', 'Colour mixer']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool-open';
    b.dataset.group = group;
    b.dataset.tool = tool;
    b.innerHTML = `<span></span><span class="tool-state"></span>${CHEVRON}`;
    b.querySelector('span').textContent = label;
    b.addEventListener('click', () => openTool(tool));
    els.sliders.insertBefore(b, els.sliders.querySelector(`[data-group="${group}"]`));
  }
  for (const c of Tone.CHANNELS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = c.name;
    b.dataset.id = c.id;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      state.curveChannel = c.id;
      syncToneTools();
      drawCurveLayer();
    });
    els.curveChannels.append(b);
  }
  els.curveDone.addEventListener('click', closeTool);
  els.mixerDone.addEventListener('click', closeTool);
  els.curveReset.addEventListener('click', () => {
    if (!state.curve) return;
    const was = state.curve;
    setCurve(null);
    undoFn = () => setCurve(was);
    showToast('Curve reset');
  });
  Tone.HUES.forEach((h, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-label', h.name);
    b.innerHTML = `<span style="background:${h.css}"></span>`;
    b.addEventListener('click', () => {
      state.mixerHue = i;
      syncToneTools();
    });
    els.mixerHues.append(b);
  });
  for (const t of MIXER_TOOLS) {
    const row = document.createElement('div');
    row.className = 'srow';
    row.dataset.key = t.key;
    row.innerHTML = `<div class="shead"><span></span><button class="sreset" type="button">${RESET_ICON}</button><output></output></div>
      <input type="range" min="${t.min}" max="${t.max}" step="${t.step}">`;
    row.querySelector('span').textContent = t.label;
    const input = row.querySelector('input');
    input.setAttribute('aria-label', t.label);
    const set = (v) => {
      const hsl = Array.from(state.hsl || new Array(24).fill(0));
      hsl[state.mixerHue * 3 + t.key] = v;
      state.hsl = Tone.mixerIsFlat(hsl) ? null : hsl;
      syncToneTools();
      requestRender();
    };
    input.addEventListener('input', () => set(Number(input.value)));
    row.querySelector('.sreset').setAttribute('aria-label', `Reset ${t.label}`);
    row.querySelector('.sreset').addEventListener('click', () => set(0));
    let last = 0;
    row.querySelector('.shead').addEventListener('click', (e) => {
      if (e.target.closest('.sreset')) return;
      if (e.timeStamp - last < 350) set(0);
      last = e.timeStamp;
    });
    els.mixerSliders.append(row);
  }
}

function openTool(tool) {
  state.editTool = tool;
  if (tool === 'curve') {
    viewport.reset();
    syncZoom();
  }
  syncControls();
  requestRender();
}

function closeTool() {
  state.editTool = null;
  curveDrag = null;
  els.curveLayer.hidden = true;
  syncControls();
  requestRender();
}

function syncToneTools() {
  for (const b of els.sliders.querySelectorAll('.tool-open')) {
    const edited = b.dataset.tool === 'curve' ? !Tone.curveIsFlat(state.curve) : !Tone.mixerIsFlat(state.hsl);
    b.querySelector('.tool-state').textContent = edited ? 'Edited' : '';
  }
  for (const b of els.curveChannels.children) b.setAttribute('aria-selected', String(b.dataset.id === state.curveChannel));
  els.curveReset.disabled = Tone.curveIsFlat(state.curve);
  const hsl = state.hsl || [];
  [...els.mixerHues.children].forEach((b, i) => {
    b.setAttribute('aria-selected', String(i === state.mixerHue));
    b.classList.toggle('changed', Boolean(hsl[i * 3] || hsl[i * 3 + 1] || hsl[i * 3 + 2]));
  });
  for (const row of els.mixerSliders.children) {
    const t = MIXER_TOOLS[Number(row.dataset.key)];
    syncSlider(row, t, hsl[state.mixerHue * 3 + t.key] || 0, 0);
  }
}

function setCurve(curve) {
  state.curve = Tone.curveIsFlat(curve) ? null : curve;
  syncToneTools();
  requestRender();
}

function curveActive() {
  return state.tab === 'edit' && state.editTool === 'curve' && Boolean(img);
}

function curvePoints() {
  return (state.curve?.[state.curveChannel] || Tone.STRAIGHT).map((q) => q.slice());
}

// Curve space (0..1, y up) over the photo on screen, and back.
function curveAt(pt) {
  const b = photoBox();
  return { x: (pt.x - b.x) / b.w, y: 1 - (pt.y - b.y) / b.h };
}

function curveScreen(x, y) {
  const b = photoBox();
  return { x: b.x + x * b.w, y: b.y + (1 - y) * b.h };
}

// A finger on a point drags it; anywhere else adds a point on the line there.
function curveStart(pt) {
  if (!photoBox()) return;
  const pts = curvePoints();
  let i = -1;
  let best = 30;
  pts.forEach(([x, y], j) => {
    const s = curveScreen(x, y);
    const d = Math.hypot(s.x - pt.x, s.y - pt.y);
    if (d < best) {
      best = d;
      i = j;
    }
  });
  if (i < 0) {
    const q = curveAt(pt);
    const x = Math.min(0.98, Math.max(0.02, q.x));
    if (pts.some((p) => Math.abs(p[0] - x) < 0.03)) return;
    pts.push([x, Tone.spline(pts)(x)]);
    pts.sort((a, b) => a[0] - b[0]);
    i = pts.findIndex((p) => p[0] === x);
    setChannel(pts);
  }
  curveDrag = { i, gone: false };
  drawCurveLayer();
}

function curveMove(pt) {
  if (!curveDrag) return;
  const pts = curvePoints();
  const { i } = curveDrag;
  const q = curveAt(pt);
  const end = i === 0 || i === pts.length - 1;
  // A middle point dragged well off the top or bottom goes.
  curveDrag.gone = !end && (q.y > 1.15 || q.y < -0.15);
  const y = Math.min(1, Math.max(0, q.y));
  const x = end ? pts[i][0] : Math.min(pts[i + 1][0] - 0.02, Math.max(pts[i - 1][0] + 0.02, q.x));
  pts[i] = [x, y];
  setChannel(pts);
}

function curveEnd() {
  if (!curveDrag) return;
  const { i, gone } = curveDrag;
  curveDrag = null;
  if (gone) {
    const pts = curvePoints();
    pts.splice(i, 1);
    setChannel(pts);
  }
  drawCurveLayer();
}

function setChannel(pts) {
  setCurve({ ...(state.curve || {}), [state.curveChannel]: Tone.isStraight(pts) ? undefined : pts });
}

// The curve over the photo: a grid, the other channels faintly, this one with its points.
function drawCurveLayer() {
  const c = els.curveLayer;
  const b = curveActive() && photoBox();
  if (!b) {
    c.hidden = true;
    return;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = els.stage.clientWidth;
  const H = els.stage.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    c.style.width = `${W}px`;
    c.style.height = `${H}px`;
  }
  c.hidden = false;
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(10, 8, 7, 0.28)';
  g.fillRect(b.x, b.y, b.w, b.h);
  g.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  g.lineWidth = 1;
  g.beginPath();
  for (const f of [0.25, 0.5, 0.75]) {
    g.moveTo(b.x + b.w * f, b.y);
    g.lineTo(b.x + b.w * f, b.y + b.h);
    g.moveTo(b.x, b.y + b.h * f);
    g.lineTo(b.x + b.w, b.y + b.h * f);
  }
  g.moveTo(b.x, b.y + b.h);
  g.lineTo(b.x + b.w, b.y);
  g.stroke();
  g.strokeRect(b.x, b.y, b.w, b.h);
  const line = (pts, css, width) => {
    const f = Tone.spline(pts);
    g.strokeStyle = css;
    g.lineWidth = width;
    g.beginPath();
    for (let k = 0; k <= 100; k++) {
      const s = curveScreen(k / 100, Math.min(1, Math.max(0, f(k / 100))));
      if (k) g.lineTo(s.x, s.y);
      else g.moveTo(s.x, s.y);
    }
    g.stroke();
  };
  g.globalAlpha = 0.35;
  for (const ch of Tone.CHANNELS) {
    if (ch.id !== state.curveChannel && !Tone.isStraight(state.curve?.[ch.id])) line(state.curve[ch.id], ch.css, 1.5);
  }
  g.globalAlpha = 1;
  const ch = Tone.CHANNELS.find((x) => x.id === state.curveChannel);
  const pts = curvePoints();
  line(pts, ch.css, 2);
  pts.forEach(([x, y], i) => {
    const s = curveScreen(x, y);
    const gone = curveDrag && curveDrag.i === i && curveDrag.gone;
    g.globalAlpha = gone ? 0.3 : 1;
    g.fillStyle = curveDrag && curveDrag.i === i ? ch.css : '#14110f';
    g.strokeStyle = ch.css;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(s.x, s.y, 7, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  });
  g.globalAlpha = 1;
}

// ---------- crop ----------

function cropOf(p = currentPhoto()) {
  return p?.crop || Crop.NONE;
}

// The current photo's crop, solved for its full size.
function cropSolve() {
  return Crop.solve(currentPhoto()?.crop, img.naturalWidth, img.naturalHeight);
}

// Engine settings that show `view` (a rect on the crop plane) from the preview,
// which holds the whole photo.
function viewMap(s, view) {
  return { geo: Crop.uvMap(s, view, { x: 0, y: 0, w: s.W, h: s.H }), span: view.w / s.W };
}

function cropActive() {
  return state.tab === 'crop' && Boolean(img);
}

function buildCrop() {
  for (const a of Crop.ASPECTS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.name;
    b.dataset.id = a.id;
    b.addEventListener('click', () => setCrop({ ...cropOf(), aspect: a.id, rect: null }));
    els.aspects.append(b);
  }
  for (const t of CROP_TOOLS) {
    const row = document.createElement('div');
    row.className = 'srow';
    row.dataset.key = t.key;
    row.innerHTML = `<div class="shead"><span></span><button class="sreset" type="button">${RESET_ICON}</button><output></output></div>
      <input type="range" min="${t.min}" max="${t.max}" step="${t.step}">`;
    row.querySelector('span').textContent = t.label;
    const input = row.querySelector('input');
    input.setAttribute('aria-label', t.label);
    // Turning or tilting the photo puts the box back to the largest that fits.
    const set = (v) => setCrop({ ...cropOf(), [t.key]: v, rect: null });
    input.addEventListener('input', () => set(Number(input.value)));
    const resetBtn = row.querySelector('.sreset');
    resetBtn.setAttribute('aria-label', `Reset ${t.label}`);
    resetBtn.addEventListener('click', () => set(0));
    let last = 0;
    row.querySelector('.shead').addEventListener('click', (e) => {
      if (e.target.closest('.sreset')) return;
      if (e.timeStamp - last < 350) set(0);
      last = e.timeStamp;
    });
    els.cropSliders.append(row);
  }
}

function syncCrop() {
  const c = cropOf();
  for (const b of els.aspects.children) b.setAttribute('aria-pressed', String(b.dataset.id === c.aspect));
  for (const row of els.cropSliders.children) {
    syncSlider(row, CROP_TOOLS.find((t) => t.key === row.dataset.key), c[row.dataset.key] || 0, 0);
  }
  els.cropReset.disabled = !currentPhoto()?.crop;
}

function setCrop(c) {
  const p = currentPhoto();
  if (p) setCropOf(p, c);
}

function setCropOf(p, c) {
  p.crop = c && !Crop.isNone(c) ? c : null;
  if (p.id !== currentId) return;
  dropSharp();
  syncCrop();
  requestRender();
}

// Plane point under a point on screen, and back (while cropping).
function planeAt(pt) {
  const v = viewGeom.view;
  return { x: v.x + ((pt.x - viewBase.x) / viewBase.w) * v.w, y: v.y + ((pt.y - viewBase.y) / viewBase.h) * v.h };
}

function screenAt(x, y) {
  const v = viewGeom.view;
  return { x: viewBase.x + ((x - v.x) / v.w) * viewBase.w, y: viewBase.y + ((y - v.y) / v.h) * viewBase.h };
}

// A drag starts on a corner (resize, the opposite corner stays put) or inside the box (move).
function cropDragStart(pt) {
  if (!viewGeom?.view) return;
  const s = cropSolve();
  const r = s.rect;
  const corners = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map(([x, y]) => screenAt(x, y));
  let kind = null;
  let best = 34; // px: how near a corner a finger must land
  corners.forEach((c, i) => {
    const d = Math.hypot(c.x - pt.x, c.y - pt.y);
    if (d < best) {
      best = d;
      kind = i;
    }
  });
  if (kind === null && pt.x > corners[0].x && pt.x < corners[2].x && pt.y > corners[0].y && pt.y < corners[2].y) kind = 'move';
  if (kind === null) return;
  cropDrag = { kind, p0: planeAt(pt), r0: r, r };
  drawCropLayer();
}

function cropDragMove(pt) {
  if (!cropDrag) return;
  const s = cropSolve();
  const q = planeAt(pt);
  const dx = q.x - cropDrag.p0.x;
  const dy = q.y - cropDrag.p0.y;
  const r0 = cropDrag.r0;
  let want;
  if (cropDrag.kind === 'move') {
    want = { ...r0, x: r0.x + dx, y: r0.y + dy };
  } else {
    const i = cropDrag.kind;
    const sx = i === 1 || i === 2 ? 1 : -1;
    const sy = i === 2 || i === 3 ? 1 : -1;
    const ox = sx > 0 ? r0.x : r0.x + r0.w; // the corner that stays put
    const oy = sy > 0 ? r0.y : r0.y + r0.h;
    const min = Math.max(s.box.w, s.box.h) * 0.06;
    // The dragged corner follows the finger; size is measured from the fixed one.
    let w = Math.max(min, sx * ((sx > 0 ? r0.x + r0.w : r0.x) + dx - ox));
    let h = Math.max(min, sy * ((sy > 0 ? r0.y + r0.h : r0.y) + dy - oy));
    if (s.locked) {
      const d = (w + h * s.ratio) / 2;
      w = d;
      h = d / s.ratio;
    }
    want = { x: sx > 0 ? ox : ox - w, y: sy > 0 ? oy : oy - h, w, h };
  }
  // As far towards where the finger is as stays on the photo.
  cropDrag.r = Crop.towards(s.quad, cropDrag.r, want);
  const p = currentPhoto();
  p.crop = { ...cropOf(p), rect: cropDrag.r };
  drawCropLayer();
}

function cropDragEnd() {
  if (!cropDrag) return;
  cropDrag = null;
  dropSharp();
  syncCrop();
  drawCropLayer();
}

// The box over the whole photo: dimmed outside, thirds while dragging, corner marks.
function drawCropLayer() {
  const c = els.cropLayer;
  if (!cropActive() || !viewGeom?.view) {
    c.hidden = true;
    return;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = els.stage.clientWidth;
  const H = els.stage.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    c.style.width = `${W}px`;
    c.style.height = `${H}px`;
  }
  c.hidden = false;
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const r = cropSolve().rect;
  const a = screenAt(r.x, r.y);
  const b = screenAt(r.x + r.w, r.y + r.h);
  const w = b.x - a.x;
  const h = b.y - a.y;
  g.fillStyle = 'rgba(10, 8, 7, 0.62)';
  g.beginPath();
  g.rect(viewBase.x, viewBase.y, viewBase.w, viewBase.h);
  g.rect(a.x, a.y, w, h);
  g.fill('evenodd');
  g.strokeStyle = cropDrag ? 'rgba(255, 255, 255, 0.5)' : 'rgba(255, 255, 255, 0.22)';
  g.lineWidth = 1;
  g.beginPath();
  for (const f of [1 / 3, 2 / 3]) {
    g.moveTo(a.x + w * f, a.y);
    g.lineTo(a.x + w * f, b.y);
    g.moveTo(a.x, a.y + h * f);
    g.lineTo(b.x, a.y + h * f);
  }
  g.stroke();
  g.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  g.lineWidth = 1.5;
  g.strokeRect(a.x, a.y, w, h);
  g.lineWidth = 4;
  g.lineCap = 'square';
  const L = Math.min(20, w / 3, h / 3);
  g.beginPath();
  for (const [x, y, sx, sy] of [[a.x, a.y, 1, 1], [b.x, a.y, -1, 1], [b.x, b.y, -1, -1], [a.x, b.y, 1, -1]]) {
    g.moveTo(x + sx * L, y);
    g.lineTo(x, y);
    g.lineTo(x, y + sy * L);
  }
  g.stroke();
}

// ---------- saving ----------

// Develops image with the current settings at scale (of its full size), capped
// at what iOS can hold. Leaves the engine on this photo: callers put the
// preview back.
function develop(image, { date, seed, edits = editsOf(state), removals = [], crop = null, grain = null, match = null }, scale = 1) {
  const sv = Crop.solve(crop, image.naturalWidth, image.naturalHeight);
  const r = sv.rect;
  const s = Math.min(scale, exportScale(sv, edits.frame));
  // Only the part of the photo under the crop is copied for the engine.
  const b = Crop.sourceBox(sv, r);
  const tw = Math.max(1, Math.round(b.w * s));
  const th = Math.max(1, Math.round(b.h * s));
  let tmp = canvas(tw, th);
  const tctx = tmp.getContext('2d');
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(image, b.x, b.y, b.w, b.h, 0, 0, tw, th);
  paintRemovals(tctx, removals, tw / b.w, b.x, b.y);
  engine.setSource(tmp);
  tmp.width = tmp.height = 0;
  tmp = null;

  let iw = Math.max(1, Math.round(r.w * s));
  let ih = Math.max(1, Math.round(r.h * s));
  const matchSrc = edits.match ? match || colourStats(image) : null;
  const frame = grain == null ? {} : { grainSeed: grain, grainFloor: GRAIN_FLOOR };
  const got = engine.render(editParams(edits, seed, { geo: Crop.uvMap(sv, r, b), span: r.w / b.w, matchSrc, ...frame }), iw, ih);
  iw = got.w;
  ih = got.h;
  const g = frameGeom(edits.frame, iw, ih);
  const out = canvas(g.outW, g.outH);
  compose(out.getContext('2d'), engine.canvas, g, iw, ih, edits.frame, edits.stamp ? date : null, filmInfo(edits.look, seed));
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
    const { out } = develop(img, { date: state.date, seed: state.seed, removals: currentPhoto()?.removals, crop: currentPhoto()?.crop });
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
        const { out } = develop(im, { date: p.date, seed: p.seed, edits: p.edits, removals: p.removals, crop: p.crop });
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
  const video = single && files[0].type.startsWith('video/');
  els.result.hidden = !single || video;
  els.resultVideo.hidden = !video;
  if (video) {
    els.resultVideo.src = `${output.url}#t=0.001`; // iOS then shows the first frame, not black
    els.sheetNote.innerHTML = 'Tap <b>Save or share</b>, then <b>Save Video</b>.';
    els.share.textContent = 'Save or share';
  } else if (single) {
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

// Once the share sheet finishes (Save Image, Save Video, or any app), the
// save sheet closes and a toast says it went through. Cancelling the share
// sheet leaves the save sheet open.
async function shareOutput() {
  if (!output) return;
  const files = output.files;
  const data = { files };
  if (navigator.canShare && navigator.canShare(data)) {
    try {
      await navigator.share(data);
      savedToast(files, 'saved');
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  // No share sheet (most desktop browsers): download the files instead.
  for (const f of files) {
    const url = URL.createObjectURL(f);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  savedToast(files, 'downloaded');
}

function savedToast(files, done) {
  closeSheet();
  undoFn = null;
  const what = files[0]?.type.startsWith('video/') ? 'Video' : files.length > 1 ? `${files.length} photos` : 'Photo';
  showToast(`${what} ${done}`);
}

function closeSheet() {
  els.sheet.hidden = true;
  if (output?.url) URL.revokeObjectURL(output.url);
  output = null;
  els.result.removeAttribute('src');
  els.resultVideo.pause();
  els.resultVideo.removeAttribute('src');
  els.resultVideo.hidden = true;
  els.resultGrid.innerHTML = '';
}


// ---------- video ----------

// A video opens on its own, from the third home button. It is one "photo" in
// the editor whose frame (img) follows the play bar; saving re-develops every
// frame. Remove is left out: its model takes seconds a frame.
function openVideo(file) {
  if (photos.length) return; // one video at a time
  saveEdits();
  clearPhotos();
  carMode = false;
  const p = { id: nextId++, file, kind: 'video', thumb: null, date: null, seed: (Math.random() * 2 ** 31) | 0, edits: defaultEdits(), failed: false };
  photos = [p];
  loadMedia().catch(() => {}); // fetched now, so saving works offline later
  loadPhoto(p.id);
}

async function openClip(p, token) {
  closeClip();
  const c = await Clip.open(p.file);
  if (!p.date) p.date = (await videoDate(p.file)) || isoDate(new Date(p.file.lastModified || Date.now()));
  if (token !== loadToken) {
    c.close(); // another photo or video was opened meanwhile
    return null;
  }
  closeClip();
  clip = c;
  // Playing: draw each frame into the preview and grade it.
  c.onFrame = () => {
    if (!preview) return;
    const ctx = preview.getContext('2d');
    ctx.drawImage(c.el, 0, 0, preview.width, preview.height);
    engine.setSource(preview);
    requestRender();
    syncVideoBar();
  };
  // Stopped on a frame: it becomes the photo, at full size, for zoom and the look tiles.
  c.onStill = () => {
    if (!preview || clip !== c) return;
    drawPreview(currentPhoto());
    dropSharp();
    requestRender();
    renderThumbs();
  };
  c.onTime = syncVideoBar;
  return c.still;
}

function closeClip() {
  if (!clip) return;
  clip.close();
  clip = null;
}

function clipStats() {
  clip.stats ||= colourStats(preview);
  return clip.stats;
}

function syncVideoBar() {
  if (!clip) return;
  const d = clip.duration;
  const f = d ? clip.time / d : 0;
  els.videoBar.classList.toggle('playing', clip.playing);
  els.vidPlay.setAttribute('aria-label', clip.playing ? 'Pause' : 'Play');
  if (document.activeElement !== els.vidSeek || clip.playing) els.vidSeek.value = String(f);
  els.vidSeek.style.setProperty('--b', `${f * 100}%`);
  els.vidTime.textContent = `${clock(clip.time)} / ${clock(d)}`;
}

// What develop makes of a w x h frame at a scale: the cropped, framed size.
function developedSize(p, w, h, scale) {
  const sv = Crop.solve(p.crop, w, h);
  const s = Math.min(scale, exportScale(sv, p.edits.frame));
  const g = frameGeom(p.edits.frame, Math.max(1, Math.round(sv.rect.w * s)), Math.max(1, Math.round(sv.rect.h * s)));
  return { w: g.outW, h: g.outH };
}

async function exportVideo() {
  const p = currentPhoto();
  if (!p || !clip) return;
  clip.pause();
  saveEdits();
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  setBusy('Getting the video ready…', cancel);
  const match = p.edits.match ? clipStats() : null;
  try {
    const blob = await saveVideo(p.file, {
      size: (w, h, scale) => developedSize(p, w, h, scale),
      develop: (src, n, scale) =>
        develop(src, { date: p.date, seed: p.seed, edits: p.edits, crop: p.crop, grain: grainSeed(p.seed, n), match }, scale).out,
      onProgress: (f) => setBusy(`Saving the video… ${Math.round(f * 100)}%`, cancel),
      signal: ctrl.signal,
    });
    if (blob) setOutput([new File([blob], fileName(p.date).replace(/\.jpg$/, '.mp4'), { type: 'video/mp4' })], null);
  } catch (e) {
    showError(`Saving the video failed. ${e.message || ''}`);
  } finally {
    engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
}

// ---------- carousel ----------

// A carousel is its own start (the second home button). Its photos are the
// open photos, without the review step; Edit opens one in the editor, and
// ‹ Carousel comes back.
const CAROUSEL_WORK = 1200; // px, each photo's longest side while laying out
const carCache = new Map(); // photo id -> { key, canvas, fullW }: developed small, and its full-size width
const carousel = new CarouselEditor(
  {
    root: $('carousel'), close: $('carClose'), previewBtn: $('carPreview'), save: $('carSave'),
    stage: $('carStage'), track: $('carTrack'), strip: $('carStrip'), addSlide: $('carAddSlide'), count: $('carCount'),
    shapes: $('carShapes'), colours: $('carColours'), border: $('carBorder'),
    add: $('carAdd'), arrange: $('carArrange'), edit: $('carEdit'), remove: $('carRemove'), done: $('carDone'),
    actsAll: $('carActsAll'), actsSel: $('carActsSel'), layers: $('carLayers'), layerList: $('carLayerList'), layersDone: $('carLayersDone'),
    style: $('carStyle'), styleDone: $('carStyleDone'),
    view: $('carView'), slides: $('carSlides'), dots: $('carDots'), viewDone: $('carViewDone'),
  },
  {
    prepare: () => carouselPrepare(photos),
    pick: () => els.carFile.click(),
    edit: (id) => {
      carousel.hide();
      loadPhoto(id);
    },
    drop: (ids) => {
      const before = photos;
      photos = photos.filter((p) => !ids.includes(p.id));
      return () => (photos = before);
    },
    toast: (text, fn) => {
      undoFn = fn;
      showToast(text);
    },
    leave: leaveCarousel,
    save: carouselSave,
  },
);

// While a carousel photo is being edited, the header only leads back to it.
function syncCarMode() {
  els.carBack.hidden = !carMode;
  if (carMode) els.close.hidden = els.open.hidden = els.save.hidden = true;
}

// Photos picked for a new carousel, or added to the one being made.
async function carouselFiles(files) {
  const adding = carMode;
  staged = adding ? photos.slice() : [];
  addFiles(files, defaultEdits());
  const list = staged;
  staged = null;
  const fresh = list.filter((p) => !photos.includes(p));
  if (!fresh.length) return;
  if (!adding) {
    carMode = true;
    photos = list;
    currentId = 0;
    if (!(await carousel.open())) leaveCarousel();
  } else {
    photos = list;
    const ready = await carouselPrepare(fresh);
    if (ready) carousel.addItems(ready);
  }
  fillThumbs();
}

function leaveCarousel() {
  carousel.end();
  for (const c of carCache.values()) c.canvas.width = c.canvas.height = 0;
  carCache.clear();
  carMode = false;
  clearPhotos();
}

// What a photo's small copy depends on.
function carKey(p) {
  return JSON.stringify({ ...p.edits, look: p.edits.look?.id, crop: p.crop, removals: p.removals?.length || 0 });
}

// Runs fn on a photo, decoded (unless it's the one open), with its own edits.
async function withPhoto(p, fn) {
  const isCurrent = p.id === currentId && img;
  const im = isCurrent ? img : await decode(p.file);
  try {
    if (!p.date) p.date = await photoDate(p.file);
    return fn(im, { date: p.date, seed: p.seed, edits: p.edits, removals: p.removals, crop: p.crop });
  } finally {
    if (!isCurrent) release(im);
  }
}

// The photos, developed small to lay out on the strip; only those whose
// edits changed since last time are developed again. Photos that can't be
// opened are left out.
async function carouselPrepare(list) {
  if (!engine) return null;
  saveEdits();
  const out = [];
  const bad = [];
  try {
    for (const [i, p] of list.entries()) {
      const key = carKey(p);
      let c = carCache.get(p.id);
      if (!c || c.key !== key) {
        setBusy(`Getting photos ready (${i + 1} of ${list.length})…`);
        await nextFrame();
        try {
          await withPhoto(p, (im, opts) => {
            const { out: o, s } = develop(im, opts, Math.min(1, CAROUSEL_WORK / Math.max(im.naturalWidth, im.naturalHeight)));
            if (c) c.canvas.width = c.canvas.height = 0;
            c = { key, canvas: o, fullW: o.width / s };
            carCache.set(p.id, c);
          });
        } catch {
          bad.push(p);
          continue;
        }
      }
      out.push({ id: p.id, canvas: c.canvas });
    }
  } finally {
    if (preview) engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
  if (bad.length) {
    photos = photos.filter((p) => !bad.includes(p));
    showError(`Couldn't open ${bad.length === 1 ? bad[0].file.name : `${bad.length} photos`}, so ${bad.length === 1 ? 'it was' : 'they were'} left out.`);
  }
  return out.length ? out : null;
}

// Develops each photo at the size it takes on the slides, then saves them in order.
async function carouselSave(lay) {
  const files = [];
  const thumbs = [];
  let n = 0;
  try {
    const slides = await renderSlides(lay, SLIDE_PX, async (it, pxW) => {
      setBusy(`Developing photo ${++n} of ${lay.items.length}…`);
      await nextFrame();
      const p = photos.find((x) => x.id === it.id);
      const out = await withPhoto(p, (im, opts) => develop(im, opts, Math.min(1, pxW / (carCache.get(p.id)?.fullW || pxW))).out);
      return { canvas: out, done: () => (out.width = out.height = 0) };
    });
    setBusy('Saving slides…');
    const date = isoDate(new Date());
    for (const [i, c] of slides.entries()) {
      const blob = await toJpeg(c);
      const t = canvas(240, Math.round((240 * c.height) / c.width));
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      thumbs.push(t.toDataURL('image/jpeg', 0.8));
      t.width = t.height = c.width = c.height = 0;
      files.push(new File([blob], `hues-carousel-${date}-${i + 1}.jpg`, { type: 'image/jpeg' }));
    }
    setOutput(files, thumbs);
  } catch (e) {
    showError(`Saving the carousel failed. ${e.message || ''}`);
  } finally {
    if (preview) engine.setSource(preview);
    requestRender();
    setBusy(null);
  }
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

let busyCancel = null;
// cancel: shows a Cancel button that calls it (a long video save).
function setBusy(text, cancel = null) {
  els.busy.hidden = !text;
  if (text) els.busyText.textContent = text;
  busyCancel = text ? cancel : null;
  els.busyCancel.hidden = !busyCancel;
}

let errorTimer = 0;
function showError(msg) {
  els.error.textContent = msg;
  els.error.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => (els.error.hidden = true), 6000);
}
