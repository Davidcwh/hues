// Tone curve and colour mixer data, shared by the app (editing) and the
// engine (a lookup table and uniforms).

// The curve: { rgb, r, g, b }, each a list of [x, y] points from 0 to 1,
// sorted by x. A missing channel is a straight line. The RGB curve applies
// first, then each colour's own.
export const CHANNELS = [
  { id: 'rgb', name: 'RGB', css: '#f3ece3' },
  { id: 'r', name: 'Red', css: '#ff5a4e' },
  { id: 'g', name: 'Green', css: '#4fd162' },
  { id: 'b', name: 'Blue', css: '#4f8dff' },
];
export const STRAIGHT = [[0, 0], [1, 1]];

// The mixer's colours, at these hues; the engine blends between neighbours.
export const HUES = [
  { name: 'Red', deg: 0, css: '#e5483c' },
  { name: 'Orange', deg: 30, css: '#ef8a2e' },
  { name: 'Yellow', deg: 60, css: '#e9c73b' },
  { name: 'Green', deg: 120, css: '#4dbb57' },
  { name: 'Aqua', deg: 180, css: '#3cc4c4' },
  { name: 'Blue', deg: 240, css: '#3d6fe0' },
  { name: 'Purple', deg: 270, css: '#8b55d9' },
  { name: 'Magenta', deg: 300, css: '#d64fb2' },
];
// The mixer: 24 numbers, -1..1, hue, saturation and luminance for each colour.

export function isStraight(pts) {
  return !pts || (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1);
}

export function curveIsFlat(curve) {
  return !curve || CHANNELS.every((c) => isStraight(curve[c.id]));
}

export function mixerIsFlat(hsl) {
  return !hsl || hsl.every((v) => !v);
}

// A smooth curve through the points that never overshoots between them
// (monotone cubic, Fritsch-Carlson). Flat beyond the end points.
export function spline(pts) {
  if (isStraight(pts)) return (x) => x;
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// The curve as a size x 1 RGBA table: each channel's output for input i / (size - 1).
export function curveTable(curve, size = 256) {
  const master = spline(curve?.rgb);
  const ch = ['r', 'g', 'b'].map((k) => spline(curve?.[k]));
  const out = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const m = clamp01(master(i / (size - 1)));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = clamp01(ch[c](m));
    out[i * 4 + 3] = 1;
  }
  return out;
}

function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}
