/**
 * server/rooms/room.js
 * A single multiplayer room: membership, readiness, lifecycle.
 * The room knows nothing about sockets - it is pure state that the networking
 * layer reads and mutates, which makes it trivially testable.
 */

import { DIFFICULTY, GAME_MODE, PLAYER_CLASS, ROOM_STATE } from '../../shared/constants.js';
import { NET, TIMERS } from '../../shared/gameConfig.js';
import { sanitizeName } from '../../shared/utils.js';

export class Room {
  constructor(code, opts = {}) {
    this.code = code;
    this.mode = opts.mode === GAME_MODE.PVP ? GAME_MODE.PVP : GAME_MODE.CO_OP;
    this.difficulty = DIFFICULTY[opts.difficulty] ? opts.difficulty : DIFFICULTY.NORMAL;
    this.state = ROOM_STATE.WAITING;
    this.createdAt = Date.now();
    this.hostId = null;
    this.countdown = 0;
    this.match = null;          // MatchRunner once playing
    this.seed = null;

    /** @type {Map<string, object>} playerId -> member */
    this.members = new Map();
    /** Disconnected members held for a grace period so they can rejoin. */
    this.reconnectSlots = new Map();
  }

  get maxPlayers() { return NET.maxRoomSize[this.mode] || 4; }
  get minPlayers() { return NET.minRoomSize[this.mode] || 1; }
  get size() { return this.members.size; }
  get isFull() { return this.size >= this.maxPlayers; }
  get isEmpty() { return this.size === 0; }
  get inProgress() { return this.state === ROOM_STATE.PLAYING || this.state === ROOM_STATE.STARTING; }

  get canStart() {
    if (this.size < this.minPlayers) return false;
    return [...this.members.values()].every(m => m.ready || m.id === this.hostId);
  }

  addMember({ id, name, classId }) {
    const member = {
      id,
      name: sanitizeName(name),
      classId: PLAYER_CLASS[classId] ? classId : PLAYER_CLASS.HACKER,
      ready: false,
      isHost: this.members.size === 0,
      connected: true,
      joinedAt: Date.now(),
      score: 0
    };
    if (member.isHost) this.hostId = id;
    this.members.set(id, member);
    return member;
  }

  removeMember(id) {
    const member = this.members.get(id);
    if (!member) return null;
    this.members.delete(id);
    // Promote the longest-standing remaining member so a room never orphans.
    if (this.hostId === id) {
      const next = [...this.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (next) {
        next.isHost = true;
        this.hostId = next.id;
      } else {
        this.hostId = null;
      }
    }
    return member;
  }

  /** Park a member for the reconnect window instead of dropping them mid-match. */
  suspendMember(id) {
    const member = this.members.get(id);
    if (!member) return null;
    member.connected = false;
    this.reconnectSlots.set(id, { member, until: Date.now() + NET.reconnectWindowMs });
    return member;
  }

  resumeMember(id) {
    const slot = this.reconnectSlots.get(id);
    if (!slot || slot.until < Date.now()) return null;
    this.reconnectSlots.delete(id);
    slot.member.connected = true;
    this.members.set(id, slot.member);
    return slot.member;
  }

  pruneReconnects() {
    const now = Date.now();
    const expired = [];
    for (const [id, slot] of this.reconnectSlots) {
      if (slot.until < now) { this.reconnectSlots.delete(id); expired.push(id); }
    }
    return expired;
  }

  setReady(id, ready) {
    const member = this.members.get(id);
    if (!member) return false;
    member.ready = ready === undefined ? !member.ready : !!ready;
    return true;
  }

  setClass(id, classId) {
    const member = this.members.get(id);
    if (!member || !PLAYER_CLASS[classId]) return false;
    member.classId = classId;
    return true;
  }

  beginCountdown() {
    this.state = ROOM_STATE.STARTING;
    this.countdown = TIMERS.lobbyCountdown;
  }

  cancelCountdown() {
    if (this.state !== ROOM_STATE.STARTING) return;
    this.state = ROOM_STATE.WAITING;
    this.countdown = 0;
  }

  /** Wire-safe view of the room for lobby rendering. */
  serialize() {
    return {
      code: this.code,
      mode: this.mode,
      difficulty: this.difficulty,
      state: this.state,
      hostId: this.hostId,
      countdown: this.countdown > 0 ? Math.ceil(this.countdown) : 0,
      canStart: this.canStart,
      maxPlayers: this.maxPlayers,
      players: [...this.members.values()].map(m => ({
        id: m.id, name: m.name, classId: m.classId,
        ready: m.ready, isHost: m.isHost, connected: m.connected
      }))
    };
  }

  summary() {
    return {
      code: this.code, mode: this.mode, difficulty: this.difficulty,
      players: this.size, maxPlayers: this.maxPlayers, state: this.state
    };
  }
}
