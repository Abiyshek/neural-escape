/**
 * tools/testmap.js
 * Offline harness: generates every level across many seeds and reports
 * solvability, room counts and door mix. Run with `node tools/testmap.js`.
 */

import { generateMap, verifySolvable, getTile } from '../shared/mapgen.js';
import { MAPGEN } from '../shared/gameConfig.js';
import { TILE, DOOR_TYPE } from '../shared/constants.js';

const configs = [
  ...MAPGEN.levels,
  MAPGEN.training,
  MAPGEN.coop,
  MAPGEN.pvp,
  MAPGEN.daily
];

const SEEDS = Number(process.argv[2] || 40);
let failures = 0;
let totalAttempts = 0;
let degraded = 0;

for (const cfg of configs) {
  let rooms = 0;
  let doors = 0;
  let locked = 0;
  let t0 = Date.now();
  for (let s = 0; s < SEEDS; s++) {
    const map = generateMap(cfg, `seed-${cfg.id}-${s}`, { coop: cfg.id === 90, playerCount: 4 });
    const check = verifySolvable(map);
    totalAttempts += map.attempts || 1;
    if (map.degraded) degraded++;
    if (!check.solvable) {
      failures++;
      console.log(`  !! UNSOLVABLE ${cfg.name} seed ${s}`);
    }
    rooms += map.rooms.length;
    doors += map.doors.length;
    locked += map.doors.filter(d => d.locked).length;
  }
  const ms = Date.now() - t0;
  console.log(
    `${cfg.name.padEnd(16)} rooms~${(rooms / SEEDS).toFixed(1).padStart(5)}` +
    ` doors~${(doors / SEEDS).toFixed(1).padStart(5)}` +
    ` locked~${(locked / SEEDS).toFixed(1).padStart(4)}` +
    ` ${(ms / SEEDS).toFixed(1)}ms/map`
  );
}

console.log(`\nseeds/level=${SEEDS} failures=${failures} degraded=${degraded} avgAttempts=${(totalAttempts / (configs.length * SEEDS)).toFixed(2)}`);

// ASCII dump of one map so layout problems are visible at a glance.
if (process.argv.includes('--dump')) {
  const map = generateMap(MAPGEN.levels[1], 'demo-dump', {});
  const glyph = { [TILE.VOID]: ' ', [TILE.WALL]: '#', [TILE.FLOOR]: '.', [TILE.DOOR]: '+', [TILE.HAZARD]: '~', [TILE.EXIT]: 'E', [TILE.VENT]: 'v' };
  const grid = [];
  for (let y = 0; y < map.h; y++) {
    let row = '';
    for (let x = 0; x < map.w; x++) row += glyph[getTile(map, x, y)] ?? '?';
    grid.push(row.split(''));
  }
  for (const d of map.doors) grid[d.y][d.x] = d.locked ? (d.type === DOOR_TYPE.SECURITY ? 'S' : d.type === DOOR_TYPE.EMERGENCY ? 'P' : 'L') : '+';
  for (const o of map.objects) {
    const c = { SPAWN: '@', EXIT: 'X', TERMINAL: 'T', GENERATOR: 'G', LOOT: '$', CORE: 'O' }[o.type];
    if (c) grid[o.y][o.x] = c;
  }
  for (const e of map.enemies) grid[e.y][e.x] = 'e';
  console.log('\n' + grid.map(r => r.join('')).join('\n'));
  console.log('\n@ spawn  X exit  T terminal  G generator  $ loot  e enemy  L card  S security  P power');
}
