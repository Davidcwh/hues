// Frames (paper borders) and the orange date stamp, drawn on a 2D canvas.

export const FRAMES = [
  { id: 'none', name: 'None' },
  { id: 'instant', name: 'Instant' },
  { id: 'print', name: 'Print' },
];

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
  return { outW: w, outH: h, x: 0, y: 0 };
}

// Draws the graded photo (src, any size) into ctx at the frame geometry g,
// with the photo scaled to iw x ih, then the border details and date stamp.
export function compose(ctx, src, g, iw, ih, frame, stamp) {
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
