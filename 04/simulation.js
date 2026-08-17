
    render() {
        const gl = this.gl;
        this.clearCanvas();

        gl.useProgram(this.program);
        gl.uniform2f(this.uResolution, this.canvas.width, this.canvas.height);

        for (let i = 0; i < this.bodies.length; i++) {
            const body = this.bodies[i];

            gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
            gl.bufferData(gl.ARRAY_BUFFER,
                new Float32Array([body.x, body.y]), gl.DYNAMIC_DRAW);
            gl.enableVertexAttribArray(this.aPosition);
            gl.vertexAttribPointer(this.aPosition, 2, gl.FLOAT, false, 0, 0);

            gl.vertexAttrib1f(this.aSize, body.size * 2);
            gl.uniform3f(this.uColor, body.color[0], body.color[1], body.color[2]);

            gl.drawArrays(gl.POINTS, 0, 1);
        }
    }

    animate() {
        if (!this.isRunning) return;

        this.updatePhysics();
        this.render();

        this.animationId = requestAnimationFrame(() => this.animate());
    }
}

// Initialize simulation
const sim = new NBodySimulation();
