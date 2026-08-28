/**
 * shared/sim/nexus.js
 * The NEXUS director - the "intelligence" behind the facility.
 *
 * This is explicitly NOT machine learning. It is a deterministic observer that
 * samples player behaviour into a handful of counters, then every adapt interval
 * spends one action on whichever counter is most extreme. That keeps it
 * debuggable and, more importantly, keeps it *legible* to the player: you can
 * feel why the facility reacted, which is what makes it threatening rather than
 * random.
 *
 * Counters observed:
 *   roomHeat      - where the player spends time (favourite corridors)
 *   stillTime     - camping in one spot
 *   sprintRatio   - how much of the time they run
 *   combatRatio   - kills vs. encounters (are they fighting or evading?)
 *   hackCount     - how aggressively they breach systems
 */

import { ENEMY_TYPE } from '../constants.js';
import { NEXUS, DIFFICULTY_SETTINGS, TILE_SIZE } from '../gameConfig.js';
import { RNG } from '../rng.js';
import { pickLine } from '../messages.js';
import { clamp, dist } from '../utils.js';
import { roomAt } from '../mapgen.js';

export class NexusDirector {
  constructor(opts = {}) {
    this.rng = new RNG(opts.seed || 'nexus');
    this.difficulty = opts.difficulty || 'NORMAL';
    this.settings = DIFFICULTY_SETTINGS[this.difficulty] || DIFFICULTY_SETTINGS.NORMAL;
    this.aggression = this.settings.nexusAggression;
    this.adaptRate = this.settings.adaptRate;
    this.enabled = opts.enabled !== false;
    /** AI_HUNTER mode gives NEXUS direct control of doors and traps. */
    this.fullControl = !!opts.fullControl;

    this.observeTimer = 0;
    this.adaptTimer = NEXUS.adaptInterval / this.adaptRate;
    this.tauntTimer = 6;
    this.hunterTimer = NEXUS.hunterSpawnCooldown;
    this.trapTimer = NEXUS.trapCooldown;

    /** roomId -> visit samples */
    this.roomHeat = new Map();
    this.samples = 0;
    this.stillTime = 0;
    this.sprintSamples = 0;
    this.moveSamples = 0;
    this.encounters = 0;
    this.kills = 0;
    this.hackCount = 0;
    this.deaths = 0;
    this.adaptations = [];
    this.adaptiveSpawns = 0;
    this.lastPositions = new Map();

    /** Callbacks supplied by Match so the director never touches the world directly. */
    this.onTaunt = opts.onTaunt || (() => {});
    this.onSpawnEnemy = opts.onSpawnEnemy || (() => {});
    this.onPlaceTrap = opts.onPlaceTrap || (() => {});
    this.onLockdown = opts.onLockdown || (() => {});
    this.onEffect = opts.onEffect || (() => {});
    this.onAdapt = opts.onAdapt || (() => {});
  }

  reportEncounter() { this.encounters++; }
  reportKill() { this.kills++; }
  reportHack() { this.hackCount++; this.speak('hacked', 0.5); }
  reportDeath() { this.deaths++; }

  /** Say something, subject to cooldown so NEXUS never becomes chatty. */
  speak(pool, chance = 1) {
    if (!this.enabled) return;
    if (this.tauntTimer > 0) return;
    if (this.rng.next() > chance) return;
    const line = pickLine(pool, () => this.rng.next());
    if (!line) return;
    this.tauntTimer = NEXUS.tauntCooldown;
    this.onTaunt(line, pool);
  }

  /** Force a line through regardless of cooldown - for story beats. */
  announce(pool) {
    const line = pickLine(pool, () => this.rng.next());
    if (line) { this.tauntTimer = NEXUS.tauntCooldown * 0.5; this.onTaunt(line, pool); }
  }

  update(dt, ctx) {
    if (!this.enabled) return;
    const { players, world, map, alert, now } = ctx;
    this.tauntTimer -= dt;
    this.observeTimer -= dt;
    this.adaptTimer -= dt;
    this.hunterTimer -= dt;
    this.trapTimer -= dt;

    if (this.observeTimer <= 0) {
      this.observeTimer = NEXUS.observeInterval;
      this._observe(players, map, dt);
    }

    if (this.adaptTimer <= 0) {
      this.adaptTimer = NEXUS.adaptInterval / this.adaptRate;
      this._adapt(ctx);
    }

    // Situational commentary that is not an adaptation.
    if (alert && alert.level >= 3 && this.rng.bool(0.35 * dt)) this.speak('alertRed', 0.4);
    const escapee = players.find(p => p.active && dist(p.x, p.y, map.exit.x * TILE_SIZE, map.exit.y * TILE_SIZE) < 400);
    if (escapee) this.speak('nearExit', 0.3 * dt * 60);
  }

  _observe(players, map, dt) {
    this.samples++;
    for (const p of players) {
      if (!p.active) continue;

      const room = roomAt(map, Math.floor(p.x / TILE_SIZE), Math.floor(p.y / TILE_SIZE));
      if (room) this.roomHeat.set(room.id, (this.roomHeat.get(room.id) || 0) + 1);

      const last = this.lastPositions.get(p.id);
      const moved = last ? dist(last.x, last.y, p.x, p.y) : 999;
      this.lastPositions.set(p.id, { x: p.x, y: p.y });
      if (moved < 40) this.stillTime += NEXUS.observeInterval;
      else this.stillTime = Math.max(0, this.stillTime - NEXUS.observeInterval);

      this.moveSamples++;
      if (p.sprintHeld) this.sprintSamples++;
    }

    // Keep the heatmap bounded so old behaviour fades out of memory.
    if (this.samples % NEXUS.corridorMemory === 0) {
      for (const [k, v] of this.roomHeat) this.roomHeat.set(k, Math.floor(v * 0.6));
    }
  }

  /** Spend one adaptation on whichever behaviour is most pronounced. */
  _adapt(ctx) {
    const { players, world, map, alert, now } = ctx;
    const alivePlayers = players.filter(p => p.active);
    if (alivePlayers.length === 0) return;
    const subject = this.rng.pick(alivePlayers);

    const sprintRatio = this.moveSamples > 0 ? this.sprintSamples / this.moveSamples : 0;
    const combatRatio = this.encounters > 0 ? this.kills / this.encounters : 0;
    const camping = this.stillTime > 10;

    // Rank candidate responses. Highest weight wins - deterministic given state.
    const candidates = [];

    if (camping) {
      candidates.push({ kind: 'CAMPING', weight: 3.0 + this.aggression });
    }
    const favourite = this._favouriteRoom();
    if (favourite && favourite.count > this.samples * 0.22) {
      candidates.push({ kind: 'REINFORCE_ROUTE', weight: 2.4 + this.aggression, room: favourite.roomId });
    }
    if (sprintRatio > 0.45) {
      candidates.push({ kind: 'STAMINA_PRESSURE', weight: 1.8 + this.aggression });
    }
    if (this.encounters >= 3 && combatRatio < 0.25) {
      candidates.push({ kind: 'TRAPS', weight: 2.2 + this.aggression });
    }
    if (alert && alert.level >= 2) {
      candidates.push({ kind: 'HUNT', weight: 1.6 + this.aggression * 1.5 });
    }
    candidates.push({ kind: 'PATIENCE', weight: 0.8 });

    candidates.sort((a, b) => b.weight - a.weight);
    const choice = candidates[0];
    this.adaptations.push({ at: now, kind: choice.kind });
    this.onAdapt(choice);

    switch (choice.kind) {
      case 'CAMPING': {
        this.speak('camping');
        if (this.adaptiveSpawns < NEXUS.maxAdaptiveSpawns && this.hunterTimer <= 0) {
          this.hunterTimer = NEXUS.hunterSpawnCooldown;
          this.adaptiveSpawns++;
          this.onSpawnEnemy(ENEMY_TYPE.HUNTER, this._spawnPointNear(subject, world, map, 14));
        }
        this.stillTime = 0;
        break;
      }
      case 'REINFORCE_ROUTE': {
        this.speak('repeatedCorridor');
        const room = map.rooms.find(r => r.id === choice.room);
        if (room && this.adaptiveSpawns < NEXUS.maxAdaptiveSpawns) {
          this.adaptiveSpawns++;
          this.onSpawnEnemy(
            this.aggression > 0.7 ? ENEMY_TYPE.NEXUS_AGENT : ENEMY_TYPE.SENTINEL,
            { x: room.cx, y: room.cy, patrol: [{ x: room.cx, y: room.cy }] }
          );
        }
        break;
      }
      case 'STAMINA_PRESSURE': {
        this.speak('sprinting');
        // Not a stat nerf out of nowhere: the facility vents heat, and every
        // player in the sector carries the drain until they rest.
        for (const p of alivePlayers) this.onEffect(p, 'STAMINA_DRAIN', 25);
        break;
      }
      case 'TRAPS': {
        this.speak('avoidingCombat');
        if (this.trapTimer <= 0) {
          this.trapTimer = NEXUS.trapCooldown;
          const spot = this._projectedRoute(subject, world, map);
          if (spot) this.onPlaceTrap(spot.x, spot.y);
        }
        break;
      }
      case 'HUNT': {
        this.speak('lostPlayer', 0.6);
        if (alert) alert.sharedTarget = { x: subject.x, y: subject.y, t: now, id: subject.id };
        if (this.fullControl && this.aggression > 0.7) this.onLockdown(subject);
        break;
      }
      default:
        this.speak('lostPlayer', 0.25);
        break;
    }
  }

  _favouriteRoom() {
    let bestRoom = null;
    let bestCount = 0;
    for (const [roomId, count] of this.roomHeat) {
      if (count > bestCount) { bestCount = count; bestRoom = roomId; }
    }
    return bestRoom === null ? null : { roomId: bestRoom, count: bestCount };
  }

  /** A tile a short distance from the player, out of direct sight if possible. */
  _spawnPointNear(player, world, map, tileRadius) {
    const px = Math.floor(player.x / TILE_SIZE);
    const py = Math.floor(player.y / TILE_SIZE);
    const candidates = [];
    for (let i = 0; i < 60; i++) {
      const angle = this.rng.range(0, Math.PI * 2);
      const r = this.rng.range(tileRadius * 0.6, tileRadius);
      const tx = Math.round(px + Math.cos(angle) * r);
      const ty = Math.round(py + Math.sin(angle) * r);
      if (tx < 1 || ty < 1 || tx >= map.w - 1 || ty >= map.h - 1) continue;
      if (world.isSolid(tx, ty)) continue;
      // Prefer somewhere the player cannot currently see - no popping in on screen.
      const visible = world.canSee(player.x, player.y, tx * TILE_SIZE, ty * TILE_SIZE);
      candidates.push({ x: tx, y: ty, visible });
      if (!visible) break;
    }
    const hidden = candidates.find(c => !c.visible);
    const chosen = hidden || candidates[0];
    if (!chosen) return { x: px, y: py, patrol: [{ x: px, y: py }] };
    return { x: chosen.x, y: chosen.y, patrol: [{ x: chosen.x, y: chosen.y }, { x: px, y: py }] };
  }

  /** Guess where the player is heading: extrapolate velocity onto walkable floor. */
  _projectedRoute(player, world, map) {
    const speed = Math.hypot(player.vx || 0, player.vy || 0);
    if (speed < 5) return null;
    for (const lead of [2.5, 1.8, 1.2, 0.8]) {
      const tx = Math.floor((player.x + player.vx * lead) / TILE_SIZE);
      const ty = Math.floor((player.y + player.vy * lead) / TILE_SIZE);
      if (tx < 1 || ty < 1 || tx >= map.w - 1 || ty >= map.h - 1) continue;
      if (!world.isSolid(tx, ty)) {
        return { x: tx * TILE_SIZE + TILE_SIZE / 2, y: ty * TILE_SIZE + TILE_SIZE / 2 };
      }
    }
    return null;
  }

  /** Debug/HUD view of what the director currently believes. */
  profile() {
    const fav = this._favouriteRoom();
    return {
      samples: this.samples,
      favouriteRoom: fav ? fav.roomId : null,
      sprintRatio: this.moveSamples ? this.sprintSamples / this.moveSamples : 0,
      combatRatio: this.encounters ? this.kills / this.encounters : 0,
      camping: this.stillTime > 10,
      hacks: this.hackCount,
      adaptations: this.adaptations.length,
      lastAdaptation: this.adaptations[this.adaptations.length - 1] || null
    };
  }
}
