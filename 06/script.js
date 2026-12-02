"use strict";

(function () {
  /* =====================================================
   *  WebGL setup (native WebGL only, no libraries)
   * ===================================================== */
  const canvas = document.getElementById("glcanvas");
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: true,
    preserveDrawingBuffer: true,
  });

  if (!gl) {
    const wrap = document.getElementById("canvasWrap");
    wrap.innerHTML =
      '<p style="color:#fff;padding:20px">WebGL is not supported by this browser.</p>';
    return;
  }

  function compileShader(type, source) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error("Shader error: " + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  function makeProgram(vsSrc, fsSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error("Program link error: " + gl.getProgramInfoLog(p));
    }
    return p;
  }

  /* Body shader: point sprites shaded like little spheres */
  const bodyVS = [
    "attribute vec2 a_pos;",
    "attribute float a_size;",
    "attribute vec3 a_color;",
    "uniform vec2 u_res;",
    "uniform float u_px;",
    "varying vec3 v_color;",
    "void main() {",
    "  vec2 clip = vec2(a_pos.x * u_px / (0.5 * u_res.x),",
    "                   a_pos.y * u_px / (0.5 * u_res.y));",
    "  gl_Position = vec4(clip, 0.0, 1.0);",
    "  gl_PointSize = a_size;",
    "  v_color = a_color;",
    "}",
  ].join("\n");

  const bodyFS = [
    "precision mediump float;",
    "varying vec3 v_color;",
    "void main() {",
    "  vec2 p = gl_PointCoord * 2.0 - 1.0;",
    "  float r2 = dot(p, p);",
    "  if (r2 > 1.0) discard;",
    "  float z = sqrt(1.0 - r2);",
    "  vec3 n = vec3(p.x, p.y, z);",
    "  vec3 l = normalize(vec3(-0.45, 0.55, 0.7));",
    "  float diff = max(dot(n, l), 0.0);",
    "  float shade = 0.30 + 0.85 * diff;",
    "  float edge = 1.0 - smoothstep(0.92, 1.0, sqrt(r2));",
    "  gl_FragColor = vec4(v_color * shade, edge);",
    "}",
  ].join("\n");

  /* Trail-fade shader: translucent black fullscreen quad */
  const fadeVS = [
    "attribute vec2 a_p;",
    "void main() {",
    "  gl_Position = vec4(a_p, 0.0, 1.0);",
    "}",
  ].join("\n");

  const fadeFS = [
    "precision mediump float;",
    "uniform float u_alpha;",
    "void main() {",
    "  gl_FragColor = vec4(0.0, 0.0, 0.0, u_alpha);",
    "}",
  ].join("\n");

  const bodyProg = makeProgram(bodyVS, bodyFS);
  const fadeProg = makeProgram(fadeVS, fadeFS);

  const loc = {
    aPos: gl.getAttribLocation(bodyProg, "a_pos"),
    aSize: gl.getAttribLocation(bodyProg, "a_size"),
    aColor: gl.getAttribLocation(bodyProg, "a_color"),
    uRes: gl.getUniformLocation(bodyProg, "u_res"),
    uPx: gl.getUniformLocation(bodyProg, "u_px"),
    fadeAP: gl.getAttribLocation(fadeProg, "a_p"),
    fadeAlpha: gl.getUniformLocation(fadeProg, "u_alpha"),
  };

  const bodyBuffer = gl.createBuffer();
  const fadeBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fadeBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );

  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 1);

  const maxPointSize =
    gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 255;

  /* =====================================================
   *  Simulation state
   * ===================================================== */
  const params = {
    G: 1,        // gravitational constant (slider)
    speed: 1,    // time scale (slider)
    zoom: 1,     // view zoom (slider)
    spread: 220, // default spread radius in world units (slider)
    trails: false,
  };

  const SOFT2 = 36;        // gravitational softening (epsilon^2)
  const DEFAULT_COUNT = 6; // 1 heavy "sun" + 5 planets
  const STAR = { mass: 2000, size: 24 };
  const TIME_UNITS_PER_SEC = 24;
  const MAX_DT = 0.05;
  const MAX_SUBSTEPS = 64;

  let bodies = [];
  let running = false;
  let simTime = 0;
  let nextId = 1;

  /* ---------- helpers ---------- */
  function hslToRgb(h, s, l) {
    s /= 100;
    l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) =>
      l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)];
  }

  function randomColor() {
    return hslToRgb(
      Math.random() * 360,
      60 + Math.random() * 40,
      55 + Math.random() * 15
    );
  }

  function makeBody(x, y, vx, vy, mass, size, color) {
    return {
      id: nextId++,
      x, y, vx, vy,
      mass, size, color,
      ax: 0, ay: 0, oax: 0, oay: 0,
    };
  }

  /* ---------- system setup ---------- */
  function layoutOrbits() {
    const star = bodies[0];
    star.x = 0;
    star.y = 0;
    star.vx = 0;
    star.vy = 0;

    const placed = [];
    for (let i = 1; i < bodies.length; i++) {
      let x, y, r, tries = 0;
      do {
        const t = Math.random() * Math.PI * 2;
        r = params.spread * (0.3 + 0.7 * Math.random());
        x = Math.cos(t) * r;
        y = Math.sin(t) * r;
        tries++;
      } while (
        tries < 60 &&
        placed.some((p) => Math.hypot(p[0] - x, p[1] - y) < 30)
      );
      placed.push([x, y]);

      // Circular orbital velocity around the central body -> planets revolve
      const v = Math.sqrt((params.G * star.mass) / r);
      bodies[i].x = x;
      bodies[i].y = y;
      bodies[i].vx = (-v * y) / r;
      bodies[i].vy = (v * x) / r;
    }

    // Give the star a drift so total momentum stays zero
    let px = 0, py = 0;
    for (let i = 1; i < bodies.length; i++) {
      px += bodies[i].mass * bodies[i].vx;
      py += bodies[i].mass * bodies[i].vy;
    }
    star.vx = -px / star.mass;
    star.vy = -py / star.mass;
  }

  function setupSystem() {
    // Keep the current roster (count / size / mass / color) but re-randomize
    let cfg = bodies.map((b) => ({
      mass: b.mass,
      size: b.size,
      color: b.color,
    }));

    if (cfg.length === 0) {
      cfg = [];
      for (let i = 0; i < DEFAULT_COUNT; i++) {
        cfg.push({
          mass: i === 0 ? STAR.mass : 10,
          size: i === 0 ? STAR.size : 10,
          color: randomColor(),
        });
      }
    }

    bodies = cfg.map((c) => makeBody(0, 0, 0, 0, c.mass, c.size, c.color));
    layoutOrbits();
    simTime = 0;
    computeAccel();
    rebuildList();
  }

  /* ---------- n-body physics ---------- */
  function computeAccel() {
    const n = bodies.length;
    for (let i = 0; i < n; i++) {
      bodies[i].ax = 0;
      bodies[i].ay = 0;
    }
    for (let i = 0; i < n; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < n; j++) {
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const r2 = dx * dx + dy * dy + SOFT2;
        const inv = 1 / (r2 * Math.sqrt(r2)); // 1 / r^3 (softened)
        const f = params.G * inv;
        a.ax += f * b.mass * dx;
        a.ay += f * b.mass * dy;
        b.ax -= f * a.mass * dx;
        b.ay -= f * a.mass * dy;
      }
    }
  }

  /* Velocity Verlet integrator (symplectic, good orbital stability) */
  function step(dt) {
    const half = 0.5 * dt * dt;
    for (const b of bodies) {
      b.x += b.vx * dt + b.ax * half;
      b.y += b.vy * dt + b.ay * half;
      b.oax = b.ax;
      b.oay = b.ay;
    }
    computeAccel();
    const h = 0.5 * dt;
    for (const b of bodies) {
      b.vx += (b.oax + b.ax) * h;
      b.vy += (b.oay + b.ay) * h;
    }
  }

  /* ---------- rendering ---------- */
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  function pxPerUnit() {
    const span = Math.max(params.spread * 3, 500);
    return (canvas.width / span) * params.zoom;
  }

  function draw() {
    resize();

    if (params.trails && running) {
      // Fade previous frame instead of clearing -> motion trails
      gl.useProgram(fadeProg);
      gl.uniform1f(loc.fadeAlpha, 0.12);
      gl.bindBuffer(gl.ARRAY_BUFFER, fadeBuffer);
      gl.enableVertexAttribArray(loc.fadeAP);
      gl.vertexAttribPointer(loc.fadeAP, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(loc.fadeAP);
    } else {
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    if (bodies.length === 0) return;

    const px = pxPerUnit();
    const data = new Float32Array(bodies.length * 6);
    bodies.forEach((b, i) => {
      data[i * 6 + 0] = b.x;
      data[i * 6 + 1] = b.y;
      data[i * 6 + 2] = Math.max(
        2,
        Math.min(2 * b.size * px, maxPointSize)
      );
      data[i * 6 + 3] = b.color[0];
      data[i * 6 + 4] = b.color[1];
      data[i * 6 + 5] = b.color[2];
    });

    gl.useProgram(bodyProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, bodyBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);

    const stride = 24;
    gl.enableVertexAttribArray(loc.aPos);
    gl.vertexAttribPointer(loc.aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.aSize);
    gl.vertexAttribPointer(loc.aSize, 1, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(loc.aColor);
    gl.vertexAttribPointer(loc.aColor, 3, gl.FLOAT, false, stride, 12);

    gl.uniform2f(loc.uRes, canvas.width, canvas.height);
    gl.uniform1f(loc.uPx, px);

    gl.drawArrays(gl.POINTS, 0, bodies.length);
  }

  /* ---------- main loop ---------- */
  let lastT = performance.now();

  function frame(now) {
    const dtReal = Math.min((now - lastT) / 1000, 0.05);
    lastT = now;

    if (running && bodies.length > 0) {
      let advance = dtReal * TIME_UNITS_PER_SEC * params.speed;
      advance = Math.min(advance, MAX_SUBSTEPS * MAX_DT);
      const n = Math.max(1, Math.ceil(advance / MAX_DT));
      const dt = advance / n;
      for (let k = 0; k < n; k++) step(dt);
      simTime += advance;
    }

    draw();
    updateStatus();
    requestAnimationFrame(frame);
  }

  /* =====================================================
   *  UI
   * ===================================================== */
  const statusEl = document.getElementById("status");
  const listEl = document.getElementById("bodyList");

  function updateStatus() {
    const state = running ? "Running" : "Paused";
    statusEl.textContent =
      state + " \u00B7 " + bodies.length + " bodies \u00B7 t = " +
      simTime.toFixed(1);
    statusEl.className = running ? "" : "paused";
  }

  function rebuildList() {
    listEl.innerHTML = "";
    if (bodies.length === 0) {
      const msg = document.createElement("p");
      msg.className = "empty-msg";
      msg.textContent = "No bodies. Add one, or press Reset.";
      listEl.appendChild(msg);
      return;
    }

    bodies.forEach((b, idx) => {
      const row = document.createElement("div");
      row.className = "body-row";

      const swatch = document.createElement("span");
      swatch.className = "swatch";
      const c = b.color.map((v) => Math.round(v * 255));
      swatch.style.background = "rgb(" + c.join(",") + ")";
      swatch.title = idx === 0 ? "Central body" : "Body #" + b.id;

      const sizeField = document.createElement("label");
      sizeField.className = "field";
      sizeField.innerHTML = "Size";
      const sizeInput = document.createElement("input");
      sizeInput.type = "number";
      sizeInput.min = "1";
      sizeInput.step = "1";
      sizeInput.value = b.size;
      sizeInput.addEventListener("input", () => {
        const v = parseFloat(sizeInput.value);
        if (!isNaN(v) && v >= 1) b.size = v;
      });
      sizeField.appendChild(sizeInput);

      const massField = document.createElement("label");
      massField.className = "field";
      massField.innerHTML = "Mass";
      const massInput = document.createElement("input");
      massInput.type = "number";
      massInput.min = "1";
      massInput.step = "1";
      massInput.value = b.mass;
      massInput.addEventListener("input", () => {
        const v = parseFloat(massInput.value);
        if (!isNaN(v) && v >= 1) {
          b.mass = v;
          computeAccel();
        }
      });
      massField.appendChild(massInput);

      const removeBtn = document.createElement("button");
      removeBtn.className = "remove-btn";
      removeBtn.type = "button";
      removeBtn.title = "Remove body";
      removeBtn.textContent = "\u2715";
      removeBtn.addEventListener("click", () => {
        const i = bodies.indexOf(b);
        if (i !== -1) bodies.splice(i, 1);
        computeAccel();
        rebuildList();
      });

      row.appendChild(swatch);
      row.appendChild(sizeField);
      row.appendChild(massField);
      row.appendChild(removeBtn);
      listEl.appendChild(row);
    });
  }

  function addBody() {
    const color = randomColor();
    const anchor = bodies[0];
    let nb;

    if (anchor) {
      // Spawn at a random point in the default spread, in a circular orbit
      // around the central body so it immediately revolves like a planet.
      const t = Math.random() * Math.PI * 2;
      const r = params.spread * (0.55 + 0.45 * Math.random());
      const v = Math.sqrt((params.G * anchor.mass) / r);
      nb = makeBody(
        anchor.x + Math.cos(t) * r,
        anchor.y + Math.sin(t) * r,
        anchor.vx - v * Math.sin(t),
        anchor.vy + v * Math.cos(t),
        10, // default mass
        10, // default size
        color
      );
    } else {
      nb = makeBody(0, 0, 0, 0, 10, 10, color);
    }

    bodies.push(nb);
    computeAccel();
    rebuildList();
  }

  /* ---------- buttons ---------- */
  document.getElementById("btnStart").addEventListener("click", () => {
    if (bodies.length === 0) setupSystem();
    running = true;
  });

  document.getElementById("btnStop").addEventListener("click", () => {
    running = false;
  });

  document.getElementById("btnReset").addEventListener("click", () => {
    running = false;
    setupSystem();
  });

  document.getElementById("btnAdd").addEventListener("click", addBody);

  /* ---------- sliders ---------- */
  function bindSlider(id, valId, key, digits) {
    const el = document.getElementById(id);
    const val = document.getElementById(valId);
    el.addEventListener("input", () => {
      params[key] = parseFloat(el.value);
      val.textContent = params[key].toFixed(digits);
    });
  }

  bindSlider("rngG", "valG", "G", 1);
  bindSlider("rngSpeed", "valSpeed", "speed", 1);
  bindSlider("rngZoom", "valZoom", "zoom", 1);
  bindSlider("rngSpread", "valSpread", "spread", 0);

  document.getElementById("chkTrails").addEventListener("change", (e) => {
    params.trails = e.target.checked;
  });

  /* ---------- go ---------- */
  setupSystem();
  updateStatus();
  requestAnimationFrame(frame);
})();
