/**
 * server/game/leaderboard.js
 * Leaderboard persistence.
 *
 * Deliberately a JSON file rather than a database: the game does not need one
 * yet, and adding SQLite or Postgres before there is a reason would be
 * infrastructure for its own sake. The interface below is the seam - swapping
 * the two IO methods for a real database later changes nothing above it.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { GAME_MODE, LEADERBOARD_BOARD } from '../../shared/constants.js';
import { dailyKey } from '../../shared/rng.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', '..', 'data');
const DATA_FILE = join(DATA_DIR, 'leaderboard.json');

const MAX_ENTRIES_PER_BOARD = 200;
const MAX_RETURNED = 50;

export class Leaderboard {
  constructor() {
    /** @type {Map<string, object[]>} board -> entries */
    this.boards = new Map();
    this.dirty = false;
    this._saveTimer = null;
    this.loaded = false;
  }

  async load() {
    try {
      const raw = await readFile(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      for (const [board, rows] of Object.entries(parsed.boards || {})) {
        this.boards.set(board, Array.isArray(rows) ? rows : []);
      }
      console.log(`[leaderboard] loaded ${this.boards.size} boards`);
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('[leaderboard] load failed:', err.message);
    }
    this.loaded = true;
  }

  async _persist() {
    this._saveTimer = null;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      await mkdir(DATA_DIR, { recursive: true });
      const payload = { savedAt: Date.now(), boards: Object.fromEntries(this.boards) };
      await writeFile(DATA_FILE, JSON.stringify(payload, null, 0), 'utf8');
    } catch (err) {
      console.warn('[leaderboard] save failed:', err.message);
    }
  }

  /** Debounced so a burst of match endings costs one write. */
  _scheduleSave() {
    this.dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => this._persist(), 2000);
  }

  _board(name) {
    if (!this.boards.has(name)) this.boards.set(name, []);
    return this.boards.get(name);
  }

  /** Which boards a given result belongs on. */
  _boardsFor(entry) {
    const boards = [LEADERBOARD_BOARD.OVERALL];
    if (entry.victory) boards.push(LEADERBOARD_BOARD.FASTEST_ESCAPE);
    switch (entry.mode) {
      case GAME_MODE.PVP: boards.push(LEADERBOARD_BOARD.PVP_WINS); break;
      case GAME_MODE.CO_OP: boards.push(LEADERBOARD_BOARD.CO_OP); break;
      case GAME_MODE.AI_HUNTER: boards.push(LEADERBOARD_BOARD.AI_HUNTER); break;
      case GAME_MODE.DAILY_CHALLENGE:
        boards.push(LEADERBOARD_BOARD.DAILY_CHALLENGE);
        boards.push(`DAILY:${dailyKey()}`);
        break;
      default: break;
    }
    return boards;
  }

  submit(entry) {
    const row = {
      name: entry.name,
      score: entry.score,
      time: entry.time,
      mode: entry.mode,
      level: entry.level,
      victory: entry.victory,
      at: Date.now()
    };

    for (const boardName of this._boardsFor(entry)) {
      const board = this._board(boardName);
      // One best entry per operative per board, so a board is a ranking of
      // people rather than a log of attempts.
      const existingIndex = board.findIndex(r => r.name === row.name);
      const sortBy = boardName === LEADERBOARD_BOARD.FASTEST_ESCAPE ? 'time' : 'score';
      if (existingIndex >= 0) {
        const existing = board[existingIndex];
        const better = sortBy === 'time' ? row.time < existing.time : row.score > existing.score;
        if (!better) continue;
        board[existingIndex] = row;
      } else {
        board.push(row);
      }
      board.sort((a, b) => (sortBy === 'time' ? a.time - b.time : b.score - a.score));
      if (board.length > MAX_ENTRIES_PER_BOARD) board.length = MAX_ENTRIES_PER_BOARD;
    }

    this._scheduleSave();
    return row;
  }

  get(board = LEADERBOARD_BOARD.OVERALL, limit = 25) {
    const rows = this.boards.get(board) || [];
    return rows.slice(0, Math.min(limit, MAX_RETURNED));
  }

  daily(dateKey = dailyKey(), limit = 25) {
    return this.get(`DAILY:${dateKey}`, limit);
  }

  rankOf(name, board = LEADERBOARD_BOARD.OVERALL) {
    const rows = this.boards.get(board) || [];
    const index = rows.findIndex(r => r.name === name);
    return index === -1 ? null : index + 1;
  }

  async flush() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    await this._persist();
  }
}
