/**
 * shared/sim/boss.js
 * NEXUS PRIME - the five phase finale.
 *
 * The boss is not a damage race. NEXUS PRIME is only vulnerable while the AI
 * core is exposed, and the player exposes it by breaching core terminals while
 * surviving whatever the current phase throws at them. Each successful breach
 * advances a phase, and each phase changes the *rules* rather than the numbers:
 *
 *   1 DEPLOY   - guardian waves
 *   2 CONTAIN  - the facility locks sections behind you
 *   3 SUPPRESS - your abilities are jammed
 *   4 PREDICT  - agents intercept where you are going, not where you are
 *   5 COLLAPSE - the reactor is cut, the building is coming down, run
 */

import { ENEMY_TYPE, TILE } from '../constants.js';
import { BOSS, ENEMIES, TILE_SIZE } from '../gameConfig.js';
import { RNG } from '../rng.js';
import { clamp, dist } from '../utils.js';

export const BOSS_PHASE_NAMES = ['DEPLOY', 'CONTAIN', 'SUPPRESS', 'PREDICT', 'COLLAPSE'];

export class BossController {
  constructor(opts = {}) {
    this.rng = new RNG(opts.seed || 'nexus-prime');
    this.phase = 0;                 // 0-indexed; 4 == COLLAPSE
    this.phaseTime = 0;
    this.maxHealth = ENEMIES[ENEMY_TYPE.NEXUS_PRIME].health;
    this.health = this.maxHealth;
    this.vulnerable = false;
    this.coreHacks = 0;
    this.collapseTimer = 0;
    this.collapsing = false;
    this.defeated = false;
    this.waveTimer = 6;
    this.lockTimer = 12;
    this.suppressTimer = 0;
    this.entity = null;             // the Enemy instance representing PRIME
    this.started = false;

    this.onSpawnWave = opts.onSpawnWave || (() => {});
    this.onLockSection = opts.onLockSection || (() => {});
    this.onSuppress = opts.onSuppress || (() => {});
    this.onPhase = opts.onPhase || (() => {});
    this.onCollapse = opts.onCollapse || (() => {});
    this.onTaunt = opts.onTaunt || (() => {});
  }

  get phaseName() { return BOSS_PHASE_NAMES[clamp(this.phase, 0, 4)]; }
  get healthRatio() { return this.health / this.maxHealth; }

  start(entity) {
    this.entity = entity;
    this.started = true;
    this.phase = 0;
    this.phaseTime = 0;
    this.onPhase(this.phase, this.phaseName);
    this.onTaunt('bossIntro');
  }

  /** Called when the player finishes breaching a core terminal. */
  registerCoreHack() {
    if (!this.started || this.collapsing) return false;
    this.coreHacks++;
    this.vulnerable = true;
    // Exposing the core takes a hard chunk out of PRIME and advances the fight.
    const chunk = this.maxHealth / (BOSS.phases - 1);
    this.health = Math.max(0, this.health - chunk);
    if (this.entity) this.entity.health = this.health;
    this._advancePhase();
    return true;
  }

  /** Direct damage only lands while the core is exposed. */
  damage(amount) {
    if (!this.started || !this.vulnerable || this.collapsing) return 0;
    this.health = Math.max(0, this.health - amount);
    if (this.entity) this.entity.health = this.health;
    if (this.health <= 0) this._beginCollapse();
    return amount;
  }

  _advancePhase() {
    if (this.phase >= BOSS.phases - 1) { this._beginCollapse(); return; }
    this.phase++;
    this.phaseTime = 0;
    this.waveTimer = 4;
    this.lockTimer = 8;
    this.onPhase(this.phase, this.phaseName);
    this.onTaunt('bossPhase');
    if (this.phase >= BOSS.phases - 1) this._beginCollapse();
  }

  _beginCollapse() {
    if (this.collapsing) return;
    this.collapsing = true;
    this.phase = 4;
    this.collapseTimer = BOSS.collapseDuration;
    this.vulnerable = false;
    this.defeated = true;
    this.onPhase(this.phase, 'COLLAPSE');
    this.onCollapse(this.collapseTimer);
    this.onTaunt('bossPhase');
  }

  update(dt, ctx) {
    if (!this.started) return;
    const { players, world, map } = ctx;
    this.phaseTime += dt;

    if (this.collapsing) {
      this.collapseTimer -= dt;
      // The building comes apart: hazard tiles bloom outward over time.
      if (this.rng.bool(dt * 2.2)) this._spreadCollapse(world, map);
      return;
    }

    // The core seals itself again if the player takes too long to press it.
    if (this.vulnerable && this.phaseTime > 14) this.vulnerable = false;

    switch (this.phase) {
      case 0: this._phaseDeploy(dt, ctx); break;
      case 1: this._phaseContain(dt, ctx); break;
      case 2: this._phaseSuppress(dt, ctx); break;
      case 3: this._phasePredict(dt, ctx); break;
      default: break;
    }
  }

  _phaseDeploy(dt, ctx) {
    this.waveTimer -= dt;
    if (this.waveTimer > 0) return;
    this.waveTimer = 14;
    this.onSpawnWave(ENEMY_TYPE.GUARDIAN, BOSS.guardianWave[0]);
  }

  _phaseContain(dt, ctx) {
    this.waveTimer -= dt;
    if (this.waveTimer <= 0) {
      this.waveTimer = 16;
      this.onSpawnWave(ENEMY_TYPE.GUARDIAN, BOSS.guardianWave[1]);
    }
    this.lockTimer -= dt;
    if (this.lockTimer <= 0) {
      this.lockTimer = 11;
      this.onLockSection();
    }
  }

  _phaseSuppress(dt, ctx) {
    this.waveTimer -= dt;
    if (this.waveTimer <= 0) {
      this.waveTimer = 15;
      this.onSpawnWave(ENEMY_TYPE.HUNTER, BOSS.guardianWave[2]);
    }
    this.suppressTimer -= dt;
    if (this.suppressTimer <= 0) {
      this.suppressTimer = 9;
      this.onSuppress(6);   // jam abilities for six seconds at a time
    }
  }

  _phasePredict(dt, ctx) {
    this.waveTimer -= dt;
    if (this.waveTimer <= 0) {
      this.waveTimer = 13;
      this.onSpawnWave(ENEMY_TYPE.NEXUS_AGENT, 2);
    }
    this.lockTimer -= dt;
    if (this.lockTimer <= 0) {
      this.lockTimer = 14;
      this.onLockSection();
    }
  }

  /** Turn a random floor tile near a player into a collapsing hazard. */
  _spreadCollapse(world, map) {
    const tries = 12;
    for (let i = 0; i < tries; i++) {
      const tx = this.rng.int(1, map.w - 2);
      const ty = this.rng.int(1, map.h - 2);
      if (world.tile(tx, ty) !== TILE.FLOOR) continue;
      map.tiles[ty * map.w + tx] = TILE.HAZARD;
      return { x: tx, y: ty };
    }
    return null;
  }

  serialize() {
    return {
      ph: this.phase,
      hp: Math.round(this.health),
      mx: this.maxHealth,
      v: this.vulnerable ? 1 : 0,
      c: this.collapsing ? 1 : 0,
      ct: Math.round(this.collapseTimer * 10) / 10,
      ch: this.coreHacks
    };
  }

  applySnapshot(data) {
    if (!data) return;
    const phaseChanged = data.ph !== this.phase;
    this.phase = data.ph;
    this.health = data.hp;
    this.maxHealth = data.mx;
    this.vulnerable = !!data.v;
    this.collapsing = !!data.c;
    this.collapseTimer = data.ct;
    this.coreHacks = data.ch;
    this.started = true;
    if (phaseChanged) this.onPhase(this.phase, this.phaseName);
  }
}
