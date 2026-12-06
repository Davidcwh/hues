// WebGL2 image pipeline: halation mask -> blur -> grade + vignette + grain.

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
// The flash mask stores flash light / FLASH_RANGE (flash.js RANGE): 1 is the
// light on the people, more is nearer than them.
const float FLASH_RANGE = 1.1;
in vec2 vUv;
out vec4 outColor;
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// Finds bright areas of the source; output is a single-channel mask.
const FS_EXTRACT = COMMON + `
uniform sampler2D uSrc;
uniform float uLod;
uniform float uEv;
uniform sampler2D uMask;
uniform float uFlashOn, uSubjEv, uBgEv;
void main() {
  vec3 c = textureLod(uSrc, vUv, uLod).rgb;
  // With flash, the background is darker, so it glows less.
  float ev = uEv;
  if (uFlashOn > 0.5) ev += mix(uBgEv, uSubjEv, texture(uMask, vUv).r * FLASH_RANGE);
  vec3 lin = toLin(c) * exp2(ev);
  float l = luma(toSrgb(min(lin, vec3(4.0))));
  float m = smoothstep(0.72, 1.0, l);
  // Green: the scene's own brightness, blurred into a local average that the
  // flash uses to tell lamps and fairy lights from plain bright walls.
  float scene = luma(min(toLin(c) * exp2(uEv), vec3(1.0)));
  outColor = vec4(m, pow(scene, 1.0 / 2.2), 0.0, 1.0);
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

const FS_FINAL = COMMON + `
uniform sampler2D uSrc;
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
uniform sampler2D uMask;
uniform float uFlashOn, uSubjEv, uBgEv, uLift, uBgSat, uSubjSat;
uniform vec3 uFlashWb, uBgTint;

// Flash: lights what is near (uMask: how much flash light each point gets)
// and lets the rest fall into a dim, cool room, as when a camera exposes for
// its flash. Lamps and fairy
// lights in the background keep their glow. Flash light adds in proportion to
// how light a surface is, so shadows on the subject fill in and look flat,
// and its cooler colour turns warm room light on white things back to white.
vec3 flash(vec3 lin) {
  if (uFlashOn < 0.5) return lin;
  float m = texture(uMask, vUv).r * FLASH_RANGE;
  float l = luma(lin);
  float around = pow(texture(uHalo, vUv).g, 2.2);
  // A lamp is brighter than what's around it; a bright wall or snow isn't.
  float lamp = smoothstep(1.25, 3.0, l / (around + 0.03)) * smoothstep(0.15, 0.5, l);
  // Lamps keep their brightness and glow a little more against the dark.
  vec3 bg = lin * exp2(uBgEv * (1.0 - lamp) + 0.6 * lamp);
  bg = mix(vec3(luma(bg)), bg, mix(uBgSat, 1.0, lamp));
  bg *= mix(uBgTint, vec3(1.0), lamp);
  vec3 lit = (lin * exp2(uSubjEv) + uLift * 0.25 * lin / (l + 0.25)) * uFlashWb;
  lit = max(mix(vec3(luma(lit)), lit, uSubjSat), 0.0);
  // Nearer than the people (m > 1) gets more light than they do.
  return max(mix(bg, lit, m), 0.0);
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

void main() {
  vec3 src = texture(uSrc, vUv).rgb;
  vec3 lin = flash(toLin(src));

  // Strength 0 shows the photo with only the user's exposure and warmth.
  vec3 base = rolloff(toSrgb(max(lin * exp2(uUserEv) * uUserWb, 0.0)), 0.92);

  vec3 g = lin * exp2(uEv + uUserEv) * uWb * uUserWb;
  g = uMix * g;
  if (uMono > 0.5) g = vec3(dot(g, uMonoW));
  // Halation: red glow that spills from highlights into their surroundings.
  // Subtract the highlight itself so large bright areas (sky) stay clean.
  float blurred = texture(uHalo, vUv).r;
  float here = smoothstep(0.72, 1.0, luma(toSrgb(min(lin * exp2(uEv + uUserEv), vec3(4.0)))));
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
    this.mask = gl.createTexture();
    this.maskSrc = undefined;
    this.setMask(null);
  }

  // mask: a canvas the photo's shape (white = person), or null for none.
  setMask(mask) {
    if (mask === this.maskSrc) return;
    this.maskSrc = mask;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (mask) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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

  // Renders into this.canvas at w x h. Returns the size actually drawn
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
    gl.uniform1f(e.loc.uLod, Math.max(0, Math.log2(this.srcW / hw)));
    gl.uniform1f(e.loc.uEv, p.ev + p.userEv);
    const fl = (this.maskSrc && p.flash) || null;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.uniform1i(e.loc.uMask, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(e.loc.uFlashOn, fl ? 1 : 0);
    if (fl) {
      gl.uniform1f(e.loc.uSubjEv, fl.subjEv);
      gl.uniform1f(e.loc.uBgEv, fl.bgEv);
    }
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
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.uniform1i(u.uMask, 2);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform2f(u.uRes, w, h);
    gl.uniform1f(u.uEv, p.ev);
    gl.uniform1f(u.uUserEv, p.userEv);
    gl.uniform3fv(u.uWb, wbGains(p.temp, p.tint));
    gl.uniform3fv(u.uUserWb, wbGains(p.userTemp, 0));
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
    gl.uniform1f(u.uFlashOn, fl ? 1 : 0);
    if (fl) {
      gl.uniform1f(u.uSubjEv, fl.subjEv);
      gl.uniform1f(u.uBgEv, fl.bgEv);
      gl.uniform1f(u.uLift, fl.lift);
      gl.uniform1f(u.uBgSat, fl.bgSat);
      // Turn the lit area's whites white, more so at higher strength.
      const n = this.maskSrc.neutral || [1, 1, 1];
      gl.uniform3fv(u.uFlashWb, fl.wb.map((v, i) => v * n[i] ** fl.neutral));
      gl.uniform1f(u.uSubjSat, fl.sat);
      gl.uniform3fv(u.uBgTint, fl.bgTint);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return { w, h };
  }
}

// temp: -1 (cool) .. 1 (warm); tint: -1 (green) .. 1 (magenta). Linear-light gains.
function wbGains(temp, tint) {
  return [1 + 0.16 * temp, 1 - 0.1 * tint, 1 - 0.2 * temp];
}
