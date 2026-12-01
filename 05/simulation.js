(() => {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  N-Body simulation
   *  - Newtonian gravity between every pair of bodies
   *  - Velocity-Verlet integration (symplectic, good for orbits)
   *  - Momentum-conserving merges on collision
   *  - Camera keeps the system's center of mass centered on screen
   * ------------------------------------------------------------------ */

  const canvas = document.getElementById('sim');
  const ctx = canvas.getContext('2d');
  const wrap = document.getElementById('canvas-wrap');
  const hud = document.getElementById('hud');

  const startBtn = document.getElementById('start');
  const stopResetBtn = document.getElementById('stop-reset');
  const addRowBtn = document.getElementById('add-row');
  const rows = document.getElementById('body-rows');
  const note = document.getElementById('add-note');

  const gInput = document.getElementById('g');
  const gVal = document.getElementById('g-val');
  const speedInput = document.getElementById('speed');
  const speedVal = document.getElementById('speed-val');
  const trailsInput = document.getElementById('trails');
  const trailLenInput = document.getElementById('trail-len');
  const trailLenVal = document.getElementById('trail-len-val');
  const mergeInput = document.getElementById('merge');

  const TAU = Math.PI * 2;
  const MAX_BODIES = 100;

  const state = {
    running: false,
    G: 500,          // gravity constant
    timeScale: 1,    // time speed multiplier
    dtBase: 0.03,    // simulated time advanced per frame at 1x
    substeps: 4,     // integration substeps per frame
    softening: 3,    // px, softens the force law near r = 0
    trails: true,
    trailLength: 160,
    merge: true,
  };

  let bodies = [];

  /* ---------------- body helpers ---------------- */

  function randomColor() {
    return {
      h: Math.round(Math.random() * 360),
      s: Math.round(70 + Math.random() * 30),
      l: Math.round(55 + Math.random() * 15),
    };
  }

  function makeBody(x, y, vx, vy, mass, radius, color) {
    return {
      x, y, vx, vy,
      ax: 0, ay: 0,
      mass,
      radius,
      color,
      fill: `hsl(${color.h}, ${color.s}%, ${color.l}%)`,
      trail: [], // flat [x0, y0, x1, y1, ...] history
    };
  }

  function totalMass() {
    let m = 0;
    for (const b of bodies) m += b.mass;
    return m;
  }

  /* ---------------- physics ---------------- */

  // Pairwise Newtonian gravity, F = G*m1*m2/r^2, with distance softening.
  function computeAccels() {
    const G = state.G;
    const eps2 = state.softening * state.softening;
    for (const b of bodies) { b.ax = 0; b.ay = 0; }
    for (let i = 0; i < bodies.length; i++) {
      const bi = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const bj = bodies[j];
        const dx = bj.x - bi.x;
        const dy = bj.y - bi.y;
        const d2 = dx * dx + dy * dy + eps2;
        const invD = 1 / Math.sqrt(d2);
        const f = G * invD * invD * invD; // G / d^3
        bi.ax += f * bj.mass * dx;
        bi.ay += f * bj.mass * dy;
        bj.ax -= f * bi.mass * dx;
        bj.ay -= f * bi.mass * dy;
      }
    }
  }

  // Velocity-Verlet: x += v*h + 1/2 a h^2 ; v += 1/2 (a + a_new) h
  function integrate() {
    const h = (state.dtBase * state.timeScale) / state.substeps;
    for (let s = 0; s < state.substeps; s++) {
      for (const b of bodies) {
        b.x += b.vx * h + 0.5 * b.ax * h * h;
        b.y += b.vy * h + 0.5 * b.ay * h * h;
        b.vx += 0.5 * b.ax * h;
        b.vy += 0.5 * b.ay * h;
      }
      computeAccels();
      for (const b of bodies) {
        b.vx += 0.5 * b.ax * h;
        b.vy += 0.5 * b.ay * h;
      }
    }
  }

  // When two bodies overlap, the smaller is absorbed into the larger.
  // Mass, position and momentum are conserved; radius grows by volume.
  function mergeCollisions() {
    if (!state.merge || bodies.length < 2) return;
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < bodies.length && !merged; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i];
          const b = bodies[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const minDist = (a.radius + b.radius) * 0.85;
          if (dx * dx + dy * dy < minDist * minDist) {
            const big = a.mass >= b.mass ? a : b;
            const small = big === a ? b : a;
            const M = big.mass + small.mass;
            big.x = (big.x * big.mass + small.x * small.mass) / M;
            big.y = (big.y * big.mass + small.y * small.mass) / M;
            big.vx = (big.vx * big.mass + small.vx * small.mass) / M;
            big.vy = (big.vy * big.mass + small.vy * small.mass) / M;
            big.radius = Math.cbrt(big.radius ** 3 + small.radius ** 3);
            big.mass = M;
            big.trail.length = 0;
            bodies.splice(bodies.indexOf(small), 1);
            computeAccels();
            merged = true;
          }
        }
      }
    }
  }

  /* ---------------- setup ---------------- */

  // Fresh random system: one dominant "star" near the center plus a
  // handful of bodies scattered across a disk, each given the circular
  // orbital velocity for its distance so the cluster starts revolving.
  function initSystem() {
    bodies = [];
    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 600;
    const maxR = Math.min(w, h) / 2 - 60;

    const starMass = 1800 + Math.random() * 1200;
    const star = makeBody(
      (Math.random() - 0.5) * 24,
      (Math.random() - 0.5) * 24,
      0, 0,
      starMass,
      Math.cbrt(starMass) * 1.6,
      randomColor()
    );
    bodies.push(star);

    const count = 7 + Math.floor(Math.random() * 4); // 7..10 orbiters
    for (let i = 0; i < count; i++) {
      const r = 90 + Math.random() * Math.max(60, maxR - 110);
      const a = Math.random() * TAU;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      const mass = 10 + Math.random() * 120;
      const radius = 2.5 + Math.cbrt(mass) * 1.4;
      // Circular orbital speed v = sqrt(G * M / r), perpendicular to radius
      const v = Math.sqrt((state.G * starMass) / r);
      bodies.push(
        makeBody(x, y, -Math.sin(a) * v, Math.cos(a) * v, mass, radius, randomColor())
      );
    }

    // Cancel net momentum so the center of mass stays at the origin.
    let px = 0;
    let py = 0;
    for (const b of bodies) {
      px += b.mass * b.vx;
      py += b.mass * b.vy;
    }
    star.vx -= px / starMass;
    star.vy -= py / starMass;
    computeAccels();
  }

  // Add a user body: random non-overlapping position, circular orbital
  // velocity around the center of mass, and a tiny momentum correction on
  // every existing body so the system's net momentum is unchanged.
  function addBody(radius, mass) {
    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 600;
    const maxR = Math.min(w, h) / 2 - 50;

    let x = 0;
    let y = 0;
    let placed = false;
    for (let tries = 0; tries < 300 && !placed; tries++) {
      const r = 70 + Math.random() * Math.max(40, maxR - 80);
      const a = Math.random() * TAU;
      x = Math.cos(a) * r;
      y = Math.sin(a) * r;
      placed = bodies.every((b) => {
        const dx = b.x - x;
        const dy = b.y - y;
        return Math.sqrt(dx * dx + dy * dy) > b.radius + radius + 12;
      });
    }

    const rr = Math.max(1, Math.hypot(x, y));
    const v = Math.sqrt((state.G * (totalMass() + mass)) / rr);
    const vx = (-y / rr) * v;
    const vy = (x / rr) * v;
    bodies.push(makeBody(x, y, vx, vy, mass, radius, randomColor()));

    const M = totalMass();
    const dvx = (mass * vx) / M;
    const dvy = (mass * vy) / M;
    for (const b of bodies) {
      b.vx -= dvx;
      b.vy -= dvy;
    }
    computeAccels();
  }

  /* ---------------- rendering ---------------- */

  function render() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (bodies.length === 0) return;

    // Camera: keep the center of mass centered.
    let M = 0;
    let cx = 0;
    let cy = 0;
    for (const b of bodies) {
      M += b.mass;
      cx += b.x * b.mass;
      cy += b.y * b.mass;
    }
    const ox = w / 2 - cx / M;
    const oy = h / 2 - cy / M;

    // Trails, oldest segments most transparent.
    if (state.trails) {
      for (const b of bodies) {
        const t = b.trail;
        const n = t.length / 2;
        if (n < 2) continue;
        ctx.lineWidth = Math.max(1, b.radius * 0.45);
        ctx.lineCap = 'round';
        for (let i = 1; i < n; i++) {
          const alpha = 0.75 * (i / n);
          ctx.strokeStyle = `hsla(${b.color.h}, ${b.color.s}%, ${b.color.l}%, ${alpha})`;
          ctx.beginPath();
          ctx.moveTo(t[(i - 1) * 2] + ox, t[(i - 1) * 2 + 1] + oy);
          ctx.lineTo(t[i * 2] + ox, t[i * 2 + 1] + oy);
          ctx.stroke();
        }
      }
    }

    // Bodies.
    for (const b of bodies) {
      const x = b.x + ox;
      const y = b.y + oy;
      ctx.beginPath();
      ctx.arc(x, y, b.radius, 0, TAU);
      ctx.fillStyle = b.fill;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, b.radius, 0, TAU);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function updateHud() {
    hud.textContent =
      `bodies ${bodies.length} · ` +
      `${state.running ? 'running' : 'stopped'} · ` +
      `G ${state.G} · ${state.timeScale.toFixed(1)}×`;
  }

  function loop() {
    if (state.running) {
      integrate();
      mergeCollisions();
      if (state.trails) {
        const max = state.trailLength * 2;
        for (const b of bodies) {
          b.trail.push(b.x, b.y);
          if (b.trail.length > max) b.trail.splice(0, b.trail.length - max);
        }
      }
    }
    render();
    updateHud();
    requestAnimationFrame(loop);
  }

  /* ---------------- UI wiring ---------------- */

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);

  startBtn.addEventListener('click', () => {
    state.running = true;
    startBtn.classList.add('running');
    startBtn.textContent = '● Simulation running';
  });

  stopResetBtn.addEventListener('click', () => {
    state.running = false;
    startBtn.classList.remove('running');
    startBtn.textContent = '▶ Start Simulation';
    initSystem();
  });

  let noteTimer = null;
  function flash(msg) {
    note.textContent = msg;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { note.textContent = ''; }, 1800);
  }

  addRowBtn.addEventListener('click', () => {
    if (bodies.length >= MAX_BODIES) {
      flash(`Limit of ${MAX_BODIES} bodies reached.`);
      return;
    }
    const row = document.createElement('div');
    row.className = 'body-row';
    row.innerHTML =
      '<label class="field">Size (radius)' +
      '<input class="size" type="number" value="10" min="1" max="60" step="1"></label>' +
      '<label class="field">Mass' +
      '<input class="mass" type="number" value="10" min="1" max="5000" step="1"></label>' +
      '<button type="button" class="row-add">Add</button>';
    rows.appendChild(row);

    row.querySelector('.row-add').addEventListener('click', () => {
      let size = parseFloat(row.querySelector('.size').value);
      let mass = parseFloat(row.querySelector('.mass').value);
      if (!isFinite(size) || size <= 0) size = 10;
      if (!isFinite(mass) || mass <= 0) mass = 10;
      size = Math.min(60, Math.max(1, size));
      mass = Math.min(5000, Math.max(1, mass));
      addBody(size, mass);
      row.remove();
    });
  });

  gInput.addEventListener('input', () => {
    state.G = Number(gInput.value);
    gVal.textContent = gInput.value;
  });

  speedInput.addEventListener('input', () => {
    state.timeScale = Number(speedInput.value);
    speedVal.textContent = state.timeScale.toFixed(1) + '×';
  });

  trailsInput.addEventListener('change', () => {
    state.trails = trailsInput.checked;
    if (!state.trails) {
      for (const b of bodies) b.trail.length = 0;
    }
  });

  trailLenInput.addEventListener('input', () => {
    state.trailLength = Number(trailLenInput.value);
    trailLenVal.textContent = trailLenInput.value;
  });

  mergeInput.addEventListener('change', () => {
    state.merge = mergeInput.checked;
  });

  /* ---------------- go ---------------- */

  resize();
  initSystem();
  requestAnimationFrame(loop);
})();
