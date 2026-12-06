// Finds the people in a photo, for Flash and Night flash. It runs on the
// phone with Google's MediaPipe (vendor/mediapipe, Apache 2.0) and its
// multiclass selfie model. The runtime and model (about 20 MB) download the
// first time Flash is used; after that they come from the offline cache.

const BASE = new URL('vendor/mediapipe/', import.meta.url).href;
const MODEL = BASE + 'models/selfie_multiclass_256x256.tflite';
const SIZE = 512; // longest side of the mask
const FOUND_MIN = 0.003; // share of the photo that must be a person to count

let segmenter = null;
let loading = null;

export function isReady() {
  return !!segmenter;
}

// Loads the runtime and model once. Later calls wait for the same load.
export function prepare() {
  if (segmenter) return Promise.resolve();
  if (!loading) {
    loading = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import(BASE + 'vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(BASE + 'wasm');
      segmenter = await ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });
    })().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

// Returns { mask, found }: mask is a canvas (white = lit by the flash) at most
// SIZE px on its longest side, with the photo's shape. A flash lights what is
// closest, so besides the people it lights the bottom of the frame (the table
// or ground in front of them) up to where the people end, fading upward. With
// nobody found, it lights a soft spot in the middle and the bottom.
export async function findPeople(image) {
  await prepare();
  const sw = image.naturalWidth || image.width;
  const sh = image.naturalHeight || image.height;
  const s = Math.min(1, SIZE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * s));
  const h = Math.max(1, Math.round(sh * s));
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, w, h);

  const res = segmenter.segment(small);
  let person;
  try {
    // Category 0 is background; everything else (hair, skin, clothes) is the person.
    const bg = res.confidenceMasks[0];
    person = resize(bg.getAsFloat32Array(), bg.width, bg.height, w, h).map((v) => 1 - v);
  } finally {
    res.close();
  }

  let count = 0;
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) if (person[y * w + x] > 0.5) row++;
    count += row;
    if (row > w * 0.02) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  const found = count / person.length >= FOUND_MIN && top >= 0;
  // About chest height: things on the table in front reach about this high.
  const near = found ? Math.min(bottom, top + 0.6 * (bottom - top)) : h * 0.62;
  const m = found ? Float32Array.from(person) : spot(w, h);
  addForeground(m, w, h, near);

  // Snap the outline to the photo's own edges.
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255;
  const snapped = guided(gray, m, w, h, Math.max(2, Math.round(Math.max(w, h) / 64)), 1e-3);
  m.set(snapped);
  // Judge the colour from lit things that aren't people, so skin isn't
  // mistaken for a white that needs correcting.
  const neutral = whiteBalance(px, m, found ? person : null);

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const d = octx.createImageData(w, h);
  for (let i = 0; i < m.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, m[i])) * 255);
    d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v;
    d.data[i * 4 + 3] = 255;
  }
  octx.putImageData(d, 0, 0);
  small.width = small.height = 0;
  // The engine reads this with the mask: gains that turn the lit area's
  // whitest surfaces white, as the flash's daylight-coloured light would.
  out.neutral = neutral;
  return { mask: out, found };
}

// Linear-light RGB gains (green 1) that make the brightest lit surfaces
// (tablecloth, plates, a wall) neutral. Skips clipped pixels and people.
function whiteBalance(px, m, person) {
  const lin = (v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const cand = [];
  for (let i = 0; i < m.length; i++) {
    if (m[i] < 0.6 || (person && person[i] > 0.3)) continue;
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    if (Math.max(r, g, b) > 250) continue;
    cand.push([r * 0.299 + g * 0.587 + b * 0.114, i]);
  }
  if (cand.length < 50) return [1, 1, 1];
  cand.sort((a, b) => b[0] - a[0]);
  let R = 0, G = 0, B = 0;
  const n = Math.max(20, Math.round(cand.length * 0.15));
  for (const [, i] of cand.slice(0, n)) {
    R += lin(px[i * 4]);
    G += lin(px[i * 4 + 1]);
    B += lin(px[i * 4 + 2]);
  }
  const clamp = (v) => Math.min(1.7, Math.max(0.6, v));
  return [clamp(G / R), 1, clamp(G / B)];
}

// Lights the rows below y (in px), fully from a little below it and fading out
// a little above it.
function addForeground(m, w, h, y) {
  const fade = h * 0.05;
  for (let r = 0; r < h; r++) {
    const t = Math.min(1, Math.max(0, (r - (y - fade)) / (2 * fade)));
    const v = t * t * (3 - 2 * t);
    if (v <= 0) continue;
    for (let x = 0; x < w; x++) {
      const i = r * w + x;
      if (m[i] < v) m[i] = v;
    }
  }
}

function spot(w, h) {
  const m = new Float32Array(w * h);
  const a = w / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = ((x + 0.5) / w - 0.5) * Math.min(1, a);
      const dy = ((y + 0.5) / h - 0.55) / Math.max(1, a);
      const r = Math.hypot(dx, dy);
      const t = Math.min(1, Math.max(0, (r - 0.12) / 0.45));
      m[y * w + x] = 1 - t * t * (3 - 2 * t);
    }
  }
  return m;
}

// Bilinear resize of a single-channel float image.
function resize(src, sw, sh, w, h) {
  if (sw === w && sh === h) return Float32Array.from(src);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / h - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / w - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const top = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const bot = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * w + x] = top * (1 - ty) + bot * ty;
    }
  }
  return out;
}

// Guided filter (He et al.): smooths p while following the edges of guide I.
function guided(I, p, w, h, r, eps) {
  const n = w * h;
  const Ip = new Float32Array(n);
  const II = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i];
    II[i] = I[i] * I[i];
  }
  const mI = box(I, w, h, r);
  const mp = box(p, w, h, r);
  const mIp = box(Ip, w, h, r);
  const mII = box(II, w, h, r);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i];
    a[i] = (mIp[i] - mI[i] * mp[i]) / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = box(a, w, h, r);
  const mb = box(b, w, h, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

// Mean over a (2r+1)^2 window, edges clamped.
function box(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s * k;
      s += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s * k;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
