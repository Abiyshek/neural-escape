/**
 * client/js/net/multiplayer.js
 * Socket.IO client wrapper.
 *
 * The Socket.IO browser bundle is served by our own Node server at
 * /socket.io/socket.io.js, so it is loaded lazily at connect time. If it is not
 * reachable - opened from the filesystem, server not running - the client
 * reports "offline" and every single-player mode keeps working. Multiplayer is
 * an enhancement, never a hard dependency.
 */

import { C2S, S2C, ERRORS } from '../../../shared/messages.js';
import { NET } from '../../../shared/gameConfig.js';

export class NetworkClient {
  constructor(opts = {}) {
    this.socket = null;
    this.connected = false;
    this.roomCode = null;
    this.youId = null;
    this.inMatch = false;
    this.latency = 0;
    this._inputTimer = 0;
    this._lastInputSent = 0;
    this._pendingPuzzles = new Map();

    this.onStatus = opts.onStatus || (() => {});
    this.onRoomState = opts.onRoomState || (() => {});
    this.onError = opts.onError || (() => {});
    this.onMatchStart = opts.onMatchStart || (() => {});
    this.onSnapshot = opts.onSnapshot || (() => {});
    this.onEvents = opts.onEvents || (() => {});
    this.onMatchEnd = opts.onMatchEnd || (() => {});
    this.onLeaderboard = opts.onLeaderboard || (() => {});
  }

  /* ------------------------------------------------------------------ */

  async connect() {
    this.onStatus('connecting');
    const io = await this._loadSocketIO();
    if (!io) { this.onStatus('offline'); return false; }

    try {
      this.socket = io({
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 6,
        reconnectionDelay: 900,
        timeout: 6000
      });
    } catch (err) {
      console.warn('[net] socket construction failed:', err);
      this.onStatus('offline');
      return false;
    }

    this._wire();
    return true;
  }

  /** Inject the server-hosted client bundle. Resolves to `io` or null. */
  _loadSocketIO() {
    if (window.io) return Promise.resolve(window.io);
    if (window.location.protocol === 'file:') return Promise.resolve(null);
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = '/socket.io/socket.io.js';
      script.async = true;
      const timer = setTimeout(() => { cleanup(); resolve(null); }, 5000);
      const cleanup = () => {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
      };
      script.onload = () => { cleanup(); resolve(window.io || null); };
      script.onerror = () => { cleanup(); resolve(null); };
      document.head.appendChild(script);
    });
  }

  _wire() {
    const s = this.socket;

    s.on('connect', () => {
      this.connected = true;
      this.onStatus('connected');
      s.emit(C2S.HANDSHAKE, { version: 1 });
      this._startPing();
    });

    s.on('disconnect', (reason) => {
      this.connected = false;
      this.onStatus(reason === 'io client disconnect' ? 'offline' : 'reconnecting');
    });

    s.io.on('reconnect_failed', () => this.onStatus('offline'));
    s.on('connect_error', () => {
      if (!this.connected) this.onStatus('offline');
    });

    s.on(S2C.WELCOME, (data) => { this.youId = data.id; });

    s.on(S2C.ERROR, (data) => {
      const message = ERRORS[data.code] || data.message || 'Unknown facility error.';
      this.onError(message);
      this.onStatus('error', message);
    });

    s.on(S2C.ROOM_STATE, (state) => {
      this.roomCode = state.code;
      this.onRoomState({ ...state, youId: this.youId });
    });

    s.on(S2C.ROOM_CLOSED, () => {
      this.roomCode = null;
      this.inMatch = false;
      this.onError('The facility was disbanded.');
    });

    s.on(S2C.MATCH_START, (payload) => {
      this.inMatch = true;
      this.onMatchStart({ ...payload, youId: this.youId });
    });

    s.on(S2C.SNAPSHOT, (snap) => { if (this.inMatch) this.onSnapshot(snap); });
    s.on(S2C.EVENT, (events) => { if (this.inMatch) this.onEvents(Array.isArray(events) ? events : [events]); });

    s.on(S2C.MATCH_END, (result) => {
      this.inMatch = false;
      this.onMatchEnd(result);
    });

    s.on(S2C.LEADERBOARD, (data) => this.onLeaderboard(data.rows || [], data.board));
    s.on(S2C.PONG, (data) => { this.latency = Date.now() - data.t; });
  }

  _startPing() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      if (this.connected) this.socket.emit(C2S.PING, { t: Date.now() });
    }, 4000);
  }

  _emit(event, payload) {
    if (!this.connected) { this.onError('No facility uplink. Multiplayer is unavailable.'); return false; }
    this.socket.emit(event, payload);
    return true;
  }

  /* ---------------- rooms ---------------- */

  createRoom({ mode, classId, difficulty, name }) {
    this._emit(C2S.CREATE_ROOM, { mode, classId, difficulty, name });
  }

  joinRoom(code, name, classId) {
    this._emit(C2S.JOIN_ROOM, { code, name, classId });
  }

  leaveRoom() {
    if (this.connected && this.roomCode) this.socket.emit(C2S.LEAVE_ROOM, {});
    this.roomCode = null;
    this.inMatch = false;
  }

  toggleReady() { this._emit(C2S.SET_READY, {}); }
  setClass(classId) { this._emit(C2S.SET_CLASS, { classId }); }
  startMatch() { this._emit(C2S.START_GAME, {}); }

  /* ---------------- gameplay ---------------- */

  /** Inputs are rate limited - 30/s is plenty and keeps the socket quiet. */
  sendInput(input) {
    if (!this.connected || !this.inMatch) return;
    const now = performance.now();
    if (now - this._lastInputSent < 1000 / NET.inputRate) return;
    this._lastInputSent = now;
    this.socket.volatile.emit(C2S.INPUT, {
      s: input.seq,
      u: input.up ? 1 : 0, d: input.down ? 1 : 0,
      l: input.left ? 1 : 0, r: input.right ? 1 : 0,
      sp: input.sprint ? 1 : 0, e: input.interact ? 1 : 0
    });
  }

  useAbility(abilityId) { this._emit(C2S.ABILITY, { ability: abilityId }); }
  useItem(item) { this._emit(C2S.USE_ITEM, { item }); }
  attack() { this._emit(C2S.ATTACK, {}); }
  sabotage(kind) { this._emit(C2S.SABOTAGE, { kind }); }

  /**
   * Puzzles run client-side for responsiveness; the server independently
   * validates proximity and minimum solve time when the result is submitted.
   */
  requestPuzzle(objectId) {
    this._emit(C2S.INTERACT, { objectId, action: 'puzzle' });
    return this._pendingPuzzles.get(objectId) || null;
  }

  registerPuzzle(objectId, puzzle) {
    this._pendingPuzzles.set(objectId, puzzle);
  }

  puzzleInput(objectId, action) {
    const puzzle = this._pendingPuzzles.get(objectId);
    if (!puzzle) return { ok: false };
    const result = puzzle.input(action);
    if (puzzle.solved) this.solvePuzzle(objectId);
    return result;
  }

  solvePuzzle(objectId) {
    this._emit(C2S.PUZZLE_SUBMIT, { objectId });
    this._pendingPuzzles.delete(objectId);
  }

  /* ---------------- meta ---------------- */

  submitScore(entry) {
    if (!this.connected) return;
    this.socket.emit(C2S.SUBMIT_SCORE, entry);
  }

  getLeaderboard(board = 'OVERALL') {
    if (!this.connected) { this.onLeaderboard(null, board); return; }
    this.socket.emit(C2S.GET_LEADERBOARD, { board });
  }

  disconnect() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    if (this.socket) this.socket.disconnect();
    this.connected = false;
  }
}
