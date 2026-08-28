/**
 * shared/mapgen.js
 * Deterministic BSP facility generator.
 *
 * Generation is pure: the same (seed, config) always produces the same facility.
 * That is what lets the server send a room a 12-byte seed instead of a map, and
 * what makes the Daily Challenge identical for every player in the world.
 *
 * Solvability is not assumed - `verifySolvable` replays the map as a player
 * would (collect reachable items, open the doors those items afford, repeat) and
 * generation retries with a derived seed until the exit is provably reachable.
 */

import { DOOR_TYPE, ENEMY_TYPE, ITEM, OBJECT_TYPE, TILE } from './constants.js';
import { RNG } from './rng.js';

const MAX_ATTEMPTS = 12;

/* ------------------------------------------------------------------ *
 * BSP tree
 * ------------------------------------------------------------------ */

class Leaf {
  constructor(x, y, w, h, depth) {
    this.x = x; this.y = y; this.w = w; this.h = h;
    this.depth = depth;
    this.left = null;
    this.right = null;
    this.room = null;
  }
  get isLeaf() { return !this.left && !this.right; }
}

function splitLeaf(leaf, rng, minSize, maxDepth) {
  if (leaf.depth >= maxDepth) return false;
  if (leaf.w < minSize * 2 + 3 && leaf.h < minSize * 2 + 3) return false;

  let horizontal;
  if (leaf.w / leaf.h >= 1.3) horizontal = false;
  else if (leaf.h / leaf.w >= 1.3) horizontal = true;
  else horizontal = rng.bool();

  if (horizontal && leaf.h < minSize * 2 + 3) horizontal = false;
  if (!horizontal && leaf.w < minSize * 2 + 3) horizontal = true;

  const extent = horizontal ? leaf.h : leaf.w;
  if (extent < minSize * 2 + 3) return false;

  const cut = rng.int(minSize + 1, extent - minSize - 1);
  if (horizontal) {
    leaf.left = new Leaf(leaf.x, leaf.y, leaf.w, cut, leaf.depth + 1);
    leaf.right = new Leaf(leaf.x, leaf.y + cut, leaf.w, leaf.h - cut, leaf.depth + 1);
  } else {
    leaf.left = new Leaf(leaf.x, leaf.y, cut, leaf.h, leaf.depth + 1);
    leaf.right = new Leaf(leaf.x + cut, leaf.y, leaf.w - cut, leaf.h, leaf.depth + 1);
  }
  splitLeaf(leaf.left, rng, minSize, maxDepth);
  splitLeaf(leaf.right, rng, minSize, maxDepth);
  return true;
}

function collectLeaves(leaf, out = []) {
  if (leaf.isLeaf) out.push(leaf);
  else { collectLeaves(leaf.left, out); collectLeaves(leaf.right, out); }
  return out;
}

/* ------------------------------------------------------------------ *
 * Grid helpers
 * ------------------------------------------------------------------ */

function makeGrid(w, h) {
  const tiles = new Uint8Array(w * h);
  tiles.fill(TILE.WALL);
  return tiles;
}

const idx = (map, x, y) => y * map.w + x;

export function getTile(map, x, y) {
  if (x < 0 || y < 0 || x >= map.w || y >= map.h) return TILE.VOID;
  return map.tiles[y * map.w + x];
}

function setTile(map, x, y, t) {
  if (x < 0 || y < 0 || x >= map.w || y >= map.h) return;
  map.tiles[y * map.w + x] = t;
}

function carveRect(map, x, y, w, h, tile = TILE.FLOOR) {
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) setTile(map, i, j, tile);
  }
}

const inRoom = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/* ------------------------------------------------------------------ *
 * Corridors
 * ------------------------------------------------------------------ */

function corridorTiles(x1, y1, x2, y2, horizontalFirst) {
  const tiles = [];
  let x = x1;
  let y = y1;
  const stepTo = (tx, ty, axis) => {
    while (axis === 'x' ? x !== tx : y !== ty) {
      tiles.push({ x, y });
      if (axis === 'x') x += Math.sign(tx - x);
      else y += Math.sign(ty - y);
    }
  };
  if (horizontalFirst) { stepTo(x2, y1, 'x'); stepTo(x2, y2, 'y'); }
  else { stepTo(x1, y2, 'y'); stepTo(x2, y2, 'x'); }
  tiles.push({ x: x2, y: y2 });
  return tiles;
}

/* ------------------------------------------------------------------ *
 * Generation
 * ------------------------------------------------------------------ */

/**
 * @param {object} cfg  a MAPGEN level descriptor from gameConfig
 * @param {string|number} seed
 * @param {object} opts { coop:boolean, playerCount:number, difficultyMul:number }
 */
export function generateMap(cfg, seed, opts = {}) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const attemptSeed = attempt === 0 ? seed : `${seed}#retry${attempt}`;
    const map = buildOnce(cfg, attemptSeed, opts);
    if (verifySolvable(map).solvable) {
      map.attempts = attempt + 1;
      return map;
    }
  }
  // Guaranteed fallback: build once more and unlock everything. A player should
  // never be handed an unwinnable facility, even if the locking pass misbehaves.
  const map = buildOnce(cfg, `${seed}#safe`, opts);
  for (const d of map.doors) {
    d.type = DOOR_TYPE.NORMAL;
    d.locked = false;
    d.requires = null;
  }
  map.degraded = true;
  map.attempts = MAX_ATTEMPTS + 1;
  return map;
}

function buildOnce(cfg, seed, opts) {
  const rng = new RNG(seed);
  const map = {
    seed: String(seed),
    levelId: cfg.id,
    name: cfg.name,
    w: cfg.w,
    h: cfg.h,
    tiles: makeGrid(cfg.w, cfg.h),
    rooms: [],
    doors: [],
    objects: [],
    enemies: [],
    cameras: [],
    edges: [],
    zones: [],
    spawn: { x: 2, y: 2 },
    exit: { x: cfg.w - 3, y: cfg.h - 3 },
    boss: !!cfg.boss,
    coop: !!opts.coop,
    degraded: false
  };

  /* ---- rooms ---- */
  const root = new Leaf(1, 1, cfg.w - 2, cfg.h - 2, 0);
  splitLeaf(root, rng, cfg.minRoom, cfg.maxDepth);
  const leaves = collectLeaves(root);

  for (const leaf of leaves) {
    const marginX = Math.min(2, Math.max(1, (leaf.w - 4) >> 1));
    const marginY = Math.min(2, Math.max(1, (leaf.h - 4) >> 1));
    const maxW = leaf.w - marginX * 2;
    const maxH = leaf.h - marginY * 2;
    if (maxW < 3 || maxH < 3) continue;
    const rw = rng.int(Math.max(3, Math.floor(maxW * 0.6)), maxW);
    const rh = rng.int(Math.max(3, Math.floor(maxH * 0.6)), maxH);
    const rx = leaf.x + rng.int(marginX, leaf.w - rw - marginX);
    const ry = leaf.y + rng.int(marginY, leaf.h - rh - marginY);
    const room = {
      id: map.rooms.length,
      x: rx, y: ry, w: rw, h: rh,
      cx: (rx + (rw >> 1)) | 0,
      cy: (ry + (rh >> 1)) | 0,
      depth: leaf.depth,
      type: 'ROOM',
      zone: 0
    };
    leaf.room = room;
    map.rooms.push(room);
    carveRect(map, rx, ry, rw, rh, TILE.FLOOR);
  }

  if (map.rooms.length < 3) {
    // Degenerate split (tiny config). Force a simple three-room fallback.
    return buildFallback(cfg, seed, opts);
  }

  /* ---- corridors: BSP sibling connection produces a spanning tree ---- */
  connectLeaves(root, map, rng);

  /* ---- a few loop corridors so the facility is not a pure tree ---- */
  const loopCount = Math.max(1, Math.floor(map.rooms.length * 0.18));
  for (let i = 0; i < loopCount; i++) {
    const a = rng.pick(map.rooms);
    const candidates = map.rooms
      .filter(r => r.id !== a.id && !hasEdge(map, a.id, r.id))
      .sort((p, q) => roomDist(a, p) - roomDist(a, q))
      .slice(0, 3);
    const b = rng.pick(candidates);
    if (!b) continue;
    createCorridor(map, a, b, rng, false);
  }

  /* ---- spawn / exit ---- */
  const spawnRoom = map.rooms[0];
  spawnRoom.type = 'SPAWN';
  const treeDist = roomTreeDistances(map, spawnRoom.id);
  let exitRoom = spawnRoom;
  let best = -1;
  for (const r of map.rooms) {
    const d = treeDist[r.id];
    if (d !== undefined && d > best) { best = d; exitRoom = r; }
  }
  exitRoom.type = 'EXIT';
  map.spawn = { x: spawnRoom.cx, y: spawnRoom.cy };
  map.exit = { x: exitRoom.cx, y: exitRoom.cy };
  map.spawnRoomId = spawnRoom.id;
  map.exitRoomId = exitRoom.id;
  carveRect(map, exitRoom.cx - 1, exitRoom.cy - 1, 3, 3, TILE.FLOOR);
  setTile(map, exitRoom.cx, exitRoom.cy, TILE.EXIT);

  /* ---- locking pass ---- */
  applyLocks(map, cfg, rng, opts);

  /* ---- contents ---- */
  placeObjects(map, cfg, rng, opts);
  placeEnemies(map, cfg, rng, opts);
  placeHazards(map, cfg, rng);

  return map;
}

function buildFallback(cfg, seed, opts) {
  const rng = new RNG(`${seed}#fallback`);
  const map = {
    seed: String(seed), levelId: cfg.id, name: cfg.name, w: cfg.w, h: cfg.h,
    tiles: makeGrid(cfg.w, cfg.h), rooms: [], doors: [], objects: [], enemies: [],
    cameras: [], edges: [], zones: [], spawn: { x: 3, y: 3 },
    exit: { x: cfg.w - 4, y: cfg.h - 4 }, boss: !!cfg.boss, coop: !!opts.coop, degraded: true
  };
  const rw = Math.floor((cfg.w - 6) / 3);
  for (let i = 0; i < 3; i++) {
    const rx = 2 + i * (rw + 1);
    const room = {
      id: i, x: rx, y: 2, w: rw - 1, h: cfg.h - 4,
      cx: rx + ((rw - 1) >> 1), cy: 2 + ((cfg.h - 4) >> 1),
      depth: 1, type: i === 0 ? 'SPAWN' : i === 2 ? 'EXIT' : 'ROOM', zone: 0
    };
    map.rooms.push(room);
    carveRect(map, room.x, room.y, room.w, room.h, TILE.FLOOR);
  }
  for (let i = 0; i < 2; i++) createCorridor(map, map.rooms[i], map.rooms[i + 1], rng, true);
  map.spawnRoomId = 0;
  map.exitRoomId = 2;
  map.spawn = { x: map.rooms[0].cx, y: map.rooms[0].cy };
  map.exit = { x: map.rooms[2].cx, y: map.rooms[2].cy };
  setTile(map, map.exit.x, map.exit.y, TILE.EXIT);
  placeObjects(map, cfg, rng, opts);
  placeEnemies(map, cfg, rng, opts);
  return map;
}

const roomDist = (a, b) => Math.abs(a.cx - b.cx) + Math.abs(a.cy - b.cy);
const hasEdge = (map, a, b) =>
  map.edges.some(e => (e.a === a && e.b === b) || (e.a === b && e.b === a));

function connectLeaves(leaf, map, rng) {
  if (leaf.isLeaf) return leaf.room;
  const a = connectLeaves(leaf.left, map, rng);
  const b = connectLeaves(leaf.right, map, rng);
  if (a && b) createCorridor(map, a, b, rng, true);
  return a || b;
}

/** Carve a corridor and register the room-graph edge plus its doors. */
function createCorridor(map, a, b, rng, isTreeEdge) {
  const horizontalFirst = rng.bool();
  const path = corridorTiles(a.cx, a.cy, b.cx, b.cy, horizontalFirst);
  for (const t of path) {
    if (getTile(map, t.x, t.y) === TILE.WALL || getTile(map, t.x, t.y) === TILE.VOID) {
      setTile(map, t.x, t.y, TILE.FLOOR);
    }
  }

  // Door candidates: first tile outside room A, last tile outside room B.
  let exitA = -1;
  let entryB = -1;
  for (let i = 0; i < path.length; i++) {
    if (exitA === -1 && !inRoom(a, path[i].x, path[i].y)) exitA = i;
  }
  for (let i = path.length - 1; i >= 0; i--) {
    if (entryB === -1 && !inRoom(b, path[i].x, path[i].y)) entryB = i;
  }

  const edge = { a: a.id, b: b.id, tree: !!isTreeEdge, doors: [] };
  const addDoor = (tile) => {
    if (!tile) return;
    if (map.doors.some(d => d.x === tile.x && d.y === tile.y)) return;
    const door = {
      id: map.doors.length,
      x: tile.x, y: tile.y,
      type: DOOR_TYPE.NORMAL,
      requires: null,
      locked: false,
      open: false,
      hackProgress: 0,
      hackTier: 0,
      edge: map.edges.length,
      roomA: a.id,
      roomB: b.id
    };
    setTile(map, tile.x, tile.y, TILE.DOOR);
    map.doors.push(door);
    edge.doors.push(door.id);
  };

  if (exitA >= 0 && exitA < path.length) addDoor(path[exitA]);
  if (entryB >= 0 && entryB !== exitA) addDoor(path[entryB]);

  map.edges.push(edge);
  return edge;
}

/** Room-graph BFS distances (in rooms) from a starting room. */
function roomTreeDistances(map, startId, blockedEdges = new Set()) {
  const adj = buildAdjacency(map, blockedEdges);
  const dist = {};
  dist[startId] = 0;
  const queue = [startId];
  while (queue.length) {
    const cur = queue.shift();
    for (const n of adj[cur] || []) {
      if (dist[n.room] === undefined) {
        dist[n.room] = dist[cur] + 1;
        queue.push(n.room);
      }
    }
  }
  return dist;
}

function buildAdjacency(map, blockedEdges = new Set()) {
  const adj = {};
  for (const r of map.rooms) adj[r.id] = [];
  map.edges.forEach((e, i) => {
    if (blockedEdges.has(i)) return;
    adj[e.a].push({ room: e.b, edge: i });
    adj[e.b].push({ room: e.a, edge: i });
  });
  return adj;
}

/** Room path from spawn to exit across tree edges only. */
function roomPath(map, fromId, toId) {
  const adj = buildAdjacency(map);
  const prev = { [fromId]: null };
  const queue = [fromId];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === toId) break;
    for (const n of adj[cur] || []) {
      if (prev[n.room] === undefined) {
        prev[n.room] = { room: cur, edge: n.edge };
        queue.push(n.room);
      }
    }
  }
  if (prev[toId] === undefined) return null;
  const path = [];
  let cur = toId;
  while (prev[cur]) {
    path.push({ from: prev[cur].room, to: cur, edge: prev[cur].edge });
    cur = prev[cur].room;
  }
  path.reverse();
  return path;
}

/**
 * Lock a handful of doors on the critical path and record the "zone" each room
 * belongs to. Zone N is everything reachable after opening locks 1..N but not
 * lock N+1 - which is exactly where lock N+1's key must live.
 */
function applyLocks(map, cfg, rng, opts) {
  const path = roomPath(map, map.spawnRoomId, map.exitRoomId);
  if (!path || path.length === 0) return;

  const budget = Math.min(cfg.lockedDoors || 0, path.length);
  if (budget === 0) { assignZones(map, []); return; }

  // Spread lock positions evenly along the critical path.
  const chosen = [];
  for (let i = 1; i <= budget; i++) {
    const at = Math.min(path.length - 1, Math.floor((path.length * i) / (budget + 1)));
    if (!chosen.includes(at)) chosen.push(at);
  }
  chosen.sort((a, b) => a - b);

  const lockEdges = [];
  const canUseEmergency = (cfg.generators || 0) > 0;
  const typesPool = [];
  for (let i = 0; i < chosen.length; i++) {
    // Vary lock flavour: card locks first (teaches the system), then security.
    if (i === 0) typesPool.push(DOOR_TYPE.LOCKED);
    else if (i === chosen.length - 1 && canUseEmergency) typesPool.push(DOOR_TYPE.EMERGENCY);
    else typesPool.push(rng.bool(0.55) ? DOOR_TYPE.SECURITY : DOOR_TYPE.LOCKED);
  }

  chosen.forEach((pathIndex, i) => {
    const edgeIndex = path[pathIndex].edge;
    const edge = map.edges[edgeIndex];
    if (!edge || edge.doors.length === 0) return;
    const doorId = edge.doors[edge.doors.length - 1];
    const door = map.doors[doorId];
    const type = typesPool[i];
    door.type = type;
    door.locked = true;
    door.lockIndex = i;
    if (type === DOOR_TYPE.LOCKED) door.requires = ITEM.ACCESS_CARD;
    else if (type === DOOR_TYPE.SECURITY) { door.requires = 'HACK'; door.hackTier = Math.min(3, 1 + i); }
    else if (type === DOOR_TYPE.EMERGENCY) door.requires = 'POWER';
    // Any sibling door on the same edge stays open so one lock means one lock.
    for (const other of edge.doors) if (other !== doorId) map.doors[other].locked = false;
    lockEdges.push(edgeIndex);
  });

  // Co-op maps gain one door that physically needs two operatives.
  if (opts.coop && (opts.playerCount || 2) >= 2) {
    const branchEdges = map.edges
      .map((e, i) => ({ e, i }))
      .filter(({ e, i }) => e.tree && e.doors.length > 0 && !lockEdges.includes(i));
    const pick = rng.pick(branchEdges);
    if (pick) {
      const door = map.doors[pick.e.doors[0]];
      door.type = DOOR_TYPE.MULTIPLAYER;
      door.locked = true;
      door.requires = 'PLAYERS:2';
    }
  }

  assignZones(map, lockEdges);
  map.lockEdges = lockEdges;
}

/** Zone 0 = reachable before any lock; zone i = unlocked by lock i. */
function assignZones(map, lockEdges) {
  const blocked = new Set(lockEdges);
  const zones = [];
  let frontier = new Set([map.spawnRoomId]);
  let remaining = new Set(lockEdges);
  let zoneIndex = 0;

  for (let guard = 0; guard < 32; guard++) {
    const dist = roomTreeDistancesFromSet(map, frontier, blocked);
    const zoneRooms = Object.keys(dist).map(Number);
    for (const id of zoneRooms) {
      const room = map.rooms.find(r => r.id === id);
      if (room && room.zone === 0) room.zone = zoneIndex;
    }
    zones.push(zoneRooms);
    if (remaining.size === 0) break;

    // Open the first still-locked edge that touches this zone.
    let opened = -1;
    for (const edgeIndex of remaining) {
      const e = map.edges[edgeIndex];
      if (zoneRooms.includes(e.a) || zoneRooms.includes(e.b)) { opened = edgeIndex; break; }
    }
    if (opened === -1) break;
    remaining.delete(opened);
    blocked.delete(opened);
    const e = map.edges[opened];
    frontier = new Set([...zoneRooms, e.a, e.b]);
    zoneIndex++;
  }
  map.zones = zones;
}

function roomTreeDistancesFromSet(map, startSet, blockedEdges) {
  const adj = buildAdjacency(map, blockedEdges);
  const dist = {};
  const queue = [];
  for (const s of startSet) { dist[s] = 0; queue.push(s); }
  while (queue.length) {
    const cur = queue.shift();
    for (const n of adj[cur] || []) {
      if (dist[n.room] === undefined) { dist[n.room] = dist[cur] + 1; queue.push(n.room); }
    }
  }
  return dist;
}

/* ------------------------------------------------------------------ *
 * Contents
 * ------------------------------------------------------------------ */

function freeSpotInRoom(map, room, rng, taken, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const x = rng.int(room.x, room.x + room.w - 1);
    const y = rng.int(room.y, room.y + room.h - 1);
    if (getTile(map, x, y) !== TILE.FLOOR) continue;
    const key = `${x},${y}`;
    if (taken.has(key)) continue;
    taken.add(key);
    return { x, y };
  }
  return null;
}

function placeObjects(map, cfg, rng, opts) {
  const taken = new Set();
  taken.add(`${map.spawn.x},${map.spawn.y}`);
  taken.add(`${map.exit.x},${map.exit.y}`);

  map.objects.push({
    id: `obj_spawn`, type: OBJECT_TYPE.SPAWN, x: map.spawn.x, y: map.spawn.y, room: map.spawnRoomId
  });
  map.objects.push({
    id: `obj_exit`, type: OBJECT_TYPE.EXIT, x: map.exit.x, y: map.exit.y,
    room: map.exitRoomId, active: false
  });

  const zoneOf = id => (map.rooms.find(r => r.id === id) || { zone: 0 }).zone;
  const nonSpawnRooms = map.rooms.filter(r => r.id !== map.spawnRoomId);

  /* Access cards: one per card-locked door, placed in an earlier zone, plus a spare. */
  const cardDoors = map.doors.filter(d => d.locked && d.requires === ITEM.ACCESS_CARD);
  for (const door of cardDoors) {
    const targetZone = Math.max(0, (door.lockIndex || 0));
    const candidates = map.rooms.filter(r => r.zone <= targetZone && r.id !== map.exitRoomId);
    const room = rng.pick(candidates.length ? candidates : map.rooms);
    const spot = freeSpotInRoom(map, room, rng, taken) || { x: room.cx, y: room.cy };
    map.objects.push({
      id: `obj_card_${door.id}`, type: OBJECT_TYPE.LOOT, x: spot.x, y: spot.y,
      room: room.id, contents: [{ item: ITEM.ACCESS_CARD, count: 1 }], critical: true
    });
  }
  if (cardDoors.length > 0) {
    const room = rng.pick(map.rooms.filter(r => r.zone === 0)) || map.rooms[0];
    const spot = freeSpotInRoom(map, room, rng, taken);
    if (spot) {
      map.objects.push({
        id: `obj_card_spare`, type: OBJECT_TYPE.LOOT, x: spot.x, y: spot.y,
        room: room.id, contents: [{ item: ITEM.ACCESS_CARD, count: 1 }]
      });
    }
  }

  /* Generators - required by EMERGENCY doors and the power puzzle. */
  const genCount = cfg.generators || 0;
  const emergencyDoors = map.doors.filter(d => d.locked && d.requires === 'POWER');
  const maxGenZone = emergencyDoors.length
    ? Math.min(...emergencyDoors.map(d => d.lockIndex || 0))
    : 99;
  const genRooms = rng.shuffle(
    map.rooms.filter(r => r.zone <= maxGenZone && r.id !== map.spawnRoomId)
  );
  for (let i = 0; i < genCount; i++) {
    const room = genRooms[i % Math.max(1, genRooms.length)] || map.rooms[0];
    const spot = freeSpotInRoom(map, room, rng, taken) || { x: room.cx, y: room.cy };
    map.objects.push({
      id: `obj_gen_${i}`, type: OBJECT_TYPE.GENERATOR, x: spot.x, y: spot.y,
      room: room.id, order: i, online: false
    });
  }

  /* Terminals - objectives, lore, data. */
  const termRooms = rng.shuffle(nonSpawnRooms.slice());
  for (let i = 0; i < (cfg.terminals || 0); i++) {
    const room = termRooms[i % Math.max(1, termRooms.length)] || map.rooms[0];
    const spot = freeSpotInRoom(map, room, rng, taken) || { x: room.cx, y: room.cy };
    map.objects.push({
      id: `obj_term_${i}`, type: OBJECT_TYPE.TERMINAL, x: spot.x, y: spot.y,
      room: room.id, tier: Math.min(3, Math.floor(room.zone)), hacked: false,
      puzzle: rng.pick(['TERMINAL', 'CIRCUIT'])
    });
  }

  /* General loot. */
  const lootTable = [ITEM.ENERGY_CELL, ITEM.MED_KIT, ITEM.EMP_DEVICE, ITEM.ACCESS_CARD];
  const lootWeights = [4, 3, 2, 1];
  for (let i = 0; i < (cfg.loot || 0); i++) {
    const room = rng.pick(map.rooms);
    const spot = freeSpotInRoom(map, room, rng, taken);
    if (!spot) continue;
    map.objects.push({
      id: `obj_loot_${i}`, type: OBJECT_TYPE.LOOT, x: spot.x, y: spot.y, room: room.id,
      contents: [{ item: rng.weighted(lootTable, lootWeights), count: 1 }]
    });
  }

  /* Data chips - pure score/XP pickups scattered in deeper zones. */
  for (let i = 0; i < (cfg.dataChips || 0); i++) {
    const room = rng.pick(nonSpawnRooms.length ? nonSpawnRooms : map.rooms);
    const spot = freeSpotInRoom(map, room, rng, taken);
    if (!spot) continue;
    map.objects.push({
      id: `obj_chip_${i}`, type: OBJECT_TYPE.LOOT, x: spot.x, y: spot.y, room: room.id,
      contents: [{ item: ITEM.DATA_CHIP, count: 1 }], chip: true
    });
  }

  /* Key fragments gate the extraction lift in PvP and on the final level. */
  const fragments = opts.keyFragments || 0;
  for (let i = 0; i < fragments; i++) {
    const room = rng.pick(nonSpawnRooms.length ? nonSpawnRooms : map.rooms);
    const spot = freeSpotInRoom(map, room, rng, taken);
    if (!spot) continue;
    map.objects.push({
      id: `obj_frag_${i}`, type: OBJECT_TYPE.LOOT, x: spot.x, y: spot.y, room: room.id,
      contents: [{ item: ITEM.KEY_FRAGMENT, count: 1 }], critical: true
    });
  }

  /* Security cameras from level 3 onward - they feed the Sentinel network. */
  if ((cfg.id >= 3 || cfg.id >= 90) && cfg.id !== 0) {
    const camRooms = rng.shuffle(nonSpawnRooms.slice()).slice(0, Math.ceil(map.rooms.length * 0.45));
    camRooms.forEach((room, i) => {
      map.cameras.push({
        id: `cam_${i}`,
        x: room.x + 1, y: room.y + 1,
        room: room.id,
        angle: rng.range(0, Math.PI * 2),
        sweep: rng.range(0.7, 1.5),
        speed: rng.range(0.25, 0.6) * (rng.bool() ? 1 : -1),
        range: 210,
        fov: 70,
        disabled: false
      });
    });
  }

  /* Boss arena marker. */
  if (cfg.boss) {
    const room = map.rooms.find(r => r.id === map.exitRoomId) || map.rooms[map.rooms.length - 1];
    map.objects.push({
      id: 'obj_core', type: OBJECT_TYPE.CORE, x: room.cx, y: room.cy - 2, room: room.id,
      hacks: 0, online: true
    });
    map.bossRoomId = room.id;
  }
}

function placeEnemies(map, cfg, rng, opts) {
  const mul = opts.difficultyMul || 1;
  const count = Math.max(1, Math.round((cfg.enemies || 0) * mul));
  const types = (cfg.types || ['GUARDIAN']).map(t => ENEMY_TYPE[t] || ENEMY_TYPE.GUARDIAN);
  const spawnRoom = map.rooms.find(r => r.id === map.spawnRoomId);
  const eligible = map.rooms.filter(r => r.id !== map.spawnRoomId);

  for (let i = 0; i < count; i++) {
    const room = rng.pick(eligible.length ? eligible : map.rooms);
    if (!room) continue;
    // Never spawn an enemy on top of the player's starting position.
    if (spawnRoom && roomDist(room, spawnRoom) < 8) continue;
    const type = rng.weighted(types, types.map((_, i2) => types.length - i2));
    const patrol = buildPatrol(map, room, rng);
    map.enemies.push({
      id: `enemy_${i}`,
      type,
      x: room.cx + rng.int(-1, 1),
      y: room.cy + rng.int(-1, 1),
      room: room.id,
      patrol,
      facing: rng.range(0, Math.PI * 2)
    });
  }
}

function buildPatrol(map, room, rng) {
  const points = [{ x: room.cx, y: room.cy }];
  const adj = buildAdjacency(map);
  const neighbours = rng.shuffle((adj[room.id] || []).map(n => n.room)).slice(0, 2);
  for (const nid of neighbours) {
    const r = map.rooms.find(rr => rr.id === nid);
    if (r) points.push({ x: r.cx, y: r.cy });
  }
  if (points.length === 1) {
    points.push({ x: room.x + 1, y: room.y + 1 });
    points.push({ x: room.x + room.w - 2, y: room.y + room.h - 2 });
  }
  return points;
}

function placeHazards(map, cfg, rng) {
  if (cfg.id !== 4 && !cfg.boss) return;
  const count = cfg.id === 4 ? 26 : 14;
  for (let i = 0; i < count; i++) {
    const room = rng.pick(map.rooms);
    if (!room || room.id === map.spawnRoomId) continue;
    const x = rng.int(room.x, room.x + room.w - 1);
    const y = rng.int(room.y, room.y + room.h - 1);
    if (getTile(map, x, y) === TILE.FLOOR) setTile(map, x, y, TILE.HAZARD);
  }
}

/* ------------------------------------------------------------------ *
 * Solvability
 * ------------------------------------------------------------------ */

/**
 * Replays the map the way a player experiences it. Returns
 * { solvable, reachedExit, steps } - `steps` is useful when debugging a seed.
 */
export function verifySolvable(map) {
  const openDoors = new Set();
  let cards = 0;
  let generatorsOnline = 0;
  const collected = new Set();
  const totalGenerators = map.objects.filter(o => o.type === OBJECT_TYPE.GENERATOR).length;
  const steps = [];

  for (let iteration = 0; iteration < 24; iteration++) {
    const reach = reachableTiles(map, openDoors);
    // Bank every reachable pickup.
    let gained = false;
    for (const obj of map.objects) {
      if (collected.has(obj.id)) continue;
      if (!reach.has(obj.y * map.w + obj.x)) continue;
      collected.add(obj.id);
      gained = true;
      if (obj.type === OBJECT_TYPE.GENERATOR) generatorsOnline++;
      if (obj.type === OBJECT_TYPE.LOOT) {
        for (const c of obj.contents || []) {
          if (c.item === ITEM.ACCESS_CARD) cards += c.count;
        }
      }
    }

    if (reach.has(map.exit.y * map.w + map.exit.x)) {
      return { solvable: true, reachedExit: true, steps };
    }

    // Open every door we can now afford.
    let openedSomething = false;
    for (const door of map.doors) {
      if (openDoors.has(door.id) || !door.locked) continue;
      // The door must be touchable from the reachable region.
      if (!doorTouchesReach(map, door, reach)) continue;
      if (door.requires === ITEM.ACCESS_CARD) {
        if (cards > 0) { cards--; openDoors.add(door.id); openedSomething = true; steps.push(`card->${door.id}`); }
      } else if (door.requires === 'HACK') {
        openDoors.add(door.id); openedSomething = true; steps.push(`hack->${door.id}`);
      } else if (door.requires === 'POWER') {
        if (totalGenerators === 0 || generatorsOnline >= totalGenerators) {
          openDoors.add(door.id); openedSomething = true; steps.push(`power->${door.id}`);
        }
      } else if (door.requires && String(door.requires).startsWith('PLAYERS')) {
        openDoors.add(door.id); openedSomething = true; steps.push(`coop->${door.id}`);
      } else {
        openDoors.add(door.id); openedSomething = true;
      }
    }

    if (!openedSomething && !gained) break;
  }
  return { solvable: false, reachedExit: false, steps };
}

function doorTouchesReach(map, door, reach) {
  const deltas = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [dx, dy] of deltas) {
    const nx = door.x + dx;
    const ny = door.y + dy;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    if (reach.has(ny * map.w + nx)) return true;
  }
  return false;
}

/** Set of tile indices reachable from spawn treating locked doors as walls. */
function reachableTiles(map, openDoors) {
  const doorAt = new Map();
  for (const d of map.doors) doorAt.set(d.y * map.w + d.x, d);
  const seen = new Set();
  const start = map.spawn.y * map.w + map.spawn.x;
  const queue = [start];
  seen.add(start);
  while (queue.length) {
    const cur = queue.pop();
    const cx = cur % map.w;
    const cy = (cur / map.w) | 0;
    const deltas = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dy] of deltas) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
      const nIdx = ny * map.w + nx;
      if (seen.has(nIdx)) continue;
      const t = map.tiles[nIdx];
      if (t === TILE.WALL || t === TILE.VOID) continue;
      if (t === TILE.DOOR) {
        const d = doorAt.get(nIdx);
        if (d && d.locked && !openDoors.has(d.id)) continue;
      }
      seen.add(nIdx);
      queue.push(nIdx);
    }
  }
  return seen;
}

/* ------------------------------------------------------------------ *
 * Runtime queries used by gameplay code
 * ------------------------------------------------------------------ */

export function isTileSolid(map, x, y, doorStates) {
  const t = getTile(map, x, y);
  if (t === TILE.WALL || t === TILE.VOID) return true;
  if (t === TILE.DOOR) {
    const d = doorStates ? doorStates.get(`${x},${y}`) : null;
    if (!d) return true;
    return !d.open;
  }
  return false;
}

export function isTileTransparent(map, x, y, doorStates) {
  const t = getTile(map, x, y);
  if (t === TILE.WALL || t === TILE.VOID) return false;
  if (t === TILE.DOOR) {
    const d = doorStates ? doorStates.get(`${x},${y}`) : null;
    return d ? d.open : false;
  }
  return true;
}

export function roomAt(map, x, y) {
  for (const r of map.rooms) if (inRoom(r, x, y)) return r;
  return null;
}
