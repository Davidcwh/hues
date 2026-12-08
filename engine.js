// WebGL2 image pipeline: halation mask and local brightness -> blur ->
// look grade (or match colours) -> the user's own edits (mixer, curve) -> vignette, leaks, dust + grain.

import { curveTable, curveIsFlat, mixerIsFlat } from './tone.js';
import { matchParams } from './match.js';

const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// Crop: uGeo takes a point of the output (0..1, top-left origin) to the point
// of the source texture to read.
const GEO = `
uniform mat3 uGeo;
vec2 srcUv(vec2 uv) {
  vec3 p = uGeo * vec3(uv.x, 1.0 - uv.y, 1.0);
  vec2 t = p.xy / p.z;
  return vec2(t.x, 1.0 - t.y);
}
`;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// Red: bright areas of the source, for halation. Green: its brightness,
// which the blur turns into the local average used by Clarity, Highlights
// and Shadows.
const FS_EXTRACT = COMMON + GEO + `
uniform sampler2D uSrc;
uniform float uLod;
uniform float uEv;
void main() {
  vec3 c = textureLod(uSrc, srcUv(vUv), uLod).rgb;
  vec3 lin = toLin(c) * exp2(uEv);
  float l = luma(toSrgb(min(lin, vec3(4.0))));
  float m = smoothstep(0.72, 1.0, l);
  outColor = vec4(m, min(l, 1.0), 0.0, 1.0);
}`;

// Separable 9-tap gaussian (5 bilinear fetches).
const FS_BLUR = COMMON + `
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  vec3 s = texture(uTex, vUv).rgb * 0.2270270270;
  s += texture(uTex, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  s += texture(uTex, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  s += texture(uTex, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  s += texture(uTex, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  outColor = vec4(s, 1.0);
}`;

const FS_FINAL = COMMON + GEO + `
uniform sampler2D uSrc;
uniform float uOutside, uPlain;
uniform sampler2D uHalo;
uniform vec2 uRes;
uniform float uEv, uUserEv;
uniform vec3 uWb, uUserWb;
uniform mat3 uMix;
uniform float uMono;
uniform vec3 uMonoW;
uniform float uContrast, uShoulder, uFade, uWhite, uSat, uGreenMute;
uniform vec3 uShadowTint, uMidTint, uHighTint;
uniform float uStrength, uHal, uVig, uGrain, uGrainSize, uGrainFloor;
uniform uint uSeed;
// The user's edits (Edit tab), each -1..1 except fade and sharpen (0..1).
uniform float uUserCon, uHi, uSh, uWh, uBl, uVib, uUserSat, uClar, uUserFade, uSharp, uSharpR;
// Light leaks: two glows, each { edge 0..3 (top, right, bottom, left), place
// along it 0..1, width, reach } and { warmth 0..1, strength }. Dust: specks
// and a few scratches.
uniform float uLeak, uDust;
uniform vec4 uLeakA[2];
uniform vec2 uLeakB[2];
// Tone curve as a 256 x 1 table; colour mixer as hue, saturation and
// luminance shifts for 8 colours.
uniform sampler2D uCurve;
uniform float uCurveOn, uHslOn;
uniform vec3 uHsl[8];
// Match colours (match.js): a lightness map through five points, and colours
// moved from this photo's casts to the reference's, their spread scaled by uMatchK.
uniform float uMatchOn, uMatchK;
uniform float uMatchX[5], uMatchY[5];
uniform vec2 uMatchCast[6];

vec3 lin2lab(vec3 c) {
  vec3 lms = pow(max(mat3(0.4122214708, 0.2119034982, 0.0883024619,
                          0.5363325363, 0.6806995451, 0.2817188376,
                          0.0514459929, 0.1073969566, 0.6299787005) * c, 0.0), vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371,
              0.7936177850, -2.4285922050, 0.7827717662,
              -0.0040720468, 0.4505937099, -0.8086757660) * lms;
}
vec3 lab2lin(vec3 c) {
  vec3 lms = mat3(1.0, 1.0, 1.0,
                  0.3963377774, -0.1055613458, -0.0894841775,
                  0.2158037573, -0.0638541728, -1.2914855480) * c;
  lms = lms * lms * lms;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863,
              -3.3077115913, 2.6097574011, -0.7034186147,
              0.2309699292, -0.3413193965, 1.7076147010) * lms;
}
vec3 matchColours(vec3 d) {
  vec3 lab = lin2lab(toLin(clamp(d, 0.0, 1.0)));
  float L = lab.x;
  float t = clamp((L - uMatchX[1]) / max(uMatchX[3] - uMatchX[1], 0.05), 0.0, 1.0);
  float ws = 1.0 - smoothstep(0.0, 0.5, t);
  float wh = smoothstep(0.5, 1.0, t);
  float wm = 1.0 - ws - wh;
  vec2 from = uMatchCast[0] * ws + uMatchCast[1] * wm + uMatchCast[2] * wh;
  vec2 to = uMatchCast[3] * ws + uMatchCast[4] * wm + uMatchCast[5] * wh;
  vec2 ab = (lab.yz - from) * uMatchK + to;
  float y = uMatchY[4];
  for (int i = 0; i < 4; i++) {
    if (L <= uMatchX[i + 1]) {
      y = mix(uMatchY[i], uMatchY[i + 1], clamp((L - uMatchX[i]) / max(uMatchX[i + 1] - uMatchX[i], 1e-4), 0.0, 1.0));
      break;
    }
  }
  return clamp(toSrgb(max(lab2lin(vec3(y, ab)), 0.0)), 0.0, 1.0);
}

const float HUE_AT[9] = float[9](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0, 360.0);

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
// The mixer's shifts at a hue (degrees), blended between the two nearest colours.
vec3 hueShifts(float h) {
  for (int i = 0; i < 8; i++) {
    if (h <= HUE_AT[i + 1]) {
      float t = (h - HUE_AT[i]) / (HUE_AT[i + 1] - HUE_AT[i]);
      return mix(uHsl[i], uHsl[(i + 1) % 8], t * t * (3.0 - 2.0 * t));
    }
  }
  return uHsl[0];
}

vec3 rolloff(vec3 x, float s) {
  vec3 over = max(x - s, 0.0);
  return min(x, vec3(s)) + (1.0 - s) * (1.0 - exp(-over / (1.0 - s)));
}
vec3 sCurve(vec3 x, float c) {
  const float k = 5.0;
  float l0 = 1.0 / (1.0 + exp(k * 0.5));
  float l1 = 1.0 / (1.0 + exp(-k * 0.5));
  vec3 f = (1.0 / (1.0 + exp(-k * (x - 0.5))) - l0) / (l1 - l0);
  return mix(x, f, c);
}

uint hash(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v.x;
}
float rnd(ivec2 p, uint c) {
  return float(hash(uvec3(uvec2(p), c + uSeed)) & 0xffffffu) / 16777215.0 * 2.0 - 1.0;
}
float vnoise(vec2 x, uint c) {
  vec2 i = floor(x);
  vec2 f = x - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 ii = ivec2(i);
  float a = rnd(ii, c), b = rnd(ii + ivec2(1, 0), c);
  float d = rnd(ii + ivec2(0, 1), c), e = rnd(ii + ivec2(1, 1), c);
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}
float grainN(vec2 x, uint c) {
  return vnoise(x, c) * 0.75 + vnoise(x * 2.31 + 17.3, c + 7u) * 0.45;
}
float rnd01(ivec2 p, uint c) {
  return float(hash(uvec3(uvec2(p), c + uSeed)) & 0xffffffu) / 16777215.0;
}

// p: position with the short side 1 long; W, H: the output's size in those units.
// Returns the leak's colour and how strong it is at p.
vec4 lightLeak(vec2 p, float W, float H) {
  vec3 col = vec3(0.0);
  float amt = 0.0;
  for (int i = 0; i < 2; i++) {
    vec4 a = uLeakA[i];
    int e = int(a.x + 0.5);
    float d = e == 0 ? p.y : e == 1 ? W - p.x : e == 2 ? H - p.y : p.x;
    float t = e == 0 ? p.x : e == 1 ? p.y : e == 2 ? W - p.x : H - p.y;
    float len = (e == 0 || e == 2) ? W : H;
    float off = (t - a.y * len) / a.z;
    float g = exp(-d / a.w) * exp(-off * off);
    float hot = exp(-d / (a.w * 0.3));
    vec3 tone = mix(vec3(0.95, 0.22, 0.05), vec3(1.0, 0.55, 0.14), uLeakB[i].x);
    tone = mix(tone, vec3(1.0, 0.86, 0.62), hot * 0.7); // white-hot where it enters
    col += tone * g * uLeakB[i].y;
    amt += g * uLeakB[i].y;
  }
  return vec4(col / max(amt, 1e-4), amt);
}

// One layer of dust specks on a grid of cells, at most one speck per cell.
// Returns how much speck covers p, and whether it's a dark one.
vec2 dustLayer(vec2 p, float cell, float density, float px, uint c) {
  ivec2 id = ivec2(floor(p / cell));
  if (rnd01(id, c) > density) return vec2(0.0);
  vec2 ctr = (vec2(id) + 0.25 + 0.5 * vec2(rnd01(id, c + 1u), rnd01(id, c + 2u))) * cell;
  float r = cell * (0.015 + 0.065 * pow(rnd01(id, c + 3u), 3.0));
  float ang = rnd01(id, c + 4u) * 6.2832;
  vec2 ax = vec2(cos(ang), sin(ang));
  float el = 1.0 + 1.5 * rnd01(id, c + 5u);
  vec2 dv = p - ctr;
  float dist = length(vec2(dot(dv, ax) / el, dot(dv, vec2(-ax.y, ax.x))));
  return vec2(1.0 - smoothstep(r - px, r + px, dist), step(0.85, rnd01(id, c + 6u)));
}

void main() {
  vec2 sUv = srcUv(vUv);
  vec3 src = texture(uSrc, sUv).rgb;
  // While cropping, the corners outside the turned photo show as background.
  if (uOutside > 0.5 && (any(lessThan(sUv, vec2(-0.0005))) || any(greaterThan(sUv, vec2(1.0005))))) {
    outColor = vec4(0.078, 0.067, 0.059, 1.0);
    return;
  }
  // Hold to compare: the photo as it came, but cropped.
  if (uPlain > 0.5) {
    outColor = vec4(src, 1.0);
    return;
  }
  vec3 lin = toLin(src);

  // Strength 0 shows the photo with only the user's exposure and warmth.
  vec3 base = rolloff(toSrgb(max(lin * exp2(uUserEv) * uUserWb, 0.0)), 0.92);

  vec3 g = lin * exp2(uEv + uUserEv) * uWb * uUserWb;
  g = uMix * g;
  if (uMono > 0.5) g = vec3(dot(g, uMonoW));
  // Halation: red glow that spills from highlights into their surroundings.
  // Subtract the highlight itself so large bright areas (sky) stay clean.
  vec2 haloTex = texture(uHalo, vUv).rg;
  float blurred = haloTex.r;
  float bright = luma(toSrgb(min(lin * exp2(uEv + uUserEv), vec3(4.0))));
  float here = smoothstep(0.72, 1.0, bright);
  float halo = max(blurred - here, 0.0) + blurred * 0.08;
  g += vec3(1.0, 0.24, 0.08) * halo * uHal * 1.4;

  // Roll off highlights mostly on brightness, so skies keep some colour
  // instead of every channel squashing to white.
  vec3 d = toSrgb(max(g, 0.0));
  float l0 = max(luma(d), 1e-4);
  vec3 perChannel = rolloff(d, uShoulder);
  vec3 keepHue = min(d * (rolloff(vec3(l0), uShoulder).x / l0), vec3(1.0));
  d = mix(perChannel, keepHue, 0.65);
  d = sCurve(clamp(d, 0.0, 1.0), uContrast);
  float l = luma(d);
  d += uShadowTint * (1.0 - smoothstep(0.0, 0.65, l)) + uHighTint * smoothstep(0.35, 1.0, l)
     + uMidTint * (4.0 * l * (1.0 - l));
  float gd = clamp(d.g - max(d.r, d.b), 0.0, 1.0);
  d += vec3(0.35, -0.6, -0.1) * gd * uGreenMute;
  l = luma(d);
  d = mix(vec3(l), d, uSat);
  d = uFade + d * (uWhite - uFade);

  if (uMatchOn > 0.5) d = matchColours(d);

  vec3 c = mix(base, d, uStrength);

  // ---- the user's edits, on top of the look ----
  // Sharpen: unsharp mask on brightness, a fixed fraction of the photo wide.
  if (uSharp > 0.0) {
    vec2 o = uSharpR / uRes;
    vec3 around = (texture(uSrc, srcUv(vUv + vec2(o.x, 0.0))).rgb + texture(uSrc, srcUv(vUv - vec2(o.x, 0.0))).rgb
      + texture(uSrc, srcUv(vUv + vec2(0.0, o.y))).rgb + texture(uSrc, srcUv(vUv - vec2(0.0, o.y))).rgb) * 0.25;
    c += (luma(src) - luma(around)) * uSharp * 2.0;
  }

  // Tone works on brightness and keeps colour: whites, blacks, then
  // highlights and shadows judged by the local average (so a dark shirt in a
  // bright room isn't lifted with the shadows), clarity, contrast.
  float m = min(haloTex.g, 1.0);
  float L = luma(c);
  float T = L;
  T += uWh * 0.16 * smoothstep(0.55, 1.0, L);
  T += uBl * 0.14 * (1.0 - smoothstep(0.0, 0.4, L));
  float wH = smoothstep(0.4, 0.92, m);
  float wS = 1.0 - smoothstep(0.06, 0.6, m);
  T += uHi * 0.45 * wH * (uHi > 0.0 ? 1.0 - T : T);
  T += uSh * 0.32 * wS * (uSh > 0.0 ? 1.0 - T : T);
  T += uClar * 0.45 * (min(bright, 1.0) - m) * (0.25 + 3.0 * T * (1.0 - T));
  T = clamp(T, 0.0, 1.2);
  T = uUserCon >= 0.0 ? sCurve(vec3(min(T, 1.0)), uUserCon * 0.9).x + max(T - 1.0, 0.0)
                      : mix(T, 0.5 + (T - 0.5) * 0.45, -uUserCon);
  T = max(T, 0.0);
  c = mix(c + (T - L), c * (T / max(L, 1e-4)), smoothstep(0.0, 0.08, L));

  // Colour: vibrance raises dull colours more than strong ones.
  float L2 = luma(c);
  float chroma = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
  float vib = uVib * (uVib > 0.0 ? 1.0 - smoothstep(0.0, 0.5, chroma) : 1.0);
  c = mix(vec3(L2), c, max(0.0, 1.0 + uUserSat + vib * 0.7));
  // Fade: lifts the blacks, like a matte print.
  c += uUserFade * 0.22 * (1.0 - smoothstep(vec3(0.0), vec3(0.8), c));

  // Colour mixer: only coloured pixels move; greys stay put.
  if (uHslOn > 0.5) {
    vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
    vec3 sh = hueShifts(hsv.x * 360.0);
    float amt = smoothstep(0.02, 0.2, hsv.y);
    hsv.x = fract(hsv.x + sh.x * amt * (30.0 / 360.0));
    hsv.y = clamp(hsv.y * (1.0 + sh.y * amt), 0.0, 1.0);
    c = hsv2rgb(hsv) * (1.0 + sh.z * 0.45 * amt);
  }
  // Tone curve.
  if (uCurveOn > 0.5) {
    vec3 k = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
    c = vec3(texture(uCurve, vec2(k.r, 0.5)).r, texture(uCurve, vec2(k.g, 0.5)).g, texture(uCurve, vec2(k.b, 0.5)).b);
  }

  float aspect = uRes.x / uRes.y;
  vec2 q = (vUv - 0.5) * vec2(aspect, 1.0);
  float r = length(q) / length(vec2(aspect, 1.0) * 0.5);
  c *= 1.0 - uVig * 0.8 * smoothstep(0.3, 1.05, r);

  // Light leaks and dust sit on the film, so they're measured on the output.
  vec2 top = vec2(vUv.x, 1.0 - vUv.y);
  float shortSide = min(aspect, 1.0);
  vec2 lp = vec2(top.x * aspect, top.y) / shortSide;
  float LW = aspect / shortSide;
  float LH = 1.0 / shortSide;
  if (uLeak > 0.0) {
    // Light added on top, and, where it's strong, the leak's own colour, so it
    // shows on a bright sky too.
    vec4 L = lightLeak(lp, LW, LH);
    float a = clamp(L.a * uLeak * 1.4, 0.0, 1.0);
    c = 1.0 - (1.0 - c) * (1.0 - L.rgb * a);
    c = mix(c, L.rgb, a * a * 0.7);
  }
  if (uDust > 0.0) {
    float px = 1.0 / min(uRes.x, uRes.y);
    vec2 big = dustLayer(lp, 0.05, 0.12 * uDust, px, 300u);
    vec2 small = dustLayer(lp + 0.37, 0.02, 0.05 * uDust, px, 400u);
    float op = 0.55 + 0.4 * uDust;
    c = mix(c, vec3(0.96, 0.95, 0.92), big.x * (1.0 - big.y) * op);
    c = mix(c, vec3(0.05), big.x * big.y * op);
    c = mix(c, vec3(0.94), small.x * (1.0 - small.y) * op * 0.8);
    c = mix(c, vec3(0.06), small.x * small.y * op * 0.8);
    // A few long, faint scratches, broken along their length.
    for (int k = 0; k < 3; k++) {
      if (rnd01(ivec2(k, 8), 500u) > uDust * 0.8) continue;
      float x0 = rnd01(ivec2(k, 7), 500u);
      float x = x0 * LW + 0.004 * sin(lp.y * 9.0 + x0 * 40.0);
      float w = 0.0005 + 0.0007 * rnd01(ivec2(k, 9), 500u);
      float on = smoothstep(0.1, 0.5, vnoise(vec2(lp.y * 3.0, float(k) * 13.0), 600u));
      float a = (1.0 - smoothstep(w - px, w + px, abs(lp.x - x))) * on;
      c = mix(c, vec3(0.93), a * 0.45 * (0.5 + 0.5 * uDust));
    }
  }

  if (uGrain > 0.0) {
    float shortSide = min(uRes.x, uRes.y);
    // uGrainFloor: the smallest grain, as a share of the short side (video: a pixel at 1080p, so it survives compression).
    float cellPx = shortSide * max(mix(1.0 / 2600.0, 1.0 / 700.0, uGrainSize), uGrainFloor);
    vec2 x = vUv * uRes / cellPx;
    float amp = min(1.0, cellPx);
    float lg = luma(c);
    float mid = 0.3 + 0.7 * 4.0 * lg * (1.0 - lg);
    float nL = grainN(x, 0u);
    vec3 nC = vec3(grainN(x, 11u), grainN(x, 23u), grainN(x, 37u));
    vec3 n = mix(vec3(nL), nC, uMono > 0.5 ? 0.0 : 0.3);
    c += n * uGrain * 0.12 * amp * mid;
  }

  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export class Engine {
  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      antialias: false,
      alpha: false,
    });
    if (!gl) throw new Error('This browser has no WebGL2 support.');
    this.gl = gl;
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    this.maxSize = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      vp[0],
      vp[1],
    );
    this.pExtract = this.program(FS_EXTRACT);
    this.pBlur = this.program(FS_BLUR);
    this.pFinal = this.program(FS_FINAL);
    this.vao = gl.createVertexArray();
    this.src = null;
    this.srcW = 0;
    this.srcH = 0;
    this.halo = [this.target(), this.target()];
    this.curveTex = gl.createTexture();
    this.curveKey = null;
    this.haloW = 0;
    this.haloH = 0;
  }

  program(fs) {
    const gl = this.gl;
    const compile = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      loc[name] = gl.getUniformLocation(p, name);
    }
    return { p, loc };
  }

  target() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    return { tex, fb };
  }

  resizeHalo(w, h) {
    if (w === this.haloW && h === this.haloH) return;
    const gl = this.gl;
    for (const t of this.halo) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.haloW = w;
    this.haloH = h;
  }

  // source: a canvas or image already at the size to process.
  setSource(source) {
    const gl = this.gl;
    if (!this.src) this.src = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.srcW = source.width;
    this.srcH = source.height;
  }

  // Renders into this.canvas at w x h. p.geo (crop) maps the output to the
  // source, p.span is the share of the source's width it covers, p.outside
  // shows blank corners, p.plain skips the grading. Returns the size actually drawn
  // (the browser may give a smaller drawing buffer than asked for).
  render(p, w, h) {
    const gl = this.gl;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    w = gl.drawingBufferWidth;
    h = gl.drawingBufferHeight;
    gl.bindVertexArray(this.vao);

    // Halation works at 1/6 of the output size, so its spread is the same
    // fraction of the photo at any resolution.
    const hw = Math.max(2, Math.round(w / 6));
    const hh = Math.max(2, Math.round(h / 6));
    this.resizeHalo(hw, hh);
    gl.viewport(0, 0, hw, hh);

    const e = this.pExtract;
    gl.useProgram(e.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.uniform1i(e.loc.uSrc, 0);
    gl.uniformMatrix3fv(e.loc.uGeo, true, p.geo || IDENTITY);
    gl.uniform1f(e.loc.uLod, Math.max(0, Math.log2((this.srcW * (p.span ?? 1)) / hw)));
    gl.uniform1f(e.loc.uEv, p.ev + p.userEv);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.halo[0].fb);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const b = this.pBlur;
    gl.useProgram(b.p);
    gl.uniform1i(b.loc.uTex, 0);
    for (let i = 0; i < 2; i++) {
      const s = 1 + i * 1.5;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.halo[1].fb);
      gl.bindTexture(gl.TEXTURE_2D, this.halo[0].tex);
      gl.uniform2f(b.loc.uDir, s / hw, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.halo[0].fb);
      gl.bindTexture(gl.TEXTURE_2D, this.halo[1].tex);
      gl.uniform2f(b.loc.uDir, 0, s / hh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    const f = this.pFinal;
    const u = f.loc;
    gl.useProgram(f.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.uniform1i(u.uSrc, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.halo[0].tex);
    gl.uniform1i(u.uHalo, 1);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform2f(u.uRes, w, h);
    gl.uniformMatrix3fv(u.uGeo, true, p.geo || IDENTITY);
    gl.uniform1f(u.uOutside, p.outside ? 1 : 0);
    gl.uniform1f(u.uPlain, p.plain ? 1 : 0);
    gl.uniform1f(u.uEv, p.ev);
    gl.uniform1f(u.uUserEv, p.userEv);
    gl.uniform3fv(u.uWb, wbGains(p.temp, p.tint));
    gl.uniform3fv(u.uUserWb, wbGains(p.userTemp, p.userTint ?? 0));
    gl.uniformMatrix3fv(u.uMix, true, p.mixer);
    gl.uniform1f(u.uMono, p.mono ? 1 : 0);
    gl.uniform3fv(u.uMonoW, p.monoWeights);
    gl.uniform1f(u.uContrast, p.contrast);
    gl.uniform1f(u.uShoulder, p.shoulder);
    gl.uniform1f(u.uFade, p.fade);
    gl.uniform1f(u.uWhite, p.white);
    gl.uniform1f(u.uSat, p.sat);
    gl.uniform1f(u.uGreenMute, p.greenMute);
    gl.uniform3fv(u.uShadowTint, p.shadowTint);
    gl.uniform3fv(u.uMidTint, p.midTint);
    gl.uniform3fv(u.uHighTint, p.highTint);
    gl.uniform1f(u.uStrength, p.strength);
    gl.uniform1f(u.uHal, p.halation);
    gl.uniform1f(u.uVig, p.vignette);
    gl.uniform1f(u.uGrain, p.grain);
    gl.uniform1f(u.uGrainSize, p.grainSize);
    if (u.uGrainFloor) gl.uniform1f(u.uGrainFloor, p.grainFloor ?? 0);
    // Grain and dust take a new pattern each video frame (grainSeed); leaks keep the photo's seed.
    gl.uniform1ui(u.uSeed, (p.grainSeed ?? p.seed) >>> 0);
    gl.uniform1f(u.uUserCon, p.userContrast ?? 0);
    gl.uniform1f(u.uHi, p.highlights ?? 0);
    gl.uniform1f(u.uSh, p.shadows ?? 0);
    gl.uniform1f(u.uWh, p.whites ?? 0);
    gl.uniform1f(u.uBl, p.blacks ?? 0);
    gl.uniform1f(u.uVib, p.vibrance ?? 0);
    gl.uniform1f(u.uUserSat, p.userSat ?? 0);
    gl.uniform1f(u.uClar, p.clarity ?? 0);
    gl.uniform1f(u.uUserFade, p.userFade ?? 0);
    gl.uniform1f(u.uSharp, p.sharpen ?? 0);
    // Tone curve: rebuilt only when it changes.
    const curveOn = !curveIsFlat(p.curve);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    const key = curveOn ? JSON.stringify(p.curve) : 'flat';
    if (key !== this.curveKey) {
      this.curveKey = key;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, curveTable(curveOn ? p.curve : null));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.uniform1i(u.uCurve, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.uCurveOn, curveOn ? 1 : 0);
    const hslOn = !mixerIsFlat(p.hsl);
    gl.uniform1f(u.uHslOn, hslOn ? 1 : 0);
    gl.uniform3fv(u['uHsl[0]'], hslOn ? p.hsl : new Float32Array(24));
    const mt = p.match && p.matchSrc ? matchParams(p.matchSrc, p.match) : null;
    gl.uniform1f(u.uMatchOn, mt ? 1 : 0);
    if (mt) {
      gl.uniform1f(u.uMatchK, mt.k);
      gl.uniform1fv(u['uMatchX[0]'], mt.x);
      gl.uniform1fv(u['uMatchY[0]'], mt.y);
      gl.uniform2fv(u['uMatchCast[0]'], mt.cast);
    }
    gl.uniform1f(u.uLeak, p.leak ?? 0);
    gl.uniform1f(u.uDust, p.dust ?? 0);
    const lk = leakParams((p.seed >>> 0) + (p.leakSeed || 0) * 7919);
    gl.uniform4fv(u['uLeakA[0]'], lk.a);
    gl.uniform2fv(u['uLeakB[0]'], lk.b);
    // About 1/1500 of the short side, at least a pixel, so it looks alike
    // in the preview and the saved photo.
    gl.uniform1f(u.uSharpR, Math.max(1, Math.min(w, h) / 1500));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return { w, h };
  }
}

// Where a photo's light leaks fall, from its seed: a main glow on one edge
// and, often, a fainter one on another.
function leakParams(seed) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  const r = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const e0 = Math.floor(r() * 4);
  const e1 = (e0 + 1 + Math.floor(r() * 3)) % 4;
  const second = r() < 0.6 ? 0.25 + 0.35 * r() : 0;
  return {
    a: [e0, 0.15 + 0.7 * r(), 0.3 + 0.45 * r(), 0.14 + 0.3 * r(), e1, 0.1 + 0.8 * r(), 0.2 + 0.3 * r(), 0.08 + 0.18 * r()],
    b: [r(), 1, r(), second],
  };
}

// temp: -1 (cool) .. 1 (warm); tint: -1 (green) .. 1 (magenta). Linear-light gains.
function wbGains(temp, tint) {
  return [1 + 0.16 * temp, 1 - 0.1 * tint, 1 - 0.2 * temp];
}
