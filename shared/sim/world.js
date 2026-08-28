/**
 * shared/sim/world.js
 * Runtime wrapper around a generated map.
 *
 * `generateMap` produces immutable level data. World owns everything that
 * *changes* during a match - door states, looted containers, generator power,
 * hazards, noise events - and answers all the spatial questions the rest of the
 * simulation asks (is this solid, can A see B, where can I stand).
 *
 * No rendering, no DOM, no sockets. Runs identically in Node and the browser.
 */

import { DOOR_TYPE, OBJECT_TYPE, TILE } from '../constants.js';
import { TILE_SIZE } from '../gameConfig.js';
import { getTile } from '../mapgen.js';
import { hasLineOfSight, findPath, floodFill, nearestWalkable } from '../pathfinding.js';
import { circleRectOverlap, clamp, dist } from '../utils.js';

export class World {
  constructor(map) {
    this.map = map;
    this.w = map.w;
    this.h = map.h;
    this.tileSize = TILE_SIZE;
    this.pixelWidth = map.w * TILE_SIZE;
    this.pixelHeight = map.h * TILE_SIZE;

    /** @type {Map<string, object>} door runtime state keyed by "x,y" */
    this.doorsByTile = new Map();
    /** @type {Map<number, object>} door runtime state keyed by door id */
    this.doorsById = new Map();
    for (const d of map.doors) {
      const state = {
        id: d.id,
        x: d.x,
        y: d.y,
        type: d.type,
        requires: d.requires,
        locked: d.locked,
        open: !d.locked && d.type === DOOR_TYPE.NORMAL ? false : false,
        hackProgress: 0,
        hackTier: d.hackTier || 0,
        openTimer: 0,
        forcedLockedUntil: 0,   // PvP sabotage / NEXUS lockdown
        roomA: d.roomA,
        roomB: d.roomB
      };
      this.doorsByTile.set(`${d.x},${d.y}`, state);
      this.doorsById.set(d.id, state);
    }

    /** @type {Map<string, object>} object runtime state keyed by object id */
    this.objects = new Map();
    for (const o of map.objects) {
      this.objects.set(o.id, {
        ...o,
        looted: false,
        hacked: false,
        online: o.type === OBJECT_TYPE.GENERATOR ? false : true,
        active: o.type === OBJECT_TYPE.EXIT ? false : true,
        hackProgress: 0,
        hacks: o.hacks || 0
      });
    }

    this.cameras = map.cameras.map(c => ({
      ...c, baseAngle: c.angle, sweepPhase: 0, disabled: false, disabledFor: 0, reportCooldown: 0, contact: false
    }));

    /** Noise pings enemies can hear. Consumed and cleared every tick. */
    this.noises = [];
    /** Traps placed by NEXUS or rival players. */
    this.traps = [];
    /** Power state - EMERGENCY doors need this. */
    this.powerRestored = false;
    this.blackout = 0;

    this._pathCache = new Map();
    this._pathCacheTick = 0;
  }

  /* ---------------- tile queries ---------------- */

  tile(tx, ty) { return getTile(this.map, tx, ty); }

  tileAtPixel(px, py) {
    return this.tile(Math.floor(px / TILE_SIZE), Math.floor(py / TILE_SIZE));
  }

  doorAt(tx, ty) { return this.doorsByTile.get(`${tx},${ty}`) || null; }

  isSolid(tx, ty) {
    const t = this.tile(tx, ty);
    if (t === TILE.WALL || t === TILE.VOID) return true;
    if (t === TILE.DOOR) {
      const d = this.doorAt(tx, ty);
      return d ? !d.open : true;
    }
    return false;
  }

  /** Walkability for pathfinding: locked doors are obstacles, open ones are not. */
  isWalkable(tx, ty) { return !this.isSolid(tx, ty); }

  /**
   * Enemy pathing walkability - a robot with security clearance treats any door
   * it can open as passable, so it will not refuse to route through a card door.
   */
  isWalkableForAI(tx, ty) {
    const t = this.tile(tx, ty);
    if (t === TILE.WALL || t === TILE.VOID) return false;
    return true;   // robots open their own doors
  }

  isTransparent(tx, ty) {
    const t = this.tile(tx, ty);
    if (t === TILE.WALL || t === TILE.VOID) return false;
    if (t === TILE.DOOR) {
      const d = this.doorAt(tx, ty);
      return d ? d.open : false;
    }
    return true;
  }

  /** Pixel-space line of sight between two entities. */
  canSee(ax, ay, bx, by) {
    return hasLineOfSight(
      Math.floor(ax / TILE_SIZE), Math.floor(ay / TILE_SIZE),
      Math.floor(bx / TILE_SIZE), Math.floor(by / TILE_SIZE),
      (x, y) => this.isTransparent(x, y)
    );
  }

  /* ---------------- movement ---------------- */

  /**
   * Move a circle entity by (dx, dy) with per-axis tile collision resolution.
   * Mutates entity.x / entity.y. Returns { hitX, hitY }.
   */
  moveCircle(entity, dx, dy) {
    const r = entity.radius;
    let hitX = false;
    let hitY = false;

    if (dx !== 0) {
      entity.x += dx;
      const tiles = this._solidTilesNear(entity.x, entity.y, r);
      for (const t of tiles) {
        if (!circleRectOverlap(entity.x, entity.y, r, t.px, t.py, TILE_SIZE, TILE_SIZE)) continue;
        if (dx > 0) entity.x = t.px - r - 0.01;
        else entity.x = t.px + TILE_SIZE + r + 0.01;
        hitX = true;
      }
    }

    if (dy !== 0) {
      entity.y += dy;
      const tiles = this._solidTilesNear(entity.x, entity.y, r);
      for (const t of tiles) {
        if (!circleRectOverlap(entity.x, entity.y, r, t.px, t.py, TILE_SIZE, TILE_SIZE)) continue;
        if (dy > 0) entity.y = t.py - r - 0.01;
        else entity.y = t.py + TILE_SIZE + r + 0.01;
        hitY = true;
      }
    }

    entity.x = clamp(entity.x, r, this.pixelWidth - r);
    entity.y = clamp(entity.y, r, this.pixelHeight - r);
    return { hitX, hitY };
  }

  _solidTilesNear(px, py, r) {
    const out = [];
    const minX = Math.floor((px - r) / TILE_SIZE);
    const maxX = Math.floor((px + r) / TILE_SIZE);
    const minY = Math.floor((py - r) / TILE_SIZE);
    const maxY = Math.floor((py + r) / TILE_SIZE);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        if (this.isSolid(tx, ty)) out.push({ tx, ty, px: tx * TILE_SIZE, py: ty * TILE_SIZE });
      }
    }
    return out;
  }

  /** Nearest standable pixel position to (px,py). Used for spawns and teleports. */
  safePosition(px, py) {
    const tx = Math.floor(px / TILE_SIZE);
    const ty = Math.floor(py / TILE_SIZE);
    const spot = nearestWalkable(tx, ty, this.w, this.h, (x, y) => !this.isSolid(x, y), 8);
    if (!spot) return { x: px, y: py };
    return { x: spot.x * TILE_SIZE + TILE_SIZE / 2, y: spot.y * TILE_SIZE + TILE_SIZE / 2 };
  }

  /* ---------------- pathfinding ---------------- */

  /**
   * Tile path in pixel-space waypoints. Cached per tick so a dozen enemies
   * chasing the same target do not each pay for a fresh A*.
   */
  findPathPixels(fromX, fromY, toX, toY, opts = {}) {
    const sx = Math.floor(fromX / TILE_SIZE);
    const sy = Math.floor(fromY / TILE_SIZE);
    const tx = Math.floor(toX / TILE_SIZE);
    const ty = Math.floor(toY / TILE_SIZE);
    const key = `${sx},${sy}>${tx},${ty}`;
    const cached = this._pathCache.get(key);
    if (cached) return cached;

    const walk = opts.forAI
      ? (x, y) => { const t = this.tile(x, y); return t !== TILE.WALL && t !== TILE.VOID; }
      : (x, y) => !this.isSolid(x, y);

    const path = findPath(sx, sy, tx, ty, this.w, this.h, walk, { maxNodes: opts.maxNodes || 3500 });
    const pixels = path
      ? path.map(p => ({ x: p.x * TILE_SIZE + TILE_SIZE / 2, y: p.y * TILE_SIZE + TILE_SIZE / 2 }))
      : null;
    this._pathCache.set(key, pixels);
    return pixels;
  }

  /** Called once per simulation tick by Match. */
  beginTick() {
    if (this._pathCache.size > 400) this._pathCache.clear();
    else this._pathCacheTick++;
    if (this._pathCacheTick > 6) { this._pathCache.clear(); this._pathCacheTick = 0; }
  }

  reachDistanceField(fromX, fromY) {
    return floodFill(
      Math.floor(fromX / TILE_SIZE), Math.floor(fromY / TILE_SIZE),
      this.w, this.h, (x, y) => !this.isSolid(x, y)
    );
  }

  /* ---------------- doors ---------------- */

  /**
   * Attempt to open a door. Returns a result object describing what happened so
   * the caller (client UI or server) can respond consistently.
   */
  tryOpenDoor(door, ctx = {}) {
    if (!door) return { ok: false, reason: 'NO_DOOR' };
    if (door.open) return { ok: true, already: true };
    if (door.forcedLockedUntil > (ctx.now || 0)) {
      return { ok: false, reason: 'SABOTAGED', until: door.forcedLockedUntil };
    }
    if (!door.locked) {
      door.open = true;
      door.openTimer = 0;
      return { ok: true, opened: true };
    }

    switch (door.type) {
      case DOOR_TYPE.LOCKED: {
        if (ctx.consumeAccessCard && ctx.consumeAccessCard()) {
          door.locked = false;
          door.open = true;
          return { ok: true, opened: true, usedCard: true };
        }
        return { ok: false, reason: 'NEEDS_CARD' };
      }
      case DOOR_TYPE.SECURITY: {
        // Hacking is a timed interaction; the caller drives hackProgress.
        if (door.hackProgress >= 1) {
          door.locked = false;
          door.open = true;
          return { ok: true, opened: true, hacked: true };
        }
        return { ok: false, reason: 'NEEDS_HACK', tier: door.hackTier };
      }
      case DOOR_TYPE.EMERGENCY: {
        if (this.powerRestored) {
          door.locked = false;
          door.open = true;
          return { ok: true, opened: true };
        }
        return { ok: false, reason: 'NEEDS_POWER' };
      }
      case DOOR_TYPE.MULTIPLAYER: {
        const need = 2;
        if ((ctx.nearbyPlayers || 0) >= need) {
          door.open = true;
          return { ok: true, opened: true, coop: true };
        }
        return { ok: false, reason: 'NEEDS_PLAYERS', need };
      }
      default:
        door.locked = false;
        door.open = true;
        return { ok: true, opened: true };
    }
  }

  /** Robots do not need cards - they are part of the security system. */
  openDoorForAI(door) {
    if (!door || door.open) return;
    if (door.type === DOOR_TYPE.MULTIPLAYER) return;
    door.open = true;
    door.openTimer = 0;
    door.aiOpened = true;
  }

  lockDoor(door, until) {
    if (!door) return;
    door.open = false;
    door.forcedLockedUntil = until;
  }

  /** Generators feed the EMERGENCY door network. */
  setGeneratorOnline(objId) {
    const obj = this.objects.get(objId);
    if (!obj || obj.type !== OBJECT_TYPE.GENERATOR) return false;
    if (obj.online) return false;
    obj.online = true;
    this.refreshPower();
    return true;
  }

  refreshPower() {
    const gens = [...this.objects.values()].filter(o => o.type === OBJECT_TYPE.GENERATOR);
    this.powerRestored = gens.length === 0 || gens.every(g => g.online);
    if (this.powerRestored) {
      for (const d of this.doorsById.values()) {
        if (d.type === DOOR_TYPE.EMERGENCY) d.locked = false;
      }
    }
    return this.powerRestored;
  }

  generatorProgress() {
    const gens = [...this.objects.values()].filter(o => o.type === OBJECT_TYPE.GENERATOR);
    return { online: gens.filter(g => g.online).length, total: gens.length };
  }

  /* ---------------- objects ---------------- */

  objectsNear(px, py, radius) {
    const out = [];
    const r2 = radius * radius;
    for (const obj of this.objects.values()) {
      const ox = obj.x * TILE_SIZE + TILE_SIZE / 2;
      const oy = obj.y * TILE_SIZE + TILE_SIZE / 2;
      const dx = ox - px;
      const dy = oy - py;
      if (dx * dx + dy * dy <= r2) out.push(obj);
    }
    return out;
  }

  objectPixel(obj) {
    return { x: obj.x * TILE_SIZE + TILE_SIZE / 2, y: obj.y * TILE_SIZE + TILE_SIZE / 2 };
  }

  /** The nearest thing the player could press E on. */
  findInteractable(px, py, range) {
    let best = null;
    let bestDist = Infinity;

    for (const obj of this.objects.values()) {
      if (obj.type === OBJECT_TYPE.SPAWN) continue;
      if (obj.type === OBJECT_TYPE.LOOT && obj.looted) continue;
      if (obj.type === OBJECT_TYPE.TERMINAL && obj.hacked) continue;
      if (obj.type === OBJECT_TYPE.GENERATOR && obj.online) continue;
      const p = this.objectPixel(obj);
      const d = dist(px, py, p.x, p.y);
      if (d < range && d < bestDist) { bestDist = d; best = { kind: 'object', target: obj, dist: d }; }
    }

    // Doors are checked by tile proximity so you can open one you are standing in.
    const tx = Math.floor(px / TILE_SIZE);
    const ty = Math.floor(py / TILE_SIZE);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const door = this.doorAt(tx + dx, ty + dy);
        if (!door || door.open) continue;
        const cx = door.x * TILE_SIZE + TILE_SIZE / 2;
        const cy = door.y * TILE_SIZE + TILE_SIZE / 2;
        const d = dist(px, py, cx, cy);
        if (d < range && d < bestDist) { bestDist = d; best = { kind: 'door', target: door, dist: d }; }
      }
    }
    return best;
  }

  /* ---------------- noise & traps ---------------- */

  emitNoise(x, y, radius, source) {
    this.noises.push({ x, y, radius, source, life: 0.35 });
  }

  addTrap(x, y, ownerId, damage, ttl = 60) {
    const trap = { id: `trap_${this.traps.length}_${Math.floor(x)}`, x, y, ownerId, damage, ttl, armed: true };
    this.traps.push(trap);
    return trap;
  }

  update(dt) {
    for (let i = this.noises.length - 1; i >= 0; i--) {
      this.noises[i].life -= dt;
      if (this.noises[i].life <= 0) this.noises.splice(i, 1);
    }
    for (let i = this.traps.length - 1; i >= 0; i--) {
      this.traps[i].ttl -= dt;
      if (this.traps[i].ttl <= 0) this.traps.splice(i, 1);
    }
    for (const cam of this.cameras) {
      if (cam.disabledFor > 0) {
        cam.disabledFor -= dt;
        cam.disabled = cam.disabledFor > 0;
      }
      cam.sweepPhase += cam.speed * dt;
      cam.angle = cam.baseAngle + Math.sin(cam.sweepPhase) * cam.sweep;
    }
    if (this.blackout > 0) this.blackout -= dt;

    for (const door of this.doorsById.values()) {
      if (door.open && door.aiOpened) {
        door.openTimer += dt;
        if (door.openTimer > 6) { door.open = false; door.aiOpened = false; door.openTimer = 0; }
      }
    }
  }

  /** Compact door/object state for network snapshots - only what actually changes. */
  serializeState() {
    const doors = [];
    for (const d of this.doorsById.values()) {
      if (d.open || !d.locked || d.forcedLockedUntil > 0 || d.hackProgress > 0) {
        doors.push([d.id, d.open ? 1 : 0, d.locked ? 1 : 0, Math.round(d.hackProgress * 100)]);
      }
    }
    const objects = [];
    for (const o of this.objects.values()) {
      if (o.looted || o.hacked || (o.type === OBJECT_TYPE.GENERATOR && o.online) || (o.type === OBJECT_TYPE.EXIT && o.active)) {
        objects.push([o.id, o.looted ? 1 : 0, o.hacked ? 1 : 0, o.online ? 1 : 0, o.active ? 1 : 0]);
      }
    }
    return { doors, objects, power: this.powerRestored ? 1 : 0, blackout: this.blackout > 0 ? 1 : 0 };
  }

  applyState(state) {
    if (!state) return;
    for (const [id, open, locked, hack] of state.doors || []) {
      const d = this.doorsById.get(id);
      if (!d) continue;
      d.open = !!open;
      d.locked = !!locked;
      d.hackProgress = hack / 100;
    }
    for (const [id, looted, hacked, online, active] of state.objects || []) {
      const o = this.objects.get(id);
      if (!o) continue;
      o.looted = !!looted;
      o.hacked = !!hacked;
      o.online = !!online;
      o.active = !!active;
    }
    this.powerRestored = !!state.power;
  }
}
