/**
 * client/js/core/camera.js
 * Smooth follow camera with map clamping, zoom, and screen shake.
 * In co-op it frames the group centre and pulls the zoom out to keep the squad
 * on screen, falling back gracefully when players scatter across the facility.
 */

import { clamp, damp } from '../../../shared/utils.js';

export class Camera {
  constructor(opts = {}) {
    this.x = 0;
    this.y = 0;
    this.targetX = 0;
    this.targetY = 0;
    this.zoom = opts.zoom || 1;
    this.targetZoom = this.zoom;
    this.minZoom = opts.minZoom || 0.55;
    this.maxZoom = opts.maxZoom || 1.9;
    this.followRate = opts.followRate || 8;
    this.zoomRate = opts.zoomRate || 4;
    this.viewWidth = 1280;
    this.viewHeight = 720;
    this.worldWidth = 0;
    this.worldHeight = 0;
    this.shake = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.enabled = true;
  }

  setViewport(w, h) { this.viewWidth = w; this.viewHeight = h; }
  setWorldBounds(w, h) { this.worldWidth = w; this.worldHeight = h; }

  snapTo(x, y) {
    this.targetX = x; this.targetY = y;
    this.x = x; this.y = y;
    this._clamp();
  }

  addShake(amount) { this.shake = Math.min(1.5, this.shake + amount); }

  /** Follow a single entity. */
  follow(entity) {
    if (!entity) return;
    this.targetX = entity.x;
    this.targetY = entity.y;
  }

  /**
   * Frame a group. Centres on the bounding box and zooms out to fit, but never
   * below minZoom - if the squad splits too far, the local player wins.
   */
  followGroup(entities, primary) {
    const list = entities.filter(Boolean);
    if (list.length === 0) return;
    if (list.length === 1) { this.follow(list[0]); this.targetZoom = 1; return; }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of list) {
      minX = Math.min(minX, e.x); maxX = Math.max(maxX, e.x);
      minY = Math.min(minY, e.y); maxY = Math.max(maxY, e.y);
    }
    const spanX = maxX - minX + 320;
    const spanY = maxY - minY + 320;
    const fit = Math.min(this.viewWidth / spanX, this.viewHeight / spanY);

    if (fit < this.minZoom && primary) {
      // Too spread out to frame everyone - stay with the player who is playing.
      this.targetX = primary.x;
      this.targetY = primary.y;
      this.targetZoom = this.minZoom;
      return;
    }
    this.targetX = (minX + maxX) / 2;
    this.targetY = (minY + maxY) / 2;
    this.targetZoom = clamp(fit, this.minZoom, 1);
  }

  setZoom(z) { this.targetZoom = clamp(z, this.minZoom, this.maxZoom); }

  update(dt) {
    this.x = damp(this.x, this.targetX, this.followRate, dt);
    this.y = damp(this.y, this.targetY, this.followRate, dt);
    this.zoom = damp(this.zoom, this.targetZoom, this.zoomRate, dt);

    if (this.shake > 0.001) {
      this.shake = Math.max(0, this.shake - dt * 2.2);
      const mag = this.shake * 14;
      this.shakeX = (Math.random() * 2 - 1) * mag;
      this.shakeY = (Math.random() * 2 - 1) * mag;
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
    }
    this._clamp();
  }

  _clamp() {
    if (!this.worldWidth || !this.worldHeight) return;
    const halfW = this.viewWidth / (2 * this.zoom);
    const halfH = this.viewHeight / (2 * this.zoom);
    // When the world is narrower than the view, centre it instead of clamping.
    if (this.worldWidth > halfW * 2) this.x = clamp(this.x, halfW, this.worldWidth - halfW);
    else this.x = this.worldWidth / 2;
    if (this.worldHeight > halfH * 2) this.y = clamp(this.y, halfH, this.worldHeight - halfH);
    else this.y = this.worldHeight / 2;
  }

  /** Apply the camera transform to a 2D context. Caller handles save/restore. */
  applyTo(ctx) {
    ctx.translate(this.viewWidth / 2 + this.shakeX, this.viewHeight / 2 + this.shakeY);
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.x, -this.y);
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.viewWidth / 2) / this.zoom + this.x,
      y: (sy - this.viewHeight / 2) / this.zoom + this.y
    };
  }

  worldToScreen(wx, wy) {
    return {
      x: (wx - this.x) * this.zoom + this.viewWidth / 2,
      y: (wy - this.y) * this.zoom + this.viewHeight / 2
    };
  }

  /** Visible world rectangle, padded, for render culling. */
  visibleBounds(pad = 64) {
    const halfW = this.viewWidth / (2 * this.zoom);
    const halfH = this.viewHeight / (2 * this.zoom);
    return {
      left: this.x - halfW - pad,
      right: this.x + halfW + pad,
      top: this.y - halfH - pad,
      bottom: this.y + halfH + pad
    };
  }
}
