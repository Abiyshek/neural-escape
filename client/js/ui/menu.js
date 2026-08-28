/**
 * client/js/ui/menu.js
 * Screen router plus every non-HUD panel: main menu, level select, class
 * select, lobby, settings, leaderboard, results, pause.
 *
 * The router is a plain stack - `show(id)` swaps the visible screen and `back()`
 * pops. Screens are declared in index.html; this file only fills them and wires
 * their buttons, which keeps markup and behaviour separable.
 */

import { DIFFICULTY, GAME_MODE, PLAYER_CLASS } from '../../../shared/constants.js';
import { CLASSES, DIFFICULTY_SETTINGS, MAPGEN, PROGRESSION } from '../../../shared/gameConfig.js';
import { dailyKey } from '../../../shared/rng.js';
import { formatTime, formatClock } from '../../../shared/utils.js';

const $ = (id) => document.getElementById(id);

export class MenuSystem {
  constructor(opts = {}) {
    this.save = opts.save;
    this.progression = opts.progression;
    this.audio = opts.audio;
    this.onStartLocal = opts.onStartLocal || (() => {});
    this.onCreateRoom = opts.onCreateRoom || (() => {});
    this.onJoinRoom = opts.onJoinRoom || (() => {});
    this.onLeaveRoom = opts.onLeaveRoom || (() => {});
    this.onReady = opts.onReady || (() => {});
    this.onStartMatch = opts.onStartMatch || (() => {});
    this.onSetClass = opts.onSetClass || (() => {});
    this.onResume = opts.onResume || (() => {});
    this.onQuitMatch = opts.onQuitMatch || (() => {});
    this.onRefreshLeaderboard = opts.onRefreshLeaderboard || (() => {});

    this.stack = [];
    this.current = null;
    this.pending = {
      mode: GAME_MODE.SINGLE_PLAYER,
      level: 1,
      difficulty: this.save?.settings.difficulty || DIFFICULTY.NORMAL,
      classId: PLAYER_CLASS.HACKER
    };
    this.roomState = null;

    this._bind();
  }

  /* ------------------------------------------------------------------ *
   * Routing
   * ------------------------------------------------------------------ */

  show(id, { push = true } = {}) {
    const next = $(id);
    if (!next) return;
    if (this.current && this.current !== id) {
      const prev = $(this.current);
      if (prev) prev.classList.add('hidden');
      if (push) this.stack.push(this.current);
    }
    next.classList.remove('hidden');
    this.current = id;
    this._onEnter(id);
  }

  back() {
    const prev = this.stack.pop();
    this.audio?.play('ui_back');
    if (!prev) { this.show('screen-main', { push: false }); return; }
    const cur = $(this.current);
    if (cur) cur.classList.add('hidden');
    const target = $(prev);
    if (target) target.classList.remove('hidden');
    this.current = prev;
    this._onEnter(prev);
  }

  hideAll() {
    document.querySelectorAll('.screen').forEach(el => el.classList.add('hidden'));
    this.current = null;
    this.stack = [];
  }

  _onEnter(id) {
    switch (id) {
      case 'screen-main': this.renderMain(); break;
      case 'screen-campaign': this.renderCampaign(); break;
      case 'screen-class': this.renderClassSelect(); break;
      case 'screen-difficulty': this.renderDifficulty(); break;
      case 'screen-settings': this.renderSettings(); break;
      case 'screen-leaderboard': this.renderLeaderboard(); break;
      case 'screen-progression': this.renderProgression(); break;
      case 'screen-daily': this.renderDaily(); break;
      case 'screen-lobby': this.renderLobby(); break;
      default: break;
    }
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  _bind() {
    // Generic navigation: any element with data-nav routes to that screen.
    document.addEventListener('click', (e) => {
      const navEl = e.target.closest('[data-nav]');
      if (navEl) {
        this.audio?.play('ui_click');
        const target = navEl.dataset.nav;
        if (target === 'back') this.back();
        else this.show(target);
        return;
      }
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) this._handleAction(actionEl.dataset.action, actionEl);
    });

    document.addEventListener('mouseover', (e) => {
      if (e.target.closest('button, .card, .menu-item')) this.audio?.play('ui_hover');
    });

    const nameInput = $('input-callsign');
    if (nameInput) {
      nameInput.value = this.save.profile.name;
      nameInput.addEventListener('change', () => {
        const clean = nameInput.value.replace(/[^\w \-.]/g, '').trim().slice(0, 16) || 'NE-01';
        nameInput.value = clean;
        this.save.setName(clean);
        this.renderMain();
      });
    }

    const joinInput = $('input-roomcode');
    if (joinInput) {
      joinInput.addEventListener('input', () => {
        joinInput.value = joinInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      });
      joinInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this._handleAction('join-room');
      });
    }
  }

  _handleAction(action, el) {
    this.audio?.play('ui_click');
    switch (action) {
      case 'play-campaign':
        this.pending.mode = GAME_MODE.SINGLE_PLAYER;
        this.show('screen-campaign');
        break;
      case 'play-training':
        this.pending.mode = GAME_MODE.TRAINING;
        this.pending.level = 0;
        this.show('screen-class');
        break;
      case 'play-aihunter':
        this.pending.mode = GAME_MODE.AI_HUNTER;
        this.show('screen-difficulty');
        break;
      case 'play-daily':
        this.pending.mode = GAME_MODE.DAILY_CHALLENGE;
        this.show('screen-daily');
        break;
      case 'select-level':
        this.pending.level = Number(el.dataset.level);
        this.show('screen-class');
        break;
      case 'select-class': {
        const id = el.dataset.class;
        if (!this.progression.hasClass(id)) { this.audio?.play('ui_error'); return; }
        this.pending.classId = id;
        this.onSetClass(id);
        this.renderClassSelect();
        break;
      }
      case 'select-difficulty':
        this.pending.difficulty = el.dataset.difficulty;
        this.save.setSetting('difficulty', this.pending.difficulty);
        this.show('screen-class');
        break;
      case 'confirm-start':
        this.hideAll();
        this.onStartLocal({ ...this.pending });
        break;
      case 'start-daily':
        this.pending.mode = GAME_MODE.DAILY_CHALLENGE;
        this.show('screen-class');
        break;
      case 'create-coop':
        this.onCreateRoom({ mode: GAME_MODE.CO_OP, classId: this.pending.classId, difficulty: this.pending.difficulty });
        break;
      case 'create-pvp':
        this.onCreateRoom({ mode: GAME_MODE.PVP, classId: this.pending.classId, difficulty: this.pending.difficulty });
        break;
      case 'join-room': {
        const code = ($('input-roomcode')?.value || '').trim().toUpperCase();
        if (code.length !== 6) { this.audio?.play('ui_error'); this.setLobbyError('Room codes are six characters.'); return; }
        this.onJoinRoom(code, this.pending.classId);
        break;
      }
      case 'leave-room':
        this.onLeaveRoom();
        this.show('screen-multiplayer', { push: false });
        break;
      case 'toggle-ready':
        this.onReady();
        break;
      case 'start-match':
        this.onStartMatch();
        break;
      case 'lobby-class':
        this.pending.classId = el.dataset.class;
        this.onSetClass(el.dataset.class);
        break;
      case 'resume':
        this.onResume();
        break;
      case 'quit-match':
        this.onQuitMatch();
        break;
      case 'reset-save':
        if (confirm('Wipe all progress, unlocks and records?')) {
          this.save.reset();
          this.renderSettings();
          this.renderMain();
        }
        break;
      case 'refresh-leaderboard':
        this.onRefreshLeaderboard(el.dataset.board);
        break;
      case 'copy-code': {
        const code = this.roomState?.code;
        if (code && navigator.clipboard) navigator.clipboard.writeText(code).catch(() => {});
        break;
      }
      default: break;
    }
  }

  /* ------------------------------------------------------------------ *
   * Screens
   * ------------------------------------------------------------------ */

  renderMain() {
    const p = this.save.profile;
    const el = $('main-profile');
    if (el) {
      const next = this.progression.nextUnlock();
      el.innerHTML = `
        <div class="profile-line"><span class="label">OPERATIVE</span><span class="value">${p.name}</span></div>
        <div class="profile-line"><span class="label">LEVEL</span><span class="value">${p.level}</span></div>
        <div class="xp-track"><div class="xp-fill" style="width:${this.progression.xpRatio * 100}%"></div></div>
        <div class="profile-sub">${next ? `NEXT: ${next.label} @ LV${next.level}` : 'ALL SYSTEMS UNLOCKED'}</div>`;
    }
    const stats = $('main-stats');
    if (stats) {
      const s = this.save.stats;
      stats.innerHTML = `
        <div><span>${s.matchesPlayed}</span>RUNS</div>
        <div><span>${s.escapes}</span>ESCAPES</div>
        <div><span>${s.kills}</span>KILLS</div>
        <div><span>${formatClock(s.timePlayed)}</span>TIME</div>`;
    }
  }

  renderCampaign() {
    const grid = $('campaign-levels');
    if (!grid) return;
    grid.innerHTML = '';
    MAPGEN.levels.forEach((level, i) => {
      const cleared = this.save.isLevelCleared(level.id);
      const best = this.save.bestTime(GAME_MODE.SINGLE_PLAYER, level.id);
      const score = this.save.bestScore(GAME_MODE.SINGLE_PLAYER, level.id);
      const blurbs = [
        'Wake up. Learn to move, open doors, stay unseen.',
        'Terminals and security systems. NEXUS starts watching.',
        'Cameras, lockdowns and Sentinels. Stealth matters now.',
        'Machinery hazards and Nexus Agents that predict you.',
        'The AI core. Five phases. One way out.'
      ];
      const card = document.createElement('button');
      card.className = `card level-card${cleared ? ' cleared' : ''}`;
      card.dataset.action = 'select-level';
      card.dataset.level = level.id;
      card.innerHTML = `
        <div class="level-index">0${level.id}</div>
        <div class="level-body">
          <div class="level-name">${level.name}</div>
          <div class="level-blurb">${blurbs[i]}</div>
          <div class="level-meta">
            ${best !== undefined ? `<span>BEST ${formatTime(best)}</span>` : ''}
            ${score !== undefined ? `<span>SCORE ${score}</span>` : ''}
            ${cleared ? '<span class="cleared-tag">CLEARED</span>' : ''}
          </div>
        </div>`;
      grid.appendChild(card);
    });
  }

  renderClassSelect() {
    const grid = $('class-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (const cls of this.progression.availableClasses()) {
      const selected = cls.id === this.pending.classId;
      const card = document.createElement('button');
      card.className = `card class-card${selected ? ' selected' : ''}${cls.unlocked ? '' : ' locked'}`;
      card.style.setProperty('--class-color', cls.color);
      card.dataset.action = 'select-class';
      card.dataset.class = cls.id;
      if (!cls.unlocked) card.disabled = true;
      card.innerHTML = `
        <div class="class-name">${cls.name}</div>
        <div class="class-ability">${cls.ability.replace('_', ' ')}</div>
        <div class="class-blurb">${cls.unlocked ? cls.blurb : `UNLOCKS AT LEVEL ${cls.requiredLevel}`}</div>
        <div class="class-stats">
          <span>HP ${cls.modifiers.maxHealth}</span>
          <span>SPD ${Math.round(cls.modifiers.speed * 100)}%</span>
          <span>HACK ${Math.round(cls.modifiers.hackSpeed * 100)}%</span>
        </div>`;
      grid.appendChild(card);
    }
    const summary = $('class-summary');
    if (summary) {
      const modeName = {
        [GAME_MODE.SINGLE_PLAYER]: `CAMPAIGN - ${MAPGEN.levels[this.pending.level - 1]?.name || ''}`,
        [GAME_MODE.TRAINING]: 'TRAINING SIMULATION',
        [GAME_MODE.AI_HUNTER]: `AI HUNTER - ${this.pending.difficulty}`,
        [GAME_MODE.DAILY_CHALLENGE]: `DAILY CHALLENGE - ${dailyKey()}`
      }[this.pending.mode] || this.pending.mode;
      summary.textContent = modeName;
    }
  }

  renderDifficulty() {
    const grid = $('difficulty-grid');
    if (!grid) return;
    grid.innerHTML = '';
    const blurbs = {
      EASY: 'Fewer units, slower response, forgiving detection.',
      NORMAL: 'The facility as designed.',
      HARD: 'More units, faster adaptation, sharper senses.',
      NIGHTMARE: 'NEXUS adapts constantly and never loses interest.'
    };
    for (const [id, cfg] of Object.entries(DIFFICULTY_SETTINGS)) {
      const card = document.createElement('button');
      card.className = `card diff-card${this.pending.difficulty === id ? ' selected' : ''} diff-${id.toLowerCase()}`;
      card.dataset.action = 'select-difficulty';
      card.dataset.difficulty = id;
      card.innerHTML = `
        <div class="diff-name">${cfg.label}</div>
        <div class="diff-blurb">${blurbs[id]}</div>
        <div class="diff-meta">
          <span>UNITS ${Math.round(cfg.enemyCountMul * 100)}%</span>
          <span>SCORE ${Math.round(cfg.scoreMul * 100)}%</span>
        </div>`;
      grid.appendChild(card);
    }
  }

  renderDaily() {
    const key = dailyKey();
    const entry = this.save.dailyEntry(key);
    const el = $('daily-body');
    if (!el) return;
    el.innerHTML = `
      <div class="daily-date">${key}</div>
      <p class="daily-copy">
        Every operative in the world gets the same facility, the same objectives and
        the same seed today. Fastest clean run wins.
      </p>
      <div class="daily-result">
        ${entry
          ? `<div class="profile-line"><span class="label">YOUR BEST</span><span class="value">${entry.score} pts</span></div>
             <div class="profile-line"><span class="label">TIME</span><span class="value">${formatTime(entry.time)}</span></div>
             <div class="profile-line"><span class="label">DEATHS</span><span class="value">${entry.deaths}</span></div>`
          : '<div class="daily-empty">NO ATTEMPT LOGGED TODAY</div>'}
      </div>
      <button class="btn primary" data-action="start-daily">${entry ? 'RUN AGAIN' : 'BEGIN CHALLENGE'}</button>`;
  }

  renderSettings() {
    const el = $('settings-body');
    if (!el) return;
    const s = this.save.settings;
    const slider = (key, label, value) => `
      <label class="setting-row">
        <span>${label}</span>
        <input type="range" min="0" max="1" step="0.05" value="${value}" data-setting="${key}">
        <span class="setting-value">${Math.round(value * 100)}%</span>
      </label>`;
    const toggle = (key, label, value) => `
      <label class="setting-row">
        <span>${label}</span>
        <input type="checkbox" ${value ? 'checked' : ''} data-setting="${key}">
      </label>`;

    el.innerHTML = `
      <h3>AUDIO</h3>
      ${slider('masterVolume', 'Master', s.masterVolume)}
      ${slider('musicVolume', 'Music', s.musicVolume)}
      ${slider('sfxVolume', 'Effects', s.sfxVolume)}
      <h3>DISPLAY</h3>
      ${toggle('showMinimap', 'Minimap', s.showMinimap)}
      ${toggle('lighting', 'Dynamic lighting / fog of war', s.lighting)}
      ${toggle('screenShake', 'Screen shake', s.screenShake)}
      ${toggle('showFps', 'Show FPS', s.showFps)}
      <h3>CONTROLS</h3>
      <div class="controls-grid">
        <div><kbd>W A S D</kbd><span>Move</span></div>
        <div><kbd>SHIFT</kbd><span>Sprint</span></div>
        <div><kbd>SPACE</kbd><span>Dash</span></div>
        <div><kbd>E</kbd><span>Interact / hack / revive</span></div>
        <div><kbd>Q</kbd><span>Class ability</span></div>
        <div><kbd>F</kbd><span>Stealth</span></div>
        <div><kbd>R</kbd><span>Melee</span></div>
        <div><kbd>1-4</kbd><span>Use item</span></div>
        <div><kbd>TAB</kbd><span>Map</span></div>
        <div><kbd>ESC</kbd><span>Pause</span></div>
      </div>
      <button class="btn danger" data-action="reset-save">WIPE PROGRESS</button>`;

    el.querySelectorAll('[data-setting]').forEach(input => {
      input.addEventListener('input', () => {
        const key = input.dataset.setting;
        const value = input.type === 'checkbox' ? input.checked : Number(input.value);
        this.save.setSetting(key, value);
        if (key.endsWith('Volume')) {
          const kind = key.replace('Volume', '');
          this.audio?.setVolume(kind === 'master' ? 'master' : kind === 'music' ? 'music' : 'sfx', value);
        }
        const label = input.parentElement.querySelector('.setting-value');
        if (label) label.textContent = `${Math.round(value * 100)}%`;
        this.onSettingsChanged?.(key, value);
      });
    });
  }

  renderProgression() {
    const el = $('progression-body');
    if (!el) return;
    const ladder = this.progression.unlockLadder();
    el.innerHTML = `
      <div class="prog-header">
        <div class="prog-level">LEVEL ${this.progression.level}</div>
        <div class="xp-track"><div class="xp-fill" style="width:${this.progression.xpRatio * 100}%"></div></div>
        <div class="prog-xp">${this.progression.xp} / ${this.progression.xpNeeded === Infinity ? '--' : this.progression.xpNeeded} XP</div>
      </div>
      <div class="prog-ladder">
        ${ladder.map(u => `
          <div class="prog-row${u.owned ? ' owned' : ''}">
            <span class="prog-lv">LV${u.level}</span>
            <span class="prog-label">${u.label}</span>
            <span class="prog-type">${u.type}</span>
            <span class="prog-check">${u.owned ? '&#10003;' : '&#128274;'}</span>
          </div>`).join('')}
      </div>
      <p class="prog-note">
        Progression unlocks options, never raw power. Every operative fights on
        equal numbers in PvP.
      </p>`;
  }

  renderLeaderboard(rows = null, board = 'OVERALL') {
    const el = $('leaderboard-body');
    if (!el) return;
    const local = this.save.leaderboard(null, 25);
    const data = rows || local;
    const tabs = ['OVERALL', 'FASTEST_ESCAPE', 'DAILY_CHALLENGE', 'PVP_WINS', 'CO_OP', 'AI_HUNTER'];
    el.innerHTML = `
      <div class="lb-tabs">
        ${tabs.map(t => `<button class="lb-tab${t === board ? ' active' : ''}" data-action="refresh-leaderboard" data-board="${t}">${t.replace(/_/g, ' ')}</button>`).join('')}
      </div>
      ${data.length === 0
        ? '<div class="lb-empty">NO RECORDS YET. GO EARN ONE.</div>'
        : `<table class="lb-table">
             <thead><tr><th>#</th><th>OPERATIVE</th><th>SCORE</th><th>TIME</th><th>MODE</th></tr></thead>
             <tbody>
               ${data.map((r, i) => `
                 <tr class="${r.name === this.save.profile.name ? 'me' : ''}">
                   <td>${i + 1}</td><td>${r.name}</td><td>${r.score}</td>
                   <td>${formatTime(r.time)}</td><td>${(r.mode || '').replace(/_/g, ' ')}</td>
                 </tr>`).join('')}
             </tbody>
           </table>`}
      <div class="lb-note">Local records shown when the facility uplink is offline.</div>`;
  }

  /* ---------------- multiplayer lobby ---------------- */

  setRoomState(state) {
    this.roomState = state;
    if (this.current !== 'screen-lobby') this.show('screen-lobby');
    else this.renderLobby();
  }

  setLobbyError(message) {
    const el = $('lobby-error');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('hidden', !message);
  }

  renderLobby() {
    const state = this.roomState;
    const el = $('lobby-body');
    if (!el) return;
    if (!state) { el.innerHTML = '<div class="lb-empty">CONNECTING...</div>'; return; }

    const maxSlots = state.mode === GAME_MODE.PVP ? 8 : 4;
    const slots = [];
    for (let i = 0; i < maxSlots; i++) {
      const p = state.players[i];
      if (p) {
        slots.push(`
          <div class="lobby-slot${p.ready ? ' ready' : ''}${p.id === state.youId ? ' you' : ''}"
               style="--slot-color:${CLASSES[p.classId]?.color || '#39d0ff'}">
            <span class="slot-index">P${i + 1}</span>
            <span class="slot-name">${p.name}${p.isHost ? ' <em>HOST</em>' : ''}</span>
            <span class="slot-class">${CLASSES[p.classId]?.name || p.classId}</span>
            <span class="slot-ready">${p.ready ? 'READY' : 'STANDBY'}</span>
          </div>`);
      } else {
        slots.push(`<div class="lobby-slot empty"><span class="slot-index">P${i + 1}</span><span class="slot-name">EMPTY</span></div>`);
      }
    }

    const you = state.players.find(p => p.id === state.youId);
    el.innerHTML = `
      <div class="lobby-head">
        <div class="lobby-code">
          <span class="label">ROOM CODE</span>
          <span class="code" data-action="copy-code" title="Click to copy">${state.code}</span>
        </div>
        <div class="lobby-mode">${state.mode.replace(/_/g, ' ')} &middot; ${state.difficulty}</div>
      </div>
      <div class="lobby-slots">${slots.join('')}</div>
      <div class="lobby-classes">
        ${this.progression.availableClasses().filter(c => c.unlocked).map(c => `
          <button class="btn small${you?.classId === c.id ? ' selected' : ''}"
                  data-action="lobby-class" data-class="${c.id}"
                  style="--class-color:${c.color}">${c.name}</button>`).join('')}
      </div>
      <div class="lobby-actions">
        <button class="btn" data-action="toggle-ready">${you?.ready ? 'STAND DOWN' : 'READY'}</button>
        ${you?.isHost ? `<button class="btn primary" data-action="start-match" ${state.canStart ? '' : 'disabled'}>LAUNCH</button>` : ''}
        <button class="btn ghost" data-action="leave-room">LEAVE</button>
      </div>
      ${state.countdown ? `<div class="lobby-countdown">LAUNCHING IN ${state.countdown}</div>` : ''}`;
  }

  /* ---------------- results ---------------- */

  showResults(result, localPlayerId, awarded) {
    this.hideAll();
    const el = $('results-body');
    const screen = $('screen-results');
    if (!el || !screen) return;
    screen.classList.remove('hidden');
    this.current = 'screen-results';
    this.stack = [];

    const me = result.players.find(p => p.id === localPlayerId) || result.players[0];
    const title = result.victory ? 'EXTRACTION SUCCESSFUL' : 'SUBJECT TERMINATED';
    const sub = {
      ESCAPE: 'You are outside the facility. NEXUS retains the data.',
      COLLAPSE: 'The facility came down with you inside it.',
      TIME: 'The clock ran out.',
      WIPED: 'Every operative went dark.',
      ELIMINATED: 'No one made the lift.'
    }[result.reason] || '';

    const s = me.stats;
    const rows = [
      ['TIME', formatTime(result.time)],
      ['SCORE', me.score],
      ['DETECTIONS', s.detections],
      ['ENEMIES DISABLED', s.kills],
      ['ITEMS RECOVERED', s.itemsCollected],
      ['PUZZLES SOLVED', s.puzzlesSolved],
      ['DAMAGE TAKEN', Math.round(s.damageTaken)],
      ['REVIVES', s.revives]
    ];

    el.innerHTML = `
      <h2 class="results-title ${result.victory ? 'win' : 'lose'}">${title}</h2>
      <p class="results-sub">${sub}</p>
      ${result.players.length > 1 ? `
        <div class="results-squad">
          ${result.players.map((p, i) => `
            <div class="squad-row${p.id === localPlayerId ? ' me' : ''}">
              <span>${result.escapeOrder.indexOf(p.id) >= 0 ? `#${result.escapeOrder.indexOf(p.id) + 1}` : '--'}</span>
              <span>${p.name}</span>
              <span>${p.escaped ? 'ESCAPED' : 'LOST'}</span>
              <span>${p.score}</span>
            </div>`).join('')}
        </div>` : ''}
      <div class="results-grid">
        ${rows.map(([k, v]) => `<div class="results-row"><span>${k}</span><span>${v}</span></div>`).join('')}
      </div>
      <div class="results-xp">
        <div class="xp-line">+${awarded?.gained || me.xp} XP</div>
        ${awarded?.levels?.length ? `<div class="xp-levelup">LEVEL ${awarded.levels[awarded.levels.length - 1]} REACHED</div>` : ''}
        ${awarded?.unlocks?.length
          ? `<div class="xp-unlocks">UNLOCKED: ${awarded.unlocks.map(u => u.label).join(', ')}</div>`
          : ''}
        <div class="xp-track"><div class="xp-fill" style="width:${this.progression.xpRatio * 100}%"></div></div>
      </div>
      <div class="results-actions">
        <button class="btn primary" data-nav="screen-main">RETURN TO HUB</button>
      </div>`;
  }

  showPause(show) {
    const el = $('screen-pause');
    if (!el) return;
    el.classList.toggle('hidden', !show);
    if (show) this.current = 'screen-pause';
  }
}
