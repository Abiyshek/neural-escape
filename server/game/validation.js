/**
 * server/game/validation.js
 * Server-side sanity checks. The rule is simple: the client may express intent,
 * never assert outcome. Everything here answers "could this player plausibly
 * have done that, from where they actually are, at this moment?"
 */

import { OBJECT_TYPE } from '../../shared/constants.js';
import { PLAYER, PUZZLE_CONFIG, TILE_SIZE } from '../../shared/gameConfig.js';
import { dist } from '../../shared/utils.js';

/** Terminals cannot be solved faster than a human plausibly could. */
const MIN_PUZZLE_SECONDS = 1.2;

/**
 * Normalise a raw input packet. Anything malformed becomes null rather than
 * being partially trusted.
 */
export function validateInput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const bool = (v) => v === 1 || v === true;
  const seq = Number(raw.s);
  return {
    seq: Number.isFinite(seq) ? seq : 0,
    up: bool(raw.u),
    down: bool(raw.d),
    left: bool(raw.l),
    right: bool(raw.r),
    sprint: bool(raw.sp),
    interact: bool(raw.e),
    dash: false,
    attack: false,
    ability: false,
    secondary: false
  };
}

/** The player must be within interaction range of the object they name. */
export function validateInteract(match, player, payload) {
  if (!payload || typeof payload.objectId !== 'string') {
    return { ok: false, reason: 'INVALID_ACTION' };
  }
  if (!player.alive) return { ok: false, reason: 'NOT_ALIVE' };

  const object = match.world.objects.get(payload.objectId);
  if (!object) return { ok: false, reason: 'NO_OBJECT' };

  const p = match.world.objectPixel(object);
  const d = dist(player.x, player.y, p.x, p.y);
  // Generous margin: latency means the client sees itself slightly ahead.
  if (d > PLAYER.interactRange * 2.2) return { ok: false, reason: 'TOO_FAR', distance: d };

  if (object.type !== OBJECT_TYPE.TERMINAL && object.type !== OBJECT_TYPE.CORE) {
    return { ok: false, reason: 'NOT_INTERACTIVE' };
  }
  if (object.hacked && object.type !== OBJECT_TYPE.CORE) {
    return { ok: false, reason: 'ALREADY_DONE' };
  }
  return { ok: true, object };
}

/**
 * A puzzle solve is accepted when the player is at the terminal, the puzzle was
 * actually issued to them by the server, and enough wall-clock time passed that
 * a person could have completed it.
 */
export function validatePuzzleSolve(match, player, objectId) {
  if (typeof objectId !== 'string') return { ok: false, reason: 'INVALID_ACTION' };
  const object = match.world.objects.get(objectId);
  if (!object) return { ok: false, reason: 'NO_OBJECT' };

  const puzzle = match.getPuzzle(objectId);
  if (!puzzle) return { ok: false, reason: 'NOT_ISSUED' };

  const elapsed = match.time - (puzzle.startedAt || 0);
  if (elapsed < MIN_PUZZLE_SECONDS) return { ok: false, reason: 'TOO_FAST', elapsed };

  const p = match.world.objectPixel(object);
  if (dist(player.x, player.y, p.x, p.y) > PLAYER.interactRange * 2.2) {
    return { ok: false, reason: 'TOO_FAR' };
  }
  return { ok: true, object, puzzle };
}

/**
 * Movement plausibility. Used when a client position is ever trusted (it is not
 * today - the server integrates input itself - but the check is kept so the
 * rule is enforced if that ever changes).
 */
export function validateMovement(player, proposedX, proposedY, dt) {
  const maxSpeed = PLAYER.speed * PLAYER.sprintMultiplier * 1.6;   // dash headroom
  const maxDistance = maxSpeed * Math.max(dt, 0.05) + 8;
  const travelled = dist(player.x, player.y, proposedX, proposedY);
  if (travelled > maxDistance) return { ok: false, reason: 'SPEED', travelled, maxDistance };
  return { ok: true };
}

/** Score submissions are bounded so a client cannot invent a leaderboard entry. */
export function validateScoreSubmission(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const score = Number(entry.score);
  const time = Number(entry.time);
  if (!Number.isFinite(score) || !Number.isFinite(time)) return null;
  if (score < 0 || score > 100_000) return null;
  if (time < 1 || time > 7200) return null;
  if (typeof entry.mode !== 'string' || entry.mode.length > 24) return null;

  return {
    name: String(entry.name || 'NE-01').replace(/[^\w \-.]/g, '').slice(0, 16) || 'NE-01',
    score: Math.round(score),
    time: Math.round(time * 100) / 100,
    mode: entry.mode,
    level: Number.isFinite(Number(entry.level)) ? Number(entry.level) : 0,
    victory: !!entry.victory,
    seed: typeof entry.seed === 'string' ? entry.seed.slice(0, 64) : ''
  };
}

/** Simple token-bucket rate limiter for socket events. */
export class RateLimiter {
  constructor(capacity = 20, refillPerSecond = 10) {
    this.capacity = capacity;
    this.refill = refillPerSecond;
    this.buckets = new Map();
  }

  allow(key, cost = 1) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, last: now };
      this.buckets.set(key, bucket);
    }
    const elapsed = (now - bucket.last) / 1000;
    bucket.last = now;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refill);
    if (bucket.tokens < cost) return false;
    bucket.tokens -= cost;
    return true;
  }

  forget(key) { this.buckets.delete(key); }
}
