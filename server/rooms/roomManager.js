/**
 * server/rooms/roomManager.js
 * Owns every live room, the code namespace, and cleanup of dead rooms.
 */

import { ROOM_STATE } from '../../shared/constants.js';
import { makeRoomCode } from '../../shared/utils.js';
import { Room } from './room.js';

const EMPTY_ROOM_TTL_MS = 60_000;

export class RoomManager {
  constructor() {
    /** @type {Map<string, Room>} */
    this.rooms = new Map();
    /** @type {Map<string, string>} playerId -> roomCode */
    this.playerRooms = new Map();
    this._emptySince = new Map();
  }

  createRoom(opts) {
    let code = makeRoomCode();
    let guard = 0;
    while (this.rooms.has(code) && guard++ < 50) code = makeRoomCode();
    const room = new Room(code, opts);
    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    if (typeof code !== 'string') return null;
    return this.rooms.get(code.toUpperCase()) || null;
  }

  roomOfPlayer(playerId) {
    const code = this.playerRooms.get(playerId);
    return code ? this.rooms.get(code) || null : null;
  }

  /** @returns {{ok:boolean, room?:Room, code?:string}} */
  join(code, player) {
    const room = this.getRoom(code);
    if (!room) return { ok: false, code: 'ROOM_NOT_FOUND' };
    if (room.state === ROOM_STATE.DISBANDED) return { ok: false, code: 'ROOM_NOT_FOUND' };

    // Reconnecting into a match in progress is allowed inside the grace window.
    const resumed = room.resumeMember(player.id);
    if (resumed) {
      this.playerRooms.set(player.id, room.code);
      return { ok: true, room, member: resumed, resumed: true };
    }

    if (room.inProgress) return { ok: false, code: 'ROOM_IN_PROGRESS' };
    if (room.isFull) return { ok: false, code: 'ROOM_FULL' };
    if (room.members.has(player.id)) return { ok: false, code: 'DUPLICATE_CONNECTION' };

    const member = room.addMember(player);
    this.playerRooms.set(player.id, room.code);
    this._emptySince.delete(room.code);
    return { ok: true, room, member };
  }

  register(room, player) {
    const member = room.addMember(player);
    this.playerRooms.set(player.id, room.code);
    return member;
  }

  leave(playerId, { suspend = false } = {}) {
    const room = this.roomOfPlayer(playerId);
    if (!room) return null;
    this.playerRooms.delete(playerId);

    // Mid-match departures are suspended so a dropped connection can return.
    if (suspend && room.state === ROOM_STATE.PLAYING) {
      room.suspendMember(playerId);
      room.members.delete(playerId);
    } else {
      room.removeMember(playerId);
    }

    if (room.isEmpty) this._emptySince.set(room.code, Date.now());
    return room;
  }

  disband(code) {
    const room = this.getRoom(code);
    if (!room) return;
    room.state = ROOM_STATE.DISBANDED;
    for (const id of room.members.keys()) this.playerRooms.delete(id);
    this.rooms.delete(room.code);
    this._emptySince.delete(room.code);
  }

  /** Called on a timer: remove empty rooms and expired reconnect slots. */
  sweep() {
    const now = Date.now();
    const removed = [];
    for (const [code, room] of this.rooms) {
      room.pruneReconnects();
      if (!room.isEmpty) { this._emptySince.delete(code); continue; }
      if (room.reconnectSlots.size > 0) continue;
      const since = this._emptySince.get(code);
      if (since === undefined) { this._emptySince.set(code, now); continue; }
      if (now - since > EMPTY_ROOM_TTL_MS) {
        this.rooms.delete(code);
        this._emptySince.delete(code);
        removed.push(code);
      }
    }
    return removed;
  }

  listPublic(limit = 20) {
    return [...this.rooms.values()]
      .filter(r => r.state === ROOM_STATE.WAITING && !r.isFull)
      .slice(0, limit)
      .map(r => r.summary());
  }

  get stats() {
    return {
      rooms: this.rooms.size,
      players: this.playerRooms.size,
      playing: [...this.rooms.values()].filter(r => r.state === ROOM_STATE.PLAYING).length
    };
  }
}
