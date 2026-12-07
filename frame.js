// Frames (paper borders, film edges, a slide mount) and the orange date
// stamp, drawn on a 2D canvas.

export const FRAMES = [
  { id: 'none', name: 'None' },
  { id: 'instant', name: 'Instant' },
  { id: 'print', name: 'Print' },
  { id: '35mm', name: '35 mm' },
  { id: 'medium', name: 'Medium format' },
  { id: 'slide', name: 'Slide' },
];
// Frames shaped for a 3:2 photo; choosing one crops the photo to 3:2.
export const THREE_TWO = ['35mm', 'slide'];

const FILM = '#0e0c0b'; // the film's black edge
const EDGE_INK = '#e9a440'; // edge printing
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

// What a film edge prints: the look's speed and a frame number from the photo's seed.
export function filmInfo(look, seed) {
  const m = (look?.name || '').match(/(\d{2,4})[A-Z]?$/);
  const speed = m ? m[1] : '400';
  return { speed, n: 1 + ((seed >>> 0) % 36) };
}

const PAPER = { instant: '#f1eee6', print: '#faf8f3' };

// Where the photo (w x h) sits inside the framed output.
export function frameGeom(type, w, h) {
  const m = Math.min(w, h);
  if (type === 'instant') {
    const s = Math.round(m * 0.06);
    const b = Math.round(m * 0.24);
    return { outW: w + 2 * s, outH: h + s + b, x: s, y: s };
  }
  if (type === 'print') {
    const s = Math.round(m * 0.04);
    return { outW: w + 2 * s, outH: h + 2 * s, x: s, y: s };
  }
  if (type === '35mm') {
    // A 36 x 24 mm frame on 35 mm film: 5.5 mm of edge with sprocket holes
    // along the long sides, 2 mm to the next frame on the short ones.
    const u = m / 24;
    const along = Math.round(2 * u);
    const across = Math.round(5.5 * u);
    return w >= h
      ? { outW: w + 2 * along, outH: h + 2 * across, x: along, y: across }
      : { outW: w + 2 * across, outH: h + 2 * along, x: across, y: along };
  }
  if (type === 'medium') {
    const b = Math.round((m / 56) * 3.2);
    return { outW: w + 2 * b, outH: h + 2 * b, x: b, y: b };
  }
  if (type === 'slide') {
    // A 50 mm square mount with a 34 mm wide window.
    const side = Math.round((Math.max(w, h) / 34) * 50);
    return { outW: side, outH: side, x: Math.round((side - w) / 2), y: Math.round((side - h) / 2) };
  }
  return { outW: w, outH: h, x: 0, y: 0 };
}

// Draws the graded photo (src, any size) into ctx at the frame geometry g,
// with the photo scaled to iw x ih, then the border details and date stamp.
// info: filmInfo(), for the film edges' printing.
export function compose(ctx, src, g, iw, ih, frame, stamp, info = { speed: '400', n: 1 }) {
  if (frame === '35mm' || frame === 'medium' || frame === 'slide') {
    ctx.save();
    if (frame === '35mm') film35(ctx, src, g, iw, ih, info);
    else if (frame === 'medium') medium(ctx, src, g, iw, ih, info);
    else slide(ctx, src, g, iw, ih, info);
    if (stamp) drawDateStamp(ctx, stamp, g.x, g.y, iw, ih);
    ctx.restore();
    return;
  }
  ctx.save();
  if (frame !== 'none') {
    ctx.fillStyle = PAPER[frame];
    ctx.fillRect(0, 0, g.outW, g.outH);
    const grad = ctx.createLinearGradient(0, 0, 0, g.outH);
    grad.addColorStop(0, 'rgba(255,255,255,0.25)');
    grad.addColorStop(1, 'rgba(120,100,80,0.08)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, g.outW, g.outH);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, src.height, g.x, g.y, iw, ih);
  if (frame !== 'none') {
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = Math.max(1, Math.min(iw, ih) * 0.0015);
    ctx.strokeRect(g.x, g.y, iw, ih);
  }
  if (stamp) drawDateStamp(ctx, stamp, g.x, g.y, iw, ih);
  ctx.restore();
}

function photo(ctx, src, g, iw, ih, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(g.x, g.y, iw, ih, radius);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, src.height, g.x, g.y, iw, ih);
  ctx.restore();
}

// 35 mm negative strip: black edges, light through the sprocket holes, and
// amber edge printing. Drawn lying down; a portrait photo turns the strip.
function film35(ctx, src, g, iw, ih, info) {
  const land = iw >= ih;
  const u = Math.min(iw, ih) / 24;
  ctx.fillStyle = FILM;
  ctx.fillRect(0, 0, g.outW, g.outH);
  photo(ctx, src, g, iw, ih, 0.35 * u);
  ctx.save();
  if (!land) {
    ctx.translate(g.outW, 0);
    ctx.rotate(Math.PI / 2);
  }
  const SW = land ? g.outW : g.outH; // along the strip
  const SH = land ? g.outH : g.outW; // across it
  const holeW = 2.79 * u;
  const holeH = 1.98 * u;
  const pitch = 4.75 * u;
  const lit = ctx.createLinearGradient(0, 0, 0, SH);
  lit.addColorStop(0, '#f6f1e6');
  lit.addColorStop(1, '#e9e2d3');
  ctx.fillStyle = lit;
  ctx.beginPath();
  for (let k = -Math.ceil(SW / pitch); k <= Math.ceil(SW / pitch); k++) {
    const x = SW / 2 + (k + 0.5) * pitch - holeW / 2;
    if (x + holeW < 0 || x > SW) continue;
    ctx.roundRect(x, 2.01 * u, holeW, holeH, 0.45 * u);
    ctx.roundRect(x, SH - 2.01 * u - holeH, holeW, holeH, 0.45 * u);
  }
  ctx.fill();
  ctx.fillStyle = EDGE_INK;
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${1.15 * u}px ${FONT}`;
  const top = 1.02 * u;
  const bottom = SH - 1.02 * u;
  ctx.fillText(`HUES ${info.speed}`, SW * 0.14, top);
  ctx.fillText(`HUES ${info.speed}`, SW * 0.64, top);
  ctx.fillText(`${info.n}`, SW * 0.3, bottom);
  ctx.fillText(`\u25B8 ${info.n}A`, SW * 0.62, bottom);
  ctx.restore();
}

// 120 film negative in a filed-out carrier: a black edge with a rough inside.
function medium(ctx, src, g, iw, ih, info) {
  const u = Math.min(iw, ih) / 56;
  photo(ctx, src, g, iw, ih, 0);
  const rnd = random(info.n * 7919);
  const ph = [rnd() * 6.3, rnd() * 6.3, rnd() * 6.3];
  // Distance (in u) the black reaches into the photo at a point along the edge.
  const bite = (t) => 0.2 + 0.28 * (1 + Math.sin(t * 0.21 + ph[0])) * 0.5 + 0.22 * (1 + Math.sin(t * 0.67 + ph[1])) * 0.5 + 0.12 * rnd();
  const step = 0.5 * u;
  const pts = [];
  const edge = (x0, y0, x1, y1, nx, ny) => {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(2, Math.round(len / step));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const d = bite(pts.length) * u;
      pts.push([x0 + (x1 - x0) * t + nx * d, y0 + (y1 - y0) * t + ny * d]);
    }
  };
  const { x, y } = g;
  edge(x, y, x + iw, y, 0, 1);
  edge(x + iw, y, x + iw, y + ih, -1, 0);
  edge(x + iw, y + ih, x, y + ih, 0, -1);
  edge(x, y + ih, x, y, 1, 0);
  ctx.fillStyle = FILM;
  ctx.beginPath();
  ctx.rect(0, 0, g.outW, g.outH);
  pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.fillStyle = EDGE_INK;
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${1.3 * u}px ${FONT}`;
  const by = g.y + ih + g.y / 2;
  ctx.fillText(`HUES ${info.speed}`, g.x + iw * 0.06, by);
  ctx.fillText(`\u25B8 ${info.n}`, g.x + iw * 0.7, by);
}

// A slide in a pale plastic mount, with a bevel round the window.
function slide(ctx, src, g, iw, ih, info) {
  const u = Math.max(iw, ih) / 34;
  const face = ctx.createLinearGradient(0, 0, g.outW, g.outH);
  face.addColorStop(0, '#f0ece3');
  face.addColorStop(1, '#ddd8cc');
  ctx.fillStyle = face;
  ctx.fillRect(0, 0, g.outW, g.outH);
  // A raised rim just inside the mount's edge.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 0.3 * u;
  ctx.strokeRect(1.6 * u, 1.6 * u, g.outW - 3.2 * u, g.outH - 3.2 * u);
  ctx.strokeStyle = 'rgba(90, 80, 60, 0.18)';
  ctx.strokeRect(1.9 * u, 1.9 * u, g.outW - 3.8 * u, g.outH - 3.8 * u);
  photo(ctx, src, g, iw, ih, 0.7 * u);
  ctx.lineWidth = 0.35 * u;
  ctx.strokeStyle = 'rgba(40, 30, 20, 0.45)';
  ctx.beginPath();
  ctx.roundRect(g.x, g.y, iw, ih, 0.7 * u);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.lineWidth = 0.25 * u;
  ctx.beginPath();
  ctx.roundRect(g.x - 0.45 * u, g.y - 0.45 * u, iw + 0.9 * u, ih + 0.9 * u, 1.1 * u);
  ctx.stroke();
  ctx.fillStyle = '#8f887c';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${1.7 * u}px ${FONT}`;
  ctx.fillText(`HUES ${info.speed}`, g.outW / 2, g.y / 2);
  ctx.font = `500 ${1.5 * u}px ${FONT}`;
  ctx.fillText(String(info.n).padStart(2, '0'), g.outW / 2, g.y + ih + (g.outH - g.y - ih) / 2);
}

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Seven-segment digits: segments a b c d e f g.
const DIGITS = {
  0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc',
  5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg',
};

// date: 'YYYY-MM-DD'. Drawn as  'YY MM DD  in the photo's bottom-right corner.
export function drawDateStamp(ctx, date, x, y, iw, ih) {
  const [yyyy, mm, dd] = date.split('-');
  if (!dd) return;
  const groups = [yyyy.slice(2), mm, dd];
  const m = Math.min(iw, ih);
  const h = m * 0.034;
  const w = h * 0.52;
  const t = h * 0.13;
  const adv = w + t * 2.6;
  const gap = adv * 0.55;
  const apos = t * 2.5;
  const total = apos + 6 * adv - t * 2.6 + 2 * gap;
  const margin = m * 0.05;
  const x0 = x + iw - margin - total;
  const y0 = y + ih - margin - h;

  const strokes = [];
  strokes.push([[x0 + t * 1.6, y0 - h * 0.02], [x0 + t * 0.9, y0 + h * 0.22]]);
  let cx = x0 + apos;
  for (const [gi, grp] of groups.entries()) {
    for (const ch of grp) {
      for (const s of DIGITS[ch] || '') strokes.push(segment(s, cx, y0, w, h, t));
      cx += adv;
    }
    if (gi < groups.length - 1) cx += gap;
  }

  ctx.save();
  // Slight italic slant, anchored at the stamp's baseline.
  ctx.translate(0, y0 + h);
  ctx.transform(1, 0, -0.1, 1, 0, 0);
  ctx.translate(0, -(y0 + h));
  ctx.lineCap = 'round';
  ctx.globalCompositeOperation = 'screen';
  const pass = (color, lw, blur, shadow) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.shadowColor = shadow;
    ctx.shadowBlur = blur;
    ctx.beginPath();
    for (const [[ax, ay], [bx, by]] of strokes) {
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
  };
  pass('rgba(255,96,24,0.85)', t * 1.2, h * 0.6, 'rgba(255,70,10,1)');
  pass('rgba(255,150,60,0.95)', t, h * 0.25, 'rgba(255,90,20,0.9)');
  pass('rgba(255,214,150,0.9)', t * 0.45, 0, 'transparent');
  ctx.restore();
}

function segment(s, x, y, w, h, t) {
  const g = t * 0.75;
  const m = y + h / 2;
  switch (s) {
    case 'a': return [[x + g, y], [x + w - g, y]];
    case 'b': return [[x + w, y + g], [x + w, m - g]];
    case 'c': return [[x + w, m + g], [x + w, y + h - g]];
    case 'd': return [[x + g, y + h], [x + w - g, y + h]];
    case 'e': return [[x, m + g], [x, y + h - g]];
    case 'f': return [[x, y + g], [x, m - g]];
    default: return [[x + g, m], [x + w - g, m]];
  }
}
