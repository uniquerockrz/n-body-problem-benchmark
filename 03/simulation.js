// N-Body Simulation with WebGL
class NBodySimulation {
    constructor() {
        this.canvas = document.getElementById('simulationCanvas');
        this.gl = this.canvas.getContext('webgl');

        if (!this.gl) {
            alert('WebGL not supported');
            return;
        }

        this.bodies = [];
        this.isRunning = false;
        this.animationId = null;
        this.G = 1.0; // Gravitational constant
        this.timeStep = 0.016; // ~60fps

        this.setupCanvas();
        this.initWebGL();
        this.setupEventListeners();
        this.initializeDefaultBodies();
        this.render();
    }

    setupCanvas() {
        const resize = () => {
            this.canvas.width = this.canvas.clientWidth;
            this.canvas.height = this.canvas.clientHeight;
            if (this.gl) {
                this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
            }
        };
        resize();
        window.addEventListener('resize', resize);
    }

    initWebGL() {
        const gl = this.gl;

        // Vertex shader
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

        // Fragment shader
        const fragmentShaderSource = `
            precision mediump float;
            uniform vec4 u_color;

            void main() {
                gl_FragColor = u_color;
            }
        `;

        // Compile shaders
        const vertexShader = this.createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
        const fragmentShader = this.createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);

        // Create program
        this.program = this.createProgram(gl, vertexShader, fragmentShader);

        // Get attribute and uniform locations
        this.positionLocation = gl.getAttribLocation(this.program, 'a_position');
        this.resolutionLocation = gl.getUniformLocation(this.program, 'u_resolution');
        this.translationLocation = gl.getUniformLocation(this.program, 'u_translation');
        this.scaleLocation = gl.getUniformLocation(this.program, 'u_scale');
        this.colorLocation = gl.getUniformLocation(this.program, 'u_color');

        // Create buffer for circle
        this.positionBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);

        // Create circle vertices
        const segments = 32;
        const vertices = [];
        for (let i = 0; i <= segments; i++) {
            const angle = (i / segments) * Math.PI * 2;
            vertices.push(Math.cos(angle), Math.sin(angle));
        }
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    createShader(gl, type, source) {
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

    createProgram(gl, vertexShader, fragmentShader) {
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

    initializeDefaultBodies() {
        // Create 5 default bodies with orbital configuration
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;

        // Central massive body
        this.addBody({
            x: centerX,
            y: centerY,
            vx: 0,
            vy: 0,
            mass: 1000,
            size: 30
        });

        // Orbiting bodies
        const numOrbiting = 4;
        for (let i = 0; i < numOrbiting; i++) {
            const angle = (i / numOrbiting) * Math.PI * 2;
            const distance = 150 + Math.random() * 100;
            const x = centerX + Math.cos(angle) * distance;
            const y = centerY + Math.sin(angle) * distance;

            // Calculate orbital velocity
            const r = distance;
            const orbitalSpeed = Math.sqrt(this.G * 1000 / r);

            // Perpendicular velocity for circular orbit
            const vx = -Math.sin(angle) * orbitalSpeed;
            const vy = Math.cos(angle) * orbitalSpeed;

            this.addBody({
                x: x,
                y: y,
                vx: vx,
                vy: vy,
                mass: 10,
                size: 10
            });
        }

        this.renderBodyControls();
    }

    randomColor() {
        // Generate a bright random color
        const hue = Math.random() * 360;
        const rgb = this.hslToRgb(hue / 360, 0.7, 0.6);
        return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1.0];
    }

    hslToRgb(h, s, l) {
        let r, g, b;
        if (s === 0) {
            r = g = b = l;
        } else {
            const hue2rgb = (p, q, t) => {
                if (t < 0) t += 1;
                if (t > 1) t -= 1;
                if (t < 1 / 6) return p + (q - p) * 6 * t;
                if (t < 1 / 2) return q;
                if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
                return p;
            };
            const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
            const p = 2 * l - q;
            r = hue2rgb(p, q, h + 1 / 3);
            g = hue2rgb(p, q, h);
            b = hue2rgb(p, q, h - 1 / 3);
        }
        return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
    }

    colorToHex(color) {
        const r = Math.round(color[0] * 255);
        const g = Math.round(color[1] * 255);
        const b = Math.round(color[2] * 255);
        return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
    }

    addBody(config = {}) {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;

        const body = {
            x: config.x !== undefined ? config.x : centerX + (Math.random() - 0.5) * 300,
            y: config.y !== undefined ? config.y : centerY + (Math.random() - 0.5) * 300,
            vx: config.vx !== undefined ? config.vx : (Math.random() - 0.5) * 2,
            vy: config.vy !== undefined ? config.vy : (Math.random() - 0.5) * 2,
            mass: config.mass !== undefined ? config.mass : 10,
            size: config.size !== undefined ? config.size : 10,
            color: this.randomColor()
        };

        this.bodies.push(body);
        return body;
    }

    setupEventListeners() {
        document.getElementById('startSimulationBtn').addEventListener('click', () => {
            this.startSimulation();
        });

        document.getElementById('stopResetBtn').addEventListener('click', () => {
            if (this.isRunning) {
                this.stopSimulation();
            } else {
                this.resetSimulation();
            }
        });

        document.getElementById('addBodyBtn').addEventListener('click', () => {
            this.addBody();
            this.renderBodyControls();
        });
    }

    startSimulation() {
        if (!this.isRunning) {
            this.isRunning = true;
            document.getElementById('stopResetBtn').textContent = 'Stop';
            this.simulate();
        }
    }

    stopSimulation() {
        this.isRunning = false;
        document.getElementById('stopResetBtn').textContent = 'Reset';
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }

    resetSimulation() {
        this.stopSimulation();
        this.bodies = [];
        this.initializeDefaultBodies();
        this.render();
        document.getElementById('stopResetBtn').textContent = 'Stop';
    }

    simulate() {
        if (!this.isRunning) return;

        this.updatePhysics();
        this.render();

        this.animationId = requestAnimationFrame(() => this.simulate());
    }

    updatePhysics() {
        const dt = this.timeStep;
        const n = this.bodies.length;

        // Calculate forces and accelerations
        const accelerations = [];
        for (let i = 0; i < n; i++) {
            let ax = 0;
            let ay = 0;

            for (let j = 0; j < n; j++) {
                if (i === j) continue;

                const dx = this.bodies[j].x - this.bodies[i].x;
                const dy = this.bodies[j].y - this.bodies[i].y;
                const distSq = dx * dx + dy * dy;
                const dist = Math.sqrt(distSq);

                // Softening to prevent singularities
                const softening = 5.0;
                const softDistSq = distSq + softening * softening;

                // F = G * m1 * m2 / r^2, a = F / m1 = G * m2 / r^2
                const force = this.G * this.bodies[j].mass / softDistSq;

                ax += force * (dx / dist);
                ay += force * (dy / dist);
            }

            accelerations.push({ ax, ay });
        }

        // Update velocities and positions
        for (let i = 0; i < n; i++) {
            this.bodies[i].vx += accelerations[i].ax * dt;
            this.bodies[i].vy += accelerations[i].ay * dt;

            this.bodies[i].x += this.bodies[i].vx * dt;
            this.bodies[i].y += this.bodies[i].vy * dt;
        }
    }

    render() {
        const gl = this.gl;

        // Clear canvas
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.useProgram(this.program);

        // Set resolution
        gl.uniform2f(this.resolutionLocation, this.canvas.width, this.canvas.height);

        // Enable position attribute
        gl.enableVertexAttribArray(this.positionLocation);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
        gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0);

        // Draw each body
        for (const body of this.bodies) {
            gl.uniform2f(this.translationLocation, body.x, body.y);
            gl.uniform1f(this.scaleLocation, body.size);
            gl.uniform4fv(this.colorLocation, body.color);
            gl.drawArrays(gl.TRIANGLE_FAN, 0, 34); // 32 segments + 2
        }
    }

    renderBodyControls() {
        const container = document.getElementById('bodiesContainer');
        container.innerHTML = '';

        this.bodies.forEach((body, index) => {
            const bodyDiv = document.createElement('div');
            bodyDiv.className = 'body-item';

            bodyDiv.innerHTML = `
                <div class="body-item-header">
                    <div class="body-title">
                        <span class="body-color-swatch" style="background-color: ${this.colorToHex(body.color)}"></span>
                        Body ${index + 1}
                    </div>
                    <button class="remove-body-btn" data-index="${index}">×</button>
                </div>
                <div class="input-group">
                    <label>Size:</label>
                    <input type="number" class="size-input" data-index="${index}" value="${body.size}" min="1" max="100">
                </div>
                <div class="input-group">
                    <label>Mass:</label>
                    <input type="number" class="mass-input" data-index="${index}" value="${body.mass}" min="1" max="10000">
                </div>
            `;

            container.appendChild(bodyDiv);
        });

        // Add event listeners for inputs
        container.querySelectorAll('.size-input').forEach(input => {
            input.addEventListener('change', (e) => {
                const index = parseInt(e.target.dataset.index);
                this.bodies[index].size = parseFloat(e.target.value) || 10;
                if (!this.isRunning) this.render();
            });
        });

        container.querySelectorAll('.mass-input').forEach(input => {
            input.addEventListener('change', (e) => {
                const index = parseInt(e.target.dataset.index);
                this.bodies[index].mass = parseFloat(e.target.value) || 10;
            });
        });

        container.querySelectorAll('.remove-body-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.target.dataset.index);
                this.bodies.splice(index, 1);
                this.renderBodyControls();
                if (!this.isRunning) this.render();
            });
        });
    }
}

// Initialize simulation when page loads
window.addEventListener('DOMContentLoaded', () => {
    new NBodySimulation();
});