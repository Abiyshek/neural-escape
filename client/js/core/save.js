/**
 * client/js/core/save.js
 * The one and only place that touches localStorage.
 *
 * Everything else asks SaveManager. That keeps storage keys, versioning and
 * migration in a single file, and makes swapping in a server-backed profile a
 * change to this module rather than a hunt through the codebase.
 */

const STORAGE_KEY = 'neural-escape:save:v1';
const SCHEMA_VERSION = 2;

/** Every chassis is available from the first run - class is a playstyle choice,
 *  not a reward, and gating it made low-level operatives unable to try three
 *  quarters of the game. */
const ALL_CLASSES = ['HACKER', 'ENGINEER', 'SCOUT', 'TANK'];

function defaultSave() {
  return {
    version: SCHEMA_VERSION,
    profile: {
      name: 'NE-01',
      level: 1,
      xp: 0,
      totalXp: 0,
      createdAt: Date.now()
    },
    unlocks: { abilities: ['DASH'], classes: [...ALL_CLASSES], cosmetics: [] },
    settings: {
      masterVolume: 0.7,
      musicVolume: 0.45,
      sfxVolume: 0.8,
      showMinimap: true,
      showFps: false,
      screenShake: true,
      lighting: true,
      difficulty: 'NORMAL'
    },
    campaign: { levelsCleared: [], currentLevel: 1 },
    bestTimes: {},          // "mode:level" -> seconds
    bestScores: {},         // "mode:level" -> score
    daily: {},              // "YYYY-MM-DD" -> { score, time, deaths, completed }
    leaderboard: [],        // local entries; server board is separate
    stats: {
      matchesPlayed: 0, escapes: 0, deaths: 0, kills: 0, puzzlesSolved: 0,
      revives: 0, chipsCollected: 0, timePlayed: 0, pvpWins: 0, coopWins: 0,
      aiHunterWins: 0, undetectedRuns: 0
    }
  };
}

/** Deep merge that never lets a stale save drop newly added fields. */
function mergeDefaults(target, defaults) {
  if (target === null || target === undefined) return structuredClone(defaults);
  if (typeof defaults !== 'object' || Array.isArray(defaults)) return target;
  const out = { ...defaults, ...target };
  for (const key of Object.keys(defaults)) {
    if (typeof defaults[key] === 'object' && !Array.isArray(defaults[key]) && defaults[key] !== null) {
      out[key] = mergeDefaults(target[key], defaults[key]);
    }
  }
  return out;
}

export class SaveManager {
  constructor(key = STORAGE_KEY) {
    this.key = key;
    this.available = this._probe();
    this.data = this.load();
    this._dirty = false;
    this._flushTimer = null;
  }

  _probe() {
    try {
      const probe = '__ne_probe__';
      window.localStorage.setItem(probe, '1');
      window.localStorage.removeItem(probe);
      return true;
    } catch {
      return false;   // private mode / storage disabled - run from memory
    }
  }

  load() {
    if (!this.available) return defaultSave();
    try {
      const raw = window.localStorage.getItem(this.key);
      if (!raw) return defaultSave();
      const parsed = JSON.parse(raw);
      return this._migrate(mergeDefaults(parsed, defaultSave()));
    } catch (err) {
      console.warn('[save] corrupt save discarded:', err);
      return defaultSave();
    }
  }

  _migrate(data) {
    if (data.version === SCHEMA_VERSION) return data;

    // v1 -> v2: chassis and sectors are no longer gated. Existing profiles get
    // the classes they were previously missing rather than having to re-earn
    // them, since the requirement itself is gone.
    if ((data.version || 1) < 2) {
      const owned = new Set(data.unlocks.classes || []);
      for (const id of ALL_CLASSES) owned.add(id);
      data.unlocks.classes = [...owned];
    }

    data.version = SCHEMA_VERSION;
    return data;
  }

  /** Writes are debounced - saving on every XP tick would thrash storage. */
  save(immediate = false) {
    this._dirty = true;
    if (!this.available) return;
    if (immediate) { this._flush(); return; }
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => this._flush(), 400);
  }

  _flush() {
    this._flushTimer = null;
    if (!this._dirty) return;
    try {
      window.localStorage.setItem(this.key, JSON.stringify(this.data));
      this._dirty = false;
    } catch (err) {
      console.warn('[save] write failed:', err);
    }
  }

  reset() {
    this.data = defaultSave();
    this.save(true);
  }

  /* ---------------- typed accessors ---------------- */

  get profile() { return this.data.profile; }
  get settings() { return this.data.settings; }
  get unlocks() { return this.data.unlocks; }
  get stats() { return this.data.stats; }
  get campaign() { return this.data.campaign; }

  setName(name) { this.data.profile.name = name; this.save(); }

  setSetting(key, value) {
    this.data.settings[key] = value;
    this.save();
  }

  recordBest(mode, level, time, score) {
    const key = `${mode}:${level}`;
    const bestTime = this.data.bestTimes[key];
    if (bestTime === undefined || time < bestTime) this.data.bestTimes[key] = time;
    const bestScore = this.data.bestScores[key];
    if (bestScore === undefined || score > bestScore) this.data.bestScores[key] = score;
    this.save();
  }

  bestTime(mode, level) { return this.data.bestTimes[`${mode}:${level}`]; }
  bestScore(mode, level) { return this.data.bestScores[`${mode}:${level}`]; }

  clearCampaignLevel(level) {
    if (!this.data.campaign.levelsCleared.includes(level)) {
      this.data.campaign.levelsCleared.push(level);
      this.data.campaign.levelsCleared.sort((a, b) => a - b);
    }
    this.data.campaign.currentLevel = Math.max(this.data.campaign.currentLevel, level + 1);
    this.save();
  }

  /**
   * All five sectors are selectable from the start. Clearing them in order is
   * the intended experience, but locking them meant a player who wanted to see
   * the AI Core had to grind four sectors first - and a replayable roguelite
   * should let you pick your fight. `levelsCleared` still records progress and
   * still drives the CLEARED badge and the campaign completion stat.
   */
  isLevelUnlocked() {
    return true;
  }

  isLevelCleared(level) {
    return this.data.campaign.levelsCleared.includes(level);
  }

  recordDaily(dateKey, entry) {
    const existing = this.data.daily[dateKey];
    if (!existing || entry.score > existing.score) this.data.daily[dateKey] = entry;
    this.save();
  }

  dailyEntry(dateKey) { return this.data.daily[dateKey] || null; }

  addLocalLeaderboardEntry(entry) {
    this.data.leaderboard.push({ ...entry, at: Date.now() });
    this.data.leaderboard.sort((a, b) => b.score - a.score);
    this.data.leaderboard = this.data.leaderboard.slice(0, 100);
    this.save();
  }

  leaderboard(mode = null, limit = 20) {
    let rows = this.data.leaderboard;
    if (mode) rows = rows.filter(r => r.mode === mode);
    return rows.slice(0, limit);
  }

  mergeMatchStats(stats, { victory, mode, undetected }) {
    const s = this.data.stats;
    s.matchesPlayed++;
    s.kills += stats.kills || 0;
    s.deaths += stats.deaths || 0;
    s.puzzlesSolved += stats.puzzlesSolved || 0;
    s.revives += stats.revives || 0;
    s.chipsCollected += stats.chips || 0;
    s.timePlayed += stats.timeAlive || 0;
    if (victory) {
      s.escapes++;
      if (mode === 'PVP') s.pvpWins++;
      if (mode === 'CO_OP') s.coopWins++;
      if (mode === 'AI_HUNTER') s.aiHunterWins++;
      if (undetected) s.undetectedRuns++;
    }
    this.save();
  }
}
