(function () {
  'use strict';

  // ---------- State ----------
  const state = {
    bodies: [],        // { id, x, y, vx, vy, radius, mass, color, trail: [] }
    running: false,
    initialized: false,
    time: 0,
    gravity: 1,
    timeScale: 1,
    showTrails: true,
    nextId: 1,
    fps: 0,
    lastFrame: 0,
    fpsFrames: 0,
    fpsTime: 0,
    trailMax: 60,
  };

  const canvas = document.getElementById('sim-canvas');
  const ctx = canvas.getContext('2d');
  const bodiesList = document.getElementById('bodies-list');
  const gravityInput = document.getElementById('gravity-input');
  const timescaleInput = document.getElementById('timescale-input');
  const trailsInput = document.getElementById('trails-input');
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  const resetBtn = document.getElementById('reset-btn');
  const addBodyBtn = document.getElementById('add-body-btn');
  const statTime = document.getElementById('stat-time');
  const statBodies = document.getElementById('stat-bodies');
  const statMass = document.getElementById('stat-mass');
  const statFps = document.getElementById('stat-fps');

  const BASE_DT = 1 / 60; // simulation step (seconds of sim time)
  const SUBSTEPS = 4;     // integration substeps per frame

  // ---------- Sizing ----------
  function resizeCanvas() {
    const wrap = document.getElementById('canvas-wrap');
    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resizeCanvas);

  // ---------- Random helpers ----------
  function randomColor() {
    // bright, saturated colors that read well on black
    const hue = Math.floor(Math.random() * 360);
    return `hsl(${hue}, 85%, ${55 + Math.floor(Math.random() * 15)}%)`;
  }

  function canvasSize() {
    const rect = canvas.getBoundingClientRect();
    return { w: rect.width, h: rect.height };
  }

  // ---------- Initialization ----------
  function initBodies() {
    const { w, h } = canvasSize();
    // random cluster center
    const cx = w * (0.3 + Math.random() * 0.4);
    const cy = h * (0.3 + Math.random() * 0.4);
    const spread = Math.min(w, h) * 0.22;

    // cluster center of mass for orbital speeds
    let mx = 0, my = 0, tot = 0;
    state.bodies.forEach(b => {
      b.x = cx + (Math.random() - 0.5) * 2 * spread;
      b.y = cy + (Math.random() - 0.5) * 2 * spread;
      mx += b.x * b.mass; my += b.y * b.mass; tot += b.mass;
    });
    const comX = mx / tot, comY = my / tot;

    // ensure bodies start at least some minimum distance apart
    for (let i = 0; i < state.bodies.length; i++) {
      for (let j = i + 1; j < state.bodies.length; j++) {
        const a = state.bodies[i], b = state.bodies[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const minDist = (a.radius + b.radius) * 2.5;
        if (d < minDist) {
          if (d < 0.01) { dx = 1; dy = 0; d = 1; }
          const push = (minDist - d) / 2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
        }
      }
    }

    // total mass for orbital speeds
    tot = state.bodies.reduce((s, b) => s + b.mass, 0);

    state.bodies.forEach(b => {
      const dx = b.x - comX, dy = b.y - comY;
      const dist = Math.max(Math.hypot(dx, dy), 20);
      // circular-orbit speed around the cluster center
      const v = Math.sqrt((state.gravity * tot) / dist);
      // tangential direction (perpendicular to radial direction)
      const sign = Math.random() < 0.5 ? 1 : -1;
      b.vx = (-dy / dist) * v * sign * (0.85 + Math.random() * 0.3);
      b.vy = (dx / dist) * v * sign * (0.85 + Math.random() * 0.3);
      b.trail = [];
    });

    state.time = 0;
    state.initialized = true;
  }

  function makeBody(radius, mass) {
    const { w, h } = canvasSize();
    const cx = w * 0.5 + (Math.random() - 0.5) * w * 0.3;
    const cy = h * 0.5 + (Math.random() - 0.5) * h * 0.3;
    return {
      id: state.nextId++,
      x: cx, y: cy, vx: 0, vy: 0,
      radius: radius,
      mass: mass,
      color: randomColor(),
      trail: [],
    };
  }

  function spawnBodyOrbital(b) {
    // give a freshly added body an orbital velocity around the cluster center
    const { w, h } = canvasSize();
    let mx = 0, my = 0, tot = 0;
    state.bodies.forEach(x => { mx += x.x * x.mass; my += x.y * x.mass; tot += x.mass; });
    const comX = tot ? mx / tot : w / 2, comY = tot ? my / tot : h / 2;
    const dx = b.x - comX, dy = b.y - comY;
    const dist = Math.max(Math.hypot(dx, dy), 20);
    const v = Math.sqrt((state.gravity * tot) / dist);
    const sign = Math.random() < 0.5 ? 1 : -1;
    b.vx = (-dy / dist) * v * sign * (0.85 + Math.random() * 0.3);
    b.vy = (dx / dist) * v * sign * (0.85 + Math.random() * 0.3);
  }

  // ---------- Physics ----------
  function step(dt) {
    const G = state.gravity;
    const bodies = state.bodies;

    // acceleration due to all other bodies
    for (const b of bodies) { b.ax = 0; b.ay = 0; }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist2 = dx * dx + dy * dy + 1e-9;
        const dist = Math.sqrt(dist2);
        const force = (G * a.mass * b.mass) / dist2;
        const fx = (force * dx) / dist;
        const fy = (force * dy) / dist;
        a.ax += fx / a.mass;
        a.ay += fy / a.mass;
        b.ax -= fx / b.mass;
        b.ay -= fy / b.mass;
      }
    }
    for (const b of bodies) {
      b.vx += b.ax * dt;
      b.vy += b.ay * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (state.showTrails) {
        b.trail.push({ x: b.x, y: b.y });
        if (b.trail.length > state.trailMax) b.trail.shift();
      }
    }
    state.time += dt;
  }

  // ---------- Rendering ----------
  function draw() {
    const { w, h } = canvasSize();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    // trails
    if (state.showTrails) {
      for (const b of state.bodies) {
        if (b.trail.length < 2) continue;
        ctx.strokeStyle = b.color;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(b.trail[0].x, b.trail[0].y);
        for (let i = 1; i < b.trail.length; i++) ctx.lineTo(b.trail[i].x, b.trail[i].y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // bodies
    for (const b of state.bodies) {
      const grad = ctx.createRadialGradient(
        b.x - b.radius * 0.3, b.y - b.radius * 0.3, b.radius * 0.2,
        b.x, b.y, b.radius
      );
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.25, b.color);
      grad.addColorStop(1, shadeColor(b.color, -0.4));
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function shadeColor(hsl, amount) {
    // hsl is like "hsl(120, 85%, 65%)" — darken/lighten by adjusting lightness
    const m = hsl.match(/hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/);
    if (!m) return hsl;
    const h = m[1], s = m[2];
    let l = parseInt(m[3], 10) + amount * 100;
    l = Math.max(5, Math.min(95, l));
    return `hsl(${h}, ${s}%, ${l}%)`;
  }

  // ---------- Sidebar rendering ----------
  function renderBodiesList() {
    bodiesList.innerHTML = '';
    state.bodies.forEach((b, i) => {
      const row = document.createElement('div');
      row.className = 'body-row';
      row.innerHTML = `
        <span class="swatch" style="background:${b.color}"></span>
        <label>Size
          <input type="number" min="1" max="200" step="1" value="${b.radius}" data-id="${b.id}" data-field="size">
        </label>
        <label>Mass
          <input type="number" min="0.1" max="1000" step="0.5" value="${b.mass}" data-id="${b.id}" data-field="mass">
        </label>
        <button type="button" class="remove-btn" data-id="${b.id}" title="Remove body">×</button>
      `;
      bodiesList.appendChild(row);
    });
  }

  bodiesList.addEventListener('change', (e) => {
    const target = e.target;
    if (!target.matches('input[data-id]')) return;
    const id = Number(target.dataset.id);
    const body = state.bodies.find(b => b.id === id);
    if (!body) return;
    const field = target.dataset.field;
    let val = parseFloat(target.value);
    if (!isFinite(val)) val = field === 'size' ? 10 : 10;
    if (field === 'size') {
      val = Math.max(1, Math.min(200, val));
      body.radius = val;
    } else {
      val = Math.max(0.1, Math.min(1000, val));
      body.mass = val;
    }
    target.value = val;
    updateStats();
  });

  bodiesList.addEventListener('click', (e) => {
    const btn = e.target.closest('.remove-btn');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    state.bodies = state.bodies.filter(b => b.id !== id);
    renderBodiesList();
    updateStats();
    if (state.bodies.length === 0) {
      state.running = false;
      startBtn.disabled = true;
    }
  });

  // ---------- Controls ----------
  gravityInput.addEventListener('change', () => {
    const v = parseFloat(gravityInput.value);
    state.gravity = isFinite(v) && v > 0 ? v : 1;
    gravityInput.value = state.gravity;
  });

  timescaleInput.addEventListener('change', () => {
    const v = parseFloat(timescaleInput.value);
    state.timeScale = isFinite(v) && v > 0 ? v : 1;
    timescaleInput.value = state.timeScale;
  });

  trailsInput.addEventListener('change', () => {
    state.showTrails = trailsInput.checked;
    if (!state.showTrails) state.bodies.forEach(b => b.trail = []);
  });

  addBodyBtn.addEventListener('click', () => {
    const body = makeBody(10, 10);
    state.bodies.push(body);
    if (state.initialized) {
      // keep the orbital behavior of the new body around the cluster center
      spawnBodyOrbital(body);
    }
    renderBodiesList();
    updateStats();
    startBtn.disabled = false;
  });

  stopBtn.addEventListener('click', () => {
    state.running = false;
    startBtn.textContent = 'Start';
    startBtn.disabled = false;
    stopBtn.disabled = true;
    resetBtn.disabled = false;
  });

  resetBtn.addEventListener('click', () => {
    state.running = false;
    state.time = 0;
    state.initialized = false;
    startBtn.textContent = 'Start';
    startBtn.disabled = false;
    stopBtn.disabled = true;
    resetBtn.disabled = false;
    if (state.bodies.length === 0) {
      // keep at least the default bodies if user removed them all
      state.bodies.push(makeBody(10, 10));
      renderBodiesList();
    }
    initBodies();
    updateStats();
  });

  startBtn.addEventListener('click', () => {
    if (state.bodies.length === 0) {
      state.bodies.push(makeBody(10, 10));
      renderBodiesList();
    }
    if (!state.initialized) {
      initBodies();
    }
    state.running = true;
    startBtn.textContent = 'Paused';
    startBtn.disabled = true;
    stopBtn.disabled = false;
    resetBtn.disabled = false;
  });

  // ---------- Stats ----------
  function updateStats() {
    statBodies.textContent = state.bodies.length;
    statMass.textContent = state.bodies.reduce((s, b) => s + b.mass, 0).toFixed(1);
  }

  // ---------- Main loop ----------
  function frame(ts) {
    // FPS tracking
    if (state.lastFrame) {
      const dt = ts - state.lastFrame;
      state.fpsTime += dt; state.fpsFrames += 1;
      if (state.fpsTime >= 500) {
        state.fps = Math.round((state.fpsFrames * 1000) / state.fpsTime);
        state.fpsFrames = 0; state.fpsTime = 0;
        statFps.textContent = state.fps;
      }
    }
    state.lastFrame = ts;

    if (state.running && state.bodies.length > 0) {
      const dt = BASE_DT * state.timeScale;
      const sub = SUBSTEPS;
      for (let i = 0; i < sub; i++) step(dt / sub);
      statTime.textContent = state.time.toFixed(2) + ' s';
    }

    draw();
    requestAnimationFrame(frame);
  }

  // ---------- Boot ----------
  resizeCanvas();
  // start with 3 default bodies
  for (let i = 0; i < 3; i++) state.bodies.push(makeBody(10, 10));
  renderBodiesList();
  updateStats();
  requestAnimationFrame(frame);
})();
