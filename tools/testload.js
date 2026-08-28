/**
 * tools/testload.js
 * Capacity measurement: how many concurrent matches can one Node process tick
 * inside its frame budget, and how big is a snapshot on the wire?
 *
 * This is the number that decides how many rooms a single server can host.
 * Usage: node tools/testload.js [roomCount] [playersPerRoom]
 */

import { Match } from '../shared/sim/match.js';
import { MAPGEN, NET } from '../shared/gameConfig.js';
import { GAME_MODE, DIFFICULTY } from '../shared/constants.js';

const ROOMS = Number(process.argv[2] || 40);
const PLAYERS = Number(process.argv[3] || 4);
const SECONDS = 10;
const dt = 1 / NET.tickRate;
const budgetMs = 1000 / NET.tickRate;

console.log(`--- capacity: ${ROOMS} rooms x ${PLAYERS} players, ${NET.tickRate}Hz, budget ${budgetMs.toFixed(1)}ms/tick ---\n`);

const t0 = Date.now();
const matches = [];
for (let i = 0; i < ROOMS; i++) {
  matches.push(new Match({
    mode: GAME_MODE.CO_OP,
    difficulty: DIFFICULTY.NORMAL,
    seed: `load-${i}`,
    mapConfig: MAPGEN.coop,
    authority: true,
    players: Array.from({ length: PLAYERS }, (_, p) => ({
      id: `r${i}p${p}`, name: `P${p}`, classId: ['HACKER', 'ENGINEER', 'SCOUT', 'TANK'][p % 4]
    }))
  }));
}
console.log(`world generation: ${Date.now() - t0}ms for ${ROOMS} rooms (${((Date.now() - t0) / ROOMS).toFixed(1)}ms each)\n`);

const tickTimes = [];
const ticks = SECONDS * NET.tickRate;
let snapshotBytes = 0;
let snapshotCount = 0;
const snapshotEvery = Math.round(NET.tickRate / NET.snapshotRate);

for (let t = 0; t < ticks; t++) {
  // Keep every player moving so the AI actually has something to react to.
  for (const m of matches) {
    for (const p of m.players.values()) {
      m.setInput(p.id, {
        seq: t,
        right: (t % 120) < 60, left: (t % 120) >= 60,
        down: (t % 200) < 100, sprint: t % 7 === 0
      });
    }
  }

  const start = performance.now();
  for (const m of matches) m.update(dt);
  const elapsed = performance.now() - start;
  tickTimes.push(elapsed);

  for (const m of matches) m.drainEvents();

  if (t % snapshotEvery === 0) {
    for (const m of matches) {
      snapshotBytes += JSON.stringify(m.serializeSnapshot()).length;
      snapshotCount++;
    }
  }
}

tickTimes.sort((a, b) => a - b);
const avg = tickTimes.reduce((a, b) => a + b, 0) / tickTimes.length;
const p50 = tickTimes[Math.floor(tickTimes.length * 0.5)];
const p95 = tickTimes[Math.floor(tickTimes.length * 0.95)];
const p99 = tickTimes[Math.floor(tickTimes.length * 0.99)];
const worst = tickTimes[tickTimes.length - 1];
const perRoom = avg / ROOMS;
const headroom = (budgetMs / avg);
const avgSnapBytes = snapshotBytes / snapshotCount;

// Outbound bandwidth: every player in a room receives every snapshot.
const perPlayerKbps = (avgSnapBytes * NET.snapshotRate * 8) / 1000;
const totalMbps = (avgSnapBytes * NET.snapshotRate * 8 * ROOMS * PLAYERS) / 1e6;

console.log(`tick time for all ${ROOMS} rooms:`);
console.log(`  avg ${avg.toFixed(2)}ms   p50 ${p50.toFixed(2)}ms   p95 ${p95.toFixed(2)}ms   p99 ${p99.toFixed(2)}ms   max ${worst.toFixed(2)}ms`);
console.log(`  per room: ${perRoom.toFixed(3)}ms`);
console.log(`  budget use: ${((avg / budgetMs) * 100).toFixed(1)}%  (${headroom.toFixed(1)}x headroom)`);
console.log(`\nestimated ceiling on this machine: ~${Math.floor(budgetMs * 0.5 / perRoom)} rooms at 50% CPU`);
console.log(`                                    ~${Math.floor(budgetMs * 0.8 / perRoom)} rooms at 80% CPU`);

console.log(`\nsnapshot size: ${(avgSnapBytes / 1024).toFixed(2)} KB (uncompressed JSON)`);
console.log(`  per player:  ${perPlayerKbps.toFixed(0)} kbps down`);
console.log(`  ${ROOMS} rooms x ${PLAYERS}: ${totalMbps.toFixed(1)} Mbps outbound`);

const alive = matches.filter(m => m.state === 'PLAYING').length;
console.log(`\n${alive}/${ROOMS} matches still running after ${SECONDS}s`);
