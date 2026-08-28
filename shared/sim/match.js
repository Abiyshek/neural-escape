/**
 * shared/sim/match.js
 * The match orchestrator - the single core every game mode runs on.
 * Client uses it for local modes and prediction; server uses it authoritatively.
 */

import {
  ABILITY, ALERT, DIFFICULTY, DOOR_TYPE, ENEMY_TYPE, FACILITY_EVENT, GAME_MODE,
  GAME_STATE, ITEM, OBJECT_TYPE, PLAYER_STATE, PUZZLE_TYPE, TILE
} from '../constants.js';
import {
  ABILITIES, BOSS, DIFFICULTY_SETTINGS, ENEMIES, MAPGEN, PLAYER, PROGRESSION,
  PUZZLE_CONFIG, PVP, SCORE, TILE_SIZE, TIMERS
} from '../gameConfig.js';
import { EVT } from '../messages.js';
import { generateMap } from '../mapgen.js';
import { RNG } from '../rng.js';
import { clamp, dist } from '../utils.js';
import { AlertSystem } from './alert.js';
import { BossController } from './boss.js';
import { Enemy } from './enemy.js';
import { NexusDirector } from './nexus.js';
import { buildObjectives } from './objectives.js';
import { Player, emptyInput } from './player.js';
import { createPuzzle } from './puzzles.js';
import { World } from './world.js';

const MODE_LIMITS = {
  [GAME_MODE.PVP]: TIMERS.pvpMatchLimit,
  [GAME_MODE.CO_OP]: TIMERS.coopMatchLimit,
  [GAME_MODE.AI_HUNTER]: TIMERS.aiHunterLimit,
  [GAME_MODE.DAILY_CHALLENGE]: TIMERS.dailyLimit
};

export class Match {
  constructor(opts = {}) {
    this.mode = opts.mode || GAME_MODE.SINGLE_PLAYER;
    this.difficulty = opts.difficulty || DIFFICULTY.NORMAL;
    this.settings = DIFFICULTY_SETTINGS[this.difficulty] || DIFFICULTY_SETTINGS.NORMAL;
    this.seed = String(opts.seed ?? Date.now());
    this.authority = opts.authority !== false;   // false on a networked client
    this.rng = new RNG(`${this.seed}:match`);

    this.mapConfig = opts.mapConfig || MAPGEN.levels[0];
    this.levelIndex = opts.levelIndex ?? 0;

    const keyFragments = this.mode === GAME_MODE.PVP ? PVP.escapeKeyFragments + 2 : 0;
    this.map = generateMap(this.mapConfig, this.seed, {
      coop: this.mode === GAME_MODE.CO_OP,
      playerCount: (opts.players || []).length || 1,
      difficultyMul: this.settings.enemyCountMul,
      keyFragments
    });
    this.world = new World(this.map);

    /** @type {Map<string, Player>} */
    this.players = new Map();
    /** @type {Map<string, object>} */
    this.inputs = new Map();
    /** @type {Enemy[]} */
    this.enemies = [];
    /** @type {object[]} drained by the host each frame */
    this.events = [];

    this.time = 0;
    this.timeLimit = MODE_LIMITS[this.mode] || 0;
    this.state = GAME_STATE.PLAYING;
    this.result = null;
    this.eventTimer = 25;
    this.enemyIdCounter = 0;
    this.puzzles = new Map();          // objectId -> puzzle instance
    this.escapeOrder = [];

    for (const def of opts.players || []) this.addPlayer(def);

    this.alert = new AlertSystem({
      difficultyMul: this.settings.detectionMul,
      onChange: (level, prev) => this._onAlertChange(level, prev)
    });

    this.nexus = new NexusDirector({
      seed: `${this.seed}:nexus`,
      difficulty: this.difficulty,
      enabled: opts.nexusEnabled !== false,
      fullControl: this.mode === GAME_MODE.AI_HUNTER,
      onTaunt: (line, pool) => this.emit(EVT.TOAST, { kind: 'nexus', line, pool }),
      onSpawnEnemy: (type, spot) => this.spawnEnemy(type, spot, { adaptive: true }),
      onPlaceTrap: (x, y) => {
        this.world.addTrap(x, y, 'nexus', PVP.trapDamage);
        this.emit(EVT.FACILITY_EVENT, { event: 'TRAP', x, y });
      },
      onLockdown: (player) => this._lockdownNear(player),
      onEffect: (player, effect, duration) => { player.effects[effect] = duration; }
    });

    this.boss = null;
    if (this.map.boss) {
      this.boss = new BossController({
        seed: `${this.seed}:boss`,
        onSpawnWave: (type, count) => this._spawnBossWave(type, count),
        onLockSection: () => this._lockdownNear(this.anyPlayer()),
        onSuppress: (d) => { for (const p of this.alivePlayers()) p.effects.ABILITIES_LOCKED = d; },
        onPhase: (phase, name) => this.emit(EVT.BOSS_PHASE, { phase, name }),
        onCollapse: (t) => this._beginCollapse(t),
        onTaunt: (pool) => this.nexus.announce(pool)
      });
    }

    this.objectives = buildObjectives(this.mode, this.world, this.map, {
      onComplete: (o) => this._onObjectiveComplete(o)
    });

    this.spawnEnemiesFromMap();
    this.nexus.announce('intro');
  }

  /* ---------------- players ---------------- */

  addPlayer(def) {
    const spawn = Player.pixelSpawn(this.map);
    const jitter = this.players.size * 22;
    const player = new Player({
      ...def,
      x: spawn.x + (this.players.size ? Math.cos(this.players.size) * jitter : 0),
      y: spawn.y + (this.players.size ? Math.sin(this.players.size) * jitter : 0),
      startingItems: def.startingItems || this._startingItems()
    });
    const safe = this.world.safePosition(player.x, player.y);
    player.x = safe.x;
    player.y = safe.y;
    this.players.set(player.id, player);
    this.inputs.set(player.id, emptyInput());
    return player;
  }

  removePlayer(id) {
    this.players.delete(id);
    this.inputs.delete(id);
  }

  _startingItems() {
    if (this.mode === GAME_MODE.TRAINING) {
      return { [ITEM.MED_KIT]: 2, [ITEM.ENERGY_CELL]: 2, [ITEM.ACCESS_CARD]: 1 };
    }
    if (this.mode === GAME_MODE.PVP) return { [ITEM.ENERGY_CELL]: 1 };
    return { [ITEM.MED_KIT]: 1 };
  }

  playerList() { return [...this.players.values()]; }
  alivePlayers() { return this.playerList().filter(p => p.alive); }
  activePlayers() { return this.playerList().filter(p => p.active); }
  anyPlayer() { return this.alivePlayers()[0] || this.playerList()[0] || null; }
  localPlayer(id) { return this.players.get(id); }

  setInput(playerId, input) {
    const existing = this.inputs.get(playerId);
    if (!existing) return;
    this.inputs.set(playerId, { ...existing, ...input });
  }

  emit(type, data = {}) { this.events.push({ type, ...data, t: this.time }); }
  drainEvents() { const e = this.events; this.events = []; return e; }

  /* ---------------- enemies ---------------- */

  spawnEnemiesFromMap() {
    for (const spawn of this.map.enemies) {
      this.spawnEnemy(spawn.type, spawn, { fromMap: true, id: spawn.id });
    }
  }

  spawnEnemy(type, spot, opts = {}) {
    if (!spot) return null;
    const enemy = new Enemy({
      id: opts.id || `e${this.enemyIdCounter++}_${type}`,
      type,
      x: spot.x * TILE_SIZE + TILE_SIZE / 2,
      y: spot.y * TILE_SIZE + TILE_SIZE / 2,
      facing: spot.facing || 0,
      patrol: spot.patrol || [{ x: spot.x, y: spot.y }],
      speedMul: this.settings.enemySpeedMul,
      damageMul: this.settings.enemyDamageMul,
      detectionMul: this.settings.detectionMul,
      spawnedByNexus: !!opts.adaptive
    });
    const safe = this.world.safePosition(enemy.x, enemy.y);
    enemy.x = safe.x;
    enemy.y = safe.y;
    this.enemies.push(enemy);
    if (!opts.fromMap) this.emit(EVT.ENEMY_SPAWN, { id: enemy.id, type, x: enemy.x, y: enemy.y });
    return enemy;
  }

  _spawnBossWave(type, count) {
    const room = this.map.rooms.find(r => r.id === this.map.bossRoomId) || this.map.rooms[0];
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const tx = clamp(Math.round(room.cx + Math.cos(angle) * 5), 1, this.map.w - 2);
      const ty = clamp(Math.round(room.cy + Math.sin(angle) * 5), 1, this.map.h - 2);
      this.spawnEnemy(type, { x: tx, y: ty, patrol: [{ x: room.cx, y: room.cy }] });
    }
  }

  /* ---------------- main loop ---------------- */

  update(dt) {
    if (this.state !== GAME_STATE.PLAYING) return;
    dt = Math.min(dt, 0.1);            // never let a stall teleport the world
    this.time += dt;
    this.world.beginTick();
    this.world.update(dt);

    for (const player of this.players.values()) {
      const input = this.inputs.get(player.id) || emptyInput();
      const wasDowned = player.downed;
      const wasDead = !player.active;
      player.update(input, dt, this.world);

      if (player.effects.STAMINA_DRAIN > 0 && player.alive) {
        player.stamina = Math.max(0, player.stamina - 6 * dt);
      }
      if (player.moving) this.objectives.bump('moved', 0);
      if (!wasDowned && player.downed) this._onPlayerDowned(player);
      if (!wasDead && !player.active) this._onPlayerDied(player);

      this._updateInteraction(player, input, dt);
      this._checkTraps(player);
      this._checkExit(player);
    }

    if (this.authority) this._updateEnemies(dt);
    else for (const e of this.enemies) if (e.hitFlash > 0) e.hitFlash -= dt;

    const seen = this.enemies.some(e => e.state === 'CHASE' || e.state === 'ATTACK');
    this.alert.update(dt, { anyPlayerSeen: seen, now: this.time });

    if (this.authority) {
      this.nexus.update(dt, {
        players: this.playerList(), world: this.world, map: this.map,
        alert: this.alert, now: this.time
      });
      if (this.boss) this.boss.update(dt, { players: this.playerList(), world: this.world, map: this.map });
      this._updateCameras(dt);
      this._updateFacilityEvents(dt);
    }

    for (const puzzle of this.puzzles.values()) puzzle.update(dt);

    this._checkEndConditions(dt);
  }

  _updateEnemies(dt) {
    const players = this.activePlayers();
    const ctx = {
      alertLevel: this.alert.level,
      sharedTarget: this.alert.sharedTarget,
      now: this.time,
      onDetect: (enemy, player) => this._onDetect(enemy, player),
      onAttack: (enemy, player, dmg) => this._onEnemyAttack(enemy, player, dmg)
    };
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (enemy.dead) {
        this.emit(EVT.ENEMY_DIED, { id: enemy.id, x: enemy.x, y: enemy.y });
        this.enemies.splice(i, 1);
        continue;
      }
      enemy.update(dt, this.world, players, ctx);
    }
  }

  /** Cameras are a second pair of eyes feeding the alert system. */
  _updateCameras(dt) {
    if (this.world.cameras.length === 0) return;
    for (const cam of this.world.cameras) {
      if (cam.reportCooldown > 0) cam.reportCooldown -= dt;
      if (cam.disabled) { cam.contact = false; continue; }
      const cx = cam.x * TILE_SIZE + TILE_SIZE / 2;
      const cy = cam.y * TILE_SIZE + TILE_SIZE / 2;
      let sawSomeone = false;

      for (const player of this.activePlayers()) {
        const d = dist(cx, cy, player.x, player.y);
        if (d > cam.range * player.detectionMultiplier) continue;
        const toPlayer = Math.atan2(player.y - cy, player.x - cx);
        let delta = Math.abs(toPlayer - cam.angle);
        while (delta > Math.PI) delta = Math.abs(delta - Math.PI * 2);
        if (delta > (cam.fov * Math.PI) / 360) continue;
        if (!this.world.canSee(cx, cy, player.x, player.y)) continue;

        sawSomeone = true;
        // A camera reports a *contact*, not a frame. Re-entering the arc is a
        // new contact; staying in it re-reports slowly rather than every tick.
        if (!cam.contact || cam.reportCooldown <= 0) {
          this.alert.reportSighting(player, this.time);
          if (!cam.contact) player.stats.detections++;
          cam.reportCooldown = 3;
          this.emit(EVT.ALERT_CHANGE, { level: this.alert.level, source: 'camera', x: cx, y: cy });
        }
        break;
      }
      cam.contact = sawSomeone;
    }
  }

  _onDetect(enemy, player) {
    this.alert.reportSighting(player, this.time);
    this.nexus.reportEncounter();
    player.stats.detections++;
    if (player.stats.detections === 1) this.nexus.speak('firstDetection');
    this.emit(EVT.ENEMY_STATE, { id: enemy.id, state: enemy.state, detected: player.id });
  }

  _onEnemyAttack(enemy, player, damage) {
    const dealt = player.takeDamage(damage, enemy.id);
    if (dealt > 0) this.emit(EVT.PLAYER_DAMAGED, { id: player.id, amount: dealt, from: enemy.id });
  }

  _onPlayerDowned(player) {
    this.emit(EVT.PLAYER_DOWNED, { id: player.id, x: player.x, y: player.y });
    this.nexus.speak('playerDowned');
  }

  _onPlayerDied(player) {
    this.nexus.reportDeath();
    this.emit(EVT.PLAYER_DIED, { id: player.id, x: player.x, y: player.y });
  }

  _onAlertChange(level, prev) {
    this.emit(EVT.ALERT_CHANGE, { level, prev });
    if (level === ALERT.BLACKOUT) {
      this.world.blackout = 8;
      this.nexus.speak('blackout');
    }
  }

  /* ---------------- interaction ---------------- */

  _updateInteraction(player, input, dt) {
    if (!player.alive) { player.interactTarget = null; player.hackingTarget = null; return; }

    const found = this.world.findInteractable(player.x, player.y, PLAYER.interactRange);
    const revive = this._findReviveTarget(player);
    player.interactTarget = revive
      ? { kind: 'revive', target: revive, dist: dist(player.x, player.y, revive.x, revive.y) }
      : found;

    const held = !!input.interact;
    const rising = held && !player._interactWasHeld;
    player._interactWasHeld = held;

    if (!held) {
      if (player.hackingTarget) {
        player.hackingTarget = null;
        player.hackProgress = 0;
      }
      this._cancelRevive(player);
      return;
    }

    if (revive) { this._progressRevive(player, revive, dt); return; }
    if (!found) return;

    if (found.kind === 'door') {
      const door = found.target;
      if (door.type === DOOR_TYPE.SECURITY && door.locked) {
        this._progressHack(player, door, dt, door.hackTier);
        return;
      }
      if (rising) this._tryDoor(player, door);
      return;
    }

    const obj = found.target;
    switch (obj.type) {
      case OBJECT_TYPE.LOOT:
        if (rising) this._takeLoot(player, obj);
        break;
      case OBJECT_TYPE.GENERATOR:
        this._progressHack(player, obj, dt, 1);
        break;
      case OBJECT_TYPE.TERMINAL:
      case OBJECT_TYPE.CORE:
        if (rising) this._requestPuzzle(player, obj);
        break;
      default: break;
    }
  }

  _tryDoor(player, door) {
    const nearby = this.activePlayers().filter(
      p => dist(p.x, p.y, door.x * TILE_SIZE, door.y * TILE_SIZE) < 90
    ).length;
    const result = this.world.tryOpenDoor(door, {
      now: this.time,
      nearbyPlayers: nearby,
      consumeAccessCard: () => player.removeItem(ITEM.ACCESS_CARD, 1)
    });
    if (result.ok && result.opened) {
      this.emit(EVT.DOOR_STATE, { id: door.id, open: true, by: player.id });
      this.world.emitNoise(door.x * TILE_SIZE, door.y * TILE_SIZE, 120, 'door');
    } else if (!result.ok) {
      this.emit(EVT.TOAST, { kind: 'error', reason: result.reason, need: result.need, to: player.id });
    }
    return result;
  }

  /** Timed hold-to-hack for security doors and generators. */
  _progressHack(player, target, dt, tier = 0) {
    if (player.hackingTarget && player.hackingTarget !== target) player.hackProgress = 0;
    player.hackingTarget = target;
    const duration = PUZZLE_CONFIG.hackTimePerTier[clamp(tier, 0, 3)] / player.hackSpeed;
    player.hackProgress = clamp(player.hackProgress + dt / duration, 0, 1);
    target.hackProgress = player.hackProgress;

    if (player.hackProgress < 1) return;

    player.hackProgress = 0;
    player.hackingTarget = null;
    target.hackProgress = 0;

    if (target.type === OBJECT_TYPE.GENERATOR) {
      this.world.setGeneratorOnline(target.id);
      const p = this.world.generatorProgress();
      this.objectives.set('generators', p.online);
      this.emit(EVT.OBJECTIVE, { id: 'power', value: p.online, target: p.total });
      this.emit(EVT.TOAST, { kind: 'good', text: `GENERATOR ONLINE ${p.online}/${p.total}` });
    } else {
      // Security door
      target.hackProgress = 1;
      this.world.tryOpenDoor(target, { now: this.time });
      this.emit(EVT.DOOR_STATE, { id: target.id, open: true, by: player.id, hacked: true });
    }
    this.alert.reportHack();
    this.nexus.reportHack();
  }

  /* ---------------- puzzles ---------------- */

  /** Host asks for a puzzle; the client renders it and reports the result back. */
  _requestPuzzle(player, obj) {
    if (obj.hacked) return null;
    let puzzle = this.puzzles.get(obj.id);
    if (!puzzle) {
      const type = obj.type === OBJECT_TYPE.CORE
        ? PUZZLE_TYPE.CIRCUIT
        : (PUZZLE_TYPE[obj.puzzle] || PUZZLE_TYPE.TERMINAL);
      const difficulty = clamp((obj.tier || 0) + this._difficultyOffset(), 0, 4);
      puzzle = createPuzzle(type, `${this.seed}:${obj.id}`, difficulty);
      puzzle.objectId = obj.id;
      puzzle.startedAt = this.time;
      this.puzzles.set(obj.id, puzzle);
    }
    this.emit(EVT.PUZZLE_STATE, { objectId: obj.id, open: true, by: player.id, puzzle: puzzle.serialize() });
    return puzzle;
  }

  _difficultyOffset() {
    return { EASY: -1, NORMAL: 0, HARD: 1, NIGHTMARE: 2 }[this.difficulty] || 0;
  }

  getPuzzle(objectId) { return this.puzzles.get(objectId) || null; }

  /** Feed player input into an open puzzle. */
  puzzleInput(playerId, objectId, action) {
    const puzzle = this.puzzles.get(objectId);
    if (!puzzle || puzzle.solved) return { ok: false };
    const player = this.players.get(playerId);
    if (!player) return { ok: false };
    const obj = this.world.objects.get(objectId);
    // Server-side sanity: you must actually be standing at the terminal.
    if (obj) {
      const p = this.world.objectPixel(obj);
      if (dist(player.x, player.y, p.x, p.y) > PLAYER.interactRange * 2) {
        return { ok: false, reason: 'TOO_FAR' };
      }
    }
    const result = puzzle.input({ ...action, playerId });
    if (puzzle.solved) this.completePuzzle(playerId, objectId);
    return result;
  }

  completePuzzle(playerId, objectId) {
    const obj = this.world.objects.get(objectId);
    const player = this.players.get(playerId);
    if (!obj || obj.hacked) return false;
    obj.hacked = true;
    if (player) player.stats.puzzlesSolved++;
    this.alert.reportHack();
    this.nexus.reportHack();

    if (obj.type === OBJECT_TYPE.CORE) {
      this.objectives.bump('coreHacks');
      if (this.boss) {
        if (!this.boss.started) this.boss.start(this._spawnBoss());
        this.boss.registerCoreHack();
      }
      obj.hacked = false;              // the core can be breached repeatedly
      this.puzzles.delete(objectId);
    } else {
      this.objectives.bump('hacked');
    }
    this.emit(EVT.PUZZLE_STATE, { objectId, solved: true, by: playerId });
    this.emit(EVT.TOAST, { kind: 'good', text: 'TERMINAL BREACHED' });
    return true;
  }

  _spawnBoss() {
    const room = this.map.rooms.find(r => r.id === this.map.bossRoomId) || this.map.rooms[0];
    const enemy = this.spawnEnemy(ENEMY_TYPE.NEXUS_PRIME, {
      x: room.cx, y: room.cy, patrol: [{ x: room.cx, y: room.cy }]
    });
    return enemy;
  }

  /* ---------------- loot, items, abilities ---------------- */

  _takeLoot(player, obj) {
    if (obj.looted) return;
    obj.looted = true;
    for (const entry of obj.contents || []) {
      const added = player.addItem(entry.item, entry.count);
      if (added > 0) this.emit(EVT.ITEM_TAKEN, { id: obj.id, item: entry.item, count: added, by: player.id });
      if (entry.item === ITEM.DATA_CHIP) this.objectives.bump('chips', added);
      if (entry.item === ITEM.KEY_FRAGMENT) this.objectives.bump('fragments', added);
    }
    this.objectives.bump('items');
    this.emit(EVT.TOAST, { kind: 'item', text: 'ACQUIRED', to: player.id });
  }

  useItem(playerId, item) {
    const player = this.players.get(playerId);
    if (!player) return { ok: false };
    const result = player.useItem(item);
    if (result.ok && result.effect === 'EMP') {
      this._empPulse(player.x, player.y, result.radius, result.duration);
    }
    if (result.ok) this.emit(EVT.ABILITY_USED, { id: playerId, item, effect: result.effect });
    return result;
  }

  useAbility(playerId, abilityId) {
    const player = this.players.get(playerId);
    if (!player) return { ok: false };
    const result = player.activateAbility(abilityId);
    if (!result.ok) return result;

    this.objectives.bump('abilities');
    switch (abilityId) {
      case ABILITY.EMP:
        this._empPulse(player.x, player.y, ABILITIES[ABILITY.EMP].radius, ABILITIES[ABILITY.EMP].duration);
        break;
      case ABILITY.SCAN:
        this.emit(EVT.ABILITY_USED, {
          id: playerId, ability: abilityId,
          reveal: this._scanReveal(player, ABILITIES[ABILITY.SCAN].radius)
        });
        break;
      case ABILITY.REPAIR: {
        const radius = ABILITIES[ABILITY.REPAIR].radius;
        for (const other of this.activePlayers()) {
          if (other.id === playerId) continue;
          if (dist(player.x, player.y, other.x, other.y) < radius) other.heal(35);
        }
        for (const cam of this.world.cameras) cam.disabled = false;
        break;
      }
      case ABILITY.DASH:
        this.world.emitNoise(player.x, player.y, PLAYER.noiseSprint, 'dash');
        break;
      default: break;
    }
    this.emit(EVT.ABILITY_USED, { id: playerId, ability: abilityId, x: player.x, y: player.y });
    return result;
  }

  _empPulse(x, y, radius, duration) {
    for (const enemy of this.enemies) {
      if (dist(x, y, enemy.x, enemy.y) < radius) enemy.disable(duration);
    }
    for (const cam of this.world.cameras) {
      if (dist(x, y, cam.x * TILE_SIZE, cam.y * TILE_SIZE) < radius) {
        cam.disabled = true;
        cam.disabledFor = duration;
      }
    }
    this.emit(EVT.FACILITY_EVENT, { event: 'EMP', x, y, radius });
  }

  _scanReveal(player, radius) {
    const reveal = { enemies: [], objects: [] };
    for (const e of this.enemies) {
      if (dist(player.x, player.y, e.x, e.y) < radius) reveal.enemies.push(e.id);
    }
    for (const obj of this.world.objects.values()) {
      if (obj.looted) continue;
      const p = this.world.objectPixel(obj);
      if (dist(player.x, player.y, p.x, p.y) < radius) reveal.objects.push(obj.id);
    }
    return reveal;
  }

  attack(playerId) {
    const player = this.players.get(playerId);
    if (!player || !player.alive || player.attackCooldown > 0) return { ok: false };
    player.attackCooldown = PLAYER.meleeCooldown;
    let hit = null;
    for (const enemy of this.enemies) {
      const d = dist(player.x, player.y, enemy.x, enemy.y);
      if (d > PLAYER.meleeRange + enemy.radius) continue;
      const angle = Math.atan2(enemy.y - player.y, enemy.x - player.x);
      let delta = Math.abs(angle - player.facing);
      while (delta > Math.PI) delta = Math.abs(delta - Math.PI * 2);
      if (delta > Math.PI / 2) continue;
      hit = enemy;
      break;
    }
    this.world.emitNoise(player.x, player.y, 140, 'melee');
    if (!hit) return { ok: true, hit: false };

    if (hit.type === ENEMY_TYPE.NEXUS_PRIME && this.boss) {
      const dealt = this.boss.damage(PLAYER.meleeDamage);
      return { ok: true, hit: true, boss: true, dealt };
    }
    hit.takeDamage(PLAYER.meleeDamage, playerId);
    player.stats.damageDealt += PLAYER.meleeDamage;
    if (hit.dead) {
      player.stats.kills++;
      this.nexus.reportKill();
      this.alert.reportKill();
      this.emit(EVT.ENEMY_DIED, { id: hit.id, x: hit.x, y: hit.y, by: playerId });
    }
    return { ok: true, hit: true, target: hit.id };
  }

  /* ---------------- revive ---------------- */

  _findReviveTarget(player) {
    if (!player.alive) return null;
    for (const other of this.players.values()) {
      if (other.id === player.id || !other.downed) continue;
      if (dist(player.x, player.y, other.x, other.y) < PLAYER.reviveRange) return other;
    }
    return null;
  }

  _progressRevive(player, target, dt) {
    target.reviveProgress = clamp(target.reviveProgress + dt / PLAYER.reviveTime, 0, 1);
    target._beingRevivedBy = player.id;
    if (target.reviveProgress < 1) return;
    target.revive();
    player.stats.revives++;
    this.objectives.bump('revives');
    this.emit(EVT.PLAYER_REVIVED, { id: target.id, by: player.id });
    this.emit(EVT.TOAST, { kind: 'good', text: `${target.name} REACTIVATED` });
  }

  _cancelRevive(player) {
    for (const other of this.players.values()) {
      if (other._beingRevivedBy === player.id && other.downed) {
        other.reviveProgress = Math.max(0, other.reviveProgress - 0.02);
        other._beingRevivedBy = null;
      }
    }
  }

  /* ---------------- PvP sabotage ---------------- */

  sabotage(playerId, kind) {
    if (this.mode !== GAME_MODE.PVP) return { ok: false, reason: 'WRONG_MODE' };
    const player = this.players.get(playerId);
    if (!player || !player.alive) return { ok: false };
    if (!player.hasItem(ITEM.ENERGY_CELL, PVP.sabotageCost)) return { ok: false, reason: 'NO_CELLS' };

    const rivals = this.alivePlayers().filter(p => p.id !== playerId);
    if (rivals.length === 0) return { ok: false, reason: 'NO_TARGET' };
    player.removeItem(ITEM.ENERGY_CELL, PVP.sabotageCost);
    const target = rivals[Math.floor(this.rng.next() * rivals.length)];

    switch (kind) {
      case 'LOCK': {
        // Slam the nearest door in front of the rival.
        let nearest = null;
        let bestDist = Infinity;
        for (const door of this.world.doorsById.values()) {
          const d = dist(target.x, target.y, door.x * TILE_SIZE, door.y * TILE_SIZE);
          if (d < bestDist) { bestDist = d; nearest = door; }
        }
        if (nearest) this.world.lockDoor(nearest, this.time + PVP.lockDoorDuration);
        break;
      }
      case 'REVEAL':
        target.effects.REVEALED = PVP.revealDuration;
        break;
      case 'TRAP':
        this.world.addTrap(target.x, target.y, playerId, PVP.trapDamage);
        break;
      case 'ALERT':
        this.alert.reportSighting(target, this.time);
        this.alert.addHeat(30, 'sabotage');
        break;
      default:
        return { ok: false, reason: 'UNKNOWN' };
    }
    this.emit(EVT.SABOTAGE, { by: playerId, kind, target: target.id });
    return { ok: true, kind, target: target.id };
  }

  _checkTraps(player) {
    if (!player.alive) return;
    for (const trap of this.world.traps) {
      if (!trap.armed || trap.ownerId === player.id) continue;
      if (dist(player.x, player.y, trap.x, trap.y) > 26) continue;
      trap.armed = false;
      trap.ttl = 0;
      player.takeDamage(trap.damage, 'trap');
      player.effects.SLOWED = 2.5;
      this.emit(EVT.PLAYER_DAMAGED, { id: player.id, amount: trap.damage, from: 'trap' });
    }
  }

  /* ---------------- facility events ---------------- */

  _updateFacilityEvents(dt) {
    this.eventTimer -= dt;
    if (this.eventTimer > 0) return;
    this.eventTimer = (34 + this.rng.range(-8, 14)) * this.settings.eventIntervalMul;

    const pool = [
      FACILITY_EVENT.ALARM, FACILITY_EVENT.SECURITY_SWEEP, FACILITY_EVENT.AI_MESSAGE,
      FACILITY_EVENT.EMERGENCY_LIGHTS, FACILITY_EVENT.POWER_FAILURE
    ];
    if (this.alert.level >= ALERT.ORANGE) pool.push(FACILITY_EVENT.LOCKDOWN, FACILITY_EVENT.REINFORCEMENT);
    const event = this.rng.pick(pool);

    switch (event) {
      case FACILITY_EVENT.ALARM: this.alert.addHeat(18, 'alarm'); break;
      case FACILITY_EVENT.POWER_FAILURE: this.world.blackout = 7; break;
      case FACILITY_EVENT.LOCKDOWN: this._lockdownNear(this.anyPlayer()); break;
      case FACILITY_EVENT.REINFORCEMENT: {
        const p = this.anyPlayer();
        if (p) this.spawnEnemy(ENEMY_TYPE.GUARDIAN, this.nexus._spawnPointNear(p, this.world, this.map, 16));
        break;
      }
      case FACILITY_EVENT.SECURITY_SWEEP: {
        const p = this.anyPlayer();
        if (p) this.alert.sharedTarget = { x: p.x, y: p.y, t: this.time, id: p.id };
        break;
      }
      case FACILITY_EVENT.AI_MESSAGE: this.nexus.speak('lostPlayer', 0.8); break;
      default: break;
    }
    this.emit(EVT.FACILITY_EVENT, { event });
  }

  _lockdownNear(player) {
    if (!player) return;
    let locked = 0;
    for (const door of this.world.doorsById.values()) {
      if (locked >= 3) break;
      const d = dist(player.x, player.y, door.x * TILE_SIZE, door.y * TILE_SIZE);
      if (d > 420 || d < 60) continue;
      this.world.lockDoor(door, this.time + 20);
      this.emit(EVT.DOOR_STATE, { id: door.id, open: false, locked: true });
      locked++;
    }
    if (locked > 0) this.emit(EVT.FACILITY_EVENT, { event: FACILITY_EVENT.LOCKDOWN, count: locked });
  }

  _beginCollapse(duration) {
    this.collapsing = true;
    this.collapseTimer = duration;
    this._activateExit();
    this.emit(EVT.FACILITY_EVENT, { event: FACILITY_EVENT.COLLAPSE, duration });
  }

  /* ---------------- objectives, exit, end ---------------- */

  _onObjectiveComplete(objective) {
    this.emit(EVT.OBJECTIVE, { id: objective.id, complete: true, label: objective.label });
    if (objective.id !== 'escape') {
      this.emit(EVT.TOAST, { kind: 'good', text: `OBJECTIVE: ${objective.label.toUpperCase()}` });
    }
    for (const p of this.activePlayers()) p.stats.objectivesDone++;
    this._refreshExit();
  }

  _refreshExit() {
    const gate = this.objectives.list.filter(o => o.id !== 'escape' && !o.optional);
    const ready = gate.every(o => o.state === 'COMPLETE');
    if (ready) this._activateExit();
  }

  _activateExit() {
    const exit = this.world.objects.get('obj_exit');
    if (!exit || exit.active) return;
    exit.active = true;
    this.emit(EVT.OBJECTIVE, { id: 'exit_open', complete: true });
    this.emit(EVT.TOAST, { kind: 'good', text: 'EXTRACTION LIFT ONLINE' });
    this.nexus.speak('nearExit', 0.9);
  }

  _checkExit(player) {
    if (!player.alive || player.escaped) return;
    const exit = this.world.objects.get('obj_exit');
    if (!exit) return;
    const p = this.world.objectPixel(exit);
    if (dist(player.x, player.y, p.x, p.y) > 34) return;

    if (this.mode === GAME_MODE.PVP && player.countItem(ITEM.KEY_FRAGMENT) < PVP.escapeKeyFragments) {
      this.emit(EVT.TOAST, { kind: 'error', text: 'KEY INCOMPLETE', to: player.id });
      return;
    }
    if (!exit.active) {
      this.emit(EVT.TOAST, { kind: 'error', text: 'LIFT OFFLINE - COMPLETE OBJECTIVES', to: player.id });
      return;
    }

    player.escaped = true;
    player.state = PLAYER_STATE.ESCAPED;
    this.escapeOrder.push(player.id);
    this.objectives.bump('escaped');
    this.emit(EVT.PLAYER_ESCAPED, { id: player.id, place: this.escapeOrder.length, time: this.time });
  }

  _checkEndConditions(dt) {
    if (this.state !== GAME_STATE.PLAYING) return;

    if (this.collapsing) {
      this.collapseTimer -= dt;
      if (this.collapseTimer <= 0) { this._end(false, 'COLLAPSE'); return; }
    }
    if (this.timeLimit > 0 && this.time >= this.timeLimit) {
      const anyEscaped = this.escapeOrder.length > 0;
      this._end(anyEscaped, 'TIME'); return;
    }

    const players = this.playerList();
    if (players.length === 0) return;

    if (this.mode === GAME_MODE.PVP) {
      if (this.escapeOrder.length > 0) { this._end(true, 'ESCAPE'); return; }
      if (players.every(p => !p.active && !p.escaped)) { this._end(false, 'ELIMINATED'); return; }
      return;
    }

    const escaped = players.filter(p => p.escaped).length;
    const gone = players.filter(p => !p.active && !p.escaped).length;
    if (escaped > 0 && escaped + gone >= players.length) { this._end(true, 'ESCAPE'); return; }
    if (gone >= players.length) { this._end(false, 'WIPED'); }
  }

  _end(victory, reason) {
    this.state = victory ? GAME_STATE.VICTORY : GAME_STATE.GAME_OVER;
    this.result = {
      victory, reason, time: this.time, mode: this.mode, difficulty: this.difficulty,
      seed: this.seed, level: this.map.levelId,
      escapeOrder: [...this.escapeOrder],
      players: this.playerList().map(p => ({
        id: p.id, name: p.name, classId: p.classId, escaped: p.escaped,
        stats: { ...p.stats }, score: this.computeScore(p, victory), xp: this.computeXP(p, victory)
      }))
    };
    this.nexus.announce(victory ? 'victory' : 'defeat');
    this.emit(EVT.OBJECTIVE, { id: 'match_end', victory, reason });
  }

  /* ---------------- scoring ---------------- */

  computeScore(player, victory = null) {
    const won = victory === null ? this.state === GAME_STATE.VICTORY : victory;
    const s = player.stats;
    let score = SCORE.base;
    score -= Math.floor(this.time) * SCORE.perSecondPenalty;
    score -= s.deaths * SCORE.perDeathPenalty;
    score -= s.detections * SCORE.perDetectionPenalty;
    score -= Math.floor(s.damageTaken) * SCORE.perDamageTakenPenalty;
    score += s.kills * SCORE.perEnemyKill;
    score += s.itemsCollected * SCORE.perItem;
    score += s.puzzlesSolved * SCORE.perPuzzle;
    score += s.objectivesDone * SCORE.perObjective;
    score += s.revives * SCORE.perRevive;
    if (player.escaped) score += SCORE.escapeBonus;
    if (won && s.detections === 0) score += SCORE.noDetectBonus;
    if (this.mode === GAME_MODE.PVP && this.escapeOrder[0] === player.id) score += 1000;
    return Math.max(0, Math.round(score * this.settings.scoreMul));
  }

  computeXP(player, victory = null) {
    const won = victory === null ? this.state === GAME_STATE.VICTORY : victory;
    const s = player.stats;
    const xp = PROGRESSION.xp;
    let total = 0;
    if (player.escaped) total += xp.escape;
    if (won) total += xp.levelClear;
    total += s.objectivesDone * xp.objective;
    total += s.puzzlesSolved * xp.puzzle;
    total += s.chips * xp.dataChip;
    total += s.revives * xp.revive;
    if (this.boss) total += this.boss.coreHacks * xp.bossPhase;
    if (won && s.detections === 0) total += xp.undetectedBonus;
    return Math.max(10, Math.round(total));
  }

  /* ---------------- networking ---------------- */

  /**
   * @param {boolean} full  Keyframe: include static identity fields. The runner
   *   sends one every couple of seconds so late joiners, reconnects and any
   *   dropped packet self-correct without a separate resync protocol.
   */
  serializeSnapshot(full = false) {
    return {
      t: Math.round(this.time * 100) / 100,
      st: this.state,
      k: full ? 1 : 0,
      players: this.playerList().map(p => p.serialize(full)),
      enemies: this.enemies.map(e => e.serialize(full)),
      world: this.world.serializeState(),
      alert: this.alert.serialize(),
      obj: this.objectives.serialize(),
      boss: this.boss ? this.boss.serialize() : null,
      traps: this.world.traps.map(t => [Math.round(t.x), Math.round(t.y), t.armed ? 1 : 0])
    };
  }

  applySnapshot(snap, localPlayerId) {
    if (!snap) return;
    this.time = snap.t;
    this.state = snap.st;
    this.world.applyState(snap.world);
    this.alert.applySnapshot(snap.alert);
    this.objectives.applySnapshot(snap.obj);
    if (this.boss && snap.boss) this.boss.applySnapshot(snap.boss);

    const seenPlayers = new Set();
    for (const data of snap.players || []) {
      seenPlayers.add(data.i);
      let player = this.players.get(data.i);
      if (!player) {
        // Only a keyframe carries identity; a lean frame for an unknown player
        // gets a placeholder that the next keyframe fills in.
        player = this.addPlayer({
          id: data.i,
          name: data.n || 'OPERATIVE',
          classId: data.c || 'HACKER'
        });
      }
      player.applySnapshot(data, { authoritative: data.i !== localPlayerId });
    }
    for (const id of [...this.players.keys()]) {
      if (!seenPlayers.has(id)) this.removePlayer(id);
    }

    const seenEnemies = new Set();
    for (const data of snap.enemies || []) {
      seenEnemies.add(data.i);
      let enemy = this.enemies.find(e => e.id === data.i);
      if (!enemy) {
        enemy = new Enemy({ id: data.i, type: data.t || 'GUARDIAN', x: data.x, y: data.y });
        this.enemies.push(enemy);
      }
      enemy.applySnapshot(data);
    }
    this.enemies = this.enemies.filter(e => seenEnemies.has(e.id));

    this.world.traps = (snap.traps || []).map(([x, y, armed], i) => ({
      id: `trap_${i}`, x, y, armed: !!armed, ttl: 60, damage: PVP.trapDamage
    }));
  }
}
