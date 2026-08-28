/**
 * shared/sim/enemy.js
 * Robot AI: a finite state machine driven by explicit senses (vision cone +
 * line of sight + hearing) and A* navigation.
 *
 * This is deterministic rule-based AI, not machine learning. What makes it feel
 * smart is that it has real senses, real memory of where it last saw you, and
 * for the advanced chassis, movement prediction and interception.
 *
 *   PATROL -> DETECT -> CHASE -> ATTACK
 *      ^                  |
 *      |                  v
 *   RETURN <---------- SEARCH
 */

import { AI_STATE, ENEMY_TYPE, PLAYER_STATE } from '../constants.js';
import { ALERT_CONFIG, ENEMIES, TILE_SIZE } from '../gameConfig.js';
import { angleDelta, clamp, dist, dist2, rotateToward } from '../utils.js';

let enemyCounter = 0;

export class Enemy {
  constructor(opts = {}) {
    this.id = opts.id || `enemy_${enemyCounter++}`;
    this.type = opts.type || ENEMY_TYPE.GUARDIAN;
    const def = ENEMIES[this.type];
    this.def = def;

    this.x = opts.x || 0;
    this.y = opts.y || 0;
    this.radius = def.radius;
    this.facing = opts.facing || 0;
    this.vx = 0;
    this.vy = 0;

    this.health = def.health * (opts.healthMul || 1);
    this.maxHealth = this.health;
    this.damage = def.damage * (opts.damageMul || 1);
    this.speedMul = opts.speedMul || 1;
    this.detectionMul = opts.detectionMul || 1;

    this.state = AI_STATE.PATROL;
    this.prevState = AI_STATE.IDLE;
    this.stateTime = 0;

    /** Patrol route in pixel coordinates. */
    this.patrol = (opts.patrol || []).map(p => ({
      x: p.x * TILE_SIZE + TILE_SIZE / 2,
      y: p.y * TILE_SIZE + TILE_SIZE / 2
    }));
    if (this.patrol.length === 0) this.patrol = [{ x: this.x, y: this.y }];
    this.patrolIndex = 0;
    this.patrolPause = 0;
    this.homeX = this.x;
    this.homeY = this.y;

    this.path = null;
    this.pathIndex = 0;
    this.repathTimer = 0;
    this.stuckTimer = 0;
    this.lastPos = { x: this.x, y: this.y };

    this.targetId = null;
    this.lastKnown = null;       // {x, y, t} where the target was last perceived
    this.lastSeenVel = { x: 0, y: 0 };
    this.detectMeter = 0;        // 0..1, fills while the target is in sight
    this.loseSightTimer = 0;
    this.searchTimer = 0;
    this.searchPoints = [];
    this.attackTimer = 0;
    this.disabledFor = 0;
    this.alerted = false;
    this.dead = false;
    this.hitFlash = 0;
    this.spawnedByNexus = !!opts.spawnedByNexus;
  }

  get isDisabled() { return this.disabledFor > 0; }
  get viewDistance() { return this.def.viewDistance * this.detectionMul; }
  get hearingRange() { return this.def.hearing * this.detectionMul; }

  disable(seconds) {
    this.disabledFor = Math.max(this.disabledFor, seconds);
    this.state = AI_STATE.DISABLED;
    this.path = null;
  }

  takeDamage(amount, sourceId) {
    if (this.dead) return 0;
    this.health -= amount;
    this.hitFlash = 0.25;
    // Being shot is itself a detection event - robots turn to face their attacker.
    if (this.state === AI_STATE.PATROL || this.state === AI_STATE.IDLE) {
      this.state = AI_STATE.SEARCH;
      this.searchTimer = this.def.searchTime;
    }
    if (this.health <= 0) { this.health = 0; this.dead = true; }
    return amount;
  }

  /* ------------------------------------------------------------------ *
   * Senses
   * ------------------------------------------------------------------ */

  /** Can this robot currently see the given player? */
  canSeePlayer(player, world, alertLevel = 0) {
    if (!player.active) return false;
    if (this.isDisabled) return false;
    const viewBoost = ALERT_CONFIG.viewBoost[clamp(alertLevel, 0, 4)];
    const range = this.viewDistance * viewBoost * player.detectionMultiplier;
    const d2 = dist2(this.x, this.y, player.x, player.y);
    if (d2 > range * range) return false;

    if (this.def.fov < 360) {
      const toTarget = Math.atan2(player.y - this.y, player.x - this.x);
      const half = (this.def.fov * Math.PI) / 360;
      if (Math.abs(angleDelta(this.facing, toTarget)) > half) {
        // Outside the cone, but very close contact is still noticed.
        if (d2 > (this.radius + player.radius + 26) ** 2) return false;
      }
    }
    return world.canSee(this.x, this.y, player.x, player.y);
  }

  /** Can this robot hear the given player right now? */
  canHearPlayer(player) {
    if (!player.active || this.isDisabled) return false;
    if (player.noiseRadius <= 0) return false;
    const d = dist(this.x, this.y, player.x, player.y);
    return d < Math.min(this.hearingRange, player.noiseRadius + this.hearingRange * 0.35);
  }

  /* ------------------------------------------------------------------ *
   * Main update
   * ------------------------------------------------------------------ */

  /**
   * @param {number} dt
   * @param {World} world
   * @param {Player[]} players
   * @param {object} ctx { alertLevel, onAttack, onDetect, onNoise, now }
   */
  update(dt, world, players, ctx = {}) {
    if (this.dead) return;
    if (this.hitFlash > 0) this.hitFlash -= dt;
    this.stateTime += dt;
    if (this.attackTimer > 0) this.attackTimer -= dt;

    if (this.disabledFor > 0) {
      this.disabledFor -= dt;
      if (this.disabledFor <= 0) {
        this.state = AI_STATE.SEARCH;
        this.searchTimer = this.def.searchTime * 0.5;
        this.stateTime = 0;
      }
      return;
    }

    const alertLevel = ctx.alertLevel || 0;
    const target = this._pickTarget(world, players, alertLevel, ctx);

    switch (this.state) {
      case AI_STATE.IDLE: this._updateIdle(dt, target); break;
      case AI_STATE.PATROL: this._updatePatrol(dt, world, target); break;
      case AI_STATE.DETECT: this._updateDetect(dt, world, target, ctx); break;
      case AI_STATE.CHASE: this._updateChase(dt, world, target, players, ctx, alertLevel); break;
      case AI_STATE.ATTACK: this._updateAttack(dt, world, target, ctx, alertLevel); break;
      case AI_STATE.SEARCH: this._updateSearch(dt, world, target, ctx); break;
      case AI_STATE.RETURN: this._updateReturn(dt, world, target); break;
      default: this.state = AI_STATE.PATROL;
    }

    this._detectStuck(dt, world);
  }

  _setState(next) {
    if (this.state === next) return;
    this.prevState = this.state;
    this.state = next;
    this.stateTime = 0;
    this.path = null;
    this.pathIndex = 0;
    this.repathTimer = 0;
  }

  /** Choose whichever perceivable player is the most immediate threat. */
  _pickTarget(world, players, alertLevel, ctx) {
    let best = null;
    let bestScore = Infinity;
    for (const p of players) {
      if (!p.active) continue;
      const seen = this.canSeePlayer(p, world, alertLevel);
      const heard = !seen && this.canHearPlayer(p);
      if (!seen && !heard) continue;
      const d = dist(this.x, this.y, p.x, p.y);
      const score = d * (seen ? 1 : 1.8) * (p.downed ? 2.5 : 1);
      if (score < bestScore) {
        bestScore = score;
        best = { player: p, seen, heard, distance: d };
      }
    }

    // Shared alert: NEXUS feeds every unit the last confirmed position.
    if (!best && ctx.sharedTarget && this.def.alerts !== false) {
      const shared = ctx.sharedTarget;
      if (shared && (ctx.now - shared.t) < 6) {
        if (!this.lastKnown || this.lastKnown.t < shared.t) {
          this.lastKnown = { x: shared.x, y: shared.y, t: shared.t };
          if (this.state === AI_STATE.PATROL || this.state === AI_STATE.IDLE) {
            this._setState(AI_STATE.SEARCH);
            this.searchTimer = this.def.searchTime;
            this.searchPoints = [{ x: shared.x, y: shared.y }];
          }
        }
      }
    }

    if (best) {
      this.targetId = best.player.id;
      if (best.seen) {
        this.lastKnown = { x: best.player.x, y: best.player.y, t: ctx.now || 0 };
        this.lastSeenVel = { x: best.player.vx || 0, y: best.player.vy || 0 };
      } else if (best.heard) {
        this.lastKnown = { x: best.player.x, y: best.player.y, t: ctx.now || 0, fuzzy: true };
      }
    }
    return best;
  }

  /* ---------------- states ---------------- */

  _updateIdle(dt, target) {
    this.facing += Math.sin(this.stateTime * 0.7) * dt * 0.9;
    if (target) this._setState(AI_STATE.DETECT);
    else if (this.stateTime > 2.5) this._setState(AI_STATE.PATROL);
  }

  _updatePatrol(dt, world, target) {
    if (target) { this._setState(AI_STATE.DETECT); return; }
    if (this.patrolPause > 0) {
      this.patrolPause -= dt;
      this.facing += dt * 1.1;   // sweep while waiting - sells the "scanning" read
      return;
    }
    const point = this.patrol[this.patrolIndex % this.patrol.length];
    const arrived = this._moveToward(dt, world, point.x, point.y, this.def.speed * this.speedMul);
    if (arrived) {
      this.patrolIndex = (this.patrolIndex + 1) % this.patrol.length;
      this.patrolPause = 1.2 + (this.patrolIndex % 3) * 0.4;
    }
  }

  /** Detection is a meter, not a switch - it gives the player a moment to break LOS. */
  _updateDetect(dt, world, target, ctx) {
    if (!target) {
      this.detectMeter = Math.max(0, this.detectMeter - dt * 0.9);
      if (this.detectMeter <= 0) {
        this._setState(AI_STATE.SEARCH);
        this.searchTimer = this.def.searchTime * 0.6;
      }
      return;
    }
    // Closer targets resolve faster; hearing alone resolves slower than sight.
    const proximity = 1 - clamp(target.distance / this.viewDistance, 0, 1);
    const rate = (target.seen ? 1.35 : 0.55) * (0.55 + proximity);
    this.detectMeter = clamp(this.detectMeter + rate * dt, 0, 1);
    this._faceToward(dt, target.player.x, target.player.y, 6);

    // Creep toward the disturbance while resolving it.
    this._moveToward(dt, world, target.player.x, target.player.y, this.def.speed * 0.6 * this.speedMul, 60);

    if (this.detectMeter >= 1) {
      this.alerted = true;
      if (ctx.onDetect) ctx.onDetect(this, target.player);
      this._setState(AI_STATE.CHASE);
    }
  }

  _updateChase(dt, world, target, players, ctx, alertLevel) {
    const speed = this.def.chaseSpeed * this.speedMul * ALERT_CONFIG.speedBoost[clamp(alertLevel, 0, 4)];

    if (target && target.seen) {
      this.loseSightTimer = 0;
      const d = target.distance;
      if (d <= this.def.attackRange) { this._setState(AI_STATE.ATTACK); return; }

      let goalX = target.player.x;
      let goalY = target.player.y;

      // Advanced chassis cut the corner: aim where you will be, not where you are.
      if (this.def.intercepts || this.def.predicts) {
        const lead = this.def.intercepts ? 0.55 : 0.3;
        const travelTime = clamp(d / speed, 0, 1.4);
        goalX += (target.player.vx || 0) * travelTime * lead;
        goalY += (target.player.vy || 0) * travelTime * lead;
        const safe = world.safePosition(goalX, goalY);
        goalX = safe.x; goalY = safe.y;
      }

      this._moveToward(dt, world, goalX, goalY, speed);
      this._faceToward(dt, target.player.x, target.player.y, 9);
      return;
    }

    // Lost visual - keep pressing the last known position for a while.
    this.loseSightTimer += dt;
    if (this.lastKnown) {
      const arrived = this._moveToward(dt, world, this.lastKnown.x, this.lastKnown.y, speed);
      if (arrived || this.loseSightTimer > this.def.loseSightTime) {
        this._beginSearch();
      }
    } else {
      this._beginSearch();
    }
  }

  _updateAttack(dt, world, target, ctx, alertLevel) {
    if (!target || !target.seen) { this._setState(AI_STATE.CHASE); return; }
    this._faceToward(dt, target.player.x, target.player.y, 12);

    if (target.distance > this.def.attackRange * 1.25) { this._setState(AI_STATE.CHASE); return; }

    // Hold position at ideal range rather than grinding into the player's hitbox.
    if (target.distance < this.def.attackRange * 0.6) {
      this._step(dt, world, -Math.cos(this.facing), -Math.sin(this.facing), this.def.speed * 0.5);
    }

    if (this.attackTimer <= 0) {
      this.attackTimer = this.def.attackCooldown;
      if (ctx.onAttack) ctx.onAttack(this, target.player, this.damage);
    }
  }

  _beginSearch() {
    this._setState(AI_STATE.SEARCH);
    this.searchTimer = this.def.searchTime;
    this.detectMeter = 0;
    this.searchPoints = this._buildSearchPoints();
  }

  /**
   * Search points: the last known position, then a prediction of where the
   * player kept moving, then nearby patrol nodes. Hunters extrapolate further.
   */
  _buildSearchPoints() {
    const points = [];
    if (this.lastKnown) {
      points.push({ x: this.lastKnown.x, y: this.lastKnown.y });
      const lead = this.def.predicts ? 2.2 : 1.0;
      points.push({
        x: this.lastKnown.x + this.lastSeenVel.x * lead,
        y: this.lastKnown.y + this.lastSeenVel.y * lead
      });
    }
    for (const p of this.patrol) points.push({ x: p.x, y: p.y });
    return points.slice(0, 5);
  }

  _updateSearch(dt, world, target, ctx) {
    if (target) { this._setState(AI_STATE.DETECT); return; }
    this.searchTimer -= dt;
    if (this.searchTimer <= 0) { this._setState(AI_STATE.RETURN); return; }

    if (this.searchPoints.length === 0) this.searchPoints = this._buildSearchPoints();
    const point = this.searchPoints[0];
    if (!point) { this._setState(AI_STATE.RETURN); return; }

    const safe = world.safePosition(point.x, point.y);
    const arrived = this._moveToward(dt, world, safe.x, safe.y, this.def.speed * 1.15 * this.speedMul);
    if (arrived) {
      this.searchPoints.shift();
      this.facing += Math.PI * 0.6;   // look around on arrival
    }
  }

  _updateReturn(dt, world, target) {
    if (target) { this._setState(AI_STATE.DETECT); return; }
    this.detectMeter = 0;
    this.alerted = false;
    const point = this.patrol[this.patrolIndex % this.patrol.length];
    const arrived = this._moveToward(dt, world, point.x, point.y, this.def.speed * this.speedMul);
    if (arrived || this.stateTime > 18) this._setState(AI_STATE.PATROL);
  }

  /* ---------------- navigation ---------------- */

  /**
   * Path toward a world position. Returns true on arrival.
   * Re-paths on a timer rather than every frame - A* is not free.
   */
  _moveToward(dt, world, tx, ty, speed, arriveRadius = 16) {
    const dTarget = dist(this.x, this.y, tx, ty);
    if (dTarget < arriveRadius) { this.path = null; return true; }

    this.repathTimer -= dt;
    const needsPath = !this.path || this.pathIndex >= this.path.length || this.repathTimer <= 0;
    if (needsPath) {
      // Straight shot? Skip A* entirely.
      if (world.canSee(this.x, this.y, tx, ty) && dTarget < 400) {
        this.path = [{ x: tx, y: ty }];
        this.pathIndex = 0;
      } else {
        const path = world.findPathPixels(this.x, this.y, tx, ty, { forAI: true });
        this.path = path && path.length ? path : [{ x: tx, y: ty }];
        this.pathIndex = 0;
      }
      this.repathTimer = 0.45 + (this.id.charCodeAt(this.id.length - 1) % 5) * 0.04;
    }

    const node = this.path[this.pathIndex];
    if (!node) { this.path = null; return false; }

    const dNode = dist(this.x, this.y, node.x, node.y);
    if (dNode < 10) {
      this.pathIndex++;
      if (this.pathIndex >= this.path.length) { this.path = null; return dTarget < arriveRadius + 12; }
      return false;
    }

    const dirX = (node.x - this.x) / dNode;
    const dirY = (node.y - this.y) / dNode;
    this._step(dt, world, dirX, dirY, speed);
    this._faceTowardInstant(dt, node.x, node.y);
    return false;
  }

  _step(dt, world, dirX, dirY, speed) {
    const mx = dirX * speed * dt;
    const my = dirY * speed * dt;
    const before = { x: this.x, y: this.y };

    // Robots have door clearance: walk into a closed door and it opens for them.
    const aheadX = this.x + dirX * (this.radius + 6);
    const aheadY = this.y + dirY * (this.radius + 6);
    const door = world.doorAt(Math.floor(aheadX / TILE_SIZE), Math.floor(aheadY / TILE_SIZE));
    if (door && !door.open) world.openDoorForAI(door);

    world.moveCircle(this, mx, my);
    this.vx = (this.x - before.x) / Math.max(dt, 0.0001);
    this.vy = (this.y - before.y) / Math.max(dt, 0.0001);
  }

  _faceToward(dt, tx, ty, turnRate) {
    const target = Math.atan2(ty - this.y, tx - this.x);
    this.facing = rotateToward(this.facing, target, turnRate * dt);
  }

  _faceTowardInstant(dt, tx, ty) {
    const target = Math.atan2(ty - this.y, tx - this.x);
    this.facing = rotateToward(this.facing, target, 7 * dt);
  }

  /** Unstick: if a robot has not moved while trying to, force a fresh path. */
  _detectStuck(dt, world) {
    const moved = dist(this.x, this.y, this.lastPos.x, this.lastPos.y);
    if (this.path && moved < 0.5) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 0.7) {
        this.path = null;
        this.repathTimer = 0;
        this.stuckTimer = 0;
        // Nudge sideways to break out of a corner.
        this._step(dt, world, Math.cos(this.facing + Math.PI / 2), Math.sin(this.facing + Math.PI / 2), this.def.speed);
      }
    } else {
      this.stuckTimer = 0;
    }
    this.lastPos.x = this.x;
    this.lastPos.y = this.y;
  }

  /* ---------------- networking ---------------- */

  /** Chassis type never changes, so it only rides on keyframes. */
  serialize(full = false) {
    const data = {
      i: this.id,
      x: Math.round(this.x * 10) / 10,
      y: Math.round(this.y * 10) / 10,
      f: Math.round(this.facing * 100) / 100,
      h: Math.round(this.health),
      s: this.state
    };
    if (full) data.t = this.type;
    if (this.detectMeter > 0.01) data.d = Math.round(this.detectMeter * 100) / 100;
    if (this.disabledFor > 0) data.dis = 1;
    return data;
  }

  applySnapshot(data) {
    this.x = data.x;
    this.y = data.y;
    this.facing = data.f;
    this.health = data.h;
    this.state = data.s;
    this.detectMeter = data.d ?? 0;
    this.disabledFor = data.dis ? Math.max(this.disabledFor, 0.2) : 0;
  }

  static fromMapSpawn(spawn, opts = {}) {
    return new Enemy({
      id: spawn.id,
      type: spawn.type,
      x: spawn.x * TILE_SIZE + TILE_SIZE / 2,
      y: spawn.y * TILE_SIZE + TILE_SIZE / 2,
      facing: spawn.facing,
      patrol: spawn.patrol,
      ...opts
    });
  }
}
