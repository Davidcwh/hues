// Video: a clip plays in the editor, graded live frame by frame, and saves as
// an MP4 with every edit but Remove, at most 1080p, with its own sound.
// Saving uses Mediabunny (vendor/), which reads and writes the file around the
// browser's own video decoder and encoder (WebCodecs).

const MEDIABUNNY = './vendor/mediabunny-1.66.5/mediabunny.min.mjs';
const MAX_SHORT = 1080; // px, the saved video's short side at most (Instagram's size)

let media = null;
// Loaded when a video opens, so saving works offline afterwards (the service
// worker keeps vendor/ files from their first use).
export function loadMedia() {
  media ||= import(MEDIABUNNY);
  return media;
}

// A video open in the editor. `still` holds the frame on screen at full size,
// with naturalWidth/naturalHeight like a decoded photo, so cropping, zooming
// and the look tiles treat it as one.
export class Clip {
  static async open(file) {
    const el = document.createElement('video');
    el.className = 'clip-el';
    el.playsInline = true;
    el.preload = 'auto';
    const url = URL.createObjectURL(file);
    el.src = url;
    // In the page, as some browsers skip decoding a video that isn't.
    document.body.append(el);
    const clip = new Clip(el, url);
    try {
      await until(el, 'loadedmetadata');
      if (!el.videoWidth || !el.videoHeight) throw new Error('This browser can’t play that video.');
      clip.size();
      // iOS loads no frames until a video has played: a moment of muted play
      // (allowed without a tap) starts it. Then the first frame is shown.
      // It stays muted until Play is tapped, so it can't be heard if iOS lets
      // that moment run on.
      el.muted = true;
      await el.play().catch(() => {});
      el.pause();
      await clip.seek(0);
    } catch (e) {
      clip.close();
      throw e;
    }
    return clip;
  }

  constructor(el, url) {
    this.el = el;
    this.url = url;
    this.onFrame = null; // a new frame is showing while playing
    this.onStill = null; // the clip stopped on a frame (paused or sought)
    this.onTime = null; // the position or play state changed
    this.stats = null; // Match colours' measurements, taken once so they don't flicker
    this.date = null;
    this.ticking = false;
    el.addEventListener('play', () => this.tick());
    el.addEventListener('pause', () => {
      this.grab();
      this.onStill?.();
      this.onTime?.();
    });
    el.addEventListener('ended', () => this.onTime?.());
    el.addEventListener('timeupdate', () => this.onTime?.());
  }

  size() {
    const { videoWidth: w, videoHeight: h } = this.el;
    this.still = document.createElement('canvas');
    this.still.width = this.still.naturalWidth = w;
    this.still.height = this.still.naturalHeight = h;
  }

  get playing() {
    return !this.el.paused && !this.el.ended;
  }

  get duration() {
    return Number.isFinite(this.el.duration) ? this.el.duration : 0;
  }

  get time() {
    return this.el.currentTime;
  }

  // Which frame is on screen (at 30 a second), for the grain's pattern.
  frame() {
    return Math.round(this.el.currentTime * 30);
  }

  toggle() {
    if (this.playing) {
      this.el.pause();
      return;
    }
    if (this.el.ended || this.el.currentTime >= this.duration - 0.05) this.el.currentTime = 0;
    this.el.muted = false;
    this.el.play().catch(() => this.onTime?.());
  }

  pause() {
    if (this.playing) this.el.pause();
  }

  async seek(t) {
    this.el.currentTime = Math.max(0, Math.min(t, this.duration || t));
    await until(this.el, 'seeked');
    this.grab();
    this.onStill?.();
    this.onTime?.();
  }

  grab() {
    if (!this.still) return;
    const ctx = this.still.getContext('2d');
    ctx.drawImage(this.el, 0, 0, this.still.width, this.still.height);
  }

  tick() {
    if (this.ticking) return;
    this.ticking = true;
    const el = this.el;
    const next = (fn) => (el.requestVideoFrameCallback ? el.requestVideoFrameCallback(fn) : requestAnimationFrame(fn));
    const step = () => {
      if (!this.playing || !this.url) {
        this.ticking = false;
        return;
      }
      this.onFrame?.();
      next(step);
    };
    next(step);
  }

  close() {
    this.onFrame = this.onStill = this.onTime = null;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.el.remove();
    URL.revokeObjectURL(this.url);
    this.url = null;
    if (this.still) this.still.width = this.still.height = 0;
  }
}

// When the video was recorded, from its own metadata, as YYYY-MM-DD.
export async function videoDate(file) {
  try {
    const mb = await loadMedia();
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const tags = await input.getMetadataTags();
    input.dispose?.();
    const d = tags.date;
    if (d instanceof Date && !Number.isNaN(d.getTime()) && d.getFullYear() > 1971) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  } catch {
    // No date: the caller falls back to the file's own.
  }
  return null;
}

// The saved video's size: everything scaled so its short side is at most
// MAX_SHORT. size(w, h, scale) gives what develop makes of a w x h frame.
export function plan(W, H, size) {
  const full = size(W, H, 1);
  const scale = Math.min(1, MAX_SHORT / Math.min(full.w, full.h));
  const got = size(W, H, scale);
  // Video encoders want even sizes.
  return { scale, width: Math.max(2, got.w & ~1), height: Math.max(2, got.h & ~1) };
}

// Re-encodes the whole video with each frame passed through develop(frame,
// n, scale), which returns a canvas. The sound is copied across as it is.
// Resolves to an MP4 blob, or null if cancelled.
export async function saveVideo(file, { size, develop, onProgress, signal }) {
  const mb = await loadMedia();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('There’s no video in that file.');
  const W = await track.getDisplayWidth();
  const H = await track.getDisplayHeight();
  const { scale, width, height } = plan(W, H, size);
  if (!(await mb.canEncodeVideo('avc', { width, height }))) throw new Error('This browser can’t make MP4 videos.');

  const src = document.createElement('canvas');
  src.width = src.naturalWidth = W;
  src.height = src.naturalHeight = H;
  const sctx = src.getContext('2d');
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  let n = 0;

  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
  const conversion = await mb.Conversion.init({
    input,
    output,
    video: {
      codec: 'avc',
      quality: mb.QUALITY_HIGH,
      // Turned upright before process(), so the frames match the preview.
      allowTransformationMetadata: false,
      processedWidth: width,
      processedHeight: height,
      // Each returned canvas is copied into a frame straight away, so one is reused.
      process: (sample) => {
        sample.draw(sctx, 0, 0, W, H);
        const c = develop(src, n++, scale);
        octx.drawImage(c, 0, 0, width, height);
        c.width = c.height = 0;
        return out;
      },
    },
  });
  if (!conversion.isValid) throw new Error('That video can’t be saved here.');
  conversion.onProgress = (f) => onProgress?.(f);
  const stop = () => conversion.cancel();
  signal?.addEventListener('abort', stop);
  try {
    await conversion.execute();
  } catch (e) {
    if (signal?.aborted) return null;
    throw e;
  } finally {
    signal?.removeEventListener('abort', stop);
    src.width = src.height = out.width = out.height = 0;
  }
  if (signal?.aborted) return null;
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

export function clock(t) {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function until(el, ev, ms = 15000) {
  return new Promise((res, rej) => {
    const done = (fn, v) => {
      clearTimeout(timer);
      el.removeEventListener(ev, ok);
      el.removeEventListener('error', bad);
      fn(v);
    };
    const ok = () => done(res);
    const bad = () => done(rej, new Error('This browser can’t play that video.'));
    const timer = setTimeout(() => done(rej, new Error('The video took too long to open.')), ms);
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}
