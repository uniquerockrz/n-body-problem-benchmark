/* =========================================================================
   2D N-Body Problem simulator
   - Pairwise Newtonian gravity (softened), velocity-Verlet integration
   - Bodies scattered on a random disc and given near-circular orbital
     velocities around the system barycenter, so they revolve like planets
   - Rendering: the browser's native WebGL, nothing else
   ========================================================================= */
(() => {
'use strict';

/* ---------------- tunables ---------------- */
const G_DEFAULT     = 100000;   // gravitational constant at slider midpoint
const PHYS_STEP     = 1 / 240;  // target physics substep, seconds
const MAX_SUBSTEPS  = 24;       // per animation frame
const TRAIL_FADE    = 0.08;     // per-frame fade alpha for orbit trails
const DEFAULT_COUNT = 6;
const DEFAULT_SIZE  = 10;
const DEFAULT_MASS  = 10;
const SIZE_MIN = 2,   SIZE_MAX = 60;
const MASS_MIN = 0.1, MASS_MAX = 100000;

/* ---------------- state ---------------- */
const bodies  = [];   // {id, x, y, vx, vy, ax, ay, radius, mass, color, row}
let running   = false;
let G         = G_DEFAULT;
let timeScale = 1;
let trails    = true;
let bodySeq   = 0;
const hueBase = Math.random() * 360;

/* ---------------- small helpers ---------------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fmt   = v => String(Math.round(v * 100) / 100);

function hslToRgb(h, s, l) {
  const f = n => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/* Random but well-separated hues: random start, golden-angle stride. */
function nextColor() {
  const h = (hueBase + bodySeq * 137.508) % 360;
  const s = 0.68 + Math.random() * 0.27;
  const l = 0.55 + Math.random() * 0.13;
  return hslToRgb(h, s, l);
}

function cssColor([r, g, b]) {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

/* ---------------- DOM ---------------- */
const $ = id => document.getElementById(id);
const stage    = $('stage');
const canvas   = $('glcanvas');
const bodyList = $('body-list');
const statusEl = $('status');
const startBtn = $('btn-start');
const resetBtn = $('btn-reset');
const addBtn   = $('btn-add');

/* ---------------- WebGL setup ---------------- */
const gl = canvas.getContext('webgl', {
  alpha: false,
  antialias: true,
  preserveDrawingBuffer: true,   // needed for the trail-fade technique
});
if (!gl) {
  stage.innerHTML = '<div class="gl-error">WebGL is not available in this browser.</div>';
  return;
}

const BODY_VS = `
attribute vec2 aCenter;
attribute vec2 aCorner;
attribute float aRadius;
attribute vec3 aColor;
uniform vec2 uScale;
varying vec2 vOff;
varying vec3 vColor;
void main() {
  vOff = aCorner;
  vColor = aColor;
  vec2 p = aCenter + aCorner * aRadius;
  gl_Position = vec4(p.x * uScale.x, -p.y * uScale.y, 0.0, 1.0);
}`;

/* Shade each quad as a lit sphere: fake normal from the circle profile. */
const BODY_FS = `
precision mediump float;
varying vec2 vOff;
varying vec3 vColor;
void main() {
  float d = length(vOff);
  float alpha = 1.0 - smoothstep(0.85, 1.0, d);
  if (alpha <= 0.001) discard;
  float z = sqrt(max(1.0 - d * d, 0.0));
  vec3 n = vec3(vOff, z);
  vec3 l = normalize(vec3(-0.45, -0.55, 0.72));
  float diff = max(dot(n, l), 0.0);
  float spec = pow(max(dot(reflect(-l, n), vec3(0.0, 0.0, 1.0)), 0.0), 24.0);
  vec3 col = vColor * (0.30 + 0.75 * diff) + vec3(0.35) * spec;
  gl_FragColor = vec4(col, alpha);
}`;

const FLAT_VS = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FLAT_FS = `
precision mediump float;
uniform vec4 uColor;
void main() { gl_FragColor = uColor; }`;

function compileShader(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

function createProgram(vsSrc, fsSrc, attribs) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
  attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

const bodyProg = createProgram(BODY_VS, BODY_FS, ['aCenter', 'aCorner', 'aRadius', 'aColor']);
const flatProg = createProgram(FLAT_VS, FLAT_FS, ['aPos']);
const uScale   = gl.getUniformLocation(bodyProg, 'uScale');
const uColor   = gl.getUniformLocation(flatProg, 'uColor');

const bodyBuf = gl.createBuffer();
const quadBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

/* ---------------- rendering ---------------- */
const FLOATS_PER_VERT = 8; // cx, cy, ox, oy, radius, r, g, b
const CORNERS = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
let vertData = new Float32Array(256 * 6 * FLOATS_PER_VERT);

function clearCanvas() {
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

function resizeCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
    gl.viewport(0, 0, W, H);
    clearCanvas();
  }
}

/* Instead of clearing, blend a translucent black quad over the last frame:
   old pixels decay toward black and moving bodies leave fading trails. */
function drawFade(alpha) {
  gl.useProgram(flatProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.uniform4f(uColor, 0, 0, 0, alpha);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disableVertexAttribArray(0);
}

function drawBodies() {
  const n = bodies.length;
  if (!n) return;
  const need = n * 6 * FLOATS_PER_VERT;
  if (vertData.length < need) vertData = new Float32Array(need * 2);

  let k = 0;
  for (const b of bodies) {
    const col = b.color;
    for (let c = 0; c < 6; c++) {
      vertData[k++] = b.x;
      vertData[k++] = b.y;
      vertData[k++] = CORNERS[c * 2];
      vertData[k++] = CORNERS[c * 2 + 1];
      vertData[k++] = b.radius;
      vertData[k++] = col[0];
      vertData[k++] = col[1];
      vertData[k++] = col[2];
    }
  }

  gl.useProgram(bodyProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, bodyBuf);
  gl.bufferData(gl.ARRAY_BUFFER, vertData.subarray(0, need), gl.DYNAMIC_DRAW);

  const stride = FLOATS_PER_VERT * 4;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 20);

  gl.uniform2f(uScale, 2 / Math.max(1, canvas.clientWidth), 2 / Math.max(1, canvas.clientHeight));
  gl.drawArrays(gl.TRIANGLES, 0, n * 6);

  gl.disableVertexAttribArray(0);
  gl.disableVertexAttribArray(1);
  gl.disableVertexAttribArray(2);
  gl.disableVertexAttribArray(3);
}

function render() {
  resizeCanvas();
  if (trails) drawFade(TRAIL_FADE);
  else clearCanvas();
  drawBodies();
}

/* ---------------- physics ---------------- */
/* Softened pairwise gravity: a_i = sum_j G * m_j * d / (|d|^2 + eps^2)^1.5 */
function computeAccels() {
  const n = bodies.length;
  for (let i = 0; i < n; i++) { bodies[i].ax = 0; bodies[i].ay = 0; }
  for (let i = 0; i < n; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < n; j++) {
      const b = bodies[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const eps = 8 + 0.5 * (a.radius + b.radius);
      const d2 = dx * dx + dy * dy + eps * eps;
      const s = G / (d2 * Math.sqrt(d2));
      a.ax += s * b.mass * dx;
      a.ay += s * b.mass * dy;
      b.ax -= s * a.mass * dx;
      b.ay -= s * a.mass * dy;
    }
  }
}

/* Velocity-Verlet (kick-drift-kick), split into fixed-size substeps. */
function advance(dt) {
  if (dt <= 0 || !bodies.length) return;
  const steps = clamp(Math.ceil(dt / PHYS_STEP), 1, MAX_SUBSTEPS);
  const h = dt / steps;
  computeAccels();
  for (let s = 0; s < steps; s++) {
    for (const b of bodies) { b.vx += b.ax * h * 0.5; b.vy += b.ay * h * 0.5; }
    for (const b of bodies) { b.x += b.vx * h; b.y += b.vy * h; }
    computeAccels();
    for (const b of bodies) { b.vx += b.ax * h * 0.5; b.vy += b.ay * h * 0.5; }
  }
}

function barycenter() {
  let M = 0, x = 0, y = 0;
  for (const b of bodies) { M += b.mass; x += b.x * b.mass; y += b.y * b.mass; }
  return M > 0 ? { x: x / M, y: y / M, M } : { x: 0, y: 0, M: 0 };
}

/* Near-circular orbit: the centripetal balance v^2/r = a_radial gives
   v = sqrt(a_radial * r), directed along the tangent (common rotation
   sense for the whole system). Requires accelerations to be current. */
function setOrbitalVelocity(b, bc) {
  if (bodies.length < 2) { b.vx = 0; b.vy = 0; return; }
  const rx = b.x - bc.x;
  const ry = b.y - bc.y;
  const r = Math.hypot(rx, ry);
  if (r < 1e-6) { b.vx = 0; b.vy = 0; return; }
  const ux = rx / r, uy = ry / r;
  const aRad = -(b.ax * ux + b.ay * uy);          // component toward barycenter
  let v = aRad > 0 ? Math.sqrt(aRad * r) : 0;
  v *= 0.9 + 0.2 * Math.random();                 // mild eccentricity
  b.vx = -uy * v;
  b.vy =  ux * v;
}

function setAllOrbitalVelocities() {
  computeAccels();
  const bc = barycenter();
  for (const b of bodies) setOrbitalVelocity(b, bc);
  if (bc.M > 0) {                                 // zero net momentum: no drift
    let px = 0, py = 0;
    for (const b of bodies) { px += b.vx * b.mass; py += b.vy * b.mass; }
    const dvx = px / bc.M, dvy = py / bc.M;
    for (const b of bodies) { b.vx -= dvx; b.vy -= dvy; }
  }
}

/* ---------------- placement ---------------- */
function spreadRange() {
  const half = Math.min(canvas.clientWidth || 800, canvas.clientHeight || 600) / 2;
  return { rMin: Math.max(30, half * 0.14), rMax: Math.max(140, half * 0.72) };
}

/* Random point on an annulus around the screen center (uniform by area),
   retried a few times to avoid overlapping an existing body. */
function placeBody(b) {
  const { rMin, rMax } = spreadRange();
  let x = 0, y = 0;
  for (let attempt = 0; attempt < 60; attempt++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.sqrt(rMin * rMin + (rMax * rMax - rMin * rMin) * Math.random());
    x = Math.cos(ang) * r;
    y = Math.sin(ang) * r;
    let clear = true;
    for (const o of bodies) {
      if (o === b) continue;
      const dx = o.x - x, dy = o.y - y;
      const minD = o.radius + b.radius + 10;
      if (dx * dx + dy * dy < minD * minD) { clear = false; break; }
    }
    if (clear) break;
  }
  b.x = x;
  b.y = y;
}

/* ---------------- UI ---------------- */
function refreshUI() {
  startBtn.disabled = running || bodies.length === 0;
  statusEl.classList.toggle('running', running);
  const count = `${bodies.length} ${bodies.length === 1 ? 'body' : 'bodies'}`;
  statusEl.textContent = running
    ? `Running · ${count}`
    : bodies.length
      ? `Ready · ${count} — press Start`
      : 'No bodies — press “+ Add Body”';
}

function renumber() {
  bodies.forEach((b, i) => {
    b.row.querySelector('.body-name').textContent = `Body ${i + 1}`;
  });
}

function buildRow(b) {
  const row = document.createElement('div');
  row.className = 'body-row';
  row.innerHTML = `
    <div class="body-row-head">
      <span class="dot"></span>
      <span class="body-name"></span>
      <button type="button" class="btn-remove" title="Remove body" aria-label="Remove body">&times;</button>
    </div>
    <div class="body-fields">
      <label>Size
        <input class="in-size" type="number" step="any" min="${SIZE_MIN}" max="${SIZE_MAX}">
      </label>
      <label>Mass
        <input class="in-mass" type="number" step="any" min="${MASS_MIN}" max="${MASS_MAX}">
      </label>
    </div>`;

  row.querySelector('.dot').style.background = cssColor(b.color);
  const sizeIn = row.querySelector('.in-size');
  const massIn = row.querySelector('.in-mass');
  sizeIn.value = fmt(b.radius);
  massIn.value = fmt(b.mass);

  sizeIn.addEventListener('input', () => {
    const v = parseFloat(sizeIn.value);
    if (Number.isFinite(v) && v > 0) b.radius = clamp(v, SIZE_MIN, SIZE_MAX);
  });
  sizeIn.addEventListener('change', () => { sizeIn.value = fmt(b.radius); });

  massIn.addEventListener('input', () => {
    const v = parseFloat(massIn.value);
    if (Number.isFinite(v) && v > 0) b.mass = clamp(v, MASS_MIN, MASS_MAX);
  });
  massIn.addEventListener('change', () => { massIn.value = fmt(b.mass); });

  row.querySelector('.btn-remove').addEventListener('click', () => {
    const i = bodies.indexOf(b);
    if (i >= 0) bodies.splice(i, 1);
    row.remove();
    if (!bodies.length) running = false;
    renumber();
    refreshUI();
  });

  b.row = row;
  bodyList.appendChild(row);
}

function addBody(size, mass) {
  const b = {
    id: ++bodySeq,
    x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0,
    radius: size,
    mass: mass,
    color: nextColor(),
    row: null,
  };
  placeBody(b);
  bodies.push(b);
  if (running) {           // joining a live system: give it an orbit right away
    computeAccels();
    setOrbitalVelocity(b, barycenter());
  }
  buildRow(b);
  renumber();
  refreshUI();
  return b;
}

/* ---------------- controls ---------------- */
startBtn.addEventListener('click', () => {
  if (running || !bodies.length) return;
  setAllOrbitalVelocities();
  running = true;
  clearCanvas();
  refreshUI();
});

resetBtn.addEventListener('click', () => {
  running = false;
  for (const b of bodies) {
    placeBody(b);
    b.vx = 0; b.vy = 0; b.ax = 0; b.ay = 0;
  }
  clearCanvas();
  refreshUI();
});

addBtn.addEventListener('click', () => addBody(DEFAULT_SIZE, DEFAULT_MASS));

$('gravity').addEventListener('input', e => {
  G = G_DEFAULT * Math.pow(4, (+e.target.value - 50) / 50);   // 0.25x .. 4x
  $('gravity-value').textContent = (G / G_DEFAULT).toFixed(2) + '×';
});

$('speed').addEventListener('input', e => {
  timeScale = +e.target.value;
  $('speed-value').textContent = timeScale.toFixed(1) + '×';
});

$('trails').addEventListener('change', e => { trails = e.target.checked; });

/* ---------------- boot ---------------- */
resizeCanvas();
for (let i = 0; i < DEFAULT_COUNT; i++) addBody(DEFAULT_SIZE, DEFAULT_MASS);
refreshUI();

let lastT = performance.now();
requestAnimationFrame(function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  if (running) advance(dt * timeScale);
  render();
  requestAnimationFrame(frame);
});

})();
