// WebGL shaders
const vertexShaderSource = `
    attribute vec2 a_position;
    uniform vec2 u_resolution;
    uniform vec2 u_translation;
    uniform float u_scale;

    void main() {
        vec2 position = (a_position * u_scale + u_translation) / u_resolution * 2.0 - 1.0;
        gl_Position = vec4(position * vec2(1, -1), 0, 1);
    }
`;

const fragmentShaderSource = `
    precision mediump float;
    uniform vec4 u_color;

    void main() {
        gl_FragColor = u_color;
    }
`;

// Physics constants
const G = 0.5; // Gravitational constant
const SOFTENING = 3.0; // Softening factor to prevent singularities

// Simulation state
let bodies = [];
let animationId = null;
let isRunning = false;
let bodyIdCounter = 0;

// WebGL context and program
let canvas, gl, program;
let positionBuffer, positionAttributeLocation;
let resolutionUniformLocation, translationUniformLocation;
let scaleUniformLocation, colorUniformLocation;

// Initialize
window.addEventListener('load', init);

function init() {
    canvas = document.getElementById('simulationCanvas');
    initWebGL();
    initUI();
    addDefaultBodies();
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
}

function initWebGL() {
    gl = canvas.getContext('webgl');
    if (!gl) {
        alert('WebGL not supported');
        return;
    }

    const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
    const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);
    program = createProgram(gl, vertexShader, fragmentShader);

    positionAttributeLocation = gl.getAttribLocation(program, 'a_position');
    resolutionUniformLocation = gl.getUniformLocation(program, 'u_resolution');
    translationUniformLocation = gl.getUniformLocation(program, 'u_translation');
    scaleUniformLocation = gl.getUniformLocation(program, 'u_scale');
    colorUniformLocation = gl.getUniformLocation(program, 'u_color');

    positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);

    const circle = createCircleVertices(32);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(circle), gl.STATIC_DRAW);
}

function createShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function createProgram(gl, vertexShader, fragmentShader) {
    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error(gl.getProgramInfoLog(program));
        gl.deleteProgram(program);
        return null;
    }
    return program;
}

function createCircleVertices(segments) {
    const vertices = [];
    for (let i = 0; i <= segments; i++) {
        const angle = (i / segments) * Math.PI * 2;
        vertices.push(Math.cos(angle), Math.sin(angle));
    }
    return vertices;
}

function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
    gl.viewport(0, 0, canvas.width, canvas.height);
}

function initUI() {
    document.getElementById('startBtn').addEventListener('click', startSimulation);
    document.getElementById('stopResetBtn').addEventListener('click', stopAndReset);
    document.getElementById('addBodyBtn').addEventListener('click', () => addBodyUI());
}

function addDefaultBodies() {
    const centerX = 0;
    const centerY = 0;
    const numBodies = 5;
    const spreadRadius = 200;

    for (let i = 0; i < numBodies; i++) {
        const angle = (i / numBodies) * Math.PI * 2;
        const distance = spreadRadius * (0.5 + Math.random() * 0.5);
        const x = centerX + Math.cos(angle) * distance;
        const y = centerY + Math.sin(angle) * distance;

        const speed = Math.sqrt(G * 100 / distance) * 0.7;
        const vx = -Math.sin(angle) * speed;
        const vy = Math.cos(angle) * speed;

        const mass = 10 + Math.random() * 5;
        const size = 10 + Math.random() * 5;

        addBody(x, y, vx, vy, mass, size);
    }
}

function addBody(x, y, vx, vy, mass, size) {
    const color = randomColor();
    const body = {
        id: bodyIdCounter++,
        x, y, vx, vy, mass, size, color,
        ax: 0, ay: 0
    };
    bodies.push(body);
    addBodyUI(body);
}

function addBodyUI(body) {
    const bodiesList = document.getElementById('bodiesList');

    if (!body) {
        const angle = Math.random() * Math.PI * 2;
        const distance = 150 + Math.random() * 100;
        const x = Math.cos(angle) * distance;
        const y = Math.sin(angle) * distance;
        const speed = Math.sqrt(G * 100 / distance) * 0.7;
        const vx = -Math.sin(angle) * speed;
        const vy = Math.cos(angle) * speed;

        body = {
            id: bodyIdCounter++,
            x, y, vx, vy,
            mass: 10,
            size: 10,
            color: randomColor(),
            ax: 0, ay: 0
        };
        bodies.push(body);
    }

    const bodyDiv = document.createElement('div');
    bodyDiv.className = 'body-item';
    bodyDiv.dataset.bodyId = body.id;

    bodyDiv.innerHTML = `
        <div class="body-title">
            <span class="swatch" style="background: ${body.color}"></span>
            Body ${body.id}
        </div>
        <label>Mass: <input type="number" class="mass-input" value="${body.mass}" min="1"></label>
        <label>Size: <input type="number" class="size-input" value="${body.size}" min="1"></label>
        ${bodies.length > 1 ? '<button class="remove-btn">Remove</button>' : ''}
    `;

    bodiesList.appendChild(bodyDiv);

    bodyDiv.querySelector('.mass-input').addEventListener('input', (e) => {
        body.mass = parseFloat(e.target.value) || 10;
    });

    bodyDiv.querySelector('.size-input').addEventListener('input', (e) => {
        body.size = parseFloat(e.target.value) || 10;
    });

    const removeBtn = bodyDiv.querySelector('.remove-btn');
    if (removeBtn) {
        removeBtn.addEventListener('click', () => removeBody(body.id));
    }
}

function removeBody(bodyId) {
    bodies = bodies.filter(b => b.id !== bodyId);
    const bodyDiv = document.querySelector(`[data-body-id="${bodyId}"]`);
    if (bodyDiv) bodyDiv.remove();
}

function randomColor() {
    const colors = [
        '#FF6B6B', '#4ECDC4', '#45B7D1', '#FFA07A',
        '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E2',
        '#F8B739', '#52B788', '#E63946', '#A8DADC'
    ];
    return colors[Math.floor(Math.random() * colors.length)];
}

function startSimulation() {
    if (isRunning) return;
    isRunning = true;
    document.getElementById('startBtn').disabled = true;
    animate();
}

function stopAndReset() {
    isRunning = false;
    if (animationId) cancelAnimationFrame(animationId);
    document.getElementById('startBtn').disabled = false;

    bodies = [];
    bodyIdCounter = 0;
    document.getElementById('bodiesList').innerHTML = '';
    addDefaultBodies();
    render();
}

function animate() {
    if (!isRunning) return;

    updatePhysics(0.016);
    render();

    animationId = requestAnimationFrame(animate);
}

function updatePhysics(dt) {
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].ax = 0;
        bodies[i].ay = 0;
    }

    for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
            const dx = bodies[j].x - bodies[i].x;
            const dy = bodies[j].y - bodies[i].y;
            const distSq = dx * dx + dy * dy + SOFTENING * SOFTENING;
            const dist = Math.sqrt(distSq);
            const force = G * bodies[i].mass * bodies[j].mass / distSq;

            const fx = force * dx / dist;
            const fy = force * dy / dist;

            bodies[i].ax += fx / bodies[i].mass;
            bodies[i].ay += fy / bodies[i].mass;
            bodies[j].ax -= fx / bodies[j].mass;
            bodies[j].ay -= fy / bodies[j].mass;
        }
    }

    for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        b.vx += b.ax * dt;
        b.vy += b.ay * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
    }
}

function render() {
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);
    gl.enableVertexAttribArray(positionAttributeLocation);
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.vertexAttribPointer(positionAttributeLocation, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(resolutionUniformLocation, canvas.width, canvas.height);

    for (const body of bodies) {
        const screenX = body.x + canvas.width / 2;
        const screenY = body.y + canvas.height / 2;

        gl.uniform2f(translationUniformLocation, screenX, screenY);
        gl.uniform1f(scaleUniformLocation, body.size);

        const rgb = hexToRgb(body.color);
        gl.uniform4f(colorUniformLocation, rgb.r / 255, rgb.g / 255, rgb.b / 255, 1.0);

        gl.drawArrays(gl.TRIANGLE_FAN, 0, 33);
    }
}

function hexToRgb(hex) {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16)
    } : { r: 255, g: 255, b: 255 };
}
