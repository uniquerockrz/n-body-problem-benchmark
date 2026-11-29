'use strict';

/* ============================================================
   N-Body Simulation
   2D Newtonian gravity, semi-implicit Euler integration.
   No external libraries; rendering uses the native 2D canvas.
   ============================================================ */

const canvas = document.getElementById('simCanvas');
const ctx = canvas.getContext('2d');
const wrap = document.getElementById('canvasWrap');
const bodyListEl = document.getElementById('bodyList');
const addBtn = document.getElementById('addBtn');
const startBtn = document.getElementById('startBtn');
const resetBtn = document.getElementById('resetBtn');

const G = 1;          // gravitational constant (scaled world units)
const EPS = 2;        // softening constant, avoids singular forces at close range
const DT = 0.5;       // physics timestep
const SUBSTEPS = 8;   // integration substeps per animation frame
const DEFAULT_SIZE = 10;
const DEFAULT_MASS = 10;
const INITIAL_BODY_COUNT = 6;

let bodies = [];      // [{ id, size, mass, color, x, y, vx, vy }]
let running = false;
let animId = null;

// camera (smooth-follow of the cluster center of mass)
let camX = 0;
let camY = 0;
let camScale = 1;

let dpr = Math.max(1, window.devicePixelRatio || 1);

/* ---------------------------------------------------------- */
/* utilities                                                   */
/* ---------------------------------------------------------- */

function rand(a, b) {
  return a + Math.random() * (b - a);
}

function randomColor() {
  return {
    hue: Math.floor(Math.random() * 360),
    sat: Math.floor(rand(65, 92)),
    light: Math.floor(rand(48, 64)),
  };
}

function colorOf(c, lightDelta = 0) {
  return `hsl(${c.hue}, ${c.sat}%, ${Math.min(88, c.light + lightDelta)}%)`;
}

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

/* ---------------------------------------------------------- */
/* body creation / layout                                      */
/* ---------------------------------------------------------- */

function createBody(size = DEFAULT_SIZE, mass = DEFAULT_MASS) {
  return {
    id: randomId(),
    size: Math.max(2, size),
    mass: Math.max(0.1, mass),
    color: randomColor(),
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
  };
}

function totalMass() {
  return bodies.reduce((sum, b) => sum + b.mass, 0);
}

function clusterCenter() {
  if (bodies.length === 0) return { x: 0, y: 0 };
  let mx = 0;
  let my = 0;
  let mt = 0;
  for (const b of bodies) {
    mx += b.x * b.mass;
    my += b.y * b.mass;
    mt += b.mass;
  }
  return { x: mx / mt, y: my / mt };
}

/* Random center ("random point") + spread + orbital velocity.
   Bodies are placed at distinct radii (inner fast, outer slow) so the
   system starts revolving like planets. */
function layoutBodies() {
  if (bodies.length === 0) return;

  const cx = rand(-140, 140);
  const cy = rand(-140, 140);
  const M = totalMass();
  const sign = Math.random() < 0.5 ? -1 : 1; // all bodies orbit the same way
  const n = bodies.length;
  const innerR = 60;
  const outerR = 60 + (n - 1) * 55;

  bodies.forEach((b, i) => {
    const r = innerR + (outerR - innerR) * (n === 1 ? 0 : i / (n - 1)) * rand(0.9, 1.1);
    const ang = Math.random() * Math.PI * 2;
    b.x = cx + Math.cos(ang) * r;
    b.y = cy + Math.sin(ang) * r;

    // circular-orbit speed around the cluster center (scaled by total mass)
    const speed = Math.sqrt((G * M) / r) * rand(0.95, 1.05);
    b.vx = -Math.sin(ang) * sign * speed;
    b.vy = Math.cos(ang) * sign * speed;
  });
}

function addBody(size = DEFAULT_SIZE, mass = DEFAULT_MASS) {
  const b = createBody(size, mass);
  const cc = clusterCenter();
  // place the new body just outside the existing spread
  let maxR = 0;
  for (const other of bodies) {
    const d = Math.hypot(other.x - cc.x, other.y - cc.y);
    if (d > maxR) maxR = d;
  }
  const dist = Math.max(maxR + 55, 110) * rand(0.95, 1.1);
  const ang = Math.random() * Math.PI * 2;
  b.x = cc.x + Math.cos(ang) * dist;
  b.y = cc.y + Math.sin(ang) * dist;
  const M = totalMass() + b.mass;
  const sign = Math.random() < 0.5 ? -1 : 1;
  const speed = Math.sqrt((G * M) / dist) * rand(0.95, 1.05);
  b.vx = -Math.sin(ang) * sign * speed;
  b.vy = Math.cos(ang) * sign * speed;
  bodies.push(b);
}

function removeBody(id) {
  bodies = bodies.filter((b) => b.id !== id);
}

/* ---------------------------------------------------------- */
/* physics                                                     */
/* ---------------------------------------------------------- */

function step(dt) {
  const n = bodies.length;
  if (n === 0) return;

  const ax = new Array(n).fill(0);
  const ay = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    const bi = bodies[i];
    for (let j = i + 1; j < n; j++) {
      const bj = bodies[j];
      const dx = bj.x - bi.x;
      const dy = bj.y - bi.y;
      const r2 = dx * dx + dy * dy + EPS * EPS;
      const r = Math.sqrt(r2);
      const f = (G * bi.mass * bj.mass) / r2; // gravitational force magnitude
      const fx = (f * dx) / r;
      const fy = (f * dy) / r;
      ax[i] += fx / bi.mass;
      ay[i] += fy / bi.mass;
      ax[j] -= fx / bj.mass;
      ay[j] -= fy / bj.mass;
    }
  }

  for (let i = 0; i < n; i++) {
    const b = bodies[i];
    b.vx += ax[i] * dt;
    b.vy += ay[i] * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
  }
}

/* ---------------------------------------------------------- */
/* camera + rendering                                          */
/* ---------------------------------------------------------- */

function cameraTargets() {
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (bodies.length === 0 || w === 0 || h === 0) {
    return { x: 0, y: 0, scale: 1 };
  }

  const cc = clusterCenter();
  let maxR = 0;
  for (const b of bodies) {
    const d = Math.hypot(b.x - cc.x, b.y - cc.y) + Math.max(b.size, 2);
    if (d > maxR) maxR = d;
  }
  maxR = Math.max(maxR, 40);

  return {
    x: cc.x,
    y: cc.y,
    scale: (Math.min(w, h) * 0.44) / maxR,
  };
}

function resetCamera() {
  const t = cameraTargets();
  camX = t.x;
  camY = t.y;
  camScale = t.scale;
}

function updateCamera() {
  const t = cameraTargets();
  camX += (t.x - camX) * 0.08;
  camY += (t.y - camY) * 0.08;
  camScale += (t.scale - camScale) * 0.08;
}

function draw() {
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w === 0 || h === 0) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(camScale, camScale);
  ctx.translate(-camX, -camY);

  for (const b of bodies) {
    const r = Math.max(b.size, 1);
    const g = ctx.createRadialGradient(
      b.x - r * 0.35,
      b.y - r * 0.35,
      r * 0.1,
      b.x,
      b.y,
      r
    );
    g.addColorStop(0, colorOf(b.color, 26));
    g.addColorStop(1, colorOf(b.color));
    ctx.beginPath();
    ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
  }

  ctx.restore();
}

/* ---------------------------------------------------------- */
/* simulation loop                                             */
/* ---------------------------------------------------------- */

function frame() {
  if (!running) return;
  for (let s = 0; s < SUBSTEPS; s++) step(DT);
  updateCamera();
  draw();
  animId = requestAnimationFrame(frame);
}

function startSimulation() {
  if (running) return;
  running = true;
  startBtn.disabled = true;
  startBtn.textContent = 'Running…';
  animId = requestAnimationFrame(frame);
}

function stopSimulation() {
  running = false;
  if (animId !== null) cancelAnimationFrame(animId);
  animId = null;
  startBtn.disabled = false;
  startBtn.textContent = 'Start Simulation';
}

function resetSimulation() {
  stopSimulation();
  layoutBodies();
  resetCamera();
  draw();
}

/* ---------------------------------------------------------- */
/* sidebar UI                                                  */
/* ---------------------------------------------------------- */

function buildBodyList() {
  bodyListEl.innerHTML = '';

  bodies.forEach((b, index) => {
    const row = document.createElement('div');
    row.className = 'body-row';

    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = colorOf(b.color, 10);
    row.appendChild(swatch);

    const label = document.createElement('span');
    label.className = 'body-label';
    label.textContent = `Body ${index + 1}`;
    row.appendChild(label);

    const sizeField = document.createElement('label');
    sizeField.className = 'field';
    const sizeCaption = document.createElement('span');
    sizeCaption.textContent = 'Size';
    const sizeInput = document.createElement('input');
    sizeInput.type = 'number';
    sizeInput.min = '2';
    sizeInput.max = '60';
    sizeInput.step = '1';
    sizeInput.value = b.size;
    sizeInput.addEventListener('change', () => {
      const v = parseInt(sizeInput.value, 10);
      b.size = Number.isFinite(v) ? Math.min(60, Math.max(2, v)) : DEFAULT_SIZE;
      sizeInput.value = b.size;
      if (!running) draw();
    });
    sizeField.appendChild(sizeCaption);
    sizeField.appendChild(sizeInput);
    row.appendChild(sizeField);

    const massField = document.createElement('label');
    massField.className = 'field';
    const massCaption = document.createElement('span');
    massCaption.textContent = 'Mass';
    const massInput = document.createElement('input');
    massInput.type = 'number';
    massInput.min = '0.1';
    massInput.max = '1000';
    massInput.step = '0.1';
    massInput.value = b.mass;
    massInput.addEventListener('change', () => {
      const v = parseFloat(massInput.value);
      b.mass = Number.isFinite(v) ? Math.min(1000, Math.max(0.1, v)) : DEFAULT_MASS;
      massInput.value = b.mass;
      if (!running) draw();
    });
    massField.appendChild(massCaption);
    massField.appendChild(massInput);
    row.appendChild(massField);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-btn';
    removeBtn.type = 'button';
    removeBtn.title = 'Remove body';
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', () => {
      removeBody(b.id);
      resetCamera();
      buildBodyList();
      if (!running) draw();
    });
    row.appendChild(removeBtn);

    bodyListEl.appendChild(row);
  });
}

/* ---------------------------------------------------------- */
/* canvas sizing                                               */
/* ---------------------------------------------------------- */

function resizeCanvas() {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
}

/* ---------------------------------------------------------- */
/* wiring                                                      */
/* ---------------------------------------------------------- */

addBtn.addEventListener('click', () => {
  addBody(DEFAULT_SIZE, DEFAULT_MASS);
  buildBodyList();
  if (!running) {
    resetCamera();
    draw();
  }
});

startBtn.addEventListener('click', () => {
  startSimulation();
});

resetBtn.addEventListener('click', () => {
  resetSimulation();
});

window.addEventListener('resize', () => {
  resizeCanvas();
  draw();
});

/* ---------------------------------------------------------- */
/* init                                                        */
/* ---------------------------------------------------------- */

function init() {
  for (let i = 0; i < INITIAL_BODY_COUNT; i++) {
    bodies.push(createBody(DEFAULT_SIZE, DEFAULT_MASS));
  }
  layoutBodies();
  resizeCanvas();
  resetCamera();
  buildBodyList();
  draw();
}

init();
