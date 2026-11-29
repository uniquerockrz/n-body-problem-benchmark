(function () {
  'use strict';

  // --------------------------------------------------------------
  // DOM
  // --------------------------------------------------------------
  const canvas = document.getElementById('sim-canvas');
  const wrap = document.getElementById('canvas-wrap');
  const bodiesList = document.getElementById('bodies-list');
  const bodyCount = document.getElementById('body-count');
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
  const webglError = document.getElementById('webgl-error');

  // --------------------------------------------------------------
  // State
  // --------------------------------------------------------------
  const state = {
    bodies: [],        // { id, x, y, vx, vy, radius, mass, color, trail: [{x,y}] }
    running: false,
    initialized: false,
    time: 0,
    gravity: 40000,
    timeScale: 1,
    showTrails: true,
    nextId: 1,
    trailMax: 160,
    softening: 0.6,
    rotationSign: 1,
    orbitScale: 0.55,
  };

  const BASE_DT = 1 / 60;   // seconds of sim time per frame
  const SUBSTEPS = 4;       // substeps per frame (velocity Verlet)

  // --------------------------------------------------------------
  // WebGL setup
  // --------------------------------------------------------------
  const gl = canvas.getContext('webgl', { alpha: false, antialias: true });
  let glReady = !!gl;
  if (!gl) {
    webglError.classList.remove('hidden');
  }

  const DISC_VERT = `
    attribute vec2 a_pos;
    uniform vec2 u_center;
    uniform float u_radius;
    uniform vec2 u_resolution;
    uniform float u_dpr;
    varying vec2 v_local;
    void main() {
      vec2 world = (u_center + a_pos * u_radius) * u_dpr;
      v_local = a_pos;
      vec2 clip = vec2(world.x / u_resolution.x * 2.0 - 1.0,
                      1.0 - world.y / u_resolution.y * 2.0);
      gl_Position = vec4(clip, 0.0, 1.0);
    }`;

  const DISC_FRAG = `
    precision mediump float;
    uniform vec3 u_color;
    uniform float u_glow;
    varying vec2 v_local;
    void main() {
      float d = length(v_local);
      if (d > 1.0) discard;
      if (u_glow > 0.5) {
        float a = pow(1.0 - d, 2.4) * 0.30;
        gl_FragColor = vec4(u_color, a);
        return;
      }
      // spherical shading: highlight toward upper-left
      vec2 highlight = vec2(-0.34, -0.34);
      float dd = length(v_local - highlight);
      float t = smoothstep(0.0, 1.75, dd);
      vec3 lit = mix(u_color * 1.65 + vec3(0.12), u_color * 0.26, t);
      float rim = smoothstep(0.72, 1.0, d) * 0.30;
      lit += u_color * rim;
      float alpha = 1.0 - smoothstep(0.9, 1.0, d);
      gl_FragColor = vec4(lit, alpha);
    }`;

  const TRAIL_VERT = `
    attribute vec2 a_pos;
    uniform vec2 u_resolution;
    uniform float u_dpr;
    void main() {
      vec2 world = a_pos * u_dpr;
      vec2 clip = vec2(world.x / u_resolution.x * 2.0 - 1.0,
                      1.0 - world.y / u_resolution.y * 2.0);
      gl_Position = vec4(clip, 0.0, 1.0);
    }`;

  const TRAIL_FRAG = `
    precision mediump float;
    uniform vec3 u_color;
    void main() {
      gl_FragColor = vec4(u_color, 0.42);
    }`;

  function compileShader(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error('Shader error: ' + gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function linkProgram(vs, fs) {
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Link error: ' + gl.getProgramInfoLog(program));
    }
    return program;
  }

  let discProgram, discLocs, trailProgram, trailLocs;
  let discVBO, discCount;
  let trailBuffer;

  if (glReady) {
    const discVS = compileShader(gl.VERTEX_SHADER, DISC_VERT);
    const discFS = compileShader(gl.FRAGMENT_SHADER, DISC_FRAG);
    discProgram = linkProgram(discVS, discFS);
    discLocs = {
      a_pos: gl.getAttribLocation(discProgram, 'a_pos'),
      u_center: gl.getUniformLocation(discProgram, 'u_center'),
      u_radius: gl.getUniformLocation(discProgram, 'u_radius'),
      u_resolution: gl.getUniformLocation(discProgram, 'u_resolution'),
      u_dpr: gl.getUniformLocation(discProgram, 'u_dpr'),
      u_color: gl.getUniformLocation(discProgram, 'u_color'),
      u_glow: gl.getUniformLocation(discProgram, 'u_glow'),
    };

    const trailVS = compileShader(gl.VERTEX_SHADER, TRAIL_VERT);
    const trailFS = compileShader(gl.FRAGMENT_SHADER, TRAIL_FRAG);
    trailProgram = linkProgram(trailVS, trailFS);
    trailLocs = {
      a_pos: gl.getAttribLocation(trailProgram, 'a_pos'),
      u_resolution: gl.getUniformLocation(trailProgram, 'u_resolution'),
      u_dpr: gl.getUniformLocation(trailProgram, 'u_dpr'),
      u_color: gl.getUniformLocation(trailProgram, 'u_color'),
    };

    // unit circle triangle fan (shared geometry, radius via uniform)
    const SEG = 56;
    const verts = new Float32Array((SEG + 2) * 2);
    verts[0] = 0; verts[1] = 0; // center
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      verts[(i + 1) * 2] = Math.cos(a);
      verts[(i + 1) * 2 + 1] = Math.sin(a);
    }
    discCount = SEG + 2;
    discVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, discVBO);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    trailBuffer = gl.createBuffer();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return [1, 1, 1];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // --------------------------------------------------------------
  // Sizing
  // --------------------------------------------------------------
  function resizeCanvas() {
    const rect = wrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    if (glReady) gl.viewport(0, 0, canvas.width, canvas.height);
  }
  window.addEventListener('resize', resizeCanvas);

  function canvasSize() {
    const rect = canvas.getBoundingClientRect();
    return { w: rect.width, h: rect.height };
  }

  // --------------------------------------------------------------
  // Random helpers
  // --------------------------------------------------------------
  function randomColor() {
    const hue = Math.floor(Math.random() * 360);
    const light = 58 + Math.floor(Math.random() * 12);
    return hslToHex(hue, 78 + Math.floor(Math.random() * 16), light);
  }

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const to = x => Math.round(x * 255).toString(16).padStart(2, '0');
    return '#' + to(f(0)) + to(f(8)) + to(f(4));
  }

  function randomClusterCenter() {
    const { w, h } = canvasSize();
    return {
      cx: w * (0.32 + Math.random() * 0.36),
      cy: h * (0.32 + Math.random() * 0.36),
    };
  }

  // --------------------------------------------------------------
  // Bodies
  // --------------------------------------------------------------
  function makeBody(radius, mass) {
    return {
      id: state.nextId++,
      x: 0, y: 0,
      vx: 0,
      vy: 0,
      radius: radius,
      mass: mass,
      color: randomColor(),
      trail: [],
    };
  }

  function clusterCenterOfMass() {
    let mx = 0, my = 0, tot = 0;
    for (const b of state.bodies) {
      mx += b.x * b.mass; my += b.y * b.mass; tot += b.mass;
    }
    return tot > 0 ? { cx: mx / tot, cy: my / tot, total: tot } : { cx: 0, cy: 0, total: 0 };
  }

  function zeroNetMomentum() {
    let px = 0, py = 0, M = 0;
    for (const b of state.bodies) {
      px += b.mass * b.vx; py += b.mass * b.vy; M += b.mass;
    }
    if (M <= 0) return;
    for (const b of state.bodies) {
      b.vx -= px / M; b.vy -= py / M;
    }
  }

  function assignOrbitalVelocities() {
    const com = clusterCenterOfMass();
    const total = com.total;
    for (const b of state.bodies) {
      const dx = b.x - com.cx, dy = b.y - com.cy;
      const dist = Math.max(Math.hypot(dx, dy), 24);
      // circular-orbit speed around the cluster center of mass
      const v = Math.sqrt((state.gravity * total) / dist) * state.orbitScale;
      const jitter = 0.92 + Math.random() * 0.16;
      b.vx = (-dy / dist) * v * state.rotationSign * jitter;
      b.vy = (dx / dist) * v * state.rotationSign * jitter;
      b.trail = [];
    }
    // remove net momentum so the cluster stays near its initial position
    zeroNetMomentum();
  }

  function initBodies() {
    const { w, h } = canvasSize();
    const { cx, cy } = randomClusterCenter();
    const spread = Math.min(w, h) * 0.22;
    const n = state.bodies.length;

    // bodies start on a ring around a random point, evenly spaced with
    // slight jitter — all rotate the same way like planets
    const baseAngle = Math.random() * Math.PI * 2;
    state.rotationSign = Math.random() < 0.5 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const b = state.bodies[i];
      const angle = baseAngle + (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const radius = spread * (0.42 + Math.random() * 0.55);
      b.x = cx + Math.cos(angle) * radius;
      b.y = cy + Math.sin(angle) * radius;
      b.vx = 0; b.vy = 0; b.trail = [];
    }

    // push apart bodies that overlap too much
    for (let i = 0; i < state.bodies.length; i++) {
      for (let j = i + 1; j < state.bodies.length; j++) {
        const a = state.bodies[i], b = state.bodies[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const minDist = (a.radius + b.radius) * 2.2;
        if (d < minDist) {
          if (d < 0.01) { dx = 1; dy = 0; d = 1; }
          const push = (minDist - d) / 2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
        }
      }
    }

    assignOrbitalVelocities();
    state.time = 0;
    state.initialized = true;
  }

  function addBody() {
    const body = makeBody(10, 10);
    const { w, h } = canvasSize();
    state.bodies.push(body);
    if (state.initialized) {
      // new body orbits the current cluster center, same rotation sense
      const { cx, cy, total } = clusterCenterOfMass();
      const spread = Math.min(w, h) * 0.22;
      const angle = Math.random() * Math.PI * 2;
      const radius = spread * (0.45 + Math.random() * 0.5);
      body.x = cx + Math.cos(angle) * radius;
      body.y = cy + Math.sin(angle) * radius;
      const dx = body.x - cx, dy = body.y - cy;
      const dist = Math.max(Math.hypot(dx, dy), 24);
      const v = Math.sqrt((state.gravity * total) / dist) * state.orbitScale;
      const jitter = 0.92 + Math.random() * 0.16;
      body.vx = (-dy / dist) * v * state.rotationSign * jitter;
      body.vy = (dx / dist) * v * state.rotationSign * jitter;
      // re-zero net momentum so the cluster stays put
      zeroNetMomentum();
    } else {
      // not started yet — position will be set by initBodies()
      body.x = w / 2 + (Math.random() - 0.5) * 40;
      body.y = h / 2 + (Math.random() - 0.5) * 40;
    }
    renderBodiesList();
    updateStats();
    return body;
  }

  // --------------------------------------------------------------
  // Physics (velocity Verlet, symplectic integrator)
  // --------------------------------------------------------------
  function computeAccelerations() {
    const G = state.gravity;
    const s2 = state.softening * state.softening;
    for (const b of state.bodies) { b.ax = 0; b.ay = 0; }
    for (let i = 0; i < state.bodies.length; i++) {
      for (let j = i + 1; j < state.bodies.length; j++) {
        const a = state.bodies[i], b = state.bodies[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist2 = dx * dx + dy * dy + s2;
        const dist = Math.sqrt(dist2);
        const inv = 1 / (dist2 * dist);
        const fx = G * b.mass * dx * inv;
        const fy = G * b.mass * dy * inv;
        a.ax += fx; a.ay += fy;
        b.ax -= G * a.mass * dx * inv;
        b.ay -= G * a.mass * dy * inv;
      }
    }
  }

  function step(dt) {
    computeAccelerations();
    for (const b of state.bodies) {
      b.vx += b.ax * dt * 0.5;
      b.vy += b.ay * dt * 0.5;
    }
    for (const b of state.bodies) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }
    computeAccelerations();
    for (const b of state.bodies) {
      b.vx += b.ax * dt * 0.5;
      b.vy += b.ay * dt * 0.5;
      if (state.showTrails) {
        b.trail.push({ x: b.x, y: b.y });
        if (b.trail.length > state.trailMax) b.trail.shift();
      }
    }
    state.time += dt;
  }

  // --------------------------------------------------------------
  // Rendering
  // --------------------------------------------------------------
  function draw() {
    if (!glReady) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const res = [canvas.width, canvas.height];

    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // trails
    if (state.showTrails) {
      gl.useProgram(trailProgram);
      gl.enableVertexAttribArray(trailLocs.a_pos);
      gl.vertexAttribPointer(trailLocs.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(trailLocs.u_resolution, res[0], res[1]);
      gl.uniform1f(trailLocs.u_dpr, dpr);

      for (const b of state.bodies) {
        if (b.trail.length < 2) continue;
        const pts = new Float32Array((b.trail.length + 1) * 2);
        for (let i = 0; i < b.trail.length; i++) {
          pts[i * 2] = b.trail[i].x;
          pts[i * 2 + 1] = b.trail[i].y;
        }
        pts[b.trail.length * 2] = b.x;
        pts[b.trail.length * 2 + 1] = b.y;
        gl.bindBuffer(gl.ARRAY_BUFFER, trailBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, pts, gl.DYNAMIC_DRAW);
        const rgb = hexToRgb(b.color);
        gl.uniform3f(trailLocs.u_color, rgb[0], rgb[1], rgb[2]);
        gl.drawArrays(gl.LINE_STRIP, 0, b.trail.length + 1);
      }
    }

    // bodies: glow, then disc
    gl.useProgram(discProgram);
    gl.enableVertexAttribArray(discLocs.a_pos);
    gl.bindBuffer(gl.ARRAY_BUFFER, discVBO);
    gl.vertexAttribPointer(discLocs.a_pos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(discLocs.u_resolution, res[0], res[1]);
    gl.uniform1f(discLocs.u_dpr, dpr);

    for (const b of state.bodies) {
      const rgb = hexToRgb(b.color);
      gl.uniform3f(discLocs.u_color, rgb[0], rgb[1], rgb[2]);
      gl.uniform2f(discLocs.u_center, b.x, b.y);

      // soft glow
      gl.uniform1f(discLocs.u_radius, b.radius * 2.6);
      gl.uniform1f(discLocs.u_glow, 1.0);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, discCount);

      // body
      gl.uniform1f(discLocs.u_radius, b.radius);
      gl.uniform1f(discLocs.u_glow, 0.0);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, discCount);
    }
  }

  // --------------------------------------------------------------
  // Sidebar rendering
  // --------------------------------------------------------------
  function renderBodiesList() {
    bodiesList.innerHTML = '';
    state.bodies.forEach((b) => {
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
    bodyCount.textContent = state.bodies.length;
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
      updateStartButton();
      stopBtn.disabled = true;
    }
  });

  // --------------------------------------------------------------
  // Controls
  // --------------------------------------------------------------
  function updateStartButton() {
    if (state.running) {
      startBtn.textContent = '⏸ Pause Simulation';
      startBtn.classList.add('paused');
    } else {
      startBtn.textContent = '▶ Start Simulation';
      startBtn.classList.remove('paused');
    }
  }

  addBodyBtn.addEventListener('click', () => {
    addBody();
  });

  stopBtn.addEventListener('click', () => {
    state.running = false;
    updateStartButton();
    stopBtn.disabled = true;
    resetBtn.disabled = false;
  });

  resetBtn.addEventListener('click', () => {
    state.running = false;
    state.time = 0;
    state.initialized = false;
    if (state.bodies.length === 0) {
      state.bodies.push(makeBody(10, 10));
      renderBodiesList();
    }
    initBodies();
    updateStartButton();
    stopBtn.disabled = true;
    resetBtn.disabled = false;
    statTime.textContent = '0.00 s';
    updateStats();
  });

  startBtn.addEventListener('click', () => {
    if (state.bodies.length === 0) {
      state.bodies.push(makeBody(10, 10));
      renderBodiesList();
    }
    if (!state.initialized) initBodies();
    state.running = !state.running;
    if (state.running) {
      stopBtn.disabled = false;
      resetBtn.disabled = false;
    } else {
      stopBtn.disabled = true;
    }
    updateStartButton();
  });

  gravityInput.addEventListener('change', () => {
    const v = parseFloat(gravityInput.value);
    state.gravity = isFinite(v) && v > 0 ? v : 40000;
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

  // --------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------
  function updateStats() {
    statBodies.textContent = state.bodies.length;
    statMass.textContent = state.bodies.reduce((s, b) => s + b.mass, 0).toFixed(1);
  }

  // --------------------------------------------------------------
  // Main loop
  // --------------------------------------------------------------
  function frame() {
    if (state.running && state.bodies.length > 0) {
      const dt = BASE_DT * state.timeScale;
      for (let i = 0; i < SUBSTEPS; i++) step(dt / SUBSTEPS);
      statTime.textContent = state.time.toFixed(2) + ' s';
    }
    draw();
    requestAnimationFrame(frame);
  }

  // --------------------------------------------------------------
  // Boot
  // --------------------------------------------------------------
  resizeCanvas();
  for (let i = 0; i < 3; i++) state.bodies.push(makeBody(10, 10));
  initBodies();
  renderBodiesList();
  updateStats();
  updateStartButton();
  stopBtn.disabled = true;
  requestAnimationFrame(frame);
})();
