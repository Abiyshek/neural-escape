/**
 * client/js/modes/gameController.js
 * Binds the shared simulation to the browser: input in, rendering out.
 *
 * One controller serves every mode. Local modes own the Match and simulate it
 * directly; networked modes run the same Match with `authority:false` for local
 * prediction and let server snapshots correct it. Nothing else in the client
 * needs to know which it is.
 */

import {
  ABILITY, DIFFICULTY, GAME_MODE, GAME_STATE, ITEM, OBJECT_TYPE, PLAYER_STATE
} from '../../../shared/constants.js';
import { ABILITIES, CLASSES, ITEMS, MAPGEN, PLAYER, TILE_SIZE } from '../../../shared/gameConfig.js';
import { EVT } from '../../../shared/messages.js';
import { dailySeed, dailyKey } from '../../../shared/rng.js';
import { Match } from '../../../shared/sim/match.js';
import { clamp, dist } from '../../../shared/utils.js';

const HOTKEY_ITEMS = [ITEM.MED_KIT, ITEM.ENERGY_CELL, ITEM.EMP_DEVICE, ITEM.ACCESS_CARD];

export class GameController {
  constructor(deps) {
    this.input = deps.input;
    this.camera = deps.camera;
    this.renderer = deps.renderer;
    this.fx = deps.fx;
    this.minimap = deps.minimap;
    this.hud = deps.hud;
    this.audio = deps.audio;
    this.save = deps.save;
    this.progression = deps.progression;
    this.puzzleUI = deps.puzzleUI;
    this.onMatchEnd = deps.onMatchEnd || (() => {});
    this.onExitToMenu = deps.onExitToMenu || (() => {});

    /** @type {Match|null} */
    this.match = null;
    this.localPlayerId = 'local';
    this.active = false;
    this.paused = false;
    this.mapOpen = false;
    this.net = null;           // set when the match is server driven
    this.config = null;
    this.ended = false;
    this._footstepTimer = 0;
    this._lastAlertLevel = 0;

    this._bindKeys();
  }

  get localPlayer() {
    return this.match ? this.match.players.get(this.localPlayerId) : null;
  }

  get isNetworked() { return !!this.net; }

  /* ------------------------------------------------------------------ *
   * Lifecycle
   * ------------------------------------------------------------------ */

  /** Start a locally simulated match (campaign, training, AI hunter, daily). */
  startLocal(config) {
    const mapConfig = this._mapConfigFor(config);
    const seed = this._seedFor(config);

    this.config = { ...config, mapConfig, seed };
    this.localPlayerId = 'local';
    this.net = null;
    this.ended = false;

    this.match = new Match({
      mode: config.mode,
      difficulty: config.difficulty || this.save.settings.difficulty || DIFFICULTY.NORMAL,
      seed,
      mapConfig,
      authority: true,
      players: [{
        id: this.localPlayerId,
        name: this.save.profile.name,
        classId: config.classId,
        level: this.progression.level,
        abilities: this.progression.loadoutFor(config.classId),
        isLocal: true
      }]
    });

    this._beginMatch();
  }

  /**
   * Attach to a server-run match. The Match is rebuilt locally from the same
   * seed, then corrected by snapshots - so the client renders a real world
   * rather than a thin interpolation of remote positions.
   */
  startNetworked(net, payload) {
    const mapConfig = this._mapConfigFor(payload);
    this.config = { ...payload, mapConfig };
    this.net = net;
    this.localPlayerId = payload.youId;
    this.ended = false;

    this.match = new Match({
      mode: payload.mode,
      difficulty: payload.difficulty,
      seed: payload.seed,
      mapConfig,
      authority: false,
      players: payload.players.map(p => ({
        id: p.id,
        name: p.name,
        classId: p.classId,
        isLocal: p.id === payload.youId
      }))
    });

    this._beginMatch();
  }

  _mapConfigFor(config) {
    switch (config.mode) {
      case GAME_MODE.TRAINING: return MAPGEN.training;
      case GAME_MODE.CO_OP: return MAPGEN.coop;
      case GAME_MODE.PVP: return MAPGEN.pvp;
      case GAME_MODE.DAILY_CHALLENGE: return MAPGEN.daily;
      case GAME_MODE.AI_HUNTER: return MAPGEN.levels[2];
      case GAME_MODE.SINGLE_PLAYER:
      default:
        return MAPGEN.levels[clamp((config.level || 1) - 1, 0, MAPGEN.levels.length - 1)];
    }
  }

  _seedFor(config) {
    if (config.seed) return config.seed;
    if (config.mode === GAME_MODE.DAILY_CHALLENGE) return dailySeed();
    if (config.mode === GAME_MODE.SINGLE_PLAYER) {
      // Campaign levels are stable per profile so a retry is the same facility.
      return `campaign-${this.save.profile.createdAt}-${config.level}`;
    }
    return `run-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  }

  _beginMatch() {
    this.active = true;
    this.paused = false;
    this.mapOpen = false;
    this._lastAlertLevel = 0;

    this.renderer.prepareMap(this.match.map);
    this.renderer.setLighting(this.save.settings.lighting);
    this.camera.setWorldBounds(this.match.world.pixelWidth, this.match.world.pixelHeight);
    const p = this.localPlayer;
    if (p) this.camera.snapTo(p.x, p.y);

    this.fx.clear();
    this.hud.clear();
    this.hud.show();
    this.input.captured = false;
    this.audio.playMusic('explore');

    this._processEvents();   // drains the intro NEXUS line
  }

  stop() {
    this.active = false;
    this.match = null;
    this.net = null;
    this.hud.hide();
    this.audio.stopMusic();
    this.puzzleUI.hide();
    this.input.captured = false;
  }

  setPaused(paused) {
    if (!this.active) return;
    this.paused = paused;
    this.input.captured = paused;
  }

  /* ------------------------------------------------------------------ *
   * Input
   * ------------------------------------------------------------------ */

  _bindKeys() {
    this.input.onKey((code) => {
      if (!this.active) return;

      if (this.puzzleUI.open) {
        this.puzzleUI.handleKey(code);
        return;
      }

      if (code === 'Escape') {
        this.setPaused(!this.paused);
        this.onPauseToggle?.(this.paused);
        this.audio.play('ui_back');
        return;
      }
      if (this.paused) return;

      if (code === 'Tab') {
        this.mapOpen = !this.mapOpen;
        this.minimap.setFullscreen(this.mapOpen, this.renderer.width, this.renderer.height);
        this.audio.play('ui_click');
        return;
      }

      const player = this.localPlayer;
      if (!player || !player.alive) return;

      // Item hotkeys
      const slot = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 }[code];
      if (slot !== undefined) {
        const owned = Object.keys(player.inventory).filter(i => player.inventory[i] > 0);
        const order = Object.keys(ITEMS);
        owned.sort((a, b) => order.indexOf(a) - order.indexOf(b));
        const item = owned[slot];
        if (item) this._useItem(item);
        return;
      }

      // PvP sabotage rack. Costs an energy cell, so interfering is a real trade.
      const sabotage = { KeyZ: 'LOCK', KeyX: 'REVEAL', KeyC: 'TRAP', KeyV: 'ALERT' }[code];
      if (sabotage && this.match.mode === GAME_MODE.PVP) { this._sabotage(sabotage); return; }

      if (code === 'Space') this._useAbility(ABILITY.DASH);
      else if (code === 'KeyQ') this._useAbility(CLASSES[player.classId]?.ability || ABILITY.SCAN);
      else if (code === 'KeyF') this._useAbility(ABILITY.STEALTH);
      else if (code === 'KeyR') this._attack();
      else if (code === 'KeyE') this._tryOpenPuzzle();
    });
  }

  _useItem(item) {
    if (this.isNetworked) { this.net.useItem(item); return; }
    const result = this.match.useItem(this.localPlayerId, item);
    const player = this.localPlayer;
    if (!result.ok) { this.audio.play('ui_error'); return; }
    if (result.effect === 'HEAL') {
      this.audio.play('heal');
      this.fx.healNumber(player.x, player.y, result.amount);
    } else if (result.effect === 'ENERGY') {
      this.audio.play('pickup');
      this.fx.text(player.x, player.y - 16, `+${result.amount} ENERGY`, { color: '#b96bff', size: 13 });
    } else if (result.effect === 'EMP') {
      this.audio.play('emp');
      this.fx.emp(player.x, player.y, result.radius);
      this.camera.addShake(0.4);
    }
  }

  _useAbility(abilityId) {
    const player = this.localPlayer;
    if (!player || !abilityId) return;
    if (!player.hasAbility(abilityId)) return;

    if (this.isNetworked) { this.net.useAbility(abilityId); return; }
    const result = this.match.useAbility(this.localPlayerId, abilityId);
    if (!result.ok) {
      if (result.reason === 'COOLDOWN' || result.reason === 'NO_ENERGY') this.audio.play('ui_error');
      return;
    }
    this._playAbilityFx(abilityId, player);
  }

  _playAbilityFx(abilityId, player) {
    const def = ABILITIES[abilityId];
    switch (abilityId) {
      case ABILITY.DASH:
        this.audio.play('dash');
        this.fx.dash(player.x, player.y, player.facing, player.color);
        break;
      case ABILITY.EMP:
        this.audio.play('emp');
        this.fx.emp(player.x, player.y, def.radius);
        this.camera.addShake(0.5);
        break;
      case ABILITY.SCAN:
        this.audio.play('scan');
        this.fx.scan(player.x, player.y, def.radius);
        break;
      case ABILITY.STEALTH:
        this.audio.play('scan');
        this.fx.ring(player.x, player.y, { maxRadius: 60, life: 0.5, color: '#8b9dc3' });
        break;
      case ABILITY.REPAIR:
        this.audio.play('heal');
        this.fx.ring(player.x, player.y, { maxRadius: def.radius, life: 0.6, color: '#ffc23d' });
        break;
      case ABILITY.NEURAL_HACK:
        this.audio.play('hack_done');
        this.fx.ring(player.x, player.y, { maxRadius: 90, life: 0.6, color: '#39d0ff' });
        break;
      default: break;
    }
  }

  _sabotage(kind) {
    if (this.isNetworked) { this.net.sabotage(kind); return; }
    const result = this.match.sabotage(this.localPlayerId, kind);
    if (!result.ok) {
      this.audio.play('ui_error');
      this.hud.toast(result.reason === 'NO_CELLS' ? 'NEEDS AN ENERGY CELL' : 'SABOTAGE FAILED', 'error', 2);
      return;
    }
    this.audio.play('emp');
    const p = this.localPlayer;
    if (p) this.fx.ring(p.x, p.y, { maxRadius: 80, life: 0.6, color: '#ff2d6f' });
  }

  _attack() {
    if (this.isNetworked) { this.net.attack(); return; }
    const player = this.localPlayer;
    const result = this.match.attack(this.localPlayerId);
    if (!result.ok) return;
    this.audio.play('melee');
    this.fx.burst(
      player.x + Math.cos(player.facing) * 20,
      player.y + Math.sin(player.facing) * 20,
      { count: 6, color: '#ffffff', speed: 120, life: 0.25, angle: player.facing, spread: 1.2 }
    );
    if (result.hit) {
      this.audio.play('hit');
      this.camera.addShake(0.22);
    }
  }

  /** E on a terminal or core opens the puzzle overlay. */
  _tryOpenPuzzle() {
    const player = this.localPlayer;
    if (!player || !player.alive) return;
    const target = player.interactTarget;
    if (!target || target.kind !== 'object') return;
    const obj = target.target;
    if (obj.type !== OBJECT_TYPE.TERMINAL && obj.type !== OBJECT_TYPE.CORE) return;
    if (obj.hacked) return;

    // Neural Hack bypasses the minigame entirely - that is what the perk buys.
    if (player.isEffectActive(ABILITY.NEURAL_HACK)) {
      if (this.isNetworked) this.net.solvePuzzle(obj.id);
      else this.match.completePuzzle(this.localPlayerId, obj.id);
      this.audio.play('hack_done');
      return;
    }

    const puzzle = this.isNetworked
      ? this.net.requestPuzzle(obj.id)
      : this.match._requestPuzzle(player, obj);
    if (!puzzle) return;
    this.input.captured = true;
    this.puzzleUI.show(puzzle, obj.id);
  }

  /* ------------------------------------------------------------------ *
   * Frame
   * ------------------------------------------------------------------ */

  update(dt) {
    if (!this.active || !this.match) return;

    if (this.puzzleUI.open) {
      this.puzzleUI.update(dt);
      // The world keeps running while you hack - that is the tension.
      this.match.setInput(this.localPlayerId, { up: false, down: false, left: false, right: false, sprint: false, interact: false });
    } else if (!this.paused) {
      const input = this.input.buildInput();
      const mouse = this.camera.screenToWorld(this.input.mouse.x, this.input.mouse.y);
      this.input.mouse.worldX = mouse.x;
      this.input.mouse.worldY = mouse.y;
      this.match.setInput(this.localPlayerId, input);
      if (this.isNetworked) this.net.sendInput(input);
    }

    if (!this.paused) {
      this.match.update(dt);
      this._processEvents();
      this._updateFeedback(dt);
    }

    const player = this.localPlayer;
    if (player) {
      const others = [...this.match.players.values()].filter(p => p.active);
      const out = player.escaped || player.state === PLAYER_STATE.DEAD;

      if (out && others.length > 0) {
        // Spectate: once you are out of the run, follow whoever is still in it
        // rather than staring at an empty lift.
        if (!this._spectating || !others.some(p => p.id === this._spectating)) {
          this._spectating = others[0].id;
        }
        const target = this.match.players.get(this._spectating);
        this.spectateTarget = target ? target.name : null;
        if (target) this.camera.follow(target);
      } else {
        this._spectating = null;
        this.spectateTarget = null;
        if (this.match.mode === GAME_MODE.CO_OP && others.length > 1) {
          this.camera.followGroup(others, player);
        } else {
          this.camera.follow(player);
        }
      }
    }
    this.camera.update(dt);
    this.fx.update(dt);

    if (this.match.state !== GAME_STATE.PLAYING && !this.ended) this._finish();
  }

  render(dt) {
    if (!this.active || !this.match) return;
    const player = this.localPlayer;
    // While spectating, visibility is computed from whoever we are watching -
    // otherwise the screen is fogged around a body that is no longer in play.
    const eyes = (this._spectating && this.match.players.get(this._spectating)) || player;

    this.renderer.render(this.match, this.camera, eyes, dt);

    // Effects share the world transform but draw above the fog.
    const ctx = this.renderer.ctx;
    ctx.save();
    ctx.scale(this.renderer.dpr, this.renderer.dpr);
    this.camera.applyTo(ctx);
    this.fx.render(ctx);
    ctx.restore();

    if (this.save.settings.showMinimap || this.mapOpen) {
      this.minimap.render(this.match, eyes, this.renderer.explored);
    }

    if (player) {
      this.hud.update(this.match, player, dt, {
        progression: this.progression,
        spectateTarget: this.spectateTarget,
        fps: this.save.settings.showFps ? this.engineFps : undefined
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Events -> presentation
   * ------------------------------------------------------------------ */

  _processEvents() {
    const events = this.match.drainEvents();
    const player = this.localPlayer;

    for (const e of events) {
      switch (e.type) {
        case EVT.TOAST: {
          if (e.to && e.to !== this.localPlayerId) break;
          if (e.kind === 'nexus') {
            this.hud.nexusSpeak(e.line);
            this.audio.play('nexus_speak');
          } else if (e.kind === 'error') {
            this.hud.toast(e.text || this._reasonText(e), 'error', 2.2);
            this.audio.play('door_locked');
          } else if (e.text) {
            this.hud.toast(e.text, e.kind === 'good' ? 'good' : 'info', 2.8);
            if (e.kind === 'good') this.audio.play('objective');
          }
          break;
        }
        case EVT.DOOR_STATE: {
          if (e.open) {
            this.audio.play('door_open');
            const door = this.match.world.doorsById.get(e.id);
            if (door) this.fx.doorOpen(door.x, door.y);
          }
          break;
        }
        case EVT.ITEM_TAKEN: {
          if (e.by !== this.localPlayerId) break;
          const def = ITEMS[e.item];
          this.audio.play('pickup');
          if (player) {
            this.fx.pickup(player.x, player.y, def?.color);
            this.fx.text(player.x, player.y - 20, `${def?.name || e.item} x${e.count}`, {
              color: def?.color || '#ffffff', size: 12
            });
          }
          break;
        }
        case EVT.PLAYER_DAMAGED: {
          const target = this.match.players.get(e.id);
          if (!target) break;
          this.fx.hit(target.x, target.y);
          this.fx.damageNumber(target.x, target.y, e.amount);
          if (e.id === this.localPlayerId) {
            this.audio.play('hit');
            if (this.save.settings.screenShake) this.camera.addShake(0.35);
          }
          break;
        }
        case EVT.PLAYER_DOWNED: {
          this.audio.play('downed');
          this.fx.death(e.x, e.y, '#ff5f8d');
          if (e.id === this.localPlayerId && this.save.settings.screenShake) this.camera.addShake(0.8);
          const p = this.match.players.get(e.id);
          this.hud.toast(`${p?.name || 'OPERATIVE'} DOWN`, 'error', 3);
          break;
        }
        case EVT.PLAYER_REVIVED: {
          this.audio.play('revive');
          const p = this.match.players.get(e.id);
          if (p) this.fx.ring(p.x, p.y, { maxRadius: 70, life: 0.7, color: '#66ff9e' });
          break;
        }
        case EVT.PLAYER_ESCAPED: {
          const p = this.match.players.get(e.id);
          if (p) this.fx.escape(p.x, p.y);
          this.audio.play('victory');
          this.hud.toast(`${p?.name || 'OPERATIVE'} EXTRACTED`, 'good', 4);
          break;
        }
        case EVT.ENEMY_DIED: {
          this.audio.play('enemy_die');
          this.fx.death(e.x, e.y, '#ff5f8d');
          break;
        }
        case EVT.ENEMY_STATE: {
          if (e.detected === this.localPlayerId) {
            this.audio.play('enemy_alert');
            this.hud.toast('DETECTED', 'error', 1.6);
          }
          break;
        }
        case EVT.ABILITY_USED: {
          if (e.reveal) this.renderer.applyScanReveal(e.reveal);
          if (e.id !== this.localPlayerId && e.ability) {
            const other = this.match.players.get(e.id);
            if (other) this._playAbilityFx(e.ability, other);
          }
          break;
        }
        case EVT.ALERT_CHANGE: {
          if (e.level !== undefined && e.level !== this._lastAlertLevel) {
            this._lastAlertLevel = e.level;
            if (e.level >= 3) {
              this.audio.play('alarm');
              this.audio.playMusic('alert');
            } else if (e.level <= 1) {
              this.audio.playMusic('explore');
            }
          }
          break;
        }
        case EVT.FACILITY_EVENT: {
          if (e.event === 'EMP') this.fx.emp(e.x, e.y, e.radius);
          else if (e.event === 'TRAP') this.fx.ring(e.x, e.y, { maxRadius: 30, life: 0.5, color: '#ff2d6f' });
          else if (e.event === 'LOCKDOWN') this.hud.toast('SECTION LOCKDOWN', 'error', 3);
          else if (e.event === 'COLLAPSE') {
            this.hud.toast('FACILITY COLLAPSING - GET OUT', 'error', 5);
            this.audio.playMusic('boss');
            if (this.save.settings.screenShake) this.camera.addShake(1.2);
          } else if (e.event === 'POWER_FAILURE') this.hud.toast('POWER FAILURE', 'info', 2.5);
          break;
        }
        case EVT.BOSS_PHASE: {
          this.audio.playMusic('boss');
          this.hud.toast(`NEXUS PRIME - PHASE ${e.phase + 1}: ${e.name}`, 'error', 4);
          if (this.save.settings.screenShake) this.camera.addShake(0.7);
          break;
        }
        case EVT.PUZZLE_STATE: {
          if (e.solved) this.audio.play('hack_done');
          break;
        }
        case EVT.SABOTAGE: {
          if (e.target === this.localPlayerId) {
            this.hud.toast(`SABOTAGED: ${e.kind}`, 'error', 3);
            this.audio.play('ui_error');
          }
          break;
        }
        default: break;
      }
    }
  }

  _reasonText(e) {
    return {
      NEEDS_CARD: 'ACCESS CARD REQUIRED',
      NEEDS_HACK: 'SECURITY LOCK - HOLD E TO HACK',
      NEEDS_POWER: 'POWER OFFLINE',
      NEEDS_PLAYERS: 'REQUIRES TWO OPERATIVES',
      SABOTAGED: 'DOOR SEALED'
    }[e.reason] || 'BLOCKED';
  }

  /** Continuous feedback that is not event driven. */
  _updateFeedback(dt) {
    const player = this.localPlayer;
    if (!player || !player.alive) return;

    if (player.moving) {
      this._footstepTimer -= dt;
      if (this._footstepTimer <= 0) {
        this._footstepTimer = player.sprintHeld ? 0.24 : 0.38;
        this.audio.play('footstep', { sprint: player.sprintHeld });
      }
    }
    if (player.hackProgress > 0) this.audio.play('hack_tick');
    if (player.hackingTarget && Math.random() < 0.3) {
      const t = player.hackingTarget;
      const px = (t.x ?? 0) * TILE_SIZE + TILE_SIZE / 2;
      const py = (t.y ?? 0) * TILE_SIZE + TILE_SIZE / 2;
      this.fx.hackSpark(px, py);
    }
  }

  /* ------------------------------------------------------------------ *
   * Puzzle bridge
   * ------------------------------------------------------------------ */

  puzzleInput(objectId, action) {
    if (this.isNetworked) return this.net.puzzleInput(objectId, action);
    return this.match.puzzleInput(this.localPlayerId, objectId, action);
  }

  puzzleClosed() {
    this.input.captured = false;
  }

  /* ------------------------------------------------------------------ *
   * End of match
   * ------------------------------------------------------------------ */

  _finish() {
    this.ended = true;
    const result = this.match.result;
    if (!result) return;

    const me = result.players.find(p => p.id === this.localPlayerId) || result.players[0];
    const victory = result.victory;

    this.audio.stopMusic();
    this.audio.play(victory ? 'victory' : 'defeat');

    // Persist progression - the one place local results are committed.
    const awarded = this.progression.awardXP(me.xp);
    if (awarded.levels.length) this.audio.play('level_up');

    this.save.mergeMatchStats(me.stats, {
      victory,
      mode: result.mode,
      undetected: me.stats.detections === 0
    });
    this.save.recordBest(result.mode, result.level, result.time, me.score);
    this.save.addLocalLeaderboardEntry({
      name: this.save.profile.name,
      score: me.score,
      time: result.time,
      mode: result.mode,
      level: result.level,
      victory
    });

    if (victory && result.mode === GAME_MODE.SINGLE_PLAYER) {
      this.save.clearCampaignLevel(result.level);
    }
    if (result.mode === GAME_MODE.DAILY_CHALLENGE) {
      this.save.recordDaily(dailyKey(), {
        score: me.score, time: result.time, deaths: me.stats.deaths, completed: victory
      });
    }

    this.active = false;
    this.hud.hide();
    this.puzzleUI.hide();
    this.input.captured = false;
    this.onMatchEnd(result, this.localPlayerId, awarded);
  }

  /* ------------------------------------------------------------------ *
   * Network hooks
   * ------------------------------------------------------------------ */

  applySnapshot(snapshot) {
    if (!this.match || !this.isNetworked) return;
    const before = this.localPlayer;
    const beforeX = before?.x;
    const beforeY = before?.y;

    this.match.applySnapshot(snapshot, this.localPlayerId);

    // Reconciliation: trust local prediction unless it has drifted badly.
    const after = this.localPlayer;
    const serverData = (snapshot.players || []).find(p => p.i === this.localPlayerId);
    if (after && serverData && beforeX !== undefined) {
      const drift = dist(beforeX, beforeY, serverData.x, serverData.y);
      if (drift > 70) {
        after.x = serverData.x;
        after.y = serverData.y;
      } else {
        after.x = beforeX;
        after.y = beforeY;
      }
    }
    this._processEvents();
  }

  applyServerEvents(events) {
    if (!this.match) return;
    this.match.events.push(...events);
    this._processEvents();
  }
}
