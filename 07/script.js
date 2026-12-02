class Body {
    constructor(x, y, vx = 0, vy = 0, mass = 10, radius = 10, color = null) {
        this.x = x;
        this.y = y;
        this.vx = vx;
        this.vy = vy;
        this.mass = mass;
        this.radius = radius;
        this.color = color || this.generateRandomColor();
        this.ax = 0;
        this.ay = 0;
    }

    generateRandomColor() {
        const hue = Math.floor(Math.random() * 360);
        const saturation = 70 + Math.random() * 30;
        const lightness = 50 + Math.random() * 20;
        return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
    }
}

class NBodySimulation {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.bodies = [];
        this.G = 0.5;
        this.DT = 0.1;
        this.running = false;
        this.animationId = null;
        this.nextBodyId = 0;
        this.init();
    }

    init() {
        this.resizeCanvas();
        window.addEventListener('resize', () => this.resizeCanvas());
        this.generateInitialBodies(5);
    }

    resizeCanvas() {
        this.canvas.width = window.innerWidth;
        this.canvas.height = window.innerHeight;
    }

    generateInitialBodies(count) {
        this.bodies = [];
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;
        
        for (let i = 0; i < count; i++) {
            const angle = (i / count) * Math.PI * 2;
            const distance = 50 + Math.random() * 100;
            const x = centerX + Math.cos(angle) * distance;
            const y = centerY + Math.sin(angle) * distance;
            
            const vx = -Math.sin(angle) * 2;
            const vy = Math.cos(angle) * 2;
            
            const mass = 10 + Math.random() * 20;
            const radius = Math.sqrt(mass) * 2;
            
            this.bodies.push(new Body(x, y, vx, vy, mass, radius));
        }
    }

    addBody(mass = 10, radius = 10) {
        const x = Math.random() * (this.canvas.width - 200) + 100;
        const y = Math.random() * (this.canvas.height - 200) + 100;
        const vx = (Math.random() - 0.5) * 2;
        const vy = (Math.random() - 0.5) * 2;
        
        this.bodies.push(new Body(x, y, vx, vy, mass, radius));
        this.updateBodyControls();
    }

    calculateForces() {
        for (let i = 0; i < this.bodies.length; i++) {
            this.bodies[i].ax = 0;
            this.bodies[i].ay = 0;
        }

        for (let i = 0; i < this.bodies.length; i++) {
            for (let j = i + 1; j < this.bodies.length; j++) {
                const dx = this.bodies[j].x - this.bodies[i].x;
                const dy = this.bodies[j].y - this.bodies[i].y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                
                if (dist < 5) continue;
                
                const force = this.G * this.bodies[i].mass * this.bodies[j].mass / (dist * dist);
                const fx = (force / dist) * dx;
                const fy = (force / dist) * dy;
                
                this.bodies[i].ax += fx / this.bodies[i].mass;
                this.bodies[i].ay += fy / this.bodies[i].mass;
                this.bodies[j].ax -= fx / this.bodies[j].mass;
                this.bodies[j].ay -= fy / this.bodies[j].mass;
            }
        }
    }

    update() {
        this.calculateForces();
        
        for (const body of this.bodies) {
            body.vx += body.ax * this.DT;
            body.vy += body.ay * this.DT;
            body.x += body.vx * this.DT;
            body.y += body.vy * this.DT;
        }
    }

    draw() {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        
        for (const body of this.bodies) {
            this.ctx.beginPath();
            this.ctx.arc(body.x, body.y, body.radius, 0, Math.PI * 2);
            this.ctx.fillStyle = body.color;
            this.ctx.fill();
            this.ctx.closePath();
        }
    }

    animate() {
        if (!this.running) return;
        
        this.update();
        this.draw();
        this.animationId = requestAnimationFrame(() => this.animate());
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.animate();
    }

    stop() {
        this.running = false;
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }

    reset() {
        this.stop();
        this.generateInitialBodies(5);
        this.updateBodyControls();
        this.draw();
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('simulationCanvas');
    const sim = new NBodySimulation(canvas);
    
    const resetBtn = document.getElementById('resetBtn');
    const addBodyBtn = document.getElementById('addBodyBtn');
    const startBtn = document.getElementById('startBtn');
    const controlsContainer = document.getElementById('controlsContainer');
    
    function updateBodyControls() {
        controlsContainer.innerHTML = '';
        
        sim.bodies.forEach((body, index) => {
            const controlDiv = document.createElement('div');
            controlDiv.className = 'body-control';
            
            const label = document.createElement('label');
            label.textContent = `Body ${index + 1}:`;
            
            const massInput = document.createElement('input');
            massInput.type = 'number';
            massInput.value = body.mass;
            massInput.min = '1';
            massInput.step = '1';
            massInput.className = 'mass-input';
            
            const radiusInput = document.createElement('input');
            radiusInput.type = 'number';
            radiusInput.value = body.radius;
            radiusInput.min = '1';
            radiusInput.max = '50';
            radiusInput.step = '1';
            radiusInput.className = 'radius-input';
            
            massInput.addEventListener('change', () => {
                body.mass = parseFloat(massInput.value) || 10;
            });
            
            radiusInput.addEventListener('change', () => {
                body.radius = parseFloat(radiusInput.value) || 10;
            });
            
            controlDiv.appendChild(label);
            controlDiv.appendChild(massInput);
            controlDiv.appendChild(document.createTextNode('m:'));
            controlDiv.appendChild(radiusInput);
            controlDiv.appendChild(document.createTextNode('r:'));
            
            controlsContainer.appendChild(controlDiv);
        });
    }
    
    sim.updateBodyControls = updateBodyControls;
    updateBodyControls();

    resetBtn.addEventListener('click', () => {
        sim.reset();
    });

    addBodyBtn.addEventListener('click', () => {
        sim.addBody(10, 10);
    });

    startBtn.addEventListener('click', () => {
        if (sim.running) {
            sim.stop();
            startBtn.textContent = 'Start Simulation';
        } else {
            sim.start();
            startBtn.textContent = 'Stop Simulation';
        }
    });
    
    sim.draw();
});