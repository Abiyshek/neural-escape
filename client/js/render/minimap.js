/**
 * client/js/render/minimap.js
 * Corner minimap. Draws only explored geometry, so it doubles as a record of
 * where you have been rather than a free map of the whole facility.
 */

import { OBJECT_TYPE, TILE, AI_STATE } from '../../../shared/constants.js';
import { TILE_SIZE } from '../../../shared/gameConfig.js';

export class Minimap {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = opts.size || 190;
    this.scale = 2.4;             // pixels per tile
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    this.fullscreen = false;
  }

  setFullscreen(on, viewW, viewH) {
    this.fullscreen = on;
    if (on) {
      this.canvas.width = Math.min(viewW * 0.8, 900);
      this.canvas.height = Math.min(viewH * 0.8, 640);
    } else {
      this.canvas.width = this.size;
      this.canvas.height = this.size;
    }
  }

  render(match, localPlayer, explored) {
    const ctx = this.ctx;
    const map = match.map;
    const W = this.canvas.width;
    const H = this.canvas.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(4, 6, 11, 0.82)';
    ctx.fillRect(0, 0, W, H);

    const scale = this.fullscreen
      ? Math.min(W / map.w, H / map.h)
      : this.scale;

    // Centre on the player when windowed; fit the whole map when fullscreen.
    let offX;
    let offY;
    if (this.fullscreen) {
      offX = (W - map.w * scale) / 2;
      offY = (H - map.h * scale) / 2;
    } else {
      offX = W / 2 - (localPlayer ? (localPlayer.x / TILE_SIZE) * scale : 0);
      offY = H / 2 - (localPlayer ? (localPlayer.y / TILE_SIZE) * scale : 0);
    }

    const tx = (x) => offX + x * scale;
    const ty = (y) => offY + y * scale;

    // Explored geometry
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        const i = y * map.w + x;
        if (explored && explored[i] !== 1) continue;
        const t = map.tiles[i];
        if (t === TILE.WALL || t === TILE.VOID) continue;
        const sx = tx(x);
        const sy = ty(y);
        if (sx < -scale || sy < -scale || sx > W || sy > H) continue;
        ctx.fillStyle = t === TILE.HAZARD ? 'rgba(255,45,111,0.4)'
          : t === TILE.EXIT ? 'rgba(102,255,158,0.7)'
          : 'rgba(57,208,255,0.18)';
        ctx.fillRect(sx, sy, scale, scale);
      }
    }

    // Doors
    for (const door of match.world.doorsById.values()) {
      if (explored && explored[door.y * map.w + door.x] !== 1) continue;
      ctx.fillStyle = door.open ? 'rgba(57,208,255,0.5)'
        : door.locked ? '#ff5f8d' : '#39d0ff';
      ctx.fillRect(tx(door.x), ty(door.y), scale, scale);
    }

    // Objectives worth navigating to
    for (const obj of match.world.objects.values()) {
      if (obj.type === OBJECT_TYPE.SPAWN) continue;
      if (obj.type === OBJECT_TYPE.LOOT && !obj.critical) continue;
      if (obj.looted) continue;
      const seen = !explored || explored[obj.y * map.w + obj.x] === 1;
      if (!seen && obj.type !== OBJECT_TYPE.EXIT) continue;

      let color = '#8b9dc3';
      if (obj.type === OBJECT_TYPE.EXIT) color = obj.active ? '#66ff9e' : '#4a5568';
      else if (obj.type === OBJECT_TYPE.TERMINAL) color = obj.hacked ? '#3f5a4a' : '#39d0ff';
      else if (obj.type === OBJECT_TYPE.GENERATOR) color = obj.online ? '#66ff9e' : '#ffc23d';
      else if (obj.type === OBJECT_TYPE.CORE) color = '#ff2d6f';
      else if (obj.critical) color = '#ffffff';

      ctx.fillStyle = color;
      const s = Math.max(3, scale * 1.6);
      ctx.fillRect(tx(obj.x) - s / 4, ty(obj.y) - s / 4, s, s);
    }

    // Hostiles that are currently hunting - a real tactical readout
    for (const enemy of match.enemies) {
      const ex = enemy.x / TILE_SIZE;
      const ey = enemy.y / TILE_SIZE;
      const hunting = enemy.state === AI_STATE.CHASE || enemy.state === AI_STATE.ATTACK;
      const searching = enemy.state === AI_STATE.SEARCH || enemy.state === AI_STATE.DETECT;
      if (!hunting && !searching) continue;
      ctx.fillStyle = hunting ? '#ff2d6f' : 'rgba(255,194,61,0.7)';
      ctx.beginPath();
      ctx.arc(tx(ex), ty(ey), Math.max(2.5, scale), 0, Math.PI * 2);
      ctx.fill();
    }

    // Teammates
    for (const player of match.players.values()) {
      if (localPlayer && player.id === localPlayer.id) continue;
      if (!player.active) continue;
      ctx.fillStyle = player.color;
      ctx.beginPath();
      ctx.arc(tx(player.x / TILE_SIZE), ty(player.y / TILE_SIZE), Math.max(2.5, scale * 0.9), 0, Math.PI * 2);
      ctx.fill();
    }

    // The player, with a facing wedge
    if (localPlayer) {
      const px = tx(localPlayer.x / TILE_SIZE);
      const py = ty(localPlayer.y / TILE_SIZE);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(localPlayer.facing);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(5, 0);
      ctx.lineTo(-3, -3.5);
      ctx.lineTo(-3, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Frame
    ctx.strokeStyle = 'rgba(57,208,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

    if (this.fullscreen) {
      ctx.fillStyle = 'rgba(57,208,255,0.8)';
      ctx.font = 'bold 13px "Rajdhani", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(map.name || 'FACILITY', 12, 22);
      ctx.textAlign = 'right';
      ctx.fillText('TAB TO CLOSE', W - 12, 22);
    }
  }
}
