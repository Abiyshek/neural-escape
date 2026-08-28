/**
 * tools/testmatch.js
 * Headless simulation harness. Runs a full match with scripted bot input to
 * prove the shared core works before any rendering exists.
 */

import { Match } from '../shared/sim/match.js';
import { GAME_MODE, DIFFICULTY } from '../shared/constants.js';
import { MAPGEN } from '../shared/gameConfig.js';
import { RNG } from '../shared/rng.js';

function run(mode, mapConfig, seconds, playerDefs, seed) {
  const match = new Match({
    mode, difficulty: DIFFICULTY.NORMAL, seed,
    mapConfig, players: playerDefs
  });

  const rng = new RNG(`${seed}:bot`);
  const dt = 1 / 60;
  let events = 0;
  const eventTypes = new Map();
  const dirs = new Map();

  for (let i = 0; i < seconds * 60; i++) {
    for (const p of match.playerList()) {
      if (i % 30 === 0 || !dirs.has(p.id)) {
        dirs.set(p.id, {
          up: rng.bool(0.4), down: rng.bool(0.4), left: rng.bool(0.4), right: rng.bool(0.4),
          sprint: rng.bool(0.3), interact: rng.bool(0.35)
        });
      }
      match.setInput(p.id, { ...dirs.get(p.id), seq: i });
    }
    match.update(dt);
    for (const e of match.drainEvents()) {
      events++;
      eventTypes.set(e.type, (eventTypes.get(e.type) || 0) + 1);
    }
    if (match.state !== 'PLAYING') break;
  }

  const p0 = match.playerList()[0];
  const top = [...eventTypes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([k, v]) => `${k}:${v}`).join(' ');
  console.log(
    `${mode.padEnd(16)} ${match.state.padEnd(9)} t=${match.time.toFixed(1)}s ` +
    `enemies=${String(match.enemies.length).padStart(2)} alert=${match.alert.name.padEnd(8)} ` +
    `hp=${Math.round(p0.health)} det=${p0.stats.detections} evt=${events}`
  );
  console.log(`  ${top}`);
  console.log(`  nexus: ${JSON.stringify(match.nexus.profile())}`);
  return match;
}

const P1 = [{ id: 'p1', name: 'ALPHA', classId: 'HACKER' }];
const P4 = [
  { id: 'p1', name: 'ALPHA', classId: 'HACKER' },
  { id: 'p2', name: 'BRAVO', classId: 'ENGINEER' },
  { id: 'p3', name: 'CHARLIE', classId: 'SCOUT' },
  { id: 'p4', name: 'DELTA', classId: 'TANK' }
];

console.log('--- headless match simulation ---');
run(GAME_MODE.TRAINING, MAPGEN.training, 40, P1, 's1');
run(GAME_MODE.SINGLE_PLAYER, MAPGEN.levels[0], 60, P1, 's2');
run(GAME_MODE.SINGLE_PLAYER, MAPGEN.levels[2], 60, P1, 's3');
run(GAME_MODE.SINGLE_PLAYER, MAPGEN.levels[4], 60, P1, 's4');
run(GAME_MODE.CO_OP, MAPGEN.coop, 60, P4, 's5');
run(GAME_MODE.PVP, MAPGEN.pvp, 60, P4, 's6');
run(GAME_MODE.AI_HUNTER, MAPGEN.daily, 60, P1, 's7');
run(GAME_MODE.DAILY_CHALLENGE, MAPGEN.daily, 60, P1, 's8');

// Snapshot round trip: a fresh client-side match must accept server state.
const server = run(GAME_MODE.CO_OP, MAPGEN.coop, 10, P4, 's9');
const client = new Match({
  mode: GAME_MODE.CO_OP, seed: 's9', mapConfig: MAPGEN.coop,
  players: [], authority: false
});
client.applySnapshot(server.serializeSnapshot(), 'p1');
console.log(
  `snapshot roundtrip: players=${client.players.size} enemies=${client.enemies.length} ` +
  `alert=${client.alert.name} t=${client.time.toFixed(1)}`
);
