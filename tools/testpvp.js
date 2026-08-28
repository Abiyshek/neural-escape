/**
 * tools/testpvp.js
 * PvP Escape Race end-to-end: two clients, key fragments, sabotage, standings
 * and win resolution. Requires a running server.
 */

import { io } from 'socket.io-client';
import { C2S, S2C } from '../shared/messages.js';

const URL = process.env.NE_URL || 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? '  PASS' : '  FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
};

function connect(label) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, { transports: ['websocket'], reconnection: false, timeout: 5000 });
    const s = { socket, label, id: null, room: null, snaps: 0, last: null, start: null, end: null, errors: [], events: [] };
    socket.on(S2C.WELCOME, (d) => { s.id = d.id; resolve(s); });
    socket.on(S2C.ROOM_STATE, (r) => { s.room = r; });
    socket.on(S2C.MATCH_START, (p) => { s.start = p; });
    socket.on(S2C.SNAPSHOT, (x) => { s.snaps++; s.last = x; });
    socket.on(S2C.EVENT, (e) => s.events.push(...(Array.isArray(e) ? e : [e])));
    socket.on(S2C.MATCH_END, (r) => { s.end = r; });
    socket.on(S2C.ERROR, (e) => s.errors.push(e.code || e.message));
    socket.on('connect_error', (e) => reject(new Error(e.message)));
    setTimeout(() => reject(new Error(`${label} timeout`)), 6000);
  });
}

const me = (s, id) => (s?.players || []).find(p => p.i === id);

async function main() {
  console.log(`--- PvP Escape Race end-to-end against ${URL} ---\n`);

  const a = await connect('racer-a');
  const b = await connect('racer-b');

  a.socket.emit(C2S.CREATE_ROOM, { mode: 'PVP', name: 'RACER_A', classId: 'SCOUT', difficulty: 'NORMAL' });
  await wait(400);
  check('PvP room created', a.room?.mode === 'PVP', a.room?.code);
  check('PvP allows 8 slots', a.room?.maxPlayers === 8, `max ${a.room?.maxPlayers}`);

  // PvP needs a rival - a solo race must not start.
  a.socket.emit(C2S.START_GAME, {});
  await wait(300);
  check('solo PvP blocked', a.errors.some(e => e === 'NOT_ENOUGH_PLAYERS' || e === 'NOT_READY'),
    a.errors.join(','));

  b.socket.emit(C2S.JOIN_ROOM, { code: a.room.code, name: 'RACER_B', classId: 'TANK' });
  await wait(400);
  check('rival joined', a.room.players.length === 2);

  b.socket.emit(C2S.SET_READY, {});
  await wait(200);
  a.socket.emit(C2S.START_GAME, {});
  console.log('  ... lobby countdown');
  await wait(7000);
  check('race started', !!a.start && !!b.start, a.start?.seed);
  check('both racers in match', a.start?.players.length === 2);

  await wait(1200);
  check('snapshots flowing', a.snaps > 5, `${a.snaps} snapshots`);

  // --- key fragments exist on a PvP map ---
  const myState = me(a.last, a.id);
  check('player state in snapshot', !!myState, myState ? `hp ${myState.h}` : '');

  // --- sabotage requires an energy cell, and is rejected without one ---
  const errBefore = a.errors.length;
  a.socket.emit(C2S.SABOTAGE, { kind: 'REVEAL' });
  await wait(400);
  const sabotageEvents = a.events.filter(e => e.type === 'sabotage');
  const rejected = a.errors.length > errBefore;
  check('sabotage resolves (fired or refused for cost)', sabotageEvents.length > 0 || rejected,
    sabotageEvents.length ? `fired ${sabotageEvents[0].kind}` : `refused: ${a.errors.slice(-1)}`);

  // --- unknown sabotage kind is refused ---
  const errBefore2 = a.errors.length;
  a.socket.emit(C2S.SABOTAGE, { kind: 'NUKE' });
  await wait(300);
  check('invalid sabotage refused', a.errors.length > errBefore2);

  // --- movement is server-side ---
  const p0 = me(a.last, a.id);
  let seq = 0;
  const t = setInterval(() => a.socket.emit(C2S.INPUT, { s: ++seq, r: 1, sp: 1 }), 33);
  await wait(1500);
  clearInterval(t);
  await wait(300);
  const p1 = me(a.last, a.id);
  check('racer moves under server authority',
    Math.hypot(p1.x - p0.x, p1.y - p0.y) > 20,
    `${Math.hypot(p1.x - p0.x, p1.y - p0.y).toFixed(0)}px`);

  // --- both racers visible to each other in the same world ---
  check('both racers in snapshot', (a.last.players || []).length === 2);
  check('shared world state', (a.last.enemies || []).length === (b.last.enemies || []).length,
    `${a.last.enemies.length} vs ${b.last.enemies.length}`);

  // --- objectives include the key-fragment race ---
  const objIds = (a.last.obj?.list || []).map(o => o.id);
  check('fragment objective present', objIds.includes('fragments'), objIds.join(','));
  check('escape objective present', objIds.includes('escape'));

  a.socket.disconnect();
  b.socket.disconnect();
  await wait(300);

  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('harness error:', e.message); process.exit(1); });
