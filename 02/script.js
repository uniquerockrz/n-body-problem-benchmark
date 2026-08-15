/* 2D n-body problem simulation — native WebGL, no external libraries. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const dom = {
    canvas: $("canvas"),
    stage: document.querySelector(".stage"),
    overlay: $("overlay"),
    glError: $("glError"),
    startBtn: $("startBtn"),
    resetBtn: $("resetBtn"),
    addBodyBtn: $("addBodyBtn"),
    clearBodiesBtn: $("clearBodiesBtn"),
    bodyList: $("bodyList"),
    bodyCount: $("bodyCount"),
    starMassControl: $("starMassControl"),
    statBodies: $("statBodies"),
    statTime: $("statTime"),
    statFps: $("statFps"),
    statEnergy: $("statEnergy"),
  };

  const sliders = {
    gravity: $("gravity"),
    speed: $("speed"),
    softening: $("softening"),
    spread: $("spread"),
    orbitSpeed: $("orbitSpeed"),
    starMass: $("starMass"),
    zoom: $("zoom"),
    trail: $("trail"),
  };

  const toggles = { merge: $("merge"), useStar: $("useStar") };

  const DEFAULT_BODY_COUNT = 8;
  const DEFAULT_SIZE = 10;
  const DEFAULT_MASS = 10;
  const MAX_SUB_DT = 0.25;
  const MAX_SUBSTEPS = 16;
  const FLOATS_PER_VERTEX = 8;
  const VERTS_PER_BODY = 6;
  const QUAD_CORNERS = [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];

  /* ------------------------------------------------------------------ *
   * Shaders                                                             *
   * ------------------------------------------------------------------ */

  const BODY_VS = `
    attribute vec2 aCorner;
    attribute vec2 aCenter;
    attribute float aRadius;
    attribute vec3 aColor;

    uniform vec2 uResolution;
    uniform vec2 uCamera;
    uniform float uZoom;
    uniform float uDpr;

    varying vec2 vLocal;
    varying vec3 vColor;
    varying float vPixelRadius;

    void main() {
      float r = aRadius * uZoom * uDpr;
      vec2 screen = (aCenter - uCamera) * uZoom * uDpr
                  + uResolution * 0.5 + aCorner * r;
      vec2 clip = screen / uResolution * 2.0 - 1.0;

      gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      vLocal = aCorner;
      vColor = aColor;
      vPixelRadius = max(r, 1.0);
    }
  `;

  const BODY_FS = `
    precision mediump float;

    varying vec2 vLocal;
    varying vec3 vColor;
    varying float vPixelRadius;

    void main() {
      float d = length(vLocal);
      if (d > 1.0) discard;

      // Antialias the silhouette across roughly one device pixel.
      float edge = 1.0 / vPixelRadius;
      float alpha = 1.0 - smoothstep(1.0 - edge, 1.0, d);

      // Shade as a lit sphere: light from the upper-left.
      float z = sqrt(max(1.0 - d * d, 0.0));
      vec3 normal = vec3(vLocal, z);
      vec3 lightDir = normalize(vec3(-0.55, -0.55, 0.65));
      float diffuse = max(dot(normal, lightDir), 0.0);
      float ambient = 0.32;

      vec3 color = vColor * (ambient + 0.85 * diffuse);
      float spec = pow(max(dot(normal, lightDir), 0.0), 22.0);
      color += vec3(spec * 0.5);
      float rim = pow(1.0 - z, 3.0) * 0.22;
      color += vColor * rim;

      gl_FragColor = vec4(color, alpha);
    }
  `;

  const FADE_VS = `
    attribute vec2 aPos;
    void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
  `;

  const FADE_FS = `
    precision mediump float;
    uniform float uAlpha;
    void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, uAlpha); }
  `;

  /* ------------------------------------------------------------------ *
   * WebGL bootstrap                                                     *
   * ------------------------------------------------------------------ */

  const glOptions = {
    alpha: false,
    antialias: true,
    depth: false,
    // The trail effect reads back the previous frame instead of clearing.
    preserveDrawingBuffer: true,
  };

  const gl =
    dom.canvas.getContext("webgl", glOptions) ||
    dom.canvas.getContext("experimental-webgl", glOptions);

  if (!gl) {
    dom.glError.hidden = false;
    dom.overlay.hidden = true;
    [dom.startBtn, dom.resetBtn, dom.addBodyBtn].forEach((b) => (b.disabled = true));
    return;
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error("Shader compile failed: " + gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function buildProgram(vsSource, fsSource) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("Program link failed: " + gl.getProgramInfoLog(program));
    }
    return program;
  }

  const bodyProgram = buildProgram(BODY_VS, BODY_FS);
  const fadeProgram = buildProgram(FADE_VS, FADE_FS);

  const bodyLoc = {
    aCorner: gl.getAttribLocation(bodyProgram, "aCorner"),
    aCenter: gl.getAttribLocation(bodyProgram, "aCenter"),
    aRadius: gl.getAttribLocation(bodyProgram, "aRadius"),
    aColor: gl.getAttribLocation(bodyProgram, "aColor"),
    uResolution: gl.getUniformLocation(bodyProgram, "uResolution"),
    uCamera: gl.getUniformLocation(bodyProgram, "uCamera"),
    uZoom: gl.getUniformLocation(bodyProgram, "uZoom"),
    uDpr: gl.getUniformLocation(bodyProgram, "uDpr"),
  };

  const fadeLoc = {
    aPos: gl.getAttribLocation(fadeProgram, "aPos"),
    uAlpha: gl.getUniformLocation(fadeProgram, "uAlpha"),
  };

  const bodyBuffer = gl.createBuffer();
  const fadeBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fadeBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );

  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 1);

  let vertexData = new Float32Array(0);

  /* ------------------------------------------------------------------ *
   * State                                                               *
   * ------------------------------------------------------------------ */

  /** User-editable definitions, one per sidebar row. */
  let bodyDefs = [];
  /** Live simulation bodies. */
  let bodies = [];

  let mode = "idle"; // "idle" | "running" | "paused"
  let nextDefId = 1;
  let simTime = 0;
  let viewWidth = 0;
  let viewHeight = 0;
  let fps = 0;
  let lastFrame = 0;
  let statsTimer = 0;

  const STAR_ID = -1;

  /* ------------------------------------------------------------------ *
   * Canvas sizing                                                       *
   * ------------------------------------------------------------------ */

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = dom.stage.getBoundingClientRect();
    viewWidth = Math.max(rect.width, 1);
    viewHeight = Math.max(rect.height, 1);

    const w = Math.max(Math.round(viewWidth * dpr), 1);
    const h = Math.max(Math.round(viewHeight * dpr), 1);
    if (dom.canvas.width !== w || dom.canvas.height !== h) {
      dom.canvas.width = w;
      dom.canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    return dpr;
  }

  let devicePixelScale = resizeCanvas();

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      devicePixelScale = resizeCanvas();
      draw();
    }).observe(dom.stage);
  }
  window.addEventListener("resize", () => {
    devicePixelScale = resizeCanvas();
    draw();
  });

  /* ------------------------------------------------------------------ *
   * Physics                                                             *
   * ------------------------------------------------------------------ */

  function computeAccelerations() {
    const G = Number(sliders.gravity.value);
    const soft = Number(sliders.softening.value);
    const eps2 = soft * soft;

    for (let i = 0; i < bodies.length; i++) {
      bodies[i].ax = 0;
      bodies[i].ay = 0;
    }

    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist2 = dx * dx + dy * dy + eps2;
        const inv = 1 / Math.sqrt(dist2);
        // F = G·m₁·m₂/r² ⇒ shared 1/r³ term times each partner's mass.
        const factor = (G * inv) / dist2;
        a.ax += factor * b.mass * dx;
        a.ay += factor * b.mass * dy;
        b.ax -= factor * a.mass * dx;
        b.ay -= factor * a.mass * dy;
      }
    }
  }

  /** Velocity Verlet (leapfrog) — symplectic, so orbits stay stable. */
  function integrate(dt) {
    const half = dt * 0.5;

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      b.vx += b.ax * half;
      b.vy += b.ay * half;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }

    computeAccelerations();

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      b.vx += b.ax * half;
      b.vy += b.ay * half;
    }
  }

  /** Inelastic collision: conserve mass and momentum, preserve disc area. */
  function resolveCollisions() {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const touch = (a.radius + b.radius) * 0.8;
        if (dx * dx + dy * dy > touch * touch) continue;

        const heavy = a.mass >= b.mass ? a : b;
        const light = heavy === a ? b : a;
        const total = a.mass + b.mass;

        heavy.x = (a.x * a.mass + b.x * b.mass) / total;
        heavy.y = (a.y * a.mass + b.y * b.mass) / total;
        heavy.vx = (a.vx * a.mass + b.vx * b.mass) / total;
        heavy.vy = (a.vy * a.mass + b.vy * b.mass) / total;
        heavy.radius = Math.sqrt(a.radius * a.radius + b.radius * b.radius);
        heavy.mass = total;

        const blend = light.mass / total;
        for (let c = 0; c < 3; c++) {
          heavy.color[c] = heavy.color[c] * (1 - blend) + light.color[c] * blend;
        }

        bodies.splice(bodies.indexOf(light), 1);
        j = i; // Restart the inner scan: indices shifted.
      }
    }
  }

  function totalEnergy() {
    const G = Number(sliders.gravity.value);
    const soft = Number(sliders.softening.value);
    const eps2 = soft * soft;
    let energy = 0;

    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      energy += 0.5 * a.mass * (a.vx * a.vx + a.vy * a.vy);
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        energy -= (G * a.mass * b.mass) / Math.sqrt(dx * dx + dy * dy + eps2);
      }
    }
    return energy;
  }

  /* ------------------------------------------------------------------ *
   * System construction                                                 *
   * ------------------------------------------------------------------ */

  function starRadius(mass) {
    return Math.max(14, Math.pow(mass, 1 / 3) * 1.5);
  }

  function makeBody(def, x, y, vx, vy) {
    return {
      defId: def.id,
      x: x,
      y: y,
      vx: vx,
      vy: vy,
      ax: 0,
      ay: 0,
      mass: def.mass,
      radius: def.size,
      color: def.color.slice(),
    };
  }

  /** True when a candidate spawn point would touch an existing body. */
  function overlapsExisting(x, y, radius) {
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const dx = b.x - x;
      const dy = b.y - y;
      const gap = (b.radius + radius) * 1.35;
      if (dx * dx + dy * dy < gap * gap) return true;
    }
    return false;
  }

  /** Place one body on a randomised orbit and give it tangential velocity. */
  function spawnBody(def) {
    const G = Number(sliders.gravity.value);
    const factor = Number(sliders.orbitSpeed.value);
    const maxR = Number(sliders.spread.value);
    const star = toggles.useStar.checked ? bodies.find((b) => b.defId === STAR_ID) : null;
    const minR = star ? Math.max(star.radius * 3, 60) : Math.max(maxR * 0.12, 30);
    const span = Math.max(maxR - minR, 1);

    // sqrt keeps the radial distribution even across the disc's area;
    // retry a few placements so nothing starts overlapping a neighbour.
    let r = 0;
    let angle = 0;
    let x = 0;
    let y = 0;
    for (let attempt = 0; attempt < 40; attempt++) {
      r = minR + span * Math.sqrt(Math.random());
      angle = Math.random() * Math.PI * 2;
      x = Math.cos(angle) * r;
      y = Math.sin(angle) * r;
      if (!overlapsExisting(x, y, def.size)) break;
    }

    let enclosed = star ? star.mass : 0;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (b.defId === STAR_ID) continue;
      if (Math.sqrt(b.x * b.x + b.y * b.y) < r) enclosed += b.mass;
    }
    if (!star) {
      // Pure cluster: spin it up against the mass inside this radius.
      enclosed += def.mass * 0.5;
    }

    const speed = Math.sqrt((G * Math.max(enclosed, 0)) / r) * factor;
    // Counter-clockwise tangent, so the whole system orbits one way.
    const vx = -Math.sin(angle) * speed;
    const vy = Math.cos(angle) * speed;

    bodies.push(makeBody(def, x, y, vx, vy));
  }

  function removeNetMomentum() {
    let totalMass = 0;
    let px = 0;
    let py = 0;
    let cx = 0;
    let cy = 0;

    for (const b of bodies) {
      totalMass += b.mass;
      px += b.mass * b.vx;
      py += b.mass * b.vy;
      cx += b.mass * b.x;
      cy += b.mass * b.y;
    }
    if (totalMass <= 0) return;

    const vxAvg = px / totalMass;
    const vyAvg = py / totalMass;
    cx /= totalMass;
    cy /= totalMass;

    // Drift-free and centred, so the camera can stay fixed at the origin.
    for (const b of bodies) {
      b.vx -= vxAvg;
      b.vy -= vyAvg;
      b.x -= cx;
      b.y -= cy;
    }
  }

  function buildSystem() {
    bodies = [];

    if (toggles.useStar.checked) {
      const mass = Number(sliders.starMass.value);
      bodies.push({
        defId: STAR_ID,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        ax: 0,
        ay: 0,
        mass: mass,
        radius: starRadius(mass),
        color: [1.0, 0.85, 0.45],
      });
    }

    for (const def of bodyDefs) spawnBody(def);

    removeNetMomentum();
    computeAccelerations();
    simTime = 0;
  }

  /* ------------------------------------------------------------------ *
   * Rendering                                                           *
   * ------------------------------------------------------------------ */

  function fadeFrame() {
    const trail = Number(sliders.trail.value);
    if (trail <= 0) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    gl.useProgram(fadeProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, fadeBuffer);
    gl.enableVertexAttribArray(fadeLoc.aPos);
    gl.vertexAttribPointer(fadeLoc.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(fadeLoc.uAlpha, Math.max(1 - trail, 0.012));
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(fadeLoc.aPos);
  }

  function draw() {
    fadeFrame();
    if (bodies.length === 0) return;

    const needed = bodies.length * VERTS_PER_BODY * FLOATS_PER_VERTEX;
    if (vertexData.length < needed) vertexData = new Float32Array(needed);

    let o = 0;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      for (let v = 0; v < VERTS_PER_BODY; v++) {
        vertexData[o++] = QUAD_CORNERS[v * 2];
        vertexData[o++] = QUAD_CORNERS[v * 2 + 1];
        vertexData[o++] = b.x;
        vertexData[o++] = b.y;
        vertexData[o++] = b.radius;
        vertexData[o++] = b.color[0];
        vertexData[o++] = b.color[1];
        vertexData[o++] = b.color[2];
      }
    }

    const stride = FLOATS_PER_VERTEX * 4;
    gl.useProgram(bodyProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, bodyBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertexData.subarray(0, needed), gl.DYNAMIC_DRAW);

    gl.enableVertexAttribArray(bodyLoc.aCorner);
    gl.vertexAttribPointer(bodyLoc.aCorner, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(bodyLoc.aCenter);
    gl.vertexAttribPointer(bodyLoc.aCenter, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(bodyLoc.aRadius);
    gl.vertexAttribPointer(bodyLoc.aRadius, 1, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(bodyLoc.aColor);
    gl.vertexAttribPointer(bodyLoc.aColor, 3, gl.FLOAT, false, stride, 20);

    gl.uniform2f(bodyLoc.uResolution, dom.canvas.width, dom.canvas.height);
    gl.uniform2f(bodyLoc.uCamera, 0, 0);
    gl.uniform1f(bodyLoc.uZoom, Number(sliders.zoom.value));
    gl.uniform1f(bodyLoc.uDpr, devicePixelScale);

    gl.drawArrays(gl.TRIANGLES, 0, bodies.length * VERTS_PER_BODY);
  }

  /* ------------------------------------------------------------------ *
   * Main loop                                                           *
   * ------------------------------------------------------------------ */

  function step(timestamp) {
    if (lastFrame) {
      const delta = timestamp - lastFrame;
      if (delta > 0) fps = fps ? fps * 0.9 + (1000 / delta) * 0.1 : 1000 / delta;
    }
    lastFrame = timestamp;

    if (mode === "running") {
      const frameDt = Number(sliders.speed.value);
      if (frameDt > 0 && bodies.length > 0) {
        // Subdivide so accuracy holds up at high speed settings.
        const steps = Math.min(Math.ceil(frameDt / MAX_SUB_DT), MAX_SUBSTEPS);
        const dt = frameDt / steps;
        for (let s = 0; s < steps; s++) {
          integrate(dt);
          if (toggles.merge.checked) resolveCollisions();
        }
        simTime += frameDt;
      }
    }

    draw();

    if (timestamp - statsTimer > 200) {
      statsTimer = timestamp;
      updateStats();
    }

    requestAnimationFrame(step);
  }

  requestAnimationFrame(step);

  /* ------------------------------------------------------------------ *
   * Helpers                                                             *
   * ------------------------------------------------------------------ */

  function randomColor() {
    const h = Math.random();
    const s = 0.65 + Math.random() * 0.25;
    const l = 0.55 + Math.random() * 0.13;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = h * 6;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    const m = l - c / 2;

    let rgb;
    if (hp < 1) rgb = [c, x, 0];
    else if (hp < 2) rgb = [x, c, 0];
    else if (hp < 3) rgb = [0, c, x];
    else if (hp < 4) rgb = [0, x, c];
    else if (hp < 5) rgb = [x, 0, c];
    else rgb = [c, 0, x];

    return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
  }

  function toCss(color) {
    const c = color.map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255));
    return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")";
  }

  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(Math.max(n, min), max);
  }

  function formatNumber(value) {
    const abs = Math.abs(value);
    if (abs >= 1e5 || (abs > 0 && abs < 1e-2)) return value.toExponential(2);
    return value.toFixed(2);
  }

  /* ------------------------------------------------------------------ *
   * Sidebar: body rows                                                  *
   * ------------------------------------------------------------------ */

  function liveBodyFor(def) {
    for (let i = 0; i < bodies.length; i++) {
      if (bodies[i].defId === def.id) return bodies[i];
    }
    return null;
  }

  function createRow(def, index) {
    const row = document.createElement("div");
    row.className = "body-row";
    row.dataset.id = String(def.id);

    const name = document.createElement("div");
    name.className = "body-name";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = toCss(def.color);
    name.appendChild(dot);
    name.appendChild(document.createTextNode("Body " + (index + 1)));

    const sizeInput = document.createElement("input");
    sizeInput.type = "number";
    sizeInput.min = "1";
    sizeInput.max = "200";
    sizeInput.step = "1";
    sizeInput.value = String(def.size);
    sizeInput.setAttribute("aria-label", "Size of body " + (index + 1));

    const massInput = document.createElement("input");
    massInput.type = "number";
    massInput.min = "0.1";
    massInput.max = "100000";
    massInput.step = "1";
    massInput.value = String(def.mass);
    massInput.setAttribute("aria-label", "Mass of body " + (index + 1));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "row-remove";
    remove.title = "Remove body";
    remove.setAttribute("aria-label", "Remove body " + (index + 1));
    remove.textContent = "×";

    sizeInput.addEventListener("input", () => {
      def.size = clamp(sizeInput.value, 1, 200, DEFAULT_SIZE);
      const live = liveBodyFor(def);
      if (live) live.radius = def.size;
      if (mode === "idle") draw();
    });
    massInput.addEventListener("input", () => {
      def.mass = clamp(massInput.value, 0.1, 100000, DEFAULT_MASS);
      const live = liveBodyFor(def);
      if (live) live.mass = def.mass;
    });
    sizeInput.addEventListener("change", () => {
      sizeInput.value = String(def.size);
    });
    massInput.addEventListener("change", () => {
      massInput.value = String(def.mass);
    });
    remove.addEventListener("click", () => removeBody(def.id));

    row.appendChild(name);
    row.appendChild(sizeInput);
    row.appendChild(massInput);
    row.appendChild(remove);
    return row;
  }

  function renderBodyList() {
    dom.bodyList.textContent = "";

    if (bodyDefs.length === 0) {
      const note = document.createElement("p");
      note.className = "empty-note";
      note.textContent = "No bodies yet — use “+ Add Body” to create some.";
      dom.bodyList.appendChild(note);
    } else {
      bodyDefs.forEach((def, i) => dom.bodyList.appendChild(createRow(def, i)));
    }

    dom.bodyCount.textContent = String(bodyDefs.length);
    markMergedRows();
  }

  /** Dim rows whose body has been absorbed by a merge. */
  function markMergedRows() {
    const alive = new Set(bodies.map((b) => b.defId));
    const rows = dom.bodyList.querySelectorAll(".body-row");
    rows.forEach((row) => {
      const id = Number(row.dataset.id);
      row.classList.toggle("is-gone", mode !== "idle" && !alive.has(id));
    });
  }

  function addBody(size, mass) {
    const def = {
      id: nextDefId++,
      size: size === undefined ? DEFAULT_SIZE : size,
      mass: mass === undefined ? DEFAULT_MASS : mass,
      color: randomColor(),
    };
    bodyDefs.push(def);

    if (mode === "idle") {
      buildSystem();
    } else {
      // Drop it straight into the running system on its own orbit.
      spawnBody(def);
      computeAccelerations();
    }

    renderBodyList();
    draw();
    return def;
  }

  function removeBody(id) {
    const index = bodyDefs.findIndex((d) => d.id === id);
    if (index === -1) return;
    bodyDefs.splice(index, 1);

    const live = bodies.findIndex((b) => b.defId === id);
    if (live !== -1) bodies.splice(live, 1);

    if (mode === "idle") buildSystem();
    else computeAccelerations();

    renderBodyList();
    draw();
  }

  /* ------------------------------------------------------------------ *
   * Simulation controls                                                 *
   * ------------------------------------------------------------------ */

  function syncUi() {
    if (mode === "running") {
      dom.startBtn.textContent = "Pause";
      dom.overlay.hidden = true;
    } else if (mode === "paused") {
      dom.startBtn.textContent = "Resume";
      dom.overlay.innerHTML = "Paused";
      dom.overlay.hidden = false;
    } else {
      dom.startBtn.textContent = "Start Simulation";
      dom.overlay.innerHTML = "Press <strong>Start Simulation</strong> to begin";
      dom.overlay.hidden = false;
    }
    dom.startBtn.disabled = bodyDefs.length === 0 && bodies.length === 0;
    markMergedRows();
  }

  function updateStats() {
    dom.statBodies.textContent = String(bodies.length);
    dom.statTime.textContent = simTime.toFixed(1);
    dom.statFps.textContent = String(Math.round(fps));
    dom.statEnergy.textContent = bodies.length ? formatNumber(totalEnergy()) : "0";
    markMergedRows();
  }

  function toggleRun() {
    if (mode === "running") {
      mode = "paused";
    } else if (mode === "paused") {
      mode = "running";
    } else {
      if (bodies.length === 0) buildSystem();
      mode = "running";
    }
    syncUi();
  }

  function resetSimulation() {
    mode = "idle";
    fps = 0;
    buildSystem();
    gl.clear(gl.COLOR_BUFFER_BIT);
    renderBodyList();
    draw();
    updateStats();
    syncUi();
  }

  /* ------------------------------------------------------------------ *
   * Event wiring                                                        *
   * ------------------------------------------------------------------ */

  dom.startBtn.addEventListener("click", toggleRun);
  dom.resetBtn.addEventListener("click", resetSimulation);
  dom.addBodyBtn.addEventListener("click", () => addBody());

  dom.clearBodiesBtn.addEventListener("click", () => {
    bodyDefs = [];
    resetSimulation();
  });

  /* Slider read-outs. Initial-condition sliders rebuild the idle preview. */
  const readouts = [
    [sliders.gravity, $("gravityOut"), (v) => v.toFixed(2), true],
    [sliders.speed, $("speedOut"), (v) => v.toFixed(2), false],
    [sliders.softening, $("softeningOut"), (v) => String(v), false],
    [sliders.spread, $("spreadOut"), (v) => String(v), true],
    [sliders.orbitSpeed, $("orbitSpeedOut"), (v) => v.toFixed(2), true],
    [sliders.starMass, $("starMassOut"), (v) => String(v), true],
    [sliders.zoom, $("zoomOut"), (v) => v.toFixed(2) + "×", false],
    [sliders.trail, $("trailOut"), (v) => v.toFixed(2), false],
  ];

  readouts.forEach(([input, out, format, rebuildsPreview]) => {
    const sync = () => {
      out.textContent = format(Number(input.value));
    };
    input.addEventListener("input", () => {
      sync();
      if (rebuildsPreview && mode === "idle") buildSystem();
      draw();
    });
    sync();
  });

  toggles.useStar.addEventListener("change", () => {
    dom.starMassControl.classList.toggle("is-disabled", !toggles.useStar.checked);
    if (mode === "idle") {
      buildSystem();
      draw();
    }
  });

  dom.canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const min = Number(sliders.zoom.min);
      const max = Number(sliders.zoom.max);
      const scale = Math.exp(-event.deltaY * 0.0012);
      const next = Math.min(Math.max(Number(sliders.zoom.value) * scale, min), max);
      sliders.zoom.value = String(next);
      sliders.zoom.dispatchEvent(new Event("input"));
    },
    { passive: false }
  );

  /* ------------------------------------------------------------------ *
   * Bootstrap                                                           *
   * ------------------------------------------------------------------ */

  for (let i = 0; i < DEFAULT_BODY_COUNT; i++) {
    bodyDefs.push({
      id: nextDefId++,
      size: DEFAULT_SIZE,
      mass: DEFAULT_MASS,
      color: randomColor(),
    });
  }

  dom.starMassControl.classList.toggle("is-disabled", !toggles.useStar.checked);
  resetSimulation();
})();
