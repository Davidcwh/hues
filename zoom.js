// Touch gestures on the photo: pinch to zoom, drag to move around while
// zoomed, double-tap to zoom in or back out, and hold (at normal size) to see
// the original. It only tracks where the photo sits; app.js draws it.
// While painting is on (the Remove tool, the crop box), one finger paints
// instead and two fingers still pinch and move the photo, unless locked.
// At normal size, a sideways drag swipes to the next or previous photo.

const DOUBLE_TAP_MS = 300;
const TAP_SLOP = 10; // px a finger may move and still count as a tap
const HOLD_DELAY_MS = 150; // so a pinch or double-tap doesn't flash the original

export class Viewport {
  // base(): the photo's box inside the stage at normal size, {x, y, w, h} in CSS px.
  // maxZoom(): the largest useful zoom for the current photo.
  // paint: { active(), start(p), move(p), end(), cancel() }, p in stage CSS px.
  // locked(): true while zooming, panning and hold-to-compare are off.
  // swipe: { can(), move(dx), end(dx, v), cancel() }, dx in CSS px, v in px/ms.
  constructor(stage, { base, maxZoom, onChange, onHold, onSettle, paint, locked, swipe }) {
    this.stage = stage;
    this.base = base;
    this.maxZoom = maxZoom;
    this.onChange = onChange;
    this.onHold = onHold;
    this.onSettle = onSettle;
    this.paint = paint;
    this.swipe = swipe;
    this.swiping = null; // { x0, x, t, v } while a swipe is under way
    this.locked = locked || (() => false);
    this.painting = false;
    this.z = 1;
    this.ox = 0;
    this.oy = 0;
    this.pts = new Map();
    this.pinch = null;
    this.pan = null;
    this.holding = false;
    this.lastTap = null;
    this.down = null;

    stage.addEventListener('pointerdown', (e) => this.start(e));
    stage.addEventListener('pointermove', (e) => this.move(e));
    for (const ev of ['pointerup', 'pointercancel']) stage.addEventListener(ev, (e) => this.end(e));
    // Safari's own pinch would zoom the whole page.
    stage.addEventListener('gesturestart', (e) => e.preventDefault());
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get zoomed() {
    return this.z > 1.001;
  }

  // The photo box as shown now, in stage CSS px.
  get rect() {
    const b = this.base();
    return { x: this.ox, y: this.oy, w: b.w * this.z, h: b.h * this.z };
  }

  reset() {
    this.z = 1;
    const b = this.base();
    this.ox = b.x;
    this.oy = b.y;
    this.pinch = this.pan = null;
    clearTimeout(this.holdTimer);
    this.setHold(false);
  }

  // Zooms to z, keeping the photo point under (px, py) where it is.
  zoomAt(z, px, py) {
    const b = this.base();
    z = Math.min(Math.max(z, 1), this.maxZoom());
    this.ox = px - (px - this.ox) * (z / this.z);
    this.oy = py - (py - this.oy) * (z / this.z);
    this.z = z;
    if (z <= 1.001) {
      this.z = 1;
      this.ox = b.x;
      this.oy = b.y;
    }
    this.clamp();
  }

  clamp() {
    const b = this.base();
    const sw = this.stage.clientWidth;
    const sh = this.stage.clientHeight;
    const w = b.w * this.z;
    const h = b.h * this.z;
    this.ox = w <= sw ? (sw - w) / 2 : Math.min(0, Math.max(sw - w, this.ox));
    this.oy = h <= sh ? (sh - h) / 2 : Math.min(0, Math.max(sh - h, this.oy));
    if (!this.zoomed) {
      this.ox = b.x;
      this.oy = b.y;
    }
  }

  local(e) {
    const r = this.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  setHold(on) {
    if (this.holding === on) return;
    this.holding = on;
    this.onHold(on);
  }

  start(e) {
    if (e.target.closest('button')) return;
    try {
      this.stage.setPointerCapture(e.pointerId);
    } catch {
      // Not every pointer can be captured; the gesture still works without it.
    }
    const p = this.local(e);
    this.pts.set(e.pointerId, p);
    if (this.pts.size === 1 && this.paint?.active()) {
      this.painting = true;
      this.down = null;
      this.paint.start(p);
    } else if (this.locked()) {
      // A second finger only ends the drag.
      if (this.painting) {
        this.painting = false;
        this.paint.cancel();
      }
    } else if (this.pts.size === 1) {
      this.down = { ...p, t: e.timeStamp, moved: false };
      if (this.zoomed) this.pan = { ...p };
      else this.holdTimer = setTimeout(() => this.setHold(true), HOLD_DELAY_MS);
    } else if (this.pts.size === 2) {
      if (this.swiping) {
        this.swiping = null;
        this.swipe.cancel();
      }
      // A second finger turns a stroke into a pinch.
      if (this.painting) {
        this.painting = false;
        this.paint.cancel();
      }
      clearTimeout(this.holdTimer);
      this.setHold(false);
      this.down = null;
      this.pan = null;
      const [a, b] = [...this.pts.values()];
      this.pinch = { d: dist(a, b), z: this.z, mid: mid(a, b) };
    }
  }

  move(e) {
    if (!this.pts.has(e.pointerId)) return;
    const p = this.local(e);
    this.pts.set(e.pointerId, p);
    if (this.down && Math.hypot(p.x - this.down.x, p.y - this.down.y) > TAP_SLOP) this.down.moved = true;
    if (this.painting) {
      this.paint.move(p);
    } else if (this.swiping) {
      const s = this.swiping;
      const dt = Math.max(1, e.timeStamp - s.t);
      s.v = 0.6 * ((p.x - s.x) / dt) + 0.4 * s.v; // smoothed, for a flick
      s.x = p.x;
      s.t = e.timeStamp;
      this.swipe.move(p.x - s.x0);
    } else if (this.startsSwipe(p)) {
      clearTimeout(this.holdTimer);
      this.setHold(false);
      this.swiping = { x0: this.down.x, x: p.x, t: e.timeStamp, v: 0 };
      this.swipe.move(p.x - this.down.x);
    } else if (this.pinch && this.pts.size >= 2) {
      const [a, b] = [...this.pts.values()];
      const m = mid(a, b);
      // Move with the fingers, then zoom about their midpoint.
      this.ox += m.x - this.pinch.mid.x;
      this.oy += m.y - this.pinch.mid.y;
      this.pinch.mid = m;
      this.zoomAt(this.pinch.z * (dist(a, b) / this.pinch.d), m.x, m.y);
      this.onChange();
    } else if (this.pan && this.pts.size === 1) {
      this.ox += p.x - this.pan.x;
      this.oy += p.y - this.pan.y;
      this.pan = { ...p };
      this.clamp();
      this.onChange();
    }
  }

  // One finger, at normal size, moving more sideways than up or down.
  startsSwipe(p) {
    if (!this.swipe || !this.down || this.pan || this.pinch || this.pts.size !== 1 || this.zoomed) return false;
    const dx = p.x - this.down.x;
    const dy = p.y - this.down.y;
    return Math.abs(dx) > TAP_SLOP && Math.abs(dx) > Math.abs(dy) * 1.2 && this.swipe.can();
  }

  end(e) {
    if (!this.pts.has(e.pointerId)) return;
    const p = this.local(e);
    this.pts.delete(e.pointerId);
    if (this.swiping) {
      const s = this.swiping;
      this.swiping = null;
      this.down = null;
      clearTimeout(this.holdTimer);
      this.setHold(false);
      // A finger lifted after a pause isn't a flick.
      const v = e.timeStamp - s.t > 80 ? 0 : s.v;
      if (e.type === 'pointerup') this.swipe.end(p.x - s.x0, v);
      else this.swipe.cancel();
      return;
    }
    if (this.painting) {
      this.painting = false;
      if (e.type === 'pointerup') this.paint.end();
      else this.paint.cancel();
      return;
    }
    if (this.locked()) {
      if (!this.pts.size) this.down = null;
      return;
    }
    if (this.pts.size === 1) {
      // One finger left after a pinch: carry on as a drag.
      this.pinch = null;
      const [q] = [...this.pts.values()];
      this.pan = this.zoomed ? { ...q } : null;
      return;
    }
    if (this.pts.size > 0) return;
    clearTimeout(this.holdTimer);
    this.setHold(false);
    this.pinch = this.pan = null;

    const tap = this.down && !this.down.moved && e.type === 'pointerup' && e.timeStamp - this.down.t < 250;
    this.down = null;
    if (tap) {
      const last = this.lastTap;
      if (last && e.timeStamp - last.t < DOUBLE_TAP_MS && Math.hypot(p.x - last.x, p.y - last.y) < 30) {
        this.lastTap = null;
        if (this.zoomed) this.zoomAt(1, p.x, p.y);
        else this.zoomAt(Math.min(2.5, this.maxZoom()), p.x, p.y);
        this.onChange();
      } else {
        this.lastTap = { ...p, t: e.timeStamp };
      }
    }
    this.onSettle();
  }
}

function dist(a, b) {
  return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
