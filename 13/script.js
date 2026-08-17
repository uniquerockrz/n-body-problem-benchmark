/* N-Body Problem — 2D gravity simulation, no external libraries. */
(() => {
  'use strict';

  /* ---------- DOM ---------- */
  const canvas = document.getElementById('sim');
  const ctx = canvas.getContext('2d');
  const wrap = document.getElementById('canvas-wrap');
  const stopBtn = document.getElementById('stopBtn');
  const resetBtn = document.getElementById('resetBtn');
  const startBtn = document.getElementById('startBtn');
  const addBodyBtn = document.getElementById('addBodyBtn');
  const sizeInput = document.getElementById('sizeInput');
  const massInput = document.getElementById('massInput');
  const statsEl = document.getElementById('stats');
  const hintEl = document.getElementById('hint');
  const gSlider = document.getElementById('gSlider');
  const gVal = document.getElementById('gVal');
  const speedSlider = document.getElementById('speedSlider');
  const speedVal = document.getElementById('speedVal');
  const countSlider = document.getElementById('countSlider');
  const countVal = document.getElementById('countVal');
  const spreadSlider = document.getElementById('spreadSlider');
  const spreadVal = document.getElementById('spreadVal');
  const trailsChk = document.getElementById('trailsChk');

  /* ---------- Constants ---------- */
  const SOFTENING2 = 16;   // gravity softening length² (prevents singular forces)
  const SUBSTEPS = 4;      // physics substeps per animation frame
  const BASE_DT = 0.35;    // world-time advanced per 60fps frame at 1× speed
  const STAR_MASS = 4000;  // central star dominates the system
  const STAR_RADIUS = 12;
  const MAX_BODIES = 300;

  /* ---------- State ---------- */
  const state = {
    bodies: [],
    running: false,
    started: false,
    time: 0,
    G: 1,
    speed: 1,
    count: 8,
    spread: 250,
    trails: true,
  };

  let viewScale = 1;
  let dpr = 1;

  /* ---------- Helpers ---------- */
  const rand = (a, b) => a + Math.random() * (b - a);
  const randColor = (hMin, hMax) =>
    `hsl(${rand(hMin, hMax) | 0}, ${70 + rand(0, 30) | 0}%, ${55 + rand(0, 15) | 0}%)`;

  function makeBody(x, y, vx, vy, mass, radius, color) {
    return { x, y, vx, vy, ax: 0, ay: 0, mass, radius, color, dead: false };
  }

  function clampNum(value, min, max, fallback) {
    const n = parseFloat(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  // Tangential velocity for a near-circular orbit at distance r from `anchor`,
  // added to the anchor's own velocity.
  function orbitalVelocity(anchor, dx, dy) {
    const r = Math.hypot(dx, dy);
    const v = Math.sqrt(Math.max(state.G, 0) * anchor.mass / r);
    const wobble = rand(0.94, 1.06);
    return {
      vx: anchor.vx + (-dy / r) * v * wobble,
      vy: anchor.vy + (dx / r) * v * wobble,
    };
  }

  /* ---------- Scene ---------- */
  function reset() {
    const wasRunning = state.running;
    state.bodies.length = 0;
    state.time = 0;
    state.started = false;
    state.running = false;

    // Central star at the origin.
    const star = makeBody(0, 0, 0, 0, STAR_MASS, STAR_RADIUS, randColor(18, 55));
    state.bodies.push(star);

    // Planets at random points within the spread, on near-circular orbits.
    for (let i = 0; i < state.count; i++) {
      const r = state.spread * rand(0.3, 1);
      const a = rand(0, Math.PI * 2);
      const dx = Math.cos(a) * r;
      const dy = Math.sin(a) * r;
      const { vx, vy } = orbitalVelocity(star, dx, dy);
      state.bodies.push(makeBody(dx, dy, vx, vy, rand(5, 15), rand(2.5, 6), randColor(0, 360)));
    }

    // Give the star the velocity that zeroes the total momentum, so the
    // system's centre of mass (and the scene) stays fixed on screen.
    let px = 0, py = 0;
    for (let i = 1; i < state.bodies.length; i++) {
      px += state.bodies[i].mass * state.bodies[i].vx;
      py += state.bodies[i].mass * state.bodies[i].vy;
    }
    star.vx = -px / STAR_MASS;
    star.vy = -py / STAR_MASS;

    recomputeView();
    fullClear();
    if (wasRunning) state.running = true;
    syncButtons();
    updateStats();
  }

  function addBody(size, mass) {
    if (state.bodies.length >= MAX_BODIES) return;
    let anchor = state.bodies[0];
    for (const b of state.bodies) if (b.mass > anchor.mass) anchor = b;
    const r = state.spread * rand(0.35, 1.15);
    const a = rand(0, Math.PI * 2);
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    const { vx, vy } = orbitalVelocity(anchor, dx, dy);
    state.bodies.push(makeBody(anchor.x + dx, anchor.y + dy, vx, vy, mass, size, randColor(0, 360)));
    updateStats();
  }

  /* ---------- Physics ---------- */
  function physicsStep(h) {
    const bodies = state.bodies;
    const n = bodies.length;
    const G = state.G;

    for (let i = 0; i < n; i++) {
      bodies[i].ax = 0;
      bodies[i].ay = 0;
    }

    // Pairwise gravitational accelerations: a = G·m_other / d² (softened).
    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      for (let j = i + 1; j < n; j++) {
        const bj = bodies[j];
        const dx = bj.x - bi.x;
        const dy = bj.y - bi.y;
        const d2 = dx * dx + dy * dy + SOFTENING2;
        const f = G / (d2 * Math.sqrt(d2)); // G / d³
        const fx = f * dx;
        const fy = f * dy;
        bi.ax += fx * bj.mass;
        bi.ay += fy * bj.mass;
        bj.ax -= fx * bi.mass;
        bj.ay -= fy * bi.mass;
      }
    }

    // Symplectic (semi-implicit) Euler — energy-stable for orbital motion.
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      b.vx += b.ax * h;
      b.vy += b.ay * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
    }
  }

  // Overlapping bodies merge, conserving mass and momentum.
  function mergeCollisions() {
    const bodies = state.bodies;
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      if (a.dead) continue;
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (b.dead) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const rr = a.radius + b.radius;
        if (dx * dx + dy * dy < rr * rr) {
          const M = a.mass + b.mass;
          const big = a.mass >= b.mass ? a : b;
          big.x = (a.x * a.mass + b.x * b.mass) / M;
          big.y = (a.y * a.mass + b.y * b.mass) / M;
          big.vx = (a.vx * a.mass + b.vx * b.mass) / M;
          big.vy = (a.vy * a.mass + b.vy * b.mass) / M;
          big.mass = M;
          big.radius = Math.min(45, Math.cbrt(a.radius ** 3 + b.radius ** 3));
          (big === a ? b : a).dead = true;
          if (big !== a) break; // a was consumed; stop comparing it
        }
      }
    }
    for (let i = bodies.length - 1; i >= 0; i--) {
      if (bodies[i].dead) bodies.splice(i, 1);
    }
  }

  /* ---------- Rendering ---------- */
  function recomputeView() {
    const rect = wrap.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    viewScale = Math.min(rect.width, rect.height) / (2 * state.spread * 1.3);
  }

  function fullClear() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function render() {
    if (state.trails) {
      // Fade the previous frame instead of clearing → motion trails.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      fullClear();
    }

    // World coords: origin at canvas centre, viewScale px per world unit.
    ctx.setTransform(
      dpr * viewScale, 0, 0,
      dpr * viewScale,
      canvas.width / 2,
      canvas.height / 2
    );

    for (const b of state.bodies) {
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.25; // soft glow
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius * 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;    // solid core
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /* ---------- UI ---------- */
  function updateStats() {
    statsEl.textContent = `Bodies: ${state.bodies.length} · t = ${state.time.toFixed(1)}`;
    addBodyBtn.disabled = state.bodies.length >= MAX_BODIES;
  }

  function syncButtons() {
    stopBtn.disabled = !state.running;
    startBtn.disabled = state.running;
    startBtn.textContent = state.running
      ? '▶ Running…'
      : state.started ? '▶ Resume Simulation' : '▶ Start Simulation';
    hintEl.textContent = state.started
      ? 'Paused — press Start to resume'
      : 'Press Start to launch the simulation';
    hintEl.style.opacity = state.running ? '0' : '1';
  }

  function setRunning(run) {
    state.running = run;
    if (run) state.started = true;
    syncButtons();
  }

  /* ---------- Events ---------- */
  startBtn.addEventListener('click', () => setRunning(true));
  stopBtn.addEventListener('click', () => setRunning(false));
  resetBtn.addEventListener('click', reset);

  addBodyBtn.addEventListener('click', () => {
    addBody(
      clampNum(sizeInput.value, 1, 40, 10),
      clampNum(massInput.value, 1, 100000, 10)
    );
    sizeInput.value = '10';
    massInput.value = '10';
  });
  for (const input of [sizeInput, massInput]) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addBodyBtn.click();
    });
  }

  gSlider.addEventListener('input', () => {
    state.G = parseFloat(gSlider.value);
    gVal.textContent = state.G.toFixed(1);
  });
  speedSlider.addEventListener('input', () => {
    state.speed = parseFloat(speedSlider.value);
    speedVal.textContent = state.speed.toFixed(1) + '×';
  });
  countSlider.addEventListener('input', () => {
    state.count = parseInt(countSlider.value, 10);
    countVal.textContent = state.count;
  });
  spreadSlider.addEventListener('input', () => {
    state.spread = parseInt(spreadSlider.value, 10);
    spreadVal.textContent = state.spread;
    recomputeView();
    fullClear();
  });
  trailsChk.addEventListener('change', () => {
    state.trails = trailsChk.checked;
  });

  window.addEventListener('resize', () => {
    recomputeView();
    fullClear();
  });
  new ResizeObserver(() => {
    recomputeView();
    fullClear();
  }).observe(wrap);

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setRunning(!state.running);
    } else if (e.key === 'r' || e.key === 'R') {
      reset();
    }
  });

  /* ---------- Main loop ---------- */
  let last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.1) dt = 0.1; // clamp after the tab was hidden

    if (state.running) {
      const h = (dt * 60 * BASE_DT * state.speed) / SUBSTEPS;
      for (let s = 0; s < SUBSTEPS; s++) physicsStep(h);
      mergeCollisions();
      state.time += dt * 60 * BASE_DT * state.speed;
      updateStats();
    }
    render();
  }

  /* ---------- Init ---------- */
  reset();
  requestAnimationFrame(frame);
})();
