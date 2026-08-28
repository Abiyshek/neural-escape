/**
 * shared/pathfinding.js
 * Grid A* with a binary heap, plus line-of-sight helpers.
 *
 * The grid is addressed in tile coordinates. Walkability is supplied by the
 * caller as `isWalkable(x, y)` so the same routine serves enemies (doors count
 * as blocked when locked) and map-generation solvability checks.
 */

import { walkLine } from './utils.js';

class MinHeap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(node, priority) {
    const it = this.items;
    it.push({ node, priority });
    let i = it.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (it[p].priority <= it[i].priority) break;
      const t = it[p]; it[p] = it[i]; it[i] = t;
      i = p;
    }
  }
  pop() {
    const it = this.items;
    if (it.length === 0) return null;
    const top = it[0];
    const last = it.pop();
    if (it.length > 0) {
      it[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < it.length && it[l].priority < it[s].priority) s = l;
        if (r < it.length && it[r].priority < it[s].priority) s = r;
        if (s === i) break;
        const t = it[s]; it[s] = it[i]; it[i] = t;
        i = s;
      }
    }
    return top.node;
  }
}

const SQRT2 = Math.SQRT2;

/**
 * A* from (sx,sy) to (tx,ty) in tile space.
 * Returns an array of {x,y} tiles including the target, or null when unreachable.
 * Diagonal moves are allowed but never cut corners through walls.
 */
export function findPath(sx, sy, tx, ty, width, height, isWalkable, opts = {}) {
  const maxNodes = opts.maxNodes || 6000;
  const allowDiagonal = opts.allowDiagonal !== false;

  sx |= 0; sy |= 0; tx |= 0; ty |= 0;
  if (sx === tx && sy === ty) return [];
  if (tx < 0 || ty < 0 || tx >= width || ty >= height) return null;
  if (!isWalkable(tx, ty)) {
    const alt = nearestWalkable(tx, ty, width, height, isWalkable, 4);
    if (!alt) return null;
    tx = alt.x; ty = alt.y;
    if (sx === tx && sy === ty) return [];
  }

  const size = width * height;
  const gScore = new Float64Array(size).fill(Infinity);
  const cameFrom = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const open = new MinHeap();

  const startIdx = sy * width + sx;
  const targetIdx = ty * width + tx;
  gScore[startIdx] = 0;
  open.push(startIdx, heuristic(sx, sy, tx, ty));

  let expanded = 0;
  while (open.size > 0) {
    const current = open.pop();
    if (current === targetIdx) return rebuild(cameFrom, current, width);
    if (closed[current]) continue;
    closed[current] = 1;
    if (++expanded > maxNodes) break;

    const cx = current % width;
    const cy = (current / width) | 0;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const diagonal = dx !== 0 && dy !== 0;
        if (diagonal && !allowDiagonal) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (!isWalkable(nx, ny)) continue;
        // no corner cutting: both orthogonal neighbours must be open
        if (diagonal && (!isWalkable(cx + dx, cy) || !isWalkable(cx, cy + dy))) continue;

        const nIdx = ny * width + nx;
        if (closed[nIdx]) continue;
        const step = diagonal ? SQRT2 : 1;
        const tentative = gScore[current] + step;
        if (tentative < gScore[nIdx]) {
          gScore[nIdx] = tentative;
          cameFrom[nIdx] = current;
          open.push(nIdx, tentative + heuristic(nx, ny, tx, ty));
        }
      }
    }
  }
  return null;
}

function heuristic(x, y, tx, ty) {
  // octile distance - admissible for 8-way movement
  const dx = Math.abs(x - tx);
  const dy = Math.abs(y - ty);
  return (dx + dy) + (SQRT2 - 2) * Math.min(dx, dy);
}

function rebuild(cameFrom, current, width) {
  const path = [];
  let node = current;
  while (node !== -1) {
    path.push({ x: node % width, y: (node / width) | 0 });
    node = cameFrom[node];
  }
  path.pop(); // drop the start tile
  path.reverse();
  return path;
}

/** Spiral outward from (x,y) to find a walkable tile within `maxRadius`. */
export function nearestWalkable(x, y, width, height, isWalkable, maxRadius = 6) {
  if (isWalkable(x, y)) return { x, y };
  for (let r = 1; r <= maxRadius; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (isWalkable(nx, ny)) return { x: nx, y: ny };
      }
    }
  }
  return null;
}

/**
 * Tile-level line of sight. Blocked when any tile between the two points is
 * opaque. The endpoints themselves are never treated as blockers.
 */
export function hasLineOfSight(x0, y0, x1, y1, isTransparent) {
  let clear = true;
  walkLine(x0 | 0, y0 | 0, x1 | 0, y1 | 0, (x, y) => {
    if (x === (x0 | 0) && y === (y0 | 0)) return true;
    if (x === (x1 | 0) && y === (y1 | 0)) return true;
    if (!isTransparent(x, y)) { clear = false; return false; }
    return true;
  });
  return clear;
}

/**
 * Breadth-first flood fill returning a Uint16Array of step distances
 * (65535 = unreachable). Used for map solvability and for NEXUS to reason
 * about which regions a player can currently reach.
 */
export function floodFill(startX, startY, width, height, isWalkable) {
  const dist = new Uint16Array(width * height).fill(65535);
  const startIdx = startY * width + startX;
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) return dist;
  if (!isWalkable(startX, startY)) return dist;
  dist[startIdx] = 0;
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % width;
    const cy = (cur / width) | 0;
    const d = dist[cur] + 1;
    for (let i = 0; i < 4; i++) {
      const nx = cx + (i === 0 ? 1 : i === 1 ? -1 : 0);
      const ny = cy + (i === 2 ? 1 : i === 3 ? -1 : 0);
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== 65535) continue;
      if (!isWalkable(nx, ny)) continue;
      dist[nIdx] = d;
      queue[tail++] = nIdx;
    }
  }
  return dist;
}

/** Smooth a tile path by dropping waypoints that are directly visible. */
export function simplifyPath(path, isTransparent) {
  if (!path || path.length < 3) return path;
  const out = [path[0]];
  let anchor = 0;
  for (let i = 2; i < path.length; i++) {
    if (!hasLineOfSight(path[anchor].x, path[anchor].y, path[i].x, path[i].y, isTransparent)) {
      out.push(path[i - 1]);
      anchor = i - 1;
    }
  }
  out.push(path[path.length - 1]);
  return out;
}
