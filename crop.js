// Crop: rotate by quarter turns, straighten, fix perspective and crop to a box.
// Nothing is cut from the photo: a crop is a few numbers, and the engine reads
// the photo through them.
//
// The photo (W x H px, top-left origin) is placed on a "plane", centred on 0, 0:
// quarter turns, then perspective, then straightening. The crop box is an
// upright rectangle on that plane, in the photo's own pixel units, and always
// lies inside the turned photo, so no blank corners show.

export const ASPECTS = [
  { id: 'original', name: 'Original' },
  { id: 'free', name: 'Free' },
  { id: '1:1', name: '1:1' },
  { id: '4:5', name: '4:5' },
  { id: '5:4', name: '5:4' },
  { id: '3:2', name: '3:2' },
  { id: '2:3', name: '2:3' },
  { id: '16:9', name: '16:9' },
  { id: '9:16', name: '9:16' },
];

// { rot: quarter turns 0..3, angle: degrees, pv, ph: perspective -1..1,
//   aspect: one of ASPECTS, rect: {x, y, w, h} on the plane, or null for the
//   largest box that fits }
export const NONE = Object.freeze({ rot: 0, angle: 0, pv: 0, ph: 0, aspect: 'original', rect: null });
const KEYSTONE = 0.3; // how far the perspective sliders tilt an edge at ±1

export function isNone(c) {
  return !c || (!c.rot && !c.angle && !c.pv && !c.ph && c.aspect === 'original' && !c.rect);
}

// Everything about crop c on a W x H photo.
export function solve(c, W, H) {
  c = c || NONE;
  const M = planeMatrix(c, W, H);
  const Minv = inverse(M);
  const quad = [[0, 0], [W, 0], [W, H], [0, H]].map((p) => apply(M, p));
  const turned = c.rot % 2 ? H / W : W / H;
  const ratio = aspectRatio(c.aspect, turned);
  const upright = !c.angle && !c.pv && !c.ph;
  const rect = c.rect || (upright ? fitUpright(W, H, c.rot, ratio) : fitRect(quad, ratio));
  const xs = quad.map((q) => q[0]);
  const ys = quad.map((q) => q[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  return { c, W, H, M, Minv, quad, rect, box, ratio, locked: c.aspect !== 'free', none: isNone(c) };
}

export function aspectRatio(aspect, turned) {
  if (aspect === 'original' || aspect === 'free') return turned;
  const [a, b] = aspect.split(':').map(Number);
  return a / b;
}

// The same shape turned a quarter: 4:5 becomes 5:4.
export function turnAspect(aspect) {
  if (aspect === 'original' || aspect === 'free') return aspect;
  const [a, b] = aspect.split(':');
  return `${b}:${a}`;
}

function planeMatrix(c, W, H) {
  let m = translate(-W / 2, -H / 2);
  m = mul(rotate((c.rot || 0) * 90), m);
  const w = (c.rot || 0) % 2 ? H : W;
  const h = (c.rot || 0) % 2 ? W : H;
  if (c.pv || c.ph) {
    // Vertical: widen the top and narrow the bottom (or the other way round),
    // as when straightening buildings shot from below. Horizontal likewise.
    const top = (w / 2) * (1 + KEYSTONE * (c.pv || 0));
    const bottom = (w / 2) * (1 - KEYSTONE * (c.pv || 0));
    const left = (h / 2) * (1 + KEYSTONE * (c.ph || 0));
    const right = (h / 2) * (1 - KEYSTONE * (c.ph || 0));
    const from = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
    const to = [[-top, -left], [top, -right], [bottom, right], [-bottom, left]];
    m = mul(quadToQuad(from, to), m);
  }
  if (c.angle) m = mul(rotate(c.angle), m);
  return m;
}

// With no straightening or perspective the photo is an upright box itself.
function fitUpright(W, H, rot, ratio) {
  const w0 = rot % 2 ? H : W;
  const h0 = rot % 2 ? W : H;
  const w = Math.min(w0, h0 * ratio);
  const h = w / ratio;
  return { x: -w / 2, y: -h / 2, w, h };
}

// The largest box of the given width / height ratio, centred on 0, 0, inside quad.
export function fitRect(quad, ratio) {
  let lo = 0;
  let hi = Math.max(...quad.flat().map(Math.abs)) * 2;
  for (let i = 0; i < 40; i++) {
    const h = (lo + hi) / 2;
    if (inside(quad, { x: (-h * ratio) / 2, y: -h / 2, w: h * ratio, h })) lo = h;
    else hi = h;
  }
  const h = lo * 0.9995; // a hair inside, so the edges never touch blank
  return { x: (-h * ratio) / 2, y: -h / 2, w: h * ratio, h };
}

// Whether rect lies inside the convex quad.
export function inside(quad, r) {
  const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b] = [quad[i], quad[(i + 1) % 4]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sign = Math.sign(area);
  const tol = 1e-7 * Math.abs(area);
  for (let i = 0; i < 4; i++) {
    const [a, b] = [quad[i], quad[(i + 1) % 4]];
    for (const p of pts) {
      const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
      if (cross * sign < -tol) return false;
    }
  }
  return true;
}

// Moves from rect a (inside) towards rect b as far as stays inside quad.
export function towards(quad, a, b) {
  if (inside(quad, b)) return b;
  const at = (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t });
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const t = (lo + hi) / 2;
    if (inside(quad, at(t))) lo = t;
    else hi = t;
  }
  return at(lo);
}

// 3 x 3 matrix (row-major) taking the point (u, v), 0..1 across `view` (a
// rect on the plane), to 0..1 across `region` (the part of the photo, in
// photo px, that the engine's texture holds).
export function uvMap(s, view, region) {
  const fromView = [view.w, 0, view.x, 0, view.h, view.y, 0, 0, 1];
  const toRegion = [1 / region.w, 0, -region.x / region.w, 0, 1 / region.h, -region.y / region.h, 0, 0, 1];
  return mul(toRegion, mul(s.Minv, fromView));
}

// The part of the photo (whole px) under view.
export function sourceBox(s, view) {
  const pts = [[view.x, view.y], [view.x + view.w, view.y], [view.x + view.w, view.y + view.h], [view.x, view.y + view.h]]
    .map((p) => apply(s.Minv, p));
  const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))));
  const x1 = Math.min(s.W, Math.ceil(Math.max(...pts.map((p) => p[0]))));
  const y1 = Math.min(s.H, Math.ceil(Math.max(...pts.map((p) => p[1]))));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

// The photo px under (u, v), 0..1 across view.
export function toSource(s, view, u, v) {
  const [x, y] = apply(s.Minv, [view.x + u * view.w, view.y + v * view.h]);
  return { x, y };
}

// ---------- 3 x 3 matrices, row-major ----------

function apply(m, [x, y]) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

function mul(a, b) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  }
  return r;
}

function inverse(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}

function translate(x, y) {
  return [1, 0, x, 0, 1, y, 0, 0, 1];
}

function rotate(deg) {
  const r = (deg * Math.PI) / 180;
  const cs = Math.cos(r);
  const sn = Math.sin(r);
  return [cs, -sn, 0, sn, cs, 0, 0, 0, 1];
}

// The unit square onto quad q (Heckbert's projective mapping).
function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  }
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

function quadToQuad(from, to) {
  return mul(squareToQuad(to), inverse(squareToQuad(from)));
}
