'use strict';

/* ============================================================
   N-Body 2D Simulation — native WebGL (no libraries)
   ============================================================ */

const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');

const stage = document.getElementById('stage');
const overlay = document.getElementById('overlay');

if (!gl) {
  document.body.insertAdjacentHTML(
    'afterbegin',
    '<p style="color:#fff;background:#b91c1c;padding:16px;margin:0;">' +
      'This browser does not support WebGL. Please try a modern browser.</p>'
  );
}

/* --------------------- Shader sources --------------------- */

const VS_SOURCE = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS_SOURCE = `
precision highp float;

uniform vec2  uResolution;   // canvas size in pixels (W, H)
uniform vec2  uCenter;       // body center in pixels
uniform float uRadius;       // body radius in pixels
uniform vec3  uColor;        // rgb in 0..1
uniform float uGlow;         // 1 = show edge glow, 0 = flat disc

void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 p = gl_FragCoord.xy;
  p.x *= aspect;
  vec2 c = uCenter;
  c.x *= aspect;

  float d = distance(p, c);
  float r = uRadius;

  // Bright disc from the core toward the edge.
  float disc = 1.0 - smoothstep(r * 0.12, r, d);

  // Soft glowing halo ring around the edge (spherical look).
  float halo = uGlow * exp(-abs(d - r) / (r * 0.45));

  // Dim / shrink the core slightly so bodies look like spheres, not flat disks.
  float coreShade = smoothstep(0.0, r * 0.6, d) * 0.35;

  float brightness = max(0.0, disc - coreShade) + halo;
  float alpha = min(1.0, disc + halo * 0.9);

  gl_FragColor = vec4(uColor * brightness, alpha);
}`;

/* --------------------- WebGL helpers --------------------- */

function compileShader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('Shader compile error: ' + log);
  }
  return shader;
}

let program;
let aPosLoc;
let uResLoc;
let uCenterLoc;
let uRadiusLoc;
let uColorLoc;
let uGlowLoc;
let quadBuffer;

if (gl) {
  program = gl.createProgram();
  gl.attachShader(program, compileShader(gl.VERTEX_SHADER, VS_SOURCE));
  gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, FS_SOURCE));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Program link error: ' + gl.getProgramInfoLog(program));
  }

  aPosLoc = gl.getAttribLocation(program, 'aPos');
  uResLoc = gl.getUniformLocation(program, 'uResolution');
  uCenterLoc = gl.getUniformLocation(program, 'uCenter');
  uRadiusLoc = gl.getUniformLocation(program, 'uRadius');
  uColorLoc = gl.getUniformLocation(program, 'uColor');
  uGlowLoc = gl.getUniformLocation(program, 'uGlow');

  // One full-screen quad (two triangles) reused for every body.
  quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );
}

/* --------------------- Physics state --------------------- */

/** @type {Array<{x:number,y:number,vx:number,vy:number,radius:number,mass:number,color:Float32Array}>} */
let bodies = [];
let running = false;
let G = 0.6;
let simSpeed = 1.0;
let showTrails = true;
let showGlow = true;

const SOFTENING = 6.0; // avoids singularities when bodies get very close

function step(dt) {
  const n = bodies.length;
  if (n === 0) return;

  const ax = new Float32Array(n);
  const ay = new Float32Array(n);

  // Pairwise gravitational acceleration (Newton's law, softened).
  for (let i = 0; i < n; i++) {
    const bi = bodies[i];
    for (let j = i + 1; j < n; j++) {
      const bj = bodies[j];
      let dx = bj.x - bi.x;
      let dy = bj.y - bi.y;
      let dist2 = dx * dx + dy * dy + SOFTENING * SOFTENING;
      const dist = Math.sqrt(dist2);
      const f = (G * bi.mass * bj.mass) / (dist2 * dist); // = F / dist
      const fx = f * dx;
      const fy = f * dy;
      ax[i] += fx / bi.mass;
      ay[i] += fy / bi.mass;
      ax[j] -= fx / bj.mass;
      ay[j] -= fy / bj.mass;
    }
  }

  // Semi-implicit (symplectic) Euler: velocity, then position.
  for (let i = 0; i < n; i++) {
    bodies[i].vx += ax[i] * dt;
    bodies[i].vy += ay[i] * dt;
  }
  for (let i = 0; i < n; i++) {
    const b = bodies[i];
    b.x += b.vx * dt;
    b.y += b.vy * dt;
  }
}

/* --------------------- Rendering --------------------- */

function drawBody(b) {
  gl.uniform2f(uResLoc, canvas.width, canvas.height);
  gl.uniform2f(uCenterLoc, b.x, b.y);
  gl.uniform1f(uRadiusLoc, b.radius);
  gl.uniform3fv(uColorLoc, b.color);
  gl.uniform1f(uGlowLoc, showGlow ? 1.0 : 0.0);

  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.enableVertexAttribArray(aPosLoc);
  gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
}

let lastFrameTs = 0;
let fpsAccum = 0;
let fpsFrames = 0;
let fpsDisplayValue = 0;

function frame(ts) {
  if (!running) return;
  requestAnimationFrame(frame);

  // Frame-rate independent timing (normalised to ~60fps baseline).
  const dtBase = lastFrameTs === 0 ? 1 : Math.min(3, ts / 16.667 - 1);
  lastFrameTs = ts;

  // A few substeps per frame for stability.
  const subDt = 0.22 * simSpeed;
  for (let s = 0; s < 4; s++) step(subDt);

  // Optional trail fade (clear with translucent black).
  if (showTrails) {
    gl.clearColor(0, 0, 0, 0.12);
  } else {
    gl.clearColor(0, 0, 0, 1);
  }
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (showGlow) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // additive glow
  } else {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  for (let i = 0; i < bodies.length; i++) {
    drawBody(bodies[i]);
  }

  // FPS accounting.
  fpsAccum += dtBase;
  fpsFrames++;
  if (fpsAccum >= 1) {
    fpsDisplayValue = Math.round(fpsFrames / fpsAccum);
    fpsAccum = 0;
    fpsFrames = 0;
  }

  updateStats();
}

/* --------------------- Body generation --------------------- */

function hslToRgb(h, s, l) {
  // h in [0,360], s,l in [0,100] -> returns [r,g,b] in [0,1]
  const c = (s / 100) * (1 - Math.abs(2 * l / 100 - 1));
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l / 100 - c / 2;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [r + m, g + m, b + m];
}

function randColor() {
  const h = Math.random() * 360;
  const s = 62 + Math.random() * 30;
  const l = 52 + Math.random() * 16;
  return Float32Array.from(hslToRgb(h, s, l));
}

function rand(a, b) {
  return a + Math.random() * (b - a);
}

/**
 * Assign a tangential (orbital) velocity to a body around (cx, cy), scaled
 * by the system's total mass. Bounded and numerically safe near the centre.
 */
function setOrbitalVel(b, cx, cy, G, totalMass) {
  const dx = b.x - cx;
  const dy = b.y - cy;
  const r2 = dx * dx + dy * dy;
  const r = Math.max(r2, 30); // floor to keep speed finite near the centre
  const speed = Math.sqrt((G * totalMass) / r) * rand(0.18, 0.42);

  // Random rotation sense; velocity perpendicular to the radial direction.
  const dir = Math.random() < 0.5 ? 1 : -1;

  if (r2 <= 0.01) { // body essentially at the centre -> no orbit defined
    b.vx = 0;
    b.vy = 0;
    return;
  }

  const inv = 1 / Math.sqrt(r2);
  b.vx = dir * speed * (-dy) * inv + rand(-0.15, 0.15) * speed;
  b.vy = dir * speed * (dx) * inv + rand(-0.15, 0.15) * speed;
}

/**
 * Spawn a set of bodies at random positions with tangential (orbital)
 * velocities around the centre of mass, so they revolve like planets.
 */
function spawnBodies(specs) {
  const w = stage.clientWidth || 800;
  const h = stage.clientHeight || 600;
  const cx = w / 2;
  const cy = h / 2;
  const spread = Math.min(w, h) * 0.34;

  const list = specs.map((spec) => {
    const angle = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.random()) * spread; // spread across disc
    const color = randColor();
    return {
      x: cx + Math.cos(angle) * rr,
      y: cy + Math.sin(angle) * rr,
      vx: 0,
      vy: 0,
      radius: spec.radius,
      mass: spec.mass,
      color,
    };
  });

  // Total mass for orbital speed scaling.
  let totalMass = 0;
  for (const b of list) totalMass += b.mass;

  // Give each body a tangential orbital velocity.
  for (const b of list) {
    setOrbitalVel(b, cx, cy, G, totalMass);
  }

  // Remove net linear momentum so the group orbits its own centre.
  let cmx = 0,
    cmy = 0;
  for (const b of list) {
    cmx += b.vx * b.mass;
    cmy += b.vy * b.mass;
  }
  for (const b of list) {
    b.vx -= cmx / totalMass;
    b.vy -= cmy / totalMass;
  }

  return list;
}

/* --------------------- Simulation control --------------------- */

function startSimulation(override) {
  if (!gl) return;

  const numBodies = clampInt(getVal('numBodies'), 1, 40);
  const specs = [];

  // Random bodies per the count slider.
  for (let i = 0; i < numBodies; i++) {
    specs.push({
      radius: clampInt(rand(8, 26), 4, 60),
      mass: clampInt(rand(8, 30), 1, 200),
    });
  }

  // Plus any user-defined custom bodies.
  const rows = document.querySelectorAll('.input-row');
  rows.forEach((row) => {
    const sizeEl = row.querySelector('.input-size');
    const massEl = row.querySelector('.input-mass');
    if (sizeEl && massEl) {
      specs.push({
        radius: clampInt(+sizeEl.value, 4, 80),
        mass: clampInt(+massEl.value, 1, 500),
      });
    }
  });

  // Allow overriding (used by canvas click).
  if (override) specs.push(override);

  bodies = spawnBodies(specs);
  running = true;
  lastFrameTs = 0;
  overlay.classList.add('hidden');
  updateStateDisplay();
  requestAnimationFrame(frame);
}

function stopAndReset() {
  running = false;
  bodies = [];
  updateStats();
  updateStateDisplay();
  overlay.classList.remove('hidden');

  // Clear the canvas to solid black.
  if (gl) {
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
}

function clampInt(v, lo, hi) {
  let n = Math.floor(v);
  if (Number.isNaN(n)) n = lo;
  return Math.max(lo, Math.min(hi, n));
}

function getVal(id) {
  return +document.getElementById(id).value;
}

function updateStats() {
  document.getElementById('bodyCountDisplay').textContent = bodies.length;
  document.getElementById('fpsDisplay').textContent = running ? fpsDisplayValue : 0;
}

function updateStateDisplay() {
  document.getElementById('stateDisplay').textContent = running ? 'running' : 'stopped';
}

/* --------------------- Resize --------------------- */

function resize() {
  if (!gl) return;
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (w === 0 || h === 0) return;
  canvas.width = w;
  canvas.height = h;
  gl.viewport(0, 0, w, h);
}

window.addEventListener('resize', resize);

/* --------------------- Canvas click: add a body --------------------- */

canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const w = stage.clientWidth || 800;
  const h = stage.clientHeight || 600;
  const cx = w / 2;
  const cy = h / 2;

  const spec = {
    radius: clampInt(rand(10, 26), 4, 60),
    mass: clampInt(rand(10, 30), 1, 200),
  };

  const created = {
    x,
    y,
    vx: 0,
    vy: 0,
    radius: spec.radius,
    mass: spec.mass,
    color: randColor(),
  };

  // Tangential velocity about the system centre, consistent with spawn.
  const totalMass = bodies.reduce((s, b) => s + b.mass, 0) + spec.mass;
  setOrbitalVel(created, cx, cy, G, totalMass);

  bodies.push(created);

  if (!running) {
    startSimulation(created); // start automatically, keep the created body
  }
});

/* --------------------- UI wiring --------------------- */

function getNumBodies() {
  return clampInt(getVal('numBodies'), 1, 40);
}

function updateSliderLabels() {
  document.getElementById('numBodiesVal').textContent = getNumBodies();
  document.getElementById('gravityVal').textContent = getVal('gravity').toFixed(2);
  document.getElementById('speedVal').textContent = getVal('simSpeed').toFixed(1) + 'x';
}

// Keep physics parameters live.
document.getElementById('gravity').addEventListener('input', (e) => {
  G = +e.target.value;
  updateSliderLabels();
});
document.getElementById('simSpeed').addEventListener('input', (e) => {
  simSpeed = +e.target.value;
  updateSliderLabels();
});
document.getElementById('numBodies').addEventListener('input', (e) => {
  updateSliderLabels();
});
document.getElementById('trails').addEventListener('change', (e) => {
  showTrails = e.target.checked;
});
document.getElementById('glow').addEventListener('change', (e) => {
  showGlow = e.target.checked;
});

document.getElementById('startBtn').addEventListener('click', () => startSimulation());
document.getElementById('stopResetBtn').addEventListener('click', stopAndReset);

/* ---- Custom body input rows ---- */

const bodyInputs = document.getElementById('bodyInputs');
let bodyRowCounter = 0;

function createBodyRow(size = 10, mass = 10) {
  const row = document.createElement('div');
  row.className = 'input-row';
  row.dataset.rowId = ++bodyRowCounter;

  const sizeLabel = document.createElement('label');
  sizeLabel.className = 'field';
  sizeLabel.innerHTML = '<span>Size</span>';
  const sizeInput = document.createElement('input');
  sizeInput.type = 'number';
  sizeInput.className = 'input-size';
  sizeInput.min = '2';
  sizeInput.max = '100';
  sizeInput.value = String(size);

  const massLabel = document.createElement('label');
  massLabel.className = 'field';
  massLabel.innerHTML = '<span>Mass</span>';
  const massInput = document.createElement('input');
  massInput.type = 'number';
  massInput.className = 'input-mass';
  massInput.min = '1';
  massInput.max = '1000';
  massInput.value = String(mass);

  sizeLabel.appendChild(sizeInput);
  massLabel.appendChild(massInput);

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'remove-row';
  removeBtn.title = 'Remove this body';
  removeBtn.textContent = '✕';
  removeBtn.addEventListener('click', () => row.remove());

  row.appendChild(sizeLabel);
  row.appendChild(massLabel);
  row.appendChild(removeBtn);
  bodyInputs.appendChild(row);
  return row;
}

document.getElementById('addBodyBtn').addEventListener('click', () => {
  createBodyRow(10, 10);
});

/* --------------------- Init --------------------- */

// Seed one sample custom body so the control panel isn't empty.
createBodyRow(10, 10);

resize();
updateSliderLabels();
updateStats();
updateStateDisplay();
