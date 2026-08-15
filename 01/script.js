'use strict';

/* ================= DOM ================= */
const canvas       = document.getElementById('glcanvas');
const bodyListEl   = document.getElementById('bodyList');
const addBodyBtn   = document.getElementById('addBodyBtn');
const startBtn     = document.getElementById('startBtn');
const stopResetBtn = document.getElementById('stopResetBtn');

/* ============ physics tuning ============ */
const G            = 30000;   // gravitational constant (px^3 / (mass * s^2))
const SOFTENING    = 120;     // Plummer softening length (px): keeps the r -> 0 force finite
const EPS2         = SOFTENING * SOFTENING;
const ENERGY_RATIO = 0.45;    // launch kinetic energy as a fraction of |potential energy|
const PHYS_DT      = 1 / 240; // fixed integrator step (s)
const MAX_STEPS    = 12;      // integrator steps allowed per animation frame

/* ============ state ============ */
let rows    = []; // sidebar configuration rows: { el, sizeInput, massInput, color }
let bodies  = []; // live simulation bodies
let running = false;

/* ================= colors ================= */
let hue = Math.random() * 360;

function hslToRgb(h, s, l) {
  const f = n => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function makeColor() {
  hue = (hue + 137.508) % 360; // golden-angle steps keep successive colors distinct
  const [r, g, b] = hslToRgb(hue / 360, 0.75, 0.62);
  return { r, g, b, css: 'hsl(' + hue.toFixed(1) + ', 75%, 62%)' };
}

/* ================= sidebar rows ================= */
function numberInput(value, min, max, title) {
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.value = value;
  inp.min = min;
  inp.max = max;
  inp.step = 'any';
  inp.title = title;
  return inp;
}

function wrapLabel(text, input) {
  const label = document.createElement('label');
  const span = document.createElement('span');
  span.textContent = text;
  label.append(span, input);
  return label;
}

function addRow() {
  const color = makeColor();

  const rowEl = document.createElement('div');
  rowEl.className = 'body-row';

  const dot = document.createElement('span');
  dot.className = 'color-dot';
  dot.style.background = color.css;

  const sizeInput = numberInput(10, 1, 300, 'Radius of the body in pixels');
  const massInput = numberInput(10, 0.1, 100000, 'Mass of the body (gravitational strength)');

  const removeBtn = document.createElement('button');
  removeBtn.className = 'remove-btn';
  removeBtn.type = 'button';
  removeBtn.title = 'Remove this body';
  removeBtn.textContent = '✕';

  const row = { el: rowEl, sizeInput, massInput, color };
  removeBtn.addEventListener('click', () => {
    rows = rows.filter(r => r !== row);
    rowEl.remove();
  });

  rowEl.append(dot, wrapLabel('Size', sizeInput), wrapLabel('Mass', massInput), removeBtn);
  bodyListEl.appendChild(rowEl);
  rows.push(row);
}

function readNum(input, fallback, min, max) {
  const v = parseFloat(input.value);
  if (!isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/* ================= simulation setup ================= */
function buildBodies(launch) {
  bodies = rows.map(row => ({
    x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0, oax: 0, oay: 0,
    mass:   readNum(row.massInput, 10, 0.1, 100000),
    radius: readNum(row.sizeInput, 10, 1, 300),
    color:  row.color
  }));
  if (launch && bodies.length > 1) assignLaunchVelocities();
  computeAccels();
}

/*
 * All bodies sit exactly at the origin, so with Plummer softening the
 * potential energy of every pair is -G*mi*mj/SOFTENING. Each body gets a
 * random launch direction; total momentum is then zeroed so the cluster
 * stays centred, and speeds are rescaled so the kinetic energy is a fixed
 * fraction of |PE| — the system is gravitationally bound and swirls into
 * orbits instead of dispersing.
 */
function assignLaunchVelocities() {
  let pe = 0;
  for (let i = 0; i < bodies.length; i++)
    for (let j = i + 1; j < bodies.length; j++)
      pe += G * bodies[i].mass * bodies[j].mass / SOFTENING;

  for (const b of bodies) {
    const ang = Math.random() * Math.PI * 2;
    const speed = 0.5 + Math.random();
    b.vx = Math.cos(ang) * speed;
    b.vy = Math.sin(ang) * speed;
  }

  let M = 0, px = 0, py = 0;
  for (const b of bodies) { M += b.mass; px += b.mass * b.vx; py += b.mass * b.vy; }
  for (const b of bodies) { b.vx -= px / M; b.vy -= py / M; }

  let ke = 0;
  for (const b of bodies) ke += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
  if (ke < 1e-12) return;
  const s = Math.sqrt(ENERGY_RATIO * pe / ke);
  for (const b of bodies) { b.vx *= s; b.vy *= s; }
}

/* ================= physics ================= */
function computeAccels() {
  const n = bodies.length;
  for (let i = 0; i < n; i++) { bodies[i].ax = 0; bodies[i].ay = 0; }
  for (let i = 0; i < n; i++) {
    const bi = bodies[i];
    for (let j = i + 1; j < n; j++) {
      const bj = bodies[j];
      const dx = bj.x - bi.x;
      const dy = bj.y - bi.y;
      const d2 = dx * dx + dy * dy + EPS2;
      const f = G / (d2 * Math.sqrt(d2));
      bi.ax += f * bj.mass * dx;
      bi.ay += f * bj.mass * dy;
      bj.ax -= f * bi.mass * dx;
      bj.ay -= f * bi.mass * dy;
    }
  }
}

/* velocity Verlet: symplectic, stable for orbital motion */
function stepPhysics(h) {
  for (const b of bodies) {
    b.x += b.vx * h + 0.5 * b.ax * h * h;
    b.y += b.vy * h + 0.5 * b.ay * h * h;
    b.oax = b.ax;
    b.oay = b.ay;
  }
  computeAccels();
  for (const b of bodies) {
    b.vx += 0.5 * (b.oax + b.ax) * h;
    b.vy += 0.5 * (b.oay + b.ay) * h;
  }
}

/* ================= WebGL renderer ================= */
const gl = canvas.getContext('webgl', { antialias: true, alpha: false })
        || canvas.getContext('experimental-webgl', { antialias: true, alpha: false });

const VERT_SRC = `
attribute vec2 a_center;
attribute vec2 a_corner;
attribute float a_radius;
attribute vec3 a_color;
uniform vec2 u_resolution;
varying vec2 v_corner;
varying vec3 v_color;
varying float v_radius;
void main() {
  vec2 p = a_center + a_corner * a_radius;
  gl_Position = vec4(p / (0.5 * u_resolution), 0.0, 1.0);
  v_corner = a_corner;
  v_color = a_color;
  v_radius = a_radius;
}`;

const FRAG_SRC = `
precision mediump float;
varying vec2 v_corner;
varying vec3 v_color;
varying float v_radius;
void main() {
  float d = length(v_corner);
  float edge = 1.5 / max(v_radius, 1.0);
  float alpha = 1.0 - smoothstep(1.0 - edge, 1.0, d);
  if (alpha <= 0.001) discard;
  float z = sqrt(max(1.0 - d * d, 0.0));
  vec3 normal = vec3(v_corner, z);
  vec3 lightDir = normalize(vec3(-0.5, 0.6, 0.8));
  float diffuse = 0.3 + 0.7 * max(dot(normal, lightDir), 0.0);
  float spec = pow(max(dot(normal, normalize(lightDir + vec3(0.0, 0.0, 1.0))), 0.0), 32.0) * 0.6;
  gl_FragColor = vec4(v_color * diffuse + vec3(spec), alpha);
}`;

let uResolution = null;
let vertData = new Float32Array(0);
const CORNERS = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];

function compileShader(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

function setupGL() {
  const program = gl.createProgram();
  gl.attachShader(program, compileShader(gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(program));
  }
  gl.useProgram(program);

  uResolution = gl.getUniformLocation(program, 'u_resolution');

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const STRIDE = 8 * 4; // 8 floats per vertex
  const attribs = [
    ['a_center', 2, 0],
    ['a_corner', 2, 8],
    ['a_radius', 1, 16],
    ['a_color',  3, 20]
  ];
  for (const [name, size, offset] of attribs) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE, offset);
  }

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 1);
}

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
  }
}

function render() {
  if (!gl) return;
  resizeCanvas();
  gl.clear(gl.COLOR_BUFFER_BIT);

  const n = bodies.length;
  if (n === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const needed = n * 6 * 8;
  if (vertData.length !== needed) vertData = new Float32Array(needed);

  let k = 0;
  for (const b of bodies) {
    const cx = b.x * dpr, cy = b.y * dpr, r = b.radius * dpr;
    const c = b.color;
    for (let v = 0; v < 6; v++) {
      vertData[k++] = cx;
      vertData[k++] = cy;
      vertData[k++] = CORNERS[v * 2];
      vertData[k++] = CORNERS[v * 2 + 1];
      vertData[k++] = r;
      vertData[k++] = c.r;
      vertData[k++] = c.g;
      vertData[k++] = c.b;
    }
  }

  gl.bufferData(gl.ARRAY_BUFFER, vertData, gl.DYNAMIC_DRAW);
  gl.uniform2f(uResolution, canvas.width, canvas.height);
  gl.drawArrays(gl.TRIANGLES, 0, n * 6);
}

/* ================= main loop ================= */
let last = performance.now();
let acc = 0;

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (running) {
    acc += dt;
    let steps = 0;
    while (acc >= PHYS_DT && steps < MAX_STEPS) {
      stepPhysics(PHYS_DT);
      acc -= PHYS_DT;
      steps++;
    }
    if (steps === MAX_STEPS) acc = 0; // don't spiral if the tab was throttled
  }
  render();
  requestAnimationFrame(frame);
}

/* ================= controls ================= */
startBtn.addEventListener('click', () => {
  buildBodies(true);
  acc = 0;
  running = bodies.length > 0;
});

stopResetBtn.addEventListener('click', () => {
  running = false;
  acc = 0;
  buildBodies(false); // back to a motionless stack at the origin
});

addBodyBtn.addEventListener('click', addRow);

/* ================= init ================= */
if (gl) {
  setupGL();
} else {
  const msg = document.createElement('div');
  msg.className = 'gl-error';
  msg.textContent = 'WebGL is not available in this browser.';
  document.getElementById('stage').appendChild(msg);
}

for (let i = 0; i < 4; i++) addRow();
buildBodies(false);
requestAnimationFrame(frame);
