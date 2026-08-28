/**
 * server/networking/socketHandlers.js
 * All Socket.IO event wiring. This is the only file that knows about sockets;
 * rooms, matches and the leaderboard stay transport-agnostic.
 */

import { GAME_MODE, ROOM_STATE } from '../../shared/constants.js';
import { TIMERS } from '../../shared/gameConfig.js';
import { C2S, S2C, ERRORS } from '../../shared/messages.js';
import { sanitizeName } from '../../shared/utils.js';
import { MatchRunner } from '../game/matchRunner.js';
import { RateLimiter, validateScoreSubmission } from '../game/validation.js';

export function registerSocketHandlers(io, { rooms, leaderboard }) {
  const limiter = new RateLimiter(30, 15);
  const countdowns = new Map();   // roomCode -> interval handle

  const fail = (socket, code, message) => {
    socket.emit(S2C.ERROR, { code, message: message || ERRORS[code] || 'Error' });
  };

  const broadcastRoom = (room) => {
    if (!room) return;
    io.to(room.code).emit(S2C.ROOM_STATE, room.serialize());
  };

  /* ------------------------------------------------------------------ *
   * Match lifecycle
   * ------------------------------------------------------------------ */

  const startMatch = (room) => {
    stopCountdown(room.code);
    room.state = ROOM_STATE.PLAYING;

    const runner = new MatchRunner(room, {
      onSnapshot: (snap) => io.to(room.code).emit(S2C.SNAPSHOT, snap),
      onEvents: (events) => io.to(room.code).emit(S2C.EVENT, events),
      onEnd: (result) => endMatch(room, result)
    });
    room.match = runner;

    io.to(room.code).emit(S2C.MATCH_START, runner.payload);
    runner.start();
    console.log(`[match] ${room.code} started (${room.mode}, ${room.size} players)`);
  };

  const endMatch = (room, result) => {
    if (!room.match) return;
    room.match.stop();
    room.match = null;
    room.state = ROOM_STATE.COMPLETED;

    // Record every participant's result on the shared board.
    for (const p of result.players || []) {
      const entry = validateScoreSubmission({
        name: p.name, score: p.score, time: result.time,
        mode: result.mode, level: result.level, victory: p.escaped, seed: result.seed
      });
      if (entry) leaderboard.submit(entry);
    }

    io.to(room.code).emit(S2C.MATCH_END, result);
    console.log(`[match] ${room.code} ended (${result.reason})`);

    // Return the lobby to standby so the squad can immediately run it back.
    setTimeout(() => {
      if (!rooms.getRoom(room.code)) return;
      room.state = ROOM_STATE.WAITING;
      for (const m of room.members.values()) m.ready = false;
      broadcastRoom(room);
    }, 1200);
  };

  const stopCountdown = (code) => {
    const handle = countdowns.get(code);
    if (handle) { clearInterval(handle); countdowns.delete(code); }
  };

  const beginCountdown = (room) => {
    if (countdowns.has(room.code)) return;
    room.beginCountdown();
    broadcastRoom(room);
    const handle = setInterval(() => {
      const live = rooms.getRoom(room.code);
      if (!live || live.state !== ROOM_STATE.STARTING) { stopCountdown(room.code); return; }
      live.countdown -= 1;
      if (live.countdown <= 0) { startMatch(live); return; }
      io.to(live.code).emit(S2C.COUNTDOWN, { countdown: live.countdown });
      broadcastRoom(live);
    }, 1000);
    countdowns.set(room.code, handle);
  };

  /* ------------------------------------------------------------------ *
   * Connection
   * ------------------------------------------------------------------ */

  io.on('connection', (socket) => {
    const id = socket.id;
    socket.data.name = 'NE-01';
    socket.emit(S2C.WELCOME, { id, serverTime: Date.now() });

    const guard = (cost = 1) => {
      if (limiter.allow(id, cost)) return true;
      fail(socket, 'RATE_LIMITED');
      return false;
    };

    const currentRoom = () => rooms.roomOfPlayer(id);
    const currentRunner = () => {
      const room = currentRoom();
      return room && room.state === ROOM_STATE.PLAYING ? room.match : null;
    };

    socket.on(C2S.HANDSHAKE, (data) => {
      socket.data.version = data?.version ?? 0;
    });

    socket.on(C2S.PING, (data) => socket.emit(S2C.PONG, { t: data?.t ?? Date.now() }));

    /* ---------------- rooms ---------------- */

    socket.on(C2S.CREATE_ROOM, (data = {}) => {
      if (!guard(3)) return;
      if (currentRoom()) rooms.leave(id);

      const name = sanitizeName(data.name);
      const mode = data.mode === GAME_MODE.PVP ? GAME_MODE.PVP : GAME_MODE.CO_OP;
      const room = rooms.createRoom({ mode, difficulty: data.difficulty });
      rooms.register(room, { id, name, classId: data.classId });
      socket.data.name = name;
      socket.join(room.code);
      broadcastRoom(room);
      console.log(`[room] ${room.code} created by ${name} (${mode})`);
    });

    socket.on(C2S.JOIN_ROOM, (data = {}) => {
      if (!guard(3)) return;
      const code = String(data.code || '').toUpperCase();
      if (code.length !== 6) { fail(socket, 'INVALID_CODE'); return; }

      const name = sanitizeName(data.name);
      const result = rooms.join(code, { id, name, classId: data.classId });
      if (!result.ok) { fail(socket, result.code); return; }

      socket.data.name = name;
      socket.join(result.room.code);
      broadcastRoom(result.room);

      // A reconnecting operative rejoins the live match rather than the lobby.
      if (result.resumed && result.room.match) {
        result.room.match.restorePlayer(id);
        socket.emit(S2C.MATCH_START, result.room.match.payload);
      }
      socket.to(result.room.code).emit(S2C.PLAYER_JOINED, { id, name });
    });

    socket.on(C2S.LEAVE_ROOM, () => {
      const room = currentRoom();
      if (!room) return;
      socket.leave(room.code);
      if (room.match) room.match.removePlayer(id);
      rooms.leave(id);
      if (room.isEmpty) { stopCountdown(room.code); rooms.disband(room.code); return; }
      room.cancelCountdown();
      stopCountdown(room.code);
      broadcastRoom(room);
      io.to(room.code).emit(S2C.PLAYER_LEFT, { id });
    });

    socket.on(C2S.SET_READY, () => {
      if (!guard()) return;
      const room = currentRoom();
      if (!room) { fail(socket, 'NOT_IN_ROOM'); return; }
      room.setReady(id);
      // Un-readying during the countdown aborts the launch.
      if (room.state === ROOM_STATE.STARTING && !room.canStart) {
        room.cancelCountdown();
        stopCountdown(room.code);
      }
      broadcastRoom(room);
    });

    socket.on(C2S.SET_CLASS, (data = {}) => {
      if (!guard()) return;
      const room = currentRoom();
      if (!room) { fail(socket, 'NOT_IN_ROOM'); return; }
      room.setClass(id, data.classId);
      broadcastRoom(room);
    });

    socket.on(C2S.START_GAME, () => {
      if (!guard(2)) return;
      const room = currentRoom();
      if (!room) { fail(socket, 'NOT_IN_ROOM'); return; }
      if (room.hostId !== id) { fail(socket, 'NOT_HOST'); return; }
      if (room.inProgress) { fail(socket, 'ROOM_IN_PROGRESS'); return; }
      if (room.size < room.minPlayers) { fail(socket, 'NOT_ENOUGH_PLAYERS'); return; }
      if (!room.canStart) { fail(socket, 'NOT_READY'); return; }
      beginCountdown(room);
    });

    socket.on(C2S.LIST_ROOMS, () => {
      if (!guard()) return;
      socket.emit(S2C.ROOM_LIST, { rooms: rooms.listPublic() });
    });

    /* ---------------- gameplay ---------------- */

    socket.on(C2S.INPUT, (data) => {
      const runner = currentRunner();
      if (!runner) return;
      runner.handleInput(id, data);       // deliberately not rate limited
    });

    socket.on(C2S.ABILITY, (data = {}) => {
      const runner = currentRunner();
      if (!runner || !guard(2)) return;
      runner.handleAbility(id, data.ability);
    });

    socket.on(C2S.USE_ITEM, (data = {}) => {
      const runner = currentRunner();
      if (!runner || !guard()) return;
      runner.handleItem(id, data.item);
    });

    socket.on(C2S.ATTACK, () => {
      const runner = currentRunner();
      if (!runner || !guard()) return;
      runner.handleAttack(id);
    });

    socket.on(C2S.SABOTAGE, (data = {}) => {
      const runner = currentRunner();
      if (!runner || !guard(4)) return;
      const result = runner.handleSabotage(id, data.kind);
      if (!result.ok) fail(socket, 'INVALID_ACTION', result.reason);
    });

    socket.on(C2S.INTERACT, (data = {}) => {
      const runner = currentRunner();
      if (!runner || !guard(2)) return;
      const result = runner.handleInteract(id, data);
      if (result.ok && result.puzzle) {
        socket.emit(S2C.EVENT, [{
          type: 'puzzle', objectId: result.objectId, open: true, puzzle: result.puzzle
        }]);
      } else if (!result.ok) {
        fail(socket, 'INVALID_ACTION', result.reason);
      }
    });

    socket.on(C2S.PUZZLE_SUBMIT, (data = {}) => {
      const runner = currentRunner();
      if (!runner || !guard(2)) return;
      const result = runner.handlePuzzleSolve(id, data.objectId);
      if (!result.ok) fail(socket, 'INVALID_ACTION', result.reason);
    });

    socket.on(C2S.CHAT, (data = {}) => {
      if (!guard(2)) return;
      const room = currentRoom();
      if (!room) return;
      const text = String(data.text || '').slice(0, 140).replace(/[<>]/g, '');
      if (!text) return;
      io.to(room.code).emit(S2C.CHAT, { id, name: socket.data.name, text, at: Date.now() });
    });

    /* ---------------- meta ---------------- */

    socket.on(C2S.SUBMIT_SCORE, (data) => {
      if (!guard(3)) return;
      const entry = validateScoreSubmission(data);
      if (!entry) { fail(socket, 'INVALID_ACTION'); return; }
      leaderboard.submit(entry);
    });

    socket.on(C2S.GET_LEADERBOARD, (data = {}) => {
      if (!guard()) return;
      const board = typeof data.board === 'string' ? data.board : 'OVERALL';
      socket.emit(S2C.LEADERBOARD, { board, rows: leaderboard.get(board) });
    });

    socket.on(C2S.GET_DAILY, () => {
      if (!guard()) return;
      socket.emit(S2C.DAILY, { rows: leaderboard.daily() });
    });

    /* ---------------- teardown ---------------- */

    socket.on('disconnect', (reason) => {
      const room = currentRoom();
      limiter.forget(id);
      if (!room) return;

      if (room.state === ROOM_STATE.PLAYING && room.match) {
        // Hold the slot open - the operative may be back within the window.
        room.match.removePlayer(id);
        rooms.leave(id, { suspend: true });
      } else {
        rooms.leave(id);
      }

      if (room.isEmpty && room.reconnectSlots.size === 0) {
        stopCountdown(room.code);
        rooms.disband(room.code);
        return;
      }
      room.cancelCountdown();
      stopCountdown(room.code);
      broadcastRoom(room);
      io.to(room.code).emit(S2C.PLAYER_LEFT, { id, reason });
    });
  });

  /* ---------------- housekeeping ---------------- */

  const sweeper = setInterval(() => {
    const removed = rooms.sweep();
    for (const code of removed) stopCountdown(code);
  }, 30_000);

  return () => {
    clearInterval(sweeper);
    for (const handle of countdowns.values()) clearInterval(handle);
    countdowns.clear();
  };
}
