/**
 * tools/testnet.js
 * End-to-end multiplayer smoke test. Connects real Socket.IO clients to a
 * running server, creates a room, joins it, launches the match and verifies
 * that authoritative snapshots arrive and inputs move the player.
 *
 * Usage: start the server, then `node tools/testnet.js`
 */

import { io } from 'socket.io-client';
import { C2S, S2C } from '../shared/messages.js';

const URL = process.env.NE_URL || 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function connect(label) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, { transports: ['websocket'], reconnection: false, timeout: 5000 });
    const state = { socket, label, id: null, room: null, snapshots: 0, matchStart: null, ended: null, errors: [] };
    socket.on('connect', () => { });
    socket.on(S2C.WELCOME, (d) => { state.id = d.id; resolve(state); });
    socket.on(S2C.ROOM_STATE, (r) => { state.room = r; });
    socket.on(S2C.MATCH_START, (p) => { state.matchStart = p; });
    socket.on(S2C.SNAPSHOT, (s) => { state.snapshots++; state.lastSnapshot = s; });
    socket.on(S2C.MATCH_END, (r) => { state.ended = r; });
    socket.on(S2C.ERROR, (e) => state.errors.push(e.code || e.message));
    socket.on('connect_error', (e) => reject(new Error(`${label}: ${e.message}`)));
    setTimeout(() => reject(new Error(`${label}: handshake timeout`)), 6000);
  });
}

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? '  PASS' : '  FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
};

async function main() {
  console.log(`--- multiplayer end-to-end against ${URL} ---\n`);

  const host = await connect('host');
  const guest = await connect('guest');
  check('two clients connected', !!host.id && !!guest.id, `${host.id} / ${guest.id}`);

  // --- create room ---
  host.socket.emit(C2S.CREATE_ROOM, { mode: 'CO_OP', name: 'HOSTER', classId: 'HACKER', difficulty: 'NORMAL' });
  await wait(300);
  check('room created', !!host.room && host.room.code.length === 6, host.room && host.room.code);
  check('host flagged', !!host.room && host.room.players[0].isHost);

  const code = host.room.code;

  // --- bad code rejected ---
  guest.socket.emit(C2S.JOIN_ROOM, { code: 'ZZZ', name: 'GUEST', classId: 'TANK' });
  await wait(200);
  check('invalid code rejected', guest.errors.includes('INVALID_CODE'), guest.errors.join(','));

  guest.socket.emit(C2S.JOIN_ROOM, { code: 'AAAAAA', name: 'GUEST', classId: 'TANK' });
  await wait(200);
  check('unknown room rejected', guest.errors.includes('ROOM_NOT_FOUND'));

  // --- join ---
  guest.socket.emit(C2S.JOIN_ROOM, { code, name: 'GUEST', classId: 'TANK' });
  await wait(300);
  check('guest joined', guest.room && guest.room.players.length === 2, `${guest.room?.players.length} players`);
  check('host sees guest', host.room.players.length === 2);

  // --- class change ---
  guest.socket.emit(C2S.SET_CLASS, { classId: 'SCOUT' });
  await wait(200);
  check('class change synced',
    host.room.players.find(p => p.id === guest.id)?.classId === 'SCOUT');

  // --- start blocked until ready ---
  host.socket.emit(C2S.START_GAME, {});
  await wait(200);
  check('start blocked when not ready', host.errors.includes('NOT_READY'), host.errors.join(','));

  // --- non-host cannot start ---
  guest.socket.emit(C2S.SET_READY, {});
  await wait(150);
  guest.socket.emit(C2S.START_GAME, {});
  await wait(200);
  check('non-host cannot start', guest.errors.includes('NOT_HOST'));

  // --- launch ---
  host.socket.emit(C2S.START_GAME, {});
  console.log('  ... waiting for lobby countdown');
  await wait(7000);
  check('match started', !!host.matchStart && !!guest.matchStart, host.matchStart?.seed);
  check('both clients same seed', host.matchStart?.seed === guest.matchStart?.seed);
  check('match carries both players', host.matchStart?.players.length === 2);

  // --- authoritative snapshots ---
  const snapsAt = host.snapshots;
  await wait(1500);
  const rate = (host.snapshots - snapsAt) / 1.5;
  check('snapshots streaming', host.snapshots > snapsAt, `~${rate.toFixed(0)}/s`);

  // --- input actually moves the server-side player ---
  const findMe = (s, id) => (s?.players || []).find(p => p.i === id);
  const before = findMe(host.lastSnapshot, host.id);
  let seq = 0;
  const inputTimer = setInterval(() => {
    host.socket.emit(C2S.INPUT, { s: ++seq, u: 0, d: 0, l: 0, r: 1, sp: 1, e: 0 });
  }, 33);
  await wait(1500);
  clearInterval(inputTimer);
  await wait(300);
  const after = findMe(host.lastSnapshot, host.id);
  const moved = before && after ? Math.hypot(after.x - before.x, after.y - before.y) : 0;
  check('server moved player from input', moved > 20, `${moved.toFixed(0)}px`);

  // --- world simulated server-side ---
  check('enemies simulated', (host.lastSnapshot?.enemies || []).length > 0,
    `${host.lastSnapshot?.enemies.length} units`);
  check('objectives present', (host.lastSnapshot?.obj?.list || []).length > 0);

  // --- disconnect handling ---
  guest.socket.disconnect();
  await wait(600);
  check('server survives disconnect', host.socket.connected);

  // --- leaderboard ---
  host.socket.emit(C2S.SUBMIT_SCORE, {
    name: 'TESTER', score: 4242, time: 123.4, mode: 'CO_OP', level: 90, victory: true
  });
  await wait(300);
  const lb = await new Promise((resolve) => {
    host.socket.once(S2C.LEADERBOARD, resolve);
    host.socket.emit(C2S.GET_LEADERBOARD, { board: 'OVERALL' });
  });
  check('leaderboard records score', (lb.rows || []).some(r => r.name === 'TESTER'),
    `${lb.rows?.length} rows`);

  // --- rejected garbage score ---
  const errCount = host.errors.length;
  host.socket.emit(C2S.SUBMIT_SCORE, { name: 'CHEAT', score: 99999999, time: 0.001, mode: 'CO_OP' });
  await wait(300);
  check('impossible score rejected', host.errors.length > errCount, host.errors.slice(-1).join());

  host.socket.disconnect();
  await wait(300);

  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('\nharness error:', err.message);
  process.exit(1);
});
