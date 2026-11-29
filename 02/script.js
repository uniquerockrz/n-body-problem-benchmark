(() => {
  'use strict';

  // =====================================================================
  // Configuration
  // =====================================================================
  const DEFAULT_SIZE = 10;      // default radius (px) for a new body
  const DEFAULT_MASS = 10;      // default mass for a new body
  const G = 8;                  // gravitational constant (px^3 / (mass * frame^2))
  const SOFT = 14;              // softening radius (px) to avoid singularities
  const SUBSTEPS = 2;           // physics substeps per frame
  const SPREAD = 170;           // default spread radius (px) for the initial layout
  const MAX_BODIES = 60;        // cap on the number of bodies
  const MIN_BODIES = 1;         // keep at least one body
  const INITIAL_BODIES = 4;     // bodies at startup

  // =====================================================================
  // DOM references
  // =====================================================================
  const canvas = document.getElementById('simCanvas');
  const addBodyBtn = document.getElementById('addBodyBtn');
  const resetBtn = document.getElementById('resetBtn');
  const startBtn = document.getElementById('startBtn');
  const statusEl = document.getElementById('status');
  const bodyList = document.getElementById('bodyList');
  const bodyCount = document.getElementById('bodyCount');
  const timeScaleInput = document.getElementById('timeScale');
  const timeScaleValue = document.getElementById('timeScaleValue');

  // =====================================================================
  // WebGL setup
  // =====================================================================
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
  if (!gl) {
    const msg = document.createElement('div');
    msg.className = 'stage-message';
    msg.textContent = 'WebGL is not available in this browser.';
    canvas.parentElement.appendChild(msg);
    return;
  }

  const VERTEX_SRC = `
    attribute vec2 aPos;
    void main() {
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAGMENT_SRC = `
    precision mediump float;
    uniform vec2 uCenter;
    uniform float uRadius;
    uniform vec3 uColor;

    void main() {
      vec2 p = vec2(gl_FragCoord.xy);
      vec2 rel = p - uCenter;
      float d = length(rel);
      if (d >= uRadius) discard;

      float nrm = d / uRadius;
      vec2 n = rel / max(d, 1e-3);
      vec2 light = normalize(vec2(-0.55, 0.83));
      float diff = max(0.0, dot(n, light));

      float intensity = 0.32 + 0.68 * diff;
      intensity *= 1.0 - 0.35 * smoothstep(0.7, 1.0, nrm);

      vec3 col = uColor * intensity;
      col += vec3(0.10, 0.10, 0.12) * pow(max(0.0, dot(n, light)), 3.0);

      float alpha = 1.0 - smoothstep(uRadius - 2.0, uRadius, d);
      gl_FragColor = vec4(col, alpha);
    }
  `;

  function compileShader(type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  }

  function createProgram(vsSrc, fsSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(program));
      return null;
    }
    return program;
  }

  const program = createProgram(VERTEX_SRC, FRAGMENT_SRC);
  if (!program) {
    const msg = document.createElement('div');
    msg.className = 'stage-message';
    msg.textContent = 'WebGL shaders failed to compile.';
    canvas.parentElement.appendChild(msg);
    return;
  }

  gl.useProgram(program);

  const triangleBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, triangleBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uCenter = gl.getUniformLocation(program, 'uCenter');
  const uRadius = gl.getUniformLocation(program, 'uRadius');
  const uColor = gl.getUniformLocation(program, 'uColor');

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  // =====================================================================
  // State
  // =====================================================================
  let bodies = [];
  let running = false;
  let simTime = 0;      // in frame units (60 = 1 second at 1x time scale)
  let timeScale = 1.0;
  let nextId = 1;

  // =====================================================================
  // Helpers
  // =====================================================================
  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function hslToRgb(h, s, l) {
    s /= 100;
    l /= 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r, g, b;
    if (h < 60) { r = c; g = x; b = 0; }
    else if (h < 120) { r = x; g = c; b = 0; }
    else if (h < 180) { r = 0; g = c; b = x; }
    else if (h < 240) { r = 0; g = x; b = c; }
    else if (h < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return [r + m, g + m, b + m];
  }

  function randomColor() {
    const h = Math.floor(Math.random() * 360);
    const s = 60 + Math.random() * 40;   // 60-100%
    const l = 50 + Math.random() * 20;   // 50-70%
    return hslToRgb(h, s, l);
  }

  function cssColor(rgb) {
    return `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
  }

  function makeBody(size = DEFAULT_SIZE, mass = DEFAULT_MASS) {
    const id = nextId++;
    return {
      id,
      name: `Body ${id}`,
      x: 0, y: 0,
      vx: 0, vy: 0,
      radius: size,
      mass,
      color: randomColor()
    };
  }

  // =====================================================================
  // Net acceleration of every body due to all other bodies
  // =====================================================================
  function netAccel() {
    const n = bodies.length;
    const ax = new Float64Array(n);
    const ay = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        const r2 = d2 + SOFT * SOFT;
        const r3 = r2 * Math.sqrt(r2);

        const f = G / r3;
        ax[i] += f * b.mass * dx;
        ay[i] += f * b.mass * dy;
        ax[j] -= f * a.mass * dx;
        ay[j] -= f * a.mass * dy;
      }
    }
    return { ax, ay };
  }

  // =====================================================================
  // Assign a body a tangential velocity so it revolves like a planet.
  // The speed comes from the actual inward force on that body (its real
  // gravity), not from a fixed-central-mass approximation.
  // =====================================================================
  function setOrbitalVelocity(b, i, mx, my, ax, ay) {
    const dx = b.x - mx;
    const dy = b.y - my;
    const r = Math.hypot(dx, dy) || 1;
    const dirx = -dx / r;   // inward direction (toward centroid)
    const diry = -dy / r;
    const inward = ax[i] * dirx + ay[i] * diry;
    const v = Math.sqrt(Math.max(inward, 0) * r) * (0.9 + Math.random() * 0.2);
    const tx = -diry;      // tangent direction (same sense for all bodies)
    const ty = dirx;
    b.vx = tx * v + (Math.random() - 0.5) * 0.1 * v;
    b.vy = ty * v + (Math.random() - 0.5) * 0.1 * v;
  }

  function assignOrbitalVelocities() {
    let mx = 0, my = 0;
    for (const b of bodies) { mx += b.x; my += b.y; }
    mx /= bodies.length;
    my /= bodies.length;

    const { ax, ay } = netAccel();
    for (let i = 0; i < bodies.length; i++) {
      setOrbitalVelocity(bodies[i], i, mx, my, ax, ay);
    }
  }

  // =====================================================================
  // Initial layout: bodies start at a random point with a default spread,
  // given tangential velocities so they revolve like planets.
  // =====================================================================
  function initialLayout() {
    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 600;
    const cx = w * (0.3 + Math.random() * 0.4);
    const cy = h * (0.3 + Math.random() * 0.4);

    for (const b of bodies) {
      const ang = Math.random() * Math.PI * 2;
      const r = 40 + Math.random() * SPREAD;
      b.x = cx + Math.cos(ang) * r;
      b.y = cy + Math.sin(ang) * r;
      b.vx = 0;
      b.vy = 0;
    }

    assignOrbitalVelocities();
  }

  // =====================================================================
  // Physics: n-body gravity (softened), semi-implicit Euler with substeps
  // =====================================================================
  function step(dt) {
    const n = bodies.length;
    const ax = new Float64Array(n);
    const ay = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const b = bodies[j];
        const a = bodies[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        const r2 = d2 + SOFT * SOFT;
        const r3 = r2 * Math.sqrt(r2);

        // acceleration on a due to b (attractive)
        const f = G / r3;
        ax[i] += f * b.mass * dx;
        ay[i] += f * b.mass * dy;
        ax[j] -= f * a.mass * dx;
        ay[j] -= f * a.mass * dy;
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

  // =====================================================================
  // Rendering (WebGL)
  // =====================================================================
  function render() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    for (const b of bodies) {
      // physics y grows downward (screen space); WebGL y grows upward
      gl.uniform2f(uCenter, b.x * dpr, canvas.height - b.y * dpr);
      gl.uniform1f(uRadius, Math.max(b.radius * dpr, 1.5));
      gl.uniform3f(uColor, b.color[0], b.color[1], b.color[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  // =====================================================================
  // Sidebar
  // =====================================================================
  function buildSidebar() {
    bodyList.innerHTML = '';
    for (const b of bodies) {
      const row = document.createElement('div');
      row.className = 'body-row';

      const rgb = cssColor(b.color);
      row.innerHTML = `
        <div class="row-top">
          <span class="dot" style="background:${rgb}"></span>
          <span class="name">${b.name}</span>
          <button class="remove" title="Remove ${b.name}" aria-label="Remove ${b.name}">&times;</button>
        </div>
        <div class="fields">
          <div class="field">
            <label>Size</label>
            <input class="sizeInput" type="number" min="2" max="200" step="1" value="${b.radius}" aria-label="${b.name} size">
          </div>
          <div class="field">
            <label>Mass</label>
            <input class="massInput" type="number" min="0.1" max="1000" step="0.1" value="${b.mass}" aria-label="${b.name} mass">
          </div>
        </div>`;

      row.querySelector('.sizeInput').addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (!Number.isNaN(v)) b.radius = clamp(v, 2, 200);
      });
      row.querySelector('.massInput').addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (!Number.isNaN(v)) b.mass = clamp(v, 0.1, 1000);
      });
      const removeBtn = row.querySelector('.remove');
      removeBtn.addEventListener('click', () => removeBody(b.id));
      if (bodies.length <= MIN_BODIES) removeBtn.disabled = true;

      bodyList.appendChild(row);
    }
    bodyCount.textContent = String(bodies.length);
  }

  // =====================================================================
  // Actions
  // =====================================================================
  function addBody() {
    if (bodies.length >= MAX_BODIES) return;
    const b = makeBody(DEFAULT_SIZE, DEFAULT_MASS);
    bodies.push(b);

    // Place the new body around the current centroid with a tangential
    // velocity so it revolves like the other bodies.
    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 600;
    let cx, cy;
    if (bodies.length > 1) {
      let sx = 0, sy = 0;
      for (let i = 0; i < bodies.length - 1; i++) {
        sx += bodies[i].x;
        sy += bodies[i].y;
      }
      cx = sx / (bodies.length - 1);
      cy = sy / (bodies.length - 1);
    } else {
      cx = w / 2;
      cy = h / 2;
    }

    const totalMass = bodies.reduce((s, x) => s + x.mass, 0);
    const ang = Math.random() * Math.PI * 2;
    const r = 40 + Math.random() * SPREAD;
    b.x = cx + Math.cos(ang) * r;
    b.y = cy + Math.sin(ang) * r;

    const v = Math.sqrt(G * totalMass / Math.max(r, 1)) * (0.85 + Math.random() * 0.3);
    b.vx = -Math.sin(ang) * v;
    b.vy = Math.cos(ang) * v;

    buildSidebar();
    updateStatus(true);
  }

  function removeBody(id) {
    if (bodies.length <= MIN_BODIES) return;
    bodies = bodies.filter((b) => b.id !== id);
    buildSidebar();
    updateStatus(true);
  }

  function reset() {
    running = false;
    simTime = 0;
    initialLayout();
    startBtn.textContent = '\u25B6 Start';
    startBtn.classList.remove('paused');
    updateStatus(true);
  }

  function toggleStart() {
    running = !running;
    startBtn.textContent = running ? '\u23F8 Pause' : '\u25B6 Start';
    startBtn.classList.toggle('paused', running);
    updateStatus(true);
  }

  // =====================================================================
  // Status line
  // =====================================================================
  let lastStatusUpdate = 0;
  function updateStatus(force) {
    const now = performance.now();
    if (!force && now - lastStatusUpdate < 200) return;
    lastStatusUpdate = now;
    const t = (simTime / 60).toFixed(1);
    statusEl.textContent = `${running ? 'Running' : 'Paused'}  ·  Bodies: ${bodies.length}  ·  t = ${t} s`;
  }

  // =====================================================================
  // Main loop
  // =====================================================================
  function frame() {
    requestAnimationFrame(frame);
    if (running) {
      const dt = timeScale / SUBSTEPS;
      for (let i = 0; i < SUBSTEPS; i++) step(dt);
      simTime += timeScale;
      updateStatus();
    }
    render();
  }

  // =====================================================================
  // Events
  // =====================================================================
  addBodyBtn.addEventListener('click', addBody);
  resetBtn.addEventListener('click', reset);
  startBtn.addEventListener('click', toggleStart);

  timeScaleInput.addEventListener('input', (e) => {
    timeScale = parseFloat(e.target.value);
    timeScaleValue.textContent = `${timeScale.toFixed(1)}\u00D7`;
  });

  // =====================================================================
  // Init
  // =====================================================================
  for (let i = 0; i < INITIAL_BODIES; i++) bodies.push(makeBody());
  initialLayout();
  buildSidebar();
  updateStatus(true);
  requestAnimationFrame(frame);
})();
