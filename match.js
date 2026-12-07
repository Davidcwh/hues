// Match colours: a reference photo's colours, as ten numbers, and how to move
// another photo's colours towards them. Works in OKLab (lightness L, and a, b
// for green-red and blue-yellow), where equal steps look equally different.
//
// Stats: [p5, p50, p95, spread, shadow a, b, mid a, b, highlight a, b]
// - p5, p50, p95: lightness of the darkest 5 %, the middle and the brightest 5 %
// - spread: how far colours stray from the cast (roughly, saturation)
// - the cast (average colour) in shadows, midtones and highlights
// Each photo is measured too, so the same reference adapts to every photo.

const SIZE = 160; // px on the longest side, enough for averages
const cache = new WeakMap();

// The stats of an image or canvas (cached per source).
export function colourStats(source) {
  if (cache.has(source)) return cache.get(source);
  const w0 = source.naturalWidth || source.width;
  const h0 = source.naturalHeight || source.height;
  const s = Math.min(1, SIZE / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * s));
  const h = Math.max(1, Math.round(h0 * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  c.width = c.height = 0;

  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [l, a, b] = oklab(toLin(px[i * 4] / 255), toLin(px[i * 4 + 1] / 255), toLin(px[i * 4 + 2] / 255));
    L[i] = l;
    A[i] = a;
    B[i] = b;
  }
  const sorted = Float32Array.from(L).sort();
  const at = (q) => sorted[Math.round(q * (n - 1))];
  const p5 = at(0.05);
  const p50 = at(0.5);
  const p95 = at(0.95);

  // The cast in each zone, weighted as the shader weighs it.
  const sum = [0, 0, 0, 0, 0, 0];
  const wsum = [1e-6, 1e-6, 1e-6];
  for (let i = 0; i < n; i++) {
    const z = zones(L[i], p5, p95);
    for (let k = 0; k < 3; k++) {
      sum[k * 2] += A[i] * z[k];
      sum[k * 2 + 1] += B[i] * z[k];
      wsum[k] += z[k];
    }
  }
  const cast = sum.map((v, i) => v / wsum[i >> 1]);
  let dev = 0;
  for (let i = 0; i < n; i++) {
    const z = zones(L[i], p5, p95);
    const ca = cast[0] * z[0] + cast[2] * z[1] + cast[4] * z[2];
    const cb = cast[1] * z[0] + cast[3] * z[1] + cast[5] * z[2];
    dev += (A[i] - ca) ** 2 + (B[i] - cb) ** 2;
  }
  const spread = Math.sqrt(dev / n);
  const out = [p5, p50, p95, spread, ...cast].map((v) => Math.round(v * 1e4) / 1e4);
  cache.set(source, out);
  return out;
}

// Uniforms for the engine: moving a photo with stats src towards ref.
// x, y: five points of a lightness map; k: spread scale; cast: the photo's
// three zone casts, then the reference's.
export function matchParams(src, ref) {
  const gap = 0.04;
  const x1 = clamp(src[0], 0.01, 0.9);
  const x3 = clamp(src[2], x1 + 2 * gap, 0.99);
  const x2 = clamp(src[1], x1 + gap, x3 - gap);
  const y1 = ref[0];
  const y2 = Math.max(ref[1], y1);
  const y3 = Math.max(ref[2], y2);
  const x = [0, x1, x2, x3, 1];
  const y = [clamp(y1 - x1, 0, y1), y1, y2, y3, clamp(y3 + (1 - x3), y3, 1)];
  const k = clamp(ref[3] / Math.max(src[3], 0.005), 0.4, 1.6);
  return { x, y, k, cast: [...src.slice(4, 10), ...ref.slice(4, 10)] };
}

// How much a pixel of lightness l belongs to shadows, midtones, highlights.
function zones(l, p5, p95) {
  const t = clamp((l - p5) / Math.max(p95 - p5, 0.05), 0, 1);
  const s = 1 - smooth(0, 0.5, t);
  const hi = smooth(0.5, 1, t);
  return [s, 1 - s - hi, hi];
}

function smooth(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function toLin(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function oklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
