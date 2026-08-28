/**
 * server/game/matchRunner.js
 * Runs one authoritative Match on a fixed tick and pushes snapshots to a room.
 *
 * The server owns the truth: it simulates enemies, NEXUS, doors, damage and the
 * result. Clients send intent (input, "I pressed E", "I solved this puzzle") and
 * the server decides what actually happened.
 */

import { GAME_MODE, GAME_STATE } from '../../shared/constants.js';
import { MAPGEN, NET } from '../../shared/gameConfig.js';
import { Match } from '../../shared/sim/match.js';
import { validateInput, validateInteract, validatePuzzleSolve } from './validation.js';

export class MatchRunner {
  constructor(room, opts = {}) {
    this.room = room;
    this.onSnapshot = opts.onSnapshot || (() => {});
    this.onEvents = opts.onEvents || (() => {});
    this.onEnd = opts.onEnd || (() => {});

    const mapConfig = room.mode === GAME_MODE.PVP ? MAPGEN.pvp : MAPGEN.coop;
    this.seed = opts.seed || `${room.code}-${Date.now()}`;

    this.match = new Match({
      mode: room.mode,
      difficulty: room.difficulty,
      seed: this.seed,
      mapConfig,
      authority: true,
      players: [...room.members.values()].map(m => ({
        id: m.id, name: m.name, classId: m.classId
      }))
    });

    this.tickMs = 1000 / NET.tickRate;
    this.snapshotEvery = Math.max(1, Math.round(NET.tickRate / NET.snapshotRate));
    this.tickCount = 0;
    this.timer = null;
    this.running = false;
    this.lastTick = 0;
    /** Per-player rate limiting state for action spam. */
    this.actionBudget = new Map();
  }

  get payload() {
    return {
      seed: this.seed,
      mode: this.match.mode,
      difficulty: this.match.difficulty,
      level: this.match.map.levelId,
      players: [...this.match.players.values()].map(p => ({
        id: p.id, name: p.name, classId: p.classId
      }))
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTick = Date.now();
    this.timer = setInterval(() => this._tick(), this.tickMs);
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  _tick() {
    const now = Date.now();
    const dt = Math.min((now - this.lastTick) / 1000, 0.15);
    this.lastTick = now;
    this.tickCount++;

    this.match.update(dt);

    const events = this.match.drainEvents();
    if (events.length) this.onEvents(events);

    if (this.tickCount % this.snapshotEvery === 0) {
      // Every 30th snapshot (~2s) is a keyframe carrying static identity, so a
      // reconnecting or newly-observing client converges without a resync round trip.
      this.snapshotIndex = (this.snapshotIndex || 0) + 1;
      const keyframe = this.snapshotIndex % 30 === 1;
      this.onSnapshot(this.match.serializeSnapshot(keyframe));
    }

    // Decay action budgets so a burst does not permanently lock a player out.
    for (const [id, budget] of this.actionBudget) {
      this.actionBudget.set(id, Math.max(0, budget - dt * 8));
    }

    if (this.match.state !== GAME_STATE.PLAYING) {
      this.stop();
      this.onEnd(this.match.result);
    }
  }

  /* ---------------- player intent ---------------- */

  handleInput(playerId, raw) {
    const input = validateInput(raw);
    if (!input) return;
    this.match.setInput(playerId, input);
  }

  /** Returns true when the action was permitted. */
  _spend(playerId, cost = 1) {
    const budget = this.actionBudget.get(playerId) || 0;
    if (budget > 12) return false;           // hard ceiling on action spam
    this.actionBudget.set(playerId, budget + cost);
    return true;
  }

  handleAbility(playerId, abilityId) {
    if (!this._spend(playerId, 1.5)) return { ok: false, reason: 'RATE_LIMITED' };
    return this.match.useAbility(playerId, abilityId);
  }

  handleItem(playerId, item) {
    if (!this._spend(playerId, 1)) return { ok: false, reason: 'RATE_LIMITED' };
    return this.match.useItem(playerId, item);
  }

  handleAttack(playerId) {
    if (!this._spend(playerId, 1)) return { ok: false, reason: 'RATE_LIMITED' };
    return this.match.attack(playerId);
  }

  handleSabotage(playerId, kind) {
    if (!this._spend(playerId, 3)) return { ok: false, reason: 'RATE_LIMITED' };
    return this.match.sabotage(playerId, kind);
  }

  /** Opening a terminal: the server confirms the player is really standing there. */
  handleInteract(playerId, payload) {
    const player = this.match.players.get(playerId);
    if (!player) return { ok: false };
    const check = validateInteract(this.match, player, payload);
    if (!check.ok) return check;
    if (payload.action === 'puzzle') {
      const puzzle = this.match._requestPuzzle(player, check.object);
      return { ok: true, puzzle: puzzle ? puzzle.serialize() : null, objectId: check.object.id };
    }
    return { ok: true };
  }

  /**
   * Puzzle results are computed client-side for responsiveness, so the server
   * checks the two things a cheat would violate: you were at the terminal, and
   * you did not solve it impossibly fast.
   */
  handlePuzzleSolve(playerId, objectId) {
    const player = this.match.players.get(playerId);
    if (!player) return { ok: false };
    const check = validatePuzzleSolve(this.match, player, objectId);
    if (!check.ok) return check;
    const solved = this.match.completePuzzle(playerId, objectId);
    return { ok: solved };
  }

  removePlayer(playerId) {
    const player = this.match.players.get(playerId);
    if (player) {
      // A disconnected operative is downed, not deleted - teammates can revive
      // them if the connection comes back inside the window.
      player.state = 'DOWNED';
      player.downedTimer = 20;
    }
  }

  restorePlayer(playerId) {
    const player = this.match.players.get(playerId);
    if (player && player.state === 'DOWNED') player.revive();
  }
}
