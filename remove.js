// Remove: fills in a painted area with LaMa (Apache-2.0), run on the phone's CPU
// by ONNX Runtime Web (MIT). Both are served from this site (models/, vendor/)
// and kept by the service worker after the first use.
//
// The GPU (WebGPU) path crashed Safari on the iPhone, so this uses the CPU only.
// With cross-origin isolation (sw.js adds the headers) it uses several cores:
// about 8 s per removal on an iPhone, 12 s on one core.

const ORT_DIR = new URL('vendor/ort-1.31.1/', document.baseURI).href;
const MODEL_URL = new URL('models/lama-int4-int8-r4.onnx', document.baseURI).href;
const MODEL_BYTES = 36931151;
export const SIZE = 512; // the model works on 512 × 512 pixels

let loading = null; // Promise of { ort, session }

// Downloads (the first time) and prepares the model. onStep(text) reports progress.
export function prepare(onStep) {
  if (!loading) {
    loading = load(onStep).catch((e) => {
      loading = null; // let the next try start again
      throw e;
    });
  }
  return loading;
}

export const isReady = () => Boolean(loaded);
let loaded = null;

async function load(onStep) {
  onStep('Getting Remove ready…');
  const ort = await import(`${ORT_DIR}ort.wasm.min.mjs`);
  ort.env.wasm.wasmPaths = ORT_DIR;
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 6)) : 1;

  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`The Remove model didn't download (${res.status}).`);
  // Not content-length: GitHub Pages gzips the file, so that's the smaller, compressed size.
  const total = MODEL_BYTES;
  let buf = new Uint8Array(total);
  const reader = res.body.getReader();
  let got = 0;
  let shown = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > buf.length) {
      const bigger = new Uint8Array(Math.ceil(Math.max(got + value.length, buf.length * 1.25)));
      bigger.set(buf.subarray(0, got));
      buf = bigger;
    }
    buf.set(value, got);
    got += value.length;
    // Coming from the service worker's cache it's instant; only a real download shows progress.
    if (got - shown > 2e6) {
      shown = got;
      onStep(`Downloading Remove (once): ${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB`);
    }
  }
  onStep('Getting Remove ready (about 10 s)…');
  await nextFrame();
  const session = await ort.InferenceSession.create(buf.subarray(0, got), { executionProviders: ['wasm'] });
  loaded = { ort, session };
  return loaded;
}

// image: SIZE × SIZE canvas of the area; hole: Uint8Array(SIZE²), 1 = fill.
// Returns a SIZE × SIZE canvas with the model's picture of the whole area.
export async function inpaint(image, hole) {
  const { ort, session } = await prepare(() => {});
  const N = SIZE * SIZE;
  const px = image.getContext('2d').getImageData(0, 0, SIZE, SIZE).data;
  const rgb = new Float32Array(3 * N);
  const mask = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    rgb[i] = px[i * 4] / 255;
    rgb[N + i] = px[i * 4 + 1] / 255;
    rgb[2 * N + i] = px[i * 4 + 2] / 255;
    mask[i] = hole[i];
  }
  const out = await session.run({
    image: new ort.Tensor('float32', rgb, [1, 3, SIZE, SIZE]),
    mask: new ort.Tensor('float32', mask, [1, 1, SIZE, SIZE]),
  });
  const d = out.output.data; // already 0..255
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const g = c.getContext('2d');
  const im = g.createImageData(SIZE, SIZE);
  for (let i = 0; i < N; i++) {
    im.data[i * 4] = d[i];
    im.data[i * 4 + 1] = d[N + i];
    im.data[i * 4 + 2] = d[2 * N + i];
    im.data[i * 4 + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  return c;
}

function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
}
