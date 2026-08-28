/**
 * shared/sim/puzzles.js
 * Modular puzzle logic. Every puzzle is deterministic from a seed, headless
 * (no DOM), and exposes the same tiny interface so the UI layer can render any
 * of them without special-casing:
 *
 *   puzzle.type          - PUZZLE_TYPE
 *   puzzle.state         - plain data the renderer draws
 *   puzzle.input(action) - returns { ok, solved, failed, message }
 *   puzzle.update(dt)    - drives timers
 *   puzzle.solved / failed
 */

import { PUZZLE_TYPE } from '../constants.js';
import { PUZZLE_CONFIG } from '../gameConfig.js';
import { RNG } from '../rng.js';

class BasePuzzle {
  constructor(type, seed, difficulty = 0) {
    this.type = type;
    this.rng = new RNG(seed);
    this.difficulty = difficulty;
    this.solved = false;
    this.failed = false;
    this.timeLeft = 0;
    this.elapsed = 0;
    this.attempts = 0;
  }

  update(dt) {
    if (this.solved || this.failed) return;
    this.elapsed += dt;
    if (this.timeLeft > 0) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.failed = true; }
    }
  }

  serialize() {
    return {
      type: this.type, solved: this.solved, failed: this.failed,
      timeLeft: Math.round(this.timeLeft * 10) / 10, state: this.state
    };
  }
}

/* ------------------------------------------------------------------ *
 * TERMINAL - pattern matching under time pressure.
 * The player is shown a target cipher and must pick the matching fragment
 * from four candidates, several rounds in a row.
 * ------------------------------------------------------------------ */

export class TerminalPuzzle extends BasePuzzle {
  constructor(seed, difficulty = 0) {
    super(PUZZLE_TYPE.TERMINAL, seed, difficulty);
    const cfg = PUZZLE_CONFIG.terminal;
    this.codeLength = Math.min(cfg.maxLength, cfg.baseLength + difficulty);
    this.rounds = 3 + Math.min(2, difficulty);
    this.round = 0;
    this.timeLeft = cfg.timeLimit + difficulty * 4;
    this.symbols = cfg.symbols;
    this.state = { target: '', options: [], round: 0, rounds: this.rounds, wrong: -1 };
    this._nextRound();
  }

  _makeCode() {
    let s = '';
    for (let i = 0; i < this.codeLength; i++) s += this.rng.pick(this.symbols.split(''));
    return s;
  }

  _nextRound() {
    const target = this._makeCode();
    const options = [target];
    while (options.length < 4) {
      // Decoys differ by a single character - forces real reading, not shape matching.
      const chars = target.split('');
      const idx = this.rng.int(0, chars.length - 1);
      let replacement = this.rng.pick(this.symbols.split(''));
      let guard = 0;
      while (replacement === chars[idx] && guard++ < 8) replacement = this.rng.pick(this.symbols.split(''));
      chars[idx] = replacement;
      const decoy = chars.join('');
      if (!options.includes(decoy)) options.push(decoy);
    }
    this.rng.shuffle(options);
    this.state = {
      target,
      options,
      round: this.round,
      rounds: this.rounds,
      correctIndex: options.indexOf(target),
      wrong: -1
    };
  }

  /** action = { choice: 0..3 } */
  input(action) {
    if (this.solved || this.failed) return { ok: false };
    const choice = Number(action.choice);
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) return { ok: false, message: 'Invalid input' };
    this.attempts++;
    if (this.state.options[choice] === this.state.target) {
      this.round++;
      if (this.round >= this.rounds) {
        this.solved = true;
        return { ok: true, solved: true, message: 'ACCESS GRANTED' };
      }
      this._nextRound();
      return { ok: true, message: `SEGMENT ${this.round}/${this.rounds}` };
    }
    this.timeLeft = Math.max(0, this.timeLeft - 5);
    this.state.wrong = choice;
    if (this.timeLeft <= 0) this.failed = true;
    return { ok: false, message: 'CHECKSUM MISMATCH -5s', penalty: 5 };
  }
}

/* ------------------------------------------------------------------ *
 * POWER - repeat the activation sequence (Simon).
 * Fits the fiction: generators must be brought online in the right order.
 * ------------------------------------------------------------------ */

export class PowerPuzzle extends BasePuzzle {
  constructor(seed, difficulty = 0, nodeCount = null) {
    super(PUZZLE_TYPE.POWER, seed, difficulty);
    const cfg = PUZZLE_CONFIG.power;
    this.nodes = nodeCount || Math.min(cfg.maxNodes, cfg.baseNodes + difficulty);
    this.sequenceLength = this.nodes + 1 + difficulty;
    this.sequence = [];
    for (let i = 0; i < this.sequenceLength; i++) this.sequence.push(this.rng.int(0, this.nodes - 1));
    this.progress = 0;
    this.timeLeft = cfg.timeLimit + difficulty * 5;
    this.phase = 'SHOW';       // SHOW -> INPUT
    this.showIndex = 0;
    this.showTimer = 0.75;
    this.state = {
      nodes: this.nodes, phase: this.phase, lit: -1, progress: 0,
      length: this.sequenceLength, wrong: -1
    };
  }

  update(dt) {
    super.update(dt);
    if (this.solved || this.failed) return;
    if (this.phase !== 'SHOW') return;
    this.showTimer -= dt;
    if (this.showTimer > 0) return;
    this.showTimer = 0.62;
    this.state.lit = this.state.lit === -1 ? this.sequence[this.showIndex] : -1;
    if (this.state.lit === -1) {
      this.showIndex++;
      if (this.showIndex >= this.sequence.length) {
        this.phase = 'INPUT';
        this.state.phase = 'INPUT';
        this.showIndex = 0;
      }
    }
  }

  /** action = { node: index } */
  input(action) {
    if (this.solved || this.failed) return { ok: false };
    if (this.phase !== 'INPUT') return { ok: false, message: 'OBSERVE SEQUENCE' };
    const node = Number(action.node);
    if (!Number.isInteger(node) || node < 0 || node >= this.nodes) return { ok: false };
    this.attempts++;
    if (this.sequence[this.progress] === node) {
      this.progress++;
      this.state.progress = this.progress;
      this.state.wrong = -1;
      if (this.progress >= this.sequence.length) {
        this.solved = true;
        return { ok: true, solved: true, message: 'POWER RESTORED' };
      }
      return { ok: true, message: `${this.progress}/${this.sequence.length}` };
    }
    // Wrong node: replay the sequence rather than fail outright.
    this.progress = 0;
    this.state.progress = 0;
    this.state.wrong = node;
    this.timeLeft = Math.max(0, this.timeLeft - 6);
    this.phase = 'SHOW';
    this.state.phase = 'SHOW';
    this.showIndex = 0;
    this.state.lit = -1;
    this.showTimer = 0.8;
    if (this.timeLeft <= 0) this.failed = true;
    return { ok: false, message: 'SURGE - SEQUENCE RESET -6s' };
  }
}

/* ------------------------------------------------------------------ *
 * CIRCUIT - rotate conduit tiles to connect source to sink.
 * Connection mask bits: 1=up 2=right 4=down 8=left. Rotating right rolls
 * the mask one bit; a connection exists when both tiles face each other.
 * ------------------------------------------------------------------ */

const PIECES = [
  0b0101, // straight vertical (up + down)
  0b1010, // straight horizontal
  0b0011, // elbow up-right
  0b0110, // elbow right-down
  0b1100, // elbow down-left
  0b1001, // elbow left-up
  0b0111, // tee
  0b1110,
  0b1101,
  0b1011
];

const rotateMask = (m) => ((m << 1) | (m >> 3)) & 0b1111;

export class CircuitPuzzle extends BasePuzzle {
  constructor(seed, difficulty = 0) {
    super(PUZZLE_TYPE.CIRCUIT, seed, difficulty);
    const cfg = PUZZLE_CONFIG.circuit;
    this.size = Math.min(cfg.maxSize, cfg.baseSize + Math.floor(difficulty / 2));
    this.timeLeft = cfg.timeLimit + difficulty * 6;
    this.grid = this._generate();
    this.state = {
      size: this.size,
      grid: this.grid.map(c => c.mask),
      source: 0,
      sink: this.size * this.size - 1,
      cursor: 0,
      connected: []
    };
    this._recomputeConnection();
  }

  /**
   * Build a guaranteed-solvable board: carve a random path from source to sink,
   * give each path cell the mask it needs, fill the rest with random pieces,
   * then scramble every rotation. Scrambling never breaks solvability because
   * rotation is reversible.
   */
  _generate() {
    const n = this.size;
    const cells = new Array(n * n).fill(null).map(() => ({ mask: 0, locked: false }));

    let x = 0;
    let y = 0;
    const path = [{ x, y }];
    while (x !== n - 1 || y !== n - 1) {
      const goRight = x < n - 1 && (y === n - 1 || this.rng.bool(0.55));
      if (goRight) x++; else y++;
      path.push({ x, y });
    }
    for (let i = 0; i < path.length; i++) {
      const cur = path[i];
      const idx = cur.y * n + cur.x;
      let mask = 0;
      const prev = path[i - 1];
      const next = path[i + 1];
      if (prev) mask |= this._dirBit(cur, prev);
      if (next) mask |= this._dirBit(cur, next);
      cells[idx].mask = mask;
      cells[idx].onPath = true;
    }
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].onPath) cells[i].mask = this.rng.pick(PIECES);
    }
    // Scramble rotations.
    for (const cell of cells) {
      const turns = this.rng.int(0, 3);
      for (let t = 0; t < turns; t++) cell.mask = rotateMask(cell.mask);
    }
    return cells;
  }

  _dirBit(from, to) {
    if (to.y < from.y) return 0b0001;  // up
    if (to.x > from.x) return 0b0010;  // right
    if (to.y > from.y) return 0b0100;  // down
    return 0b1000;                     // left
  }

  /** action = { index } rotate that cell, or { cursor } to move selection. */
  input(action) {
    if (this.solved || this.failed) return { ok: false };
    if (action.cursor !== undefined) {
      this.state.cursor = Math.max(0, Math.min(this.grid.length - 1, Number(action.cursor)));
      return { ok: true };
    }
    const index = Number(action.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.grid.length) return { ok: false };
    this.attempts++;
    this.grid[index].mask = rotateMask(this.grid[index].mask);
    this.state.grid = this.grid.map(c => c.mask);
    this._recomputeConnection();
    if (this.solved) return { ok: true, solved: true, message: 'CIRCUIT CLOSED' };
    return { ok: true };
  }

  _recomputeConnection() {
    const n = this.size;
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length) {
      const idx = queue.pop();
      const cx = idx % n;
      const cy = (idx / n) | 0;
      const mask = this.grid[idx].mask;
      const dirs = [
        { bit: 0b0001, dx: 0, dy: -1, opposite: 0b0100 },
        { bit: 0b0010, dx: 1, dy: 0, opposite: 0b1000 },
        { bit: 0b0100, dx: 0, dy: 1, opposite: 0b0001 },
        { bit: 0b1000, dx: -1, dy: 0, opposite: 0b0010 }
      ];
      for (const d of dirs) {
        if (!(mask & d.bit)) continue;
        const nx = cx + d.dx;
        const ny = cy + d.dy;
        if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
        const nIdx = ny * n + nx;
        if (seen.has(nIdx)) continue;
        if (!(this.grid[nIdx].mask & d.opposite)) continue;
        seen.add(nIdx);
        queue.push(nIdx);
      }
    }
    this.state.connected = [...seen];
    if (seen.has(n * n - 1)) this.solved = true;
  }
}

/* ------------------------------------------------------------------ *
 * MULTIPLAYER - several switches held at the same moment by different players.
 * ------------------------------------------------------------------ */

export class MultiplayerPuzzle extends BasePuzzle {
  constructor(seed, difficulty = 0, switchCount = 2) {
    super(PUZZLE_TYPE.MULTIPLAYER, seed, difficulty);
    this.switchCount = switchCount;
    this.holdTime = 2.0;
    /** @type {Map<number, string>} switch index -> player id currently holding */
    this.held = new Map();
    this.holdProgress = 0;
    this.state = { switches: switchCount, held: [], progress: 0, holdTime: this.holdTime };
  }

  /** action = { index, playerId, down } */
  input(action) {
    if (this.solved) return { ok: false };
    const index = Number(action.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.switchCount) return { ok: false };
    if (action.down) this.held.set(index, action.playerId);
    else if (this.held.get(index) === action.playerId) this.held.delete(index);
    this.state.held = [...this.held.keys()];
    return { ok: true };
  }

  update(dt) {
    super.update(dt);
    if (this.solved || this.failed) return;
    const distinctPlayers = new Set(this.held.values());
    const allHeld = this.held.size >= this.switchCount && distinctPlayers.size >= Math.min(2, this.switchCount);
    if (allHeld) {
      this.holdProgress += dt;
      if (this.holdProgress >= this.holdTime) this.solved = true;
    } else {
      this.holdProgress = Math.max(0, this.holdProgress - dt * 1.5);
    }
    this.state.progress = Math.min(1, this.holdProgress / this.holdTime);
  }
}

/* ------------------------------------------------------------------ *
 * Factory
 * ------------------------------------------------------------------ */

export function createPuzzle(type, seed, difficulty = 0, opts = {}) {
  switch (type) {
    case PUZZLE_TYPE.POWER: return new PowerPuzzle(seed, difficulty, opts.nodes);
    case PUZZLE_TYPE.CIRCUIT: return new CircuitPuzzle(seed, difficulty);
    case PUZZLE_TYPE.MULTIPLAYER: return new MultiplayerPuzzle(seed, difficulty, opts.switches);
    case PUZZLE_TYPE.TERMINAL:
    default: return new TerminalPuzzle(seed, difficulty);
  }
}
