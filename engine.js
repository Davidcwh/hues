// WebGL2 image pipeline: halation mask and local brightness -> blur ->
// look grade -> the user's own edits -> vignette + grain.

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
uniform float uStrength, uHal, uVig, uGrain, uGrainSize;
uniform uint uSeed;
// The user's edits (Edit tab), each -1..1 except fade and sharpen (0..1).
uniform float uUserCon, uHi, uSh, uWh, uBl, uVib, uUserSat, uClar, uUserFade, uSharp, uSharpR;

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

  float aspect = uRes.x / uRes.y;
  vec2 q = (vUv - 0.5) * vec2(aspect, 1.0);
  float r = length(q) / length(vec2(aspect, 1.0) * 0.5);
  c *= 1.0 - uVig * 0.8 * smoothstep(0.3, 1.05, r);

  if (uGrain > 0.0) {
    float shortSide = min(uRes.x, uRes.y);
    float cellPx = shortSide * mix(1.0 / 2600.0, 1.0 / 700.0, uGrainSize);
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
    gl.uniform1ui(u.uSeed, p.seed >>> 0);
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
    // About 1/1500 of the short side, at least a pixel, so it looks alike
    // in the preview and the saved photo.
    gl.uniform1f(u.uSharpR, Math.max(1, Math.min(w, h) / 1500));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return { w, h };
  }
}

// temp: -1 (cool) .. 1 (warm); tint: -1 (green) .. 1 (magenta). Linear-light gains.
function wbGains(temp, tint) {
  return [1 + 0.16 * temp, 1 - 0.1 * tint, 1 - 0.2 * temp];
}
