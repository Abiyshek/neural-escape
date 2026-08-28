/**
 * client/js/render/renderer.js
 * Canvas 2D world renderer.
 *
 * Everything is drawn from primitives - no sprite sheets, no paid assets. The
 * look comes from a dark palette, neon accents, scanlines and a fog-of-war pass
 * that only reveals what the player can actually see.
 *
 * Rendering never mutates simulation state. It reads the Match and draws it.
 */

import {
  AI_STATE, ALERT, DOOR_TYPE, ENEMY_TYPE, OBJECT_TYPE, PLAYER_STATE, TILE
} from '../../../shared/constants.js';
import { ENEMIES, ITEMS, TILE_SIZE } from '../../../shared/gameConfig.js';
import { clamp, dist } from '../../../shared/utils.js';

const PALETTE = {
  void: '#04060b',
  floor: '#0d1420',
  floorAlt: '#0f1826',
  grid: 'rgba(57, 208, 255, 0.055)',
  wall: '#161f30',
  wallTop: '#1e2b40',
  wallEdge: 'rgba(57, 208, 255, 0.22)',
  hazard: '#3a1220',
  hazardGlow: '#ff2d6f',
  exit: '#66ff9e',
  door: '#39d0ff',
  doorLocked: '#ff5f8d',
  doorSecurity: '#b96bff',
  doorPower: '#ffc23d',
  doorCoop: '#66ff9e'
};

const ALERT_TINT = [
  null,
  'rgba(255, 194, 61, 0.045)',
  'rgba(255, 138, 61, 0.075)',
  'rgba(255, 45, 111, 0.1)',
  'rgba(255, 45, 111, 0.17)'
];

export class Renderer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.width = canvas.width;
    this.height = canvas.height;
    this.dpr = 1;
    this.lighting = opts.lighting !== false;
    this.time = 0;

    /** Tiles are pre-rendered to an offscreen canvas; only entities redraw. */
    this.tileCanvas = document.createElement('canvas');
    this.tileCtx = this.tileCanvas.getContext('2d');
    this.tileCacheKey = null;

    /** Fog: which tiles the player has ever seen. */
    this.explored = null;
    this.visible = null;
    this.fogCanvas = document.createElement('canvas');
    this.fogCtx = this.fogCanvas.getContext('2d');

    this.revealedEnemies = new Set();
    this.revealedObjects = new Set();
    this.revealTimer = 0;
  }

  resize(width, height, dpr = window.devicePixelRatio || 1) {
    // A canvas of zero area makes drawImage throw, and a browser can absolutely
    // report a zero viewport (hidden tab, minimised window, pane not laid out
    // yet). Clamp rather than trust the number.
    this.dpr = Math.min(dpr, 2);
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.canvas.width = Math.max(1, Math.floor(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(this.height * this.dpr));
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.fogCanvas.width = this.width;
    this.fogCanvas.height = this.height;
  }

  /** Build (or rebuild) the static tile layer for a map. */
  prepareMap(map) {
    const key = `${map.seed}:${map.levelId}:${map.w}x${map.h}`;
    this.explored = new Uint8Array(map.w * map.h);
    this.visible = new Uint8Array(map.w * map.h);
    if (this.tileCacheKey === key) return;
    this.tileCacheKey = key;

    this.tileCanvas.width = map.w * TILE_SIZE;
    this.tileCanvas.height = map.h * TILE_SIZE;
    const ctx = this.tileCtx;
    ctx.fillStyle = PALETTE.void;
    ctx.fillRect(0, 0, this.tileCanvas.width, this.tileCanvas.height);

    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        const t = map.tiles[y * map.w + x];
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;
        if (t === TILE.WALL || t === TILE.VOID) {
          if (!this._touchesFloor(map, x, y)) continue;   // interior rock stays void
          ctx.fillStyle = PALETTE.wall;
          ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
          // Lit top edge where the wall meets walkable space above.
          if (this._isFloorLike(map, x, y + 1)) {
            ctx.fillStyle = PALETTE.wallTop;
            ctx.fillRect(px, py + TILE_SIZE - 6, TILE_SIZE, 6);
            ctx.fillStyle = PALETTE.wallEdge;
            ctx.fillRect(px, py + TILE_SIZE - 1, TILE_SIZE, 1);
          }
          continue;
        }

        // Floor with a subtle checker so movement reads clearly.
        ctx.fillStyle = ((x + y) & 1) ? PALETTE.floor : PALETTE.floorAlt;
        ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
        ctx.strokeStyle = PALETTE.grid;
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);

        if (t === TILE.HAZARD) {
          ctx.fillStyle = PALETTE.hazard;
          ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
          ctx.strokeStyle = 'rgba(255, 45, 111, 0.5)';
          ctx.beginPath();
          for (let i = 0; i < TILE_SIZE; i += 8) {
            ctx.moveTo(px + i, py);
            ctx.lineTo(px, py + i);
          }
          ctx.stroke();
        } else if (t === TILE.EXIT) {
          ctx.fillStyle = 'rgba(102, 255, 158, 0.14)';
          ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
        }
      }
    }
  }

  _isFloorLike(map, x, y) {
    if (x < 0 || y < 0 || x >= map.w || y >= map.h) return false;
    const t = map.tiles[y * map.w + x];
    return t !== TILE.WALL && t !== TILE.VOID;
  }

  _touchesFloor(map, x, y) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (this._isFloorLike(map, x + dx, y + dy)) return true;
      }
    }
    return false;
  }

  /* ------------------------------------------------------------------ *
   * Frame
   * ------------------------------------------------------------------ */

  render(match, camera, localPlayer, dt, opts = {}) {
    const ctx = this.ctx;
    this.time += dt;
    if (this.revealTimer > 0) {
      this.revealTimer -= dt;
      if (this.revealTimer <= 0) { this.revealedEnemies.clear(); this.revealedObjects.clear(); }
    }

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.fillStyle = PALETTE.void;
    ctx.fillRect(0, 0, this.width, this.height);

    ctx.save();
    camera.applyTo(ctx);
    const bounds = camera.visibleBounds();

    this._computeVisibility(match, localPlayer);
    this._drawTiles(ctx, bounds);
    this._drawTraps(ctx, match, bounds);
    this._drawObjects(ctx, match, bounds);
    this._drawDoors(ctx, match, bounds);
    this._drawCameras(ctx, match, bounds);
    this._drawEnemies(ctx, match, localPlayer, bounds);
    this._drawPlayers(ctx, match, localPlayer);
    this._drawNoise(ctx, match);
    ctx.restore();

    if (this.lighting) this._drawFog(ctx, match, camera, localPlayer);

    this._drawAlertTint(ctx, match);
    this._drawScanlines(ctx);
    if (match.world.blackout > 0) this._drawBlackout(ctx, match);
    ctx.restore();
  }

  /* ---------------- visibility ---------------- */

  /**
   * Recompute which tiles the local player can see. Cheap ray cast: sample rays
   * around the player and walk them until they hit an opaque tile.
   */
  _computeVisibility(match, player) {
    if (!this.visible || !player) return;
    this.visible.fill(0);
    const world = match.world;
    const map = match.map;
    const px = Math.floor(player.x / TILE_SIZE);
    const py = Math.floor(player.y / TILE_SIZE);
    const radius = 13;

    const mark = (x, y) => {
      if (x < 0 || y < 0 || x >= map.w || y >= map.h) return;
      const i = y * map.w + x;
      this.visible[i] = 1;
      this.explored[i] = 1;
    };
    mark(px, py);

    const rays = 150;
    for (let r = 0; r < rays; r++) {
      const angle = (r / rays) * Math.PI * 2;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      let x = px + 0.5;
      let y = py + 0.5;
      for (let step = 0; step < radius; step++) {
        x += dx;
        y += dy;
        const tx = Math.floor(x);
        const ty = Math.floor(y);
        mark(tx, ty);
        if (!world.isTransparent(tx, ty)) break;
      }
    }
  }

  _isVisible(map, tx, ty) {
    if (!this.visible) return true;
    if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false;
    return this.visible[ty * map.w + tx] === 1;
  }

  _isExplored(map, tx, ty) {
    if (!this.explored) return true;
    if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false;
    return this.explored[ty * map.w + tx] === 1;
  }

  /* ---------------- layers ---------------- */

  _drawTiles(ctx, bounds) {
    ctx.imageSmoothingEnabled = false;
    const sx = Math.max(0, Math.floor(bounds.left));
    const sy = Math.max(0, Math.floor(bounds.top));
    const ex = Math.min(this.tileCanvas.width, Math.ceil(bounds.right));
    const ey = Math.min(this.tileCanvas.height, Math.ceil(bounds.bottom));
    const w = ex - sx;
    const h = ey - sy;
    if (w <= 0 || h <= 0) return;
    ctx.drawImage(this.tileCanvas, sx, sy, w, h, sx, sy, w, h);
  }

  _drawDoors(ctx, match, bounds) {
    const map = match.map;
    for (const door of match.world.doorsById.values()) {
      const px = door.x * TILE_SIZE;
      const py = door.y * TILE_SIZE;
      if (px < bounds.left || px > bounds.right || py < bounds.top || py > bounds.bottom) continue;
      if (!this._isExplored(map, door.x, door.y)) continue;
      const dim = this._isVisible(map, door.x, door.y) ? 1 : 0.35;

      let color = PALETTE.door;
      if (door.locked) {
        if (door.type === DOOR_TYPE.SECURITY) color = PALETTE.doorSecurity;
        else if (door.type === DOOR_TYPE.EMERGENCY) color = PALETTE.doorPower;
        else if (door.type === DOOR_TYPE.MULTIPLAYER) color = PALETTE.doorCoop;
        else color = PALETTE.doorLocked;
      }

      ctx.globalAlpha = dim;
      if (door.open) {
        // Retracted into the frame - two slim posts.
        ctx.fillStyle = color;
        ctx.globalAlpha = dim * 0.55;
        ctx.fillRect(px + 1, py + 1, 4, TILE_SIZE - 2);
        ctx.fillRect(px + TILE_SIZE - 5, py + 1, 4, TILE_SIZE - 2);
      } else {
        ctx.fillStyle = '#0a1119';
        ctx.fillRect(px, py, TILE_SIZE, TILE_SIZE);
        ctx.fillStyle = color;
        ctx.globalAlpha = dim * 0.85;
        ctx.fillRect(px + 3, py + 3, TILE_SIZE - 6, TILE_SIZE - 6);
        ctx.globalAlpha = dim;
        ctx.fillStyle = '#04060b';
        ctx.fillRect(px + TILE_SIZE / 2 - 1, py + 4, 2, TILE_SIZE - 8);

        if (door.hackProgress > 0) {
          ctx.fillStyle = '#66ff9e';
          ctx.fillRect(px + 3, py + TILE_SIZE - 7, (TILE_SIZE - 6) * door.hackProgress, 3);
        }
        if (door.forcedLockedUntil > match.time) {
          ctx.strokeStyle = '#ff2d6f';
          ctx.lineWidth = 2;
          ctx.strokeRect(px + 1, py + 1, TILE_SIZE - 2, TILE_SIZE - 2);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  _drawObjects(ctx, match, bounds) {
    const map = match.map;
    const pulse = 0.6 + Math.sin(this.time * 3) * 0.4;

    for (const obj of match.world.objects.values()) {
      if (obj.type === OBJECT_TYPE.SPAWN) continue;
      const p = match.world.objectPixel(obj);
      if (p.x < bounds.left || p.x > bounds.right || p.y < bounds.top || p.y > bounds.bottom) continue;

      const revealed = this.revealedObjects.has(obj.id);
      if (!revealed && !this._isExplored(map, obj.x, obj.y)) continue;
      const dim = revealed || this._isVisible(map, obj.x, obj.y) ? 1 : 0.3;
      ctx.globalAlpha = dim;

      switch (obj.type) {
        case OBJECT_TYPE.EXIT: {
          const active = obj.active;
          const color = active ? PALETTE.exit : '#4a5568';
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.strokeRect(p.x - 14, p.y - 14, 28, 28);
          ctx.fillStyle = active ? `rgba(102,255,158,${0.15 + pulse * 0.2})` : 'rgba(74,85,104,0.12)';
          ctx.fillRect(p.x - 12, p.y - 12, 24, 24);
          ctx.fillStyle = color;
          ctx.font = 'bold 11px "Rajdhani", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(active ? 'LIFT' : 'LOCK', p.x, p.y + 4);
          if (active) {
            ctx.globalAlpha = dim * pulse * 0.4;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 26 + pulse * 8, 0, Math.PI * 2);
            ctx.strokeStyle = PALETTE.exit;
            ctx.stroke();
          }
          break;
        }
        case OBJECT_TYPE.TERMINAL: {
          const color = obj.hacked ? '#3f5a4a' : '#39d0ff';
          ctx.fillStyle = '#0a1119';
          ctx.fillRect(p.x - 9, p.y - 11, 18, 22);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(p.x - 9, p.y - 11, 18, 22);
          ctx.fillStyle = obj.hacked ? 'rgba(63,90,74,0.5)' : `rgba(57,208,255,${0.3 + pulse * 0.35})`;
          ctx.fillRect(p.x - 6, p.y - 8, 12, 11);
          if (!obj.hacked) {
            ctx.fillStyle = color;
            for (let i = 0; i < 3; i++) {
              const w = 3 + ((Math.floor(this.time * 6) + i) % 4) * 2;
              ctx.fillRect(p.x - 6, p.y - 7 + i * 3, w, 1.5);
            }
          }
          break;
        }
        case OBJECT_TYPE.GENERATOR: {
          const color = obj.online ? '#66ff9e' : '#ffc23d';
          ctx.fillStyle = '#0a1119';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(obj.online ? this.time * 3 : this.time * 0.4);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          for (let i = 0; i < 3; i++) {
            const a = (i / 3) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(a) * 7, Math.sin(a) * 7);
            ctx.stroke();
          }
          ctx.restore();
          if (obj.hackProgress > 0) {
            ctx.strokeStyle = '#66ff9e';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * obj.hackProgress);
            ctx.stroke();
          }
          break;
        }
        case OBJECT_TYPE.CORE: {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(this.time * 0.8);
          ctx.strokeStyle = '#ff2d6f';
          ctx.lineWidth = 2.5;
          for (let i = 0; i < 3; i++) {
            ctx.beginPath();
            ctx.ellipse(0, 0, 22 - i * 5, 10 + i * 4, (i * Math.PI) / 3, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = `rgba(255,45,111,${0.4 + pulse * 0.5})`;
          ctx.beginPath();
          ctx.arc(0, 0, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          break;
        }
        case OBJECT_TYPE.LOOT: {
          if (obj.looted) break;
          const item = (obj.contents && obj.contents[0]) ? obj.contents[0].item : null;
          const def = item ? ITEMS[item] : null;
          const color = def ? def.color : '#8b9dc3';
          const bob = Math.sin(this.time * 2.5 + p.x * 0.05) * 2;
          ctx.fillStyle = `rgba(0,0,0,0.35)`;
          ctx.beginPath();
          ctx.ellipse(p.x, p.y + 8, 7, 3, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.save();
          ctx.translate(p.x, p.y + bob);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = color;
          ctx.globalAlpha = dim * 0.9;
          ctx.fillRect(-5, -5, 10, 10);
          ctx.globalAlpha = dim;
          ctx.strokeStyle = '#04060b';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(-5, -5, 10, 10);
          ctx.restore();
          if (obj.critical) {
            ctx.globalAlpha = dim * pulse * 0.5;
            ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
            ctx.stroke();
          }
          break;
        }
        default: break;
      }
      ctx.globalAlpha = 1;
    }
  }

  _drawCameras(ctx, match, bounds) {
    const map = match.map;
    for (const cam of match.world.cameras) {
      const cx = cam.x * TILE_SIZE + TILE_SIZE / 2;
      const cy = cam.y * TILE_SIZE + TILE_SIZE / 2;
      if (cx < bounds.left || cx > bounds.right || cy < bounds.top || cy > bounds.bottom) continue;
      if (!this._isExplored(map, cam.x, cam.y)) continue;

      const half = (cam.fov * Math.PI) / 360;
      if (!cam.disabled) {
        const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, cam.range);
        const hot = cam.contact;
        grad.addColorStop(0, hot ? 'rgba(255,45,111,0.16)' : 'rgba(185,107,255,0.11)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, cam.range, cam.angle - half, cam.angle + half);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = cam.disabled ? '#3a4152' : '#b96bff';
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawEnemies(ctx, match, localPlayer, bounds) {
    const map = match.map;
    for (const enemy of match.enemies) {
      if (enemy.x < bounds.left || enemy.x > bounds.right ||
          enemy.y < bounds.top || enemy.y > bounds.bottom) continue;

      const tx = Math.floor(enemy.x / TILE_SIZE);
      const ty = Math.floor(enemy.y / TILE_SIZE);
      const revealed = this.revealedEnemies.has(enemy.id);
      const visible = this._isVisible(map, tx, ty);
      if (!visible && !revealed) continue;

      const def = ENEMIES[enemy.type] || ENEMIES[ENEMY_TYPE.GUARDIAN];
      ctx.globalAlpha = revealed && !visible ? 0.45 : 1;

      // Vision cone - the single most important readability cue in the game.
      if (!enemy.isDisabled && visible && def.fov < 360) {
        const half = (def.fov * Math.PI) / 360;
        const range = enemy.viewDistance;
        const hostile = enemy.state === AI_STATE.CHASE || enemy.state === AI_STATE.ATTACK;
        const suspicious = enemy.state === AI_STATE.DETECT || enemy.state === AI_STATE.SEARCH;
        const grad = ctx.createRadialGradient(enemy.x, enemy.y, 10, enemy.x, enemy.y, range);
        const tint = hostile ? '255,45,111' : suspicious ? '255,194,61' : '57,208,255';
        grad.addColorStop(0, `rgba(${tint},0.14)`);
        grad.addColorStop(1, `rgba(${tint},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(enemy.x, enemy.y);
        ctx.arc(enemy.x, enemy.y, range, enemy.facing - half, enemy.facing + half);
        ctx.closePath();
        ctx.fill();
      }

      const boss = enemy.type === ENEMY_TYPE.NEXUS_PRIME;
      const r = def.radius;

      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(enemy.x, enemy.y + r * 0.7, r * 0.9, r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(enemy.x, enemy.y);
      ctx.rotate(enemy.facing);

      const bodyColor = enemy.isDisabled ? '#3a4152'
        : enemy.hitFlash > 0 ? '#ffffff' : def.color;

      if (boss) {
        ctx.fillStyle = '#12060d';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = bodyColor;
        ctx.lineWidth = 3;
        ctx.stroke();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + this.time * 0.6;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6);
          ctx.lineTo(Math.cos(a) * r * 1.25, Math.sin(a) * r * 1.25);
          ctx.stroke();
        }
        ctx.fillStyle = match.boss && match.boss.vulnerable ? '#ffffff' : bodyColor;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Chassis
        ctx.fillStyle = '#0a1119';
        ctx.beginPath();
        ctx.moveTo(r * 1.15, 0);
        ctx.lineTo(-r * 0.75, -r * 0.9);
        ctx.lineTo(-r * 0.4, 0);
        ctx.lineTo(-r * 0.75, r * 0.9);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = bodyColor;
        ctx.lineWidth = 2;
        ctx.stroke();
        // Optic
        ctx.fillStyle = bodyColor;
        ctx.beginPath();
        ctx.arc(r * 0.35, 0, r * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Detection meter above the unit.
      if (enemy.detectMeter > 0.02 && enemy.state !== AI_STATE.CHASE && enemy.state !== AI_STATE.ATTACK) {
        const w = 22;
        ctx.fillStyle = 'rgba(4,6,11,0.75)';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 12, w, 4);
        ctx.fillStyle = enemy.detectMeter > 0.7 ? '#ff2d6f' : '#ffc23d';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 12, w * enemy.detectMeter, 4);
      }
      if (enemy.state === AI_STATE.CHASE || enemy.state === AI_STATE.ATTACK) {
        ctx.fillStyle = '#ff2d6f';
        ctx.font = 'bold 13px "Rajdhani", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('!', enemy.x, enemy.y - r - 8);
      } else if (enemy.state === AI_STATE.SEARCH) {
        ctx.fillStyle = '#ffc23d';
        ctx.font = 'bold 13px "Rajdhani", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('?', enemy.x, enemy.y - r - 8);
      }
      if (enemy.isDisabled) {
        ctx.strokeStyle = 'rgba(185,107,255,0.8)';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 3; i++) {
          const a = this.time * 6 + i * 2.1;
          ctx.beginPath();
          ctx.arc(enemy.x, enemy.y, r + 5 + i * 3, a, a + 1.2);
          ctx.stroke();
        }
      }

      // Boss health bar
      if (boss && match.boss) {
        const w = 90;
        ctx.fillStyle = 'rgba(4,6,11,0.8)';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 22, w, 6);
        ctx.fillStyle = '#ff2d6f';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 22, w * match.boss.healthRatio, 6);
      } else if (enemy.health < enemy.maxHealth) {
        const w = 24;
        ctx.fillStyle = 'rgba(4,6,11,0.7)';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 18, w, 3);
        ctx.fillStyle = '#ff5f8d';
        ctx.fillRect(enemy.x - w / 2, enemy.y - r - 18, w * (enemy.health / enemy.maxHealth), 3);
      }
      ctx.globalAlpha = 1;
    }
  }

  _drawPlayers(ctx, match, localPlayer) {
    for (const player of match.players.values()) {
      if (player.state === PLAYER_STATE.DEAD || player.state === PLAYER_STATE.ESCAPED) continue;
      const isLocal = localPlayer && player.id === localPlayer.id;
      const r = player.radius;
      const revealed = player.effects && player.effects.REVEALED > 0;

      // Remote players are hidden by fog unless revealed (PvP sabotage).
      if (!isLocal) {
        const tx = Math.floor(player.x / TILE_SIZE);
        const ty = Math.floor(player.y / TILE_SIZE);
        if (!this._isVisible(match.map, tx, ty) && !revealed) continue;
      }

      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(player.x, player.y + r * 0.8, r, r * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();

      const stealth = player.effects && player.effects.STEALTH > 0;
      ctx.globalAlpha = stealth ? 0.45 : 1;

      if (player.downed) {
        ctx.save();
        ctx.translate(player.x, player.y);
        ctx.rotate(Math.PI / 3);
        ctx.fillStyle = '#5a2030';
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.2, r * 0.7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ff5f8d';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        // Revive ring
        const ring = 1 - clamp(player.downedTimer / 25, 0, 1);
        ctx.strokeStyle = 'rgba(255,95,141,0.55)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(player.x, player.y, r + 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - ring));
        ctx.stroke();
        if (player.reviveProgress > 0) {
          ctx.strokeStyle = '#66ff9e';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(player.x, player.y, r + 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * player.reviveProgress);
          ctx.stroke();
        }
      } else {
        ctx.save();
        ctx.translate(player.x, player.y);
        ctx.rotate(player.facing);
        // Thruster trail while moving
        if (player.moving) {
          const len = 10 + Math.sin(this.time * 20) * 3;
          const grad = ctx.createLinearGradient(-r, 0, -r - len, 0);
          grad.addColorStop(0, player.color);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(-r - len, -3, len, 6);
        }
        ctx.fillStyle = player.hitFlash > 0 ? '#ffffff' : '#101826';
        ctx.beginPath();
        ctx.moveTo(r * 1.2, 0);
        ctx.lineTo(-r * 0.7, -r * 0.85);
        ctx.lineTo(-r * 0.3, 0);
        ctx.lineTo(-r * 0.7, r * 0.85);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = player.hitFlash > 0 ? '#ffffff' : player.color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = player.color;
        ctx.beginPath();
        ctx.arc(r * 0.3, 0, r * 0.26, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (player.invulnerable > 0) {
          ctx.strokeStyle = `rgba(255,255,255,${0.35 + Math.sin(this.time * 22) * 0.2})`;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(player.x, player.y, r + 5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;

      // Nameplate for everyone but the local operative.
      if (!isLocal) {
        ctx.fillStyle = player.color;
        ctx.font = '11px "Rajdhani", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(player.name, player.x, player.y - r - 10);
        const w = 26;
        ctx.fillStyle = 'rgba(4,6,11,0.7)';
        ctx.fillRect(player.x - w / 2, player.y - r - 7, w, 3);
        ctx.fillStyle = '#66ff9e';
        ctx.fillRect(player.x - w / 2, player.y - r - 7, w * (player.health / player.maxHealth), 3);
      }

      // Hack progress ring on the acting player.
      if (player.hackProgress > 0) {
        ctx.strokeStyle = '#39d0ff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(player.x, player.y, r + 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * player.hackProgress);
        ctx.stroke();
      }
    }
  }

  _drawTraps(ctx, match, bounds) {
    for (const trap of match.world.traps) {
      if (!trap.armed) continue;
      if (trap.x < bounds.left || trap.x > bounds.right) continue;
      const tx = Math.floor(trap.x / TILE_SIZE);
      const ty = Math.floor(trap.y / TILE_SIZE);
      if (!this._isVisible(match.map, tx, ty)) continue;
      const pulse = 0.5 + Math.sin(this.time * 8) * 0.5;
      ctx.strokeStyle = `rgba(255,45,111,${0.35 + pulse * 0.4})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(trap.x, trap.y, 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(trap.x, trap.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#ff2d6f';
      ctx.fill();
    }
  }

  _drawNoise(ctx, match) {
    for (const noise of match.world.noises) {
      const alpha = clamp(noise.life / 0.35, 0, 1) * 0.25;
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(noise.x, noise.y, noise.radius * (1 - noise.life / 0.35), 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /* ---------------- post ---------------- */

  /** Darkness everywhere the player cannot see; explored areas stay dim-lit. */
  _drawFog(ctx, match, camera, player) {
    if (!this.visible || !player) return;
    if (this.fogCanvas.width < 1 || this.fogCanvas.height < 1) return;
    const map = match.map;
    const fog = this.fogCtx;
    fog.clearRect(0, 0, this.fogCanvas.width, this.fogCanvas.height);
    fog.fillStyle = 'rgba(4, 6, 11, 0.92)';
    fog.fillRect(0, 0, this.fogCanvas.width, this.fogCanvas.height);

    // Punch a soft hole around the player's line of sight.
    fog.save();
    fog.globalCompositeOperation = 'destination-out';
    const screen = camera.worldToScreen(player.x, player.y);
    const radius = 13 * TILE_SIZE * camera.zoom;
    const grad = fog.createRadialGradient(screen.x, screen.y, radius * 0.15, screen.x, screen.y, radius);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.7, 'rgba(0,0,0,0.92)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    fog.fillStyle = grad;
    fog.beginPath();
    fog.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
    fog.fill();

    // Carve the actual visible tiles so walls block light properly.
    const bounds = camera.visibleBounds(TILE_SIZE);
    const sx = Math.max(0, Math.floor(bounds.left / TILE_SIZE));
    const ex = Math.min(map.w - 1, Math.ceil(bounds.right / TILE_SIZE));
    const sy = Math.max(0, Math.floor(bounds.top / TILE_SIZE));
    const ey = Math.min(map.h - 1, Math.ceil(bounds.bottom / TILE_SIZE));
    fog.fillStyle = 'rgba(0,0,0,0.55)';
    for (let y = sy; y <= ey; y++) {
      for (let x = sx; x <= ex; x++) {
        if (this.explored[y * map.w + x] !== 1) continue;
        if (this.visible[y * map.w + x] === 1) continue;
        const p = camera.worldToScreen(x * TILE_SIZE, y * TILE_SIZE);
        fog.fillRect(p.x, p.y, TILE_SIZE * camera.zoom + 1, TILE_SIZE * camera.zoom + 1);
      }
    }
    fog.restore();

    ctx.drawImage(this.fogCanvas, 0, 0, this.width, this.height);
  }

  _drawAlertTint(ctx, match) {
    const tint = ALERT_TINT[match.alert.level];
    if (!tint) return;
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, this.width, this.height);
    if (match.alert.level >= ALERT.RED) {
      const pulse = 0.5 + Math.sin(this.time * 4) * 0.5;
      ctx.strokeStyle = `rgba(255,45,111,${0.15 + pulse * 0.25})`;
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, this.width - 8, this.height - 8);
    }
  }

  _drawBlackout(ctx, match) {
    const t = clamp(match.world.blackout / 8, 0, 1);
    ctx.fillStyle = `rgba(0,0,0,${0.45 * t})`;
    ctx.fillRect(0, 0, this.width, this.height);
    if (Math.sin(this.time * 30) > 0.7) {
      ctx.fillStyle = 'rgba(255,45,111,0.05)';
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  _drawScanlines(ctx) {
    ctx.globalAlpha = 0.045;
    ctx.fillStyle = '#000000';
    for (let y = 0; y < this.height; y += 3) ctx.fillRect(0, y, this.width, 1);
    ctx.globalAlpha = 1;
  }

  /* ---------------- external hooks ---------------- */

  applyScanReveal(reveal, duration = 6) {
    if (!reveal) return;
    for (const id of reveal.enemies || []) this.revealedEnemies.add(id);
    for (const id of reveal.objects || []) this.revealedObjects.add(id);
    this.revealTimer = duration;
  }

  setLighting(on) { this.lighting = on; }
}
