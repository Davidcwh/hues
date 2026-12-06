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

// Returns { mask, found }: mask is a canvas (white = person) at most SIZE px
// on its longest side, with the photo's shape. With nobody found, the mask is
// a soft spot in the middle, as a flash lights whatever is closest.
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
  for (const v of person) if (v > 0.5) count++;
  const found = count / person.length >= FOUND_MIN;
  let m;
  if (found) {
    // Snap the model's coarse outline to the photo's own edges.
    const px = ctx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255;
    m = guided(gray, person, w, h, Math.max(2, Math.round(Math.max(w, h) / 64)), 1e-3);
  } else {
    m = spot(w, h);
  }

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
  return { mask: out, found };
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
