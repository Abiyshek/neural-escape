/**
 * shared/sim/player.js
 * Headless player entity. The client runs this for prediction, the server runs
 * the authoritative copy - identical code, so they agree.
 */

import { ABILITY, ITEM, PLAYER_CLASS, PLAYER_STATE, TILE } from '../constants.js';
import { ABILITIES, CLASSES, ITEMS, PLAYER, TILE_SIZE } from '../gameConfig.js';
import { clamp, dist } from '../utils.js';

/** The neutral input packet. Never mutate the shared object - clone it. */
export function emptyInput() {
  return {
    seq: 0,
    up: false, down: false, left: false, right: false,
    sprint: false, dash: false, interact: false, attack: false,
    ability: false, secondary: false, revive: false,
    aimX: 0, aimY: 0,
    dt: 0
  };
}

export class Player {
  constructor(opts = {}) {
    this.id = opts.id || 'p0';
    this.name = opts.name || 'NE-01';
    this.classId = opts.classId || PLAYER_CLASS.HACKER;
    this.isLocal = !!opts.isLocal;
    this.isBot = !!opts.isBot;

    const cls = CLASSES[this.classId] || CLASSES[PLAYER_CLASS.HACKER];
    this.cls = cls;
    this.color = opts.color || cls.color;

    this.x = opts.x || 0;
    this.y = opts.y || 0;
    this.vx = 0;
    this.vy = 0;
    this.radius = PLAYER.radius;
    this.facing = 0;

    this.maxHealth = cls.modifiers.maxHealth;
    this.health = this.maxHealth;
    this.maxStamina = PLAYER.maxStamina;
    this.stamina = this.maxStamina;
    this.maxEnergy = PLAYER.maxEnergy;
    this.energy = this.maxEnergy;

    this.state = PLAYER_STATE.ALIVE;
    this.downedTimer = 0;
    this.reviveProgress = 0;
    this.invulnerable = 0;
    this.hitFlash = 0;

    this.level = opts.level || 1;
    this.xp = opts.xp || 0;

    /** @type {Object<string, number>} */
    this.inventory = Object.create(null);
    if (opts.startingItems) {
      for (const [item, count] of Object.entries(opts.startingItems)) this.inventory[item] = count;
    }

    /** Abilities the player has unlocked, plus the class signature ability. */
    this.abilities = opts.abilities ? [...opts.abilities] : [ABILITY.DASH];
    if (!this.abilities.includes(cls.ability)) this.abilities.push(cls.ability);
    /** @type {Object<string, number>} cooldown remaining, seconds */
    this.cooldowns = Object.create(null);
    /** @type {Object<string, number>} active effect remaining, seconds */
    this.effects = Object.create(null);

    this.sprintHeld = false;
    this.staminaLockout = 0;
    this.dashTime = 0;
    this.dashDirX = 0;
    this.dashDirY = 0;
    this.attackCooldown = 0;
    this.interactTarget = null;
    this.hackingTarget = null;
    this.hackProgress = 0;
    this.noiseRadius = 0;
    this.moving = false;

    // Per-match statistics feeding score and XP.
    this.stats = {
      kills: 0, damageTaken: 0, damageDealt: 0, itemsCollected: 0,
      puzzlesSolved: 0, objectivesDone: 0, detections: 0, deaths: 0,
      revives: 0, distance: 0, chips: 0, timeAlive: 0
    };

    this.escaped = false;
    this.lastInputSeq = 0;
  }

  get alive() { return this.state === PLAYER_STATE.ALIVE; }
  get downed() { return this.state === PLAYER_STATE.DOWNED; }
  get active() { return this.state === PLAYER_STATE.ALIVE || this.state === PLAYER_STATE.DOWNED; }

  get speedMultiplier() {
    let m = this.cls.modifiers.speed;
    if (this.effects[ABILITY.STEALTH] > 0) m *= 0.92;
    if (this.effects.SLOWED > 0) m *= 0.55;
    if (this.effects.EMP_SELF > 0) m *= 0.4;
    return m;
  }

  get detectionMultiplier() {
    let m = this.cls.modifiers.detectionRadius;
    if (this.effects[ABILITY.STEALTH] > 0) m *= 0.25;
    return m;
  }

  get hackSpeed() {
    let s = this.cls.modifiers.hackSpeed;
    if (this.effects[ABILITY.NEURAL_HACK] > 0) s *= 4;
    return s;
  }

  hasAbility(id) { return this.abilities.includes(id); }
  cooldownOf(id) { return this.cooldowns[id] || 0; }
  isEffectActive(id) { return (this.effects[id] || 0) > 0; }

  /* ---------------- inventory ---------------- */

  addItem(item, count = 1) {
    const def = ITEMS[item];
    if (!def) return 0;
    const current = this.inventory[item] || 0;
    const added = Math.min(count, def.stack - current);
    if (added <= 0) return 0;
    this.inventory[item] = current + added;
    this.stats.itemsCollected += added;
    if (item === ITEM.DATA_CHIP) this.stats.chips += added;
    return added;
  }

  removeItem(item, count = 1) {
    const current = this.inventory[item] || 0;
    if (current < count) return false;
    const left = current - count;
    if (left <= 0) delete this.inventory[item];
    else this.inventory[item] = left;
    return true;
  }

  countItem(item) { return this.inventory[item] || 0; }

  hasItem(item, count = 1) { return this.countItem(item) >= count; }

  /** Returns a description of what happened so the UI can toast it. */
  useItem(item) {
    if (!this.hasItem(item)) return { ok: false, reason: 'MISSING' };
    switch (item) {
      case ITEM.MED_KIT:
        if (this.health >= this.maxHealth) return { ok: false, reason: 'FULL_HEALTH' };
        this.removeItem(item);
        this.health = clamp(this.health + 45, 0, this.maxHealth);
        return { ok: true, effect: 'HEAL', amount: 45 };
      case ITEM.ENERGY_CELL:
        if (this.energy >= this.maxEnergy) return { ok: false, reason: 'FULL_ENERGY' };
        this.removeItem(item);
        this.energy = clamp(this.energy + 50, 0, this.maxEnergy);
        return { ok: true, effect: 'ENERGY', amount: 50 };
      case ITEM.EMP_DEVICE:
        this.removeItem(item);
        return { ok: true, effect: 'EMP', radius: ABILITIES[ABILITY.EMP].radius, duration: 5 };
      default:
        return { ok: false, reason: 'NOT_USABLE' };
    }
  }

  /* ---------------- combat ---------------- */

  takeDamage(amount, source) {
    if (!this.alive) return 0;
    if (this.invulnerable > 0) return 0;
    const dealt = Math.max(0, Math.round(amount));
    this.health -= dealt;
    this.stats.damageTaken += dealt;
    this.invulnerable = PLAYER.invulnerableAfterHit;
    this.hitFlash = 0.3;
    if (this.health <= 0) {
      this.health = 0;
      this.state = PLAYER_STATE.DOWNED;
      this.downedTimer = PLAYER.downedDuration;
      this.reviveProgress = 0;
    }
    return dealt;
  }

  heal(amount) {
    if (!this.alive) return 0;
    const before = this.health;
    this.health = clamp(this.health + amount, 0, this.maxHealth);
    return this.health - before;
  }

  revive() {
    if (!this.downed) return false;
    this.state = PLAYER_STATE.ALIVE;
    this.health = PLAYER.downedHealth;
    this.downedTimer = 0;
    this.reviveProgress = 0;
    this.invulnerable = 1.5;
    return true;
  }

  kill() {
    this.state = PLAYER_STATE.DEAD;
    this.health = 0;
    this.stats.deaths++;
  }

  respawn(x, y) {
    this.state = PLAYER_STATE.ALIVE;
    this.health = this.maxHealth;
    this.stamina = this.maxStamina;
    this.energy = this.maxEnergy;
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.invulnerable = 2;
    this.downedTimer = 0;
  }

  /* ---------------- abilities ---------------- */

  /**
   * Attempt to activate an ability. Pure state change on the player; any world
   * effect (EMP pulse, scan reveal) is returned for Match to apply.
   */
  activateAbility(id) {
    const def = ABILITIES[id];
    if (!def) return { ok: false, reason: 'UNKNOWN' };
    if (!this.hasAbility(id)) return { ok: false, reason: 'LOCKED' };
    if (!this.alive) return { ok: false, reason: 'NOT_ALIVE' };
    if ((this.cooldowns[id] || 0) > 0) return { ok: false, reason: 'COOLDOWN', remaining: this.cooldowns[id] };
    if (this.energy < def.energy) return { ok: false, reason: 'NO_ENERGY', need: def.energy };
    if (this.effects.EMP_SELF > 0) return { ok: false, reason: 'DISABLED' };
    if (this.effects.ABILITIES_LOCKED > 0) return { ok: false, reason: 'DISABLED' };

    this.energy -= def.energy;
    this.cooldowns[id] = def.cooldown;
    if (def.duration > 0) this.effects[id] = def.duration;

    if (id === ABILITY.DASH) {
      const len = Math.hypot(this.dirX || 0, this.dirY || 0);
      if (len > 0.01) { this.dashDirX = this.dirX / len; this.dashDirY = this.dirY / len; }
      else { this.dashDirX = Math.cos(this.facing); this.dashDirY = Math.sin(this.facing); }
      this.dashTime = def.duration;
    }

    return { ok: true, ability: id, def, x: this.x, y: this.y };
  }

  /* ---------------- per-frame simulation ---------------- */

  /**
   * @param {object} input   see emptyInput()
   * @param {number} dt      seconds
   * @param {World}  world
   */
  update(input, dt, world) {
    this.lastInputSeq = input.seq || this.lastInputSeq;

    for (const key of Object.keys(this.cooldowns)) {
      this.cooldowns[key] = Math.max(0, this.cooldowns[key] - dt);
      if (this.cooldowns[key] === 0) delete this.cooldowns[key];
    }
    for (const key of Object.keys(this.effects)) {
      this.effects[key] = Math.max(0, this.effects[key] - dt);
      if (this.effects[key] === 0) delete this.effects[key];
    }
    if (this.invulnerable > 0) this.invulnerable -= dt;
    if (this.hitFlash > 0) this.hitFlash -= dt;
    if (this.attackCooldown > 0) this.attackCooldown -= dt;
    if (this.staminaLockout > 0) this.staminaLockout -= dt;

    if (this.state === PLAYER_STATE.DOWNED) {
      this.downedTimer -= dt;
      this.moving = false;
      this.noiseRadius = 0;
      if (this.downedTimer <= 0) this.kill();
      return;
    }
    if (!this.alive) { this.moving = false; return; }

    this.stats.timeAlive += dt;

    /* --- direction --- */
    let dx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let dy = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    const len = Math.hypot(dx, dy);
    if (len > 0) { dx /= len; dy /= len; }
    this.dirX = dx;
    this.dirY = dy;
    this.moving = len > 0;
    if (this.moving) this.facing = Math.atan2(dy, dx);

    /* --- sprint & stamina --- */
    const wantsSprint = !!input.sprint && this.moving && this.stamina > 0 && this.staminaLockout <= 0;
    let speed = PLAYER.speed * this.speedMultiplier;
    if (wantsSprint) {
      speed *= PLAYER.sprintMultiplier;
      this.stamina = Math.max(0, this.stamina - PLAYER.staminaDrain * dt);
      if (this.stamina === 0) this.staminaLockout = 1.2;
      this.sprintHeld = true;
    } else {
      if (this.sprintHeld) { this.sprintHeld = false; this.staminaRegenDelay = PLAYER.staminaRegenDelay; }
      if ((this.staminaRegenDelay || 0) > 0) this.staminaRegenDelay -= dt;
      else this.stamina = Math.min(this.maxStamina, this.stamina + PLAYER.staminaRegen * dt);
    }
    this.energy = Math.min(this.maxEnergy, this.energy + PLAYER.energyRegen * dt);

    /* --- dash overrides normal movement --- */
    let moveX;
    let moveY;
    if (this.dashTime > 0) {
      this.dashTime -= dt;
      const power = ABILITIES[ABILITY.DASH].power;
      moveX = this.dashDirX * power * dt;
      moveY = this.dashDirY * power * dt;
    } else {
      moveX = dx * speed * dt;
      moveY = dy * speed * dt;
    }

    const before = { x: this.x, y: this.y };
    world.moveCircle(this, moveX, moveY);
    this.stats.distance += dist(before.x, before.y, this.x, this.y);
    this.vx = (this.x - before.x) / Math.max(dt, 0.0001);
    this.vy = (this.y - before.y) / Math.max(dt, 0.0001);

    /* --- noise the AI can hear --- */
    if (this.dashTime > 0) this.noiseRadius = PLAYER.noiseSprint * 1.2;
    else if (wantsSprint) this.noiseRadius = PLAYER.noiseSprint;
    else if (this.moving) this.noiseRadius = PLAYER.noiseWalk;
    else this.noiseRadius = 0;
    if (this.isEffectActive(ABILITY.STEALTH)) this.noiseRadius *= 0.3;

    /* --- environmental hazards --- */
    const tile = world.tileAtPixel(this.x, this.y);
    if (tile === TILE.HAZARD) this.takeDamageOverTime(PLAYER.hazardDamage * dt);
  }

  /** Hazards bypass the i-frames that protect against enemy hits. */
  takeDamageOverTime(amount) {
    if (!this.alive) return;
    this.health -= amount;
    this.stats.damageTaken += amount;
    if (this.health <= 0) {
      this.health = 0;
      this.state = PLAYER_STATE.DOWNED;
      this.downedTimer = PLAYER.downedDuration;
    }
  }

  /* ---------------- networking ---------------- */

  /**
   * Compact wire form. Numbers are rounded - a tenth of a pixel is not gameplay.
   *
   * Identity (name, class, max health, level) never changes during a match, and
   * inventory changes a few times a minute. Resending them 15x a second was
   * about a third of every packet, so they only ride along on keyframes or when
   * the inventory actually moved. `applySnapshot` treats every one of these as
   * optional, so a lean frame is always safe to apply.
   */
  serialize(full = false) {
    const invSignature = JSON.stringify(this.inventory);
    const invChanged = invSignature !== this._lastInvSignature;
    if (invChanged) this._lastInvSignature = invSignature;

    const data = {
      i: this.id,
      x: Math.round(this.x * 10) / 10,
      y: Math.round(this.y * 10) / 10,
      f: Math.round(this.facing * 100) / 100,
      h: Math.round(this.health),
      st: Math.round(this.stamina),
      en: Math.round(this.energy),
      s: this.state,
      mv: this.moving ? 1 : 0,
      seq: this.lastInputSeq
    };

    // Only send these when they are actually doing something.
    if (this.downedTimer > 0) data.dt = Math.round(this.downedTimer * 10) / 10;
    if (this.reviveProgress > 0) data.rp = Math.round(this.reviveProgress * 100) / 100;
    const effects = Object.keys(this.effects);
    if (effects.length) data.ef = effects;

    if (full || invChanged) data.inv = { ...this.inventory };
    if (full) {
      data.n = this.name;
      data.c = this.classId;
      data.mh = this.maxHealth;
      data.lvl = this.level;
    }
    return data;
  }

  applySnapshot(data, { authoritative = false } = {}) {
    this.name = data.n ?? this.name;
    this.classId = data.c ?? this.classId;
    if (authoritative || !this.isLocal) {
      this.x = data.x;
      this.y = data.y;
    }
    this.facing = data.f ?? this.facing;
    this.health = data.h ?? this.health;
    this.maxHealth = data.mh ?? this.maxHealth;
    this.stamina = data.st ?? this.stamina;
    this.energy = data.en ?? this.energy;
    this.state = data.s ?? this.state;
    this.moving = !!data.mv;
    this.level = data.lvl ?? this.level;
    // Absent fields mean "unchanged", not "zero" - lean frames omit anything idle.
    this.downedTimer = data.dt ?? (this.downed ? this.downedTimer : 0);
    this.reviveProgress = data.rp ?? 0;
    if (data.inv) this.inventory = { ...data.inv };
    const next = Object.create(null);
    for (const e of data.ef || []) next[e] = this.effects[e] || 1;
    this.effects = next;
  }

  static pixelSpawn(map) {
    return {
      x: map.spawn.x * TILE_SIZE + TILE_SIZE / 2,
      y: map.spawn.y * TILE_SIZE + TILE_SIZE / 2
    };
  }
}
