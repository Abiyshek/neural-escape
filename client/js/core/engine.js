/**
 * client/js/core/engine.js
 * The game loop. Fixed-step simulation with interpolated rendering so physics
 * stay deterministic regardless of display refresh rate.
 */

export class Engine {
  constructor(opts = {}) {
    this.fixedStep = opts.fixedStep || 1 / 60;
    this.maxFrameTime = opts.maxFrameTime || 0.25;
    this.onUpdate = opts.onUpdate || (() => {});
    this.onRender = opts.onRender || (() => {});
    this.running = false;
    this.accumulator = 0;
    this.lastTime = 0;
    this.frameId = null;

    this.fps = 0;
    this.frameCount = 0;
    this.fpsTimer = 0;
    this.updateMs = 0;
    this.renderMs = 0;
    this.paused = false;

    this._loop = this._loop.bind(this);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.accumulator = 0;
    this.frameId = requestAnimationFrame(this._loop);
  }

  stop() {
    this.running = false;
    if (this.frameId !== null) cancelAnimationFrame(this.frameId);
    this.frameId = null;
  }

  setPaused(paused) {
    this.paused = paused;
    if (!paused) this.lastTime = performance.now();
  }

  _loop(now) {
    if (!this.running) return;
    this.frameId = requestAnimationFrame(this._loop);

    let frameTime = (now - this.lastTime) / 1000;
    this.lastTime = now;
    // A backgrounded tab produces a huge delta; clamp it so nothing teleports.
    if (frameTime > this.maxFrameTime) frameTime = this.maxFrameTime;

    this.fpsTimer += frameTime;
    this.frameCount++;
    if (this.fpsTimer >= 0.5) {
      this.fps = Math.round(this.frameCount / this.fpsTimer);
      this.frameCount = 0;
      this.fpsTimer = 0;
    }

    if (!this.paused) {
      this.accumulator += frameTime;
      const t0 = performance.now();
      let steps = 0;
      while (this.accumulator >= this.fixedStep && steps < 5) {
        this.onUpdate(this.fixedStep);
        this.accumulator -= this.fixedStep;
        steps++;
      }
      // If we blew the step budget, drop the backlog rather than spiral.
      if (steps >= 5) this.accumulator = 0;
      this.updateMs = performance.now() - t0;
    }

    const alpha = this.accumulator / this.fixedStep;
    const t1 = performance.now();
    this.onRender(frameTime, alpha);
    this.renderMs = performance.now() - t1;
  }
}
