/**
 * client/js/render/fx.js
 * Particle and floating-text effects, drawn in world space above entities.
 * Pooled - effects are recycled rather than allocated every hit.
 */

import { TILE_SIZE } from '../../../shared/gameConfig.js';
import { clamp } from '../../../shared/utils.js';

const MAX_PARTICLES = 600;

export class EffectsLayer {
  constructor() {
    this.particles = [];
    this.pool = [];
    this.texts = [];
    this.rings = [];
    this.time = 0;
  }

  _take() {
    return this.pool.pop() || {};
  }

  _release(p) {
    if (this.pool.length < MAX_PARTICLES) this.pool.push(p);
  }

  burst(x, y, opts = {}) {
    const count = Math.min(opts.count || 12, MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < count; i++) {
      const angle = opts.angle !== undefined
        ? opts.angle + (Math.random() - 0.5) * (opts.spread || Math.PI * 2)
        : Math.random() * Math.PI * 2;
      const speed = (opts.speed || 90) * (0.4 + Math.random() * 0.8);
      const p = this._take();
      p.x = x; p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.life = p.maxLife = (opts.life || 0.5) * (0.6 + Math.random() * 0.7);
      p.size = opts.size || 2.5;
      p.color = opts.color || '#39d0ff';
      p.drag = opts.drag ?? 2.4;
      p.gravity = opts.gravity || 0;
      p.shape = opts.shape || 'square';
      this.particles.push(p);
    }
  }

  ring(x, y, opts = {}) {
    this.rings.push({
      x, y,
      radius: opts.radius || 10,
      maxRadius: opts.maxRadius || 120,
      life: opts.life || 0.6,
      maxLife: opts.life || 0.6,
      color: opts.color || '#39d0ff',
      width: opts.width || 3
    });
  }

  text(x, y, value, opts = {}) {
    this.texts.push({
      x, y, value,
      life: opts.life || 1.1,
      maxLife: opts.life || 1.1,
      color: opts.color || '#ffffff',
      size: opts.size || 14,
      vy: opts.vy ?? -34,
      bold: opts.bold !== false
    });
  }

  /* ---- named effects the game layer calls ---- */

  hit(x, y, color = '#ff5f8d') {
    this.burst(x, y, { count: 12, color, speed: 150, life: 0.4, size: 2.5 });
    this.ring(x, y, { maxRadius: 34, life: 0.28, color, width: 2 });
  }

  damageNumber(x, y, amount) {
    this.text(x, y - 16, `-${Math.round(amount)}`, { color: '#ff5f8d', size: 15 });
  }

  healNumber(x, y, amount) {
    this.text(x, y - 16, `+${Math.round(amount)}`, { color: '#66ff9e', size: 15 });
  }

  pickup(x, y, color = '#ffc23d') {
    this.burst(x, y, { count: 10, color, speed: 70, life: 0.6, gravity: -60, size: 2 });
  }

  emp(x, y, radius) {
    this.ring(x, y, { maxRadius: radius, life: 0.75, color: '#b96bff', width: 5 });
    this.ring(x, y, { maxRadius: radius * 0.7, life: 0.55, color: '#ffffff', width: 2 });
    this.burst(x, y, { count: 40, color: '#b96bff', speed: 260, life: 0.7, size: 2 });
  }

  scan(x, y, radius) {
    this.ring(x, y, { maxRadius: radius, life: 1.1, color: '#66ff9e', width: 3 });
  }

  dash(x, y, angle, color) {
    this.burst(x, y, {
      count: 14, color, speed: 120, life: 0.35, size: 2,
      angle: angle + Math.PI, spread: 0.9
    });
  }

  death(x, y, color = '#ff5f8d') {
    this.burst(x, y, { count: 28, color, speed: 200, life: 0.9, size: 3 });
    this.burst(x, y, { count: 14, color: '#ffffff', speed: 90, life: 0.5, size: 2 });
    this.ring(x, y, { maxRadius: 60, life: 0.5, color, width: 3 });
  }

  doorOpen(x, y) {
    this.burst(x * TILE_SIZE + TILE_SIZE / 2, y * TILE_SIZE + TILE_SIZE / 2, {
      count: 8, color: '#39d0ff', speed: 60, life: 0.4, size: 2
    });
  }

  hackSpark(x, y) {
    this.burst(x, y, { count: 3, color: '#39d0ff', speed: 60, life: 0.3, size: 1.6 });
  }

  escape(x, y) {
    this.ring(x, y, { maxRadius: 160, life: 1.2, color: '#66ff9e', width: 5 });
    this.burst(x, y, { count: 50, color: '#66ff9e', speed: 220, life: 1.2, size: 3, gravity: -40 });
  }

  /* ---- lifecycle ---- */

  update(dt) {
    this.time += dt;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        this._release(p);
        continue;
      }
      p.vx -= p.vx * p.drag * dt;
      p.vy -= p.vy * p.drag * dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) { this.rings.splice(i, 1); continue; }
      const t = 1 - r.life / r.maxLife;
      r.radius = r.maxRadius * (1 - Math.pow(1 - t, 2));
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      if (t.life <= 0) { this.texts.splice(i, 1); continue; }
      t.y += t.vy * dt;
      t.vy += 42 * dt;
    }
  }

  render(ctx) {
    for (const r of this.rings) {
      const alpha = clamp(r.life / r.maxLife, 0, 1);
      ctx.globalAlpha = alpha * 0.85;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width * alpha;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    for (const p of this.particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      const s = p.size * alpha;
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      }
    }

    ctx.textAlign = 'center';
    for (const t of this.texts) {
      const alpha = clamp(t.life / t.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.font = `${t.bold ? 'bold ' : ''}${t.size}px "Rajdhani", monospace`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(4,6,11,0.85)';
      ctx.strokeText(t.value, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.value, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }

  clear() {
    this.particles.length = 0;
    this.rings.length = 0;
    this.texts.length = 0;
  }
}
