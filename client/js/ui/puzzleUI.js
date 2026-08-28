/**
 * client/js/ui/puzzleUI.js
 * Renders the four puzzle types into a modal overlay and feeds player input
 * back into the shared puzzle logic. The overlay owns keyboard focus while
 * open, so the game loop keeps running but the player is not also driving NE-01.
 */

import { PUZZLE_TYPE } from '../../../shared/constants.js';

const $ = (id) => document.getElementById(id);

export class PuzzleUI {
  constructor(opts = {}) {
    this.root = $('puzzle-overlay');
    this.titleEl = $('puzzle-title');
    this.bodyEl = $('puzzle-body');
    this.timerEl = $('puzzle-timer');
    this.messageEl = $('puzzle-message');
    this.hintEl = $('puzzle-hint');
    this.open = false;
    this.puzzle = null;
    this.objectId = null;
    this.onInput = opts.onInput || (() => ({ ok: false }));
    this.onClose = opts.onClose || (() => {});
    this.onSolved = opts.onSolved || (() => {});
    this.onSound = opts.onSound || (() => {});
    this._lastRenderKey = '';
    this._cursor = 0;
  }

  show(puzzle, objectId) {
    if (!this.root) return;
    this.puzzle = puzzle;
    this.objectId = objectId;
    this.open = true;
    this._cursor = 0;
    this._lastRenderKey = '';
    this.root.classList.remove('hidden');
    const titles = {
      [PUZZLE_TYPE.TERMINAL]: 'TERMINAL BREACH',
      [PUZZLE_TYPE.POWER]: 'POWER SEQUENCER',
      [PUZZLE_TYPE.CIRCUIT]: 'CONDUIT REROUTE',
      [PUZZLE_TYPE.MULTIPLAYER]: 'DUAL AUTHORISATION'
    };
    if (this.titleEl) this.titleEl.textContent = titles[puzzle.type] || 'SYSTEM';
    const hints = {
      [PUZZLE_TYPE.TERMINAL]: 'Match the cipher. Keys 1-4 or click.',
      [PUZZLE_TYPE.POWER]: 'Watch the sequence, then repeat it. Number keys or click.',
      [PUZZLE_TYPE.CIRCUIT]: 'Arrows to move, SPACE or click to rotate. Connect source to sink.',
      [PUZZLE_TYPE.MULTIPLAYER]: 'Both operatives must hold their switch.'
    };
    if (this.hintEl) this.hintEl.textContent = hints[puzzle.type] || '';
    this._setMessage('');
    this.render();
  }

  hide() {
    if (!this.root) return;
    this.open = false;
    this.puzzle = null;
    this.objectId = null;
    this.root.classList.add('hidden');
    this.onClose();
  }

  _setMessage(text, kind = '') {
    if (!this.messageEl) return;
    this.messageEl.textContent = text || '';
    this.messageEl.className = `puzzle-message ${kind}`;
  }

  /** Route a keypress. Returns true when the overlay consumed it. */
  handleKey(code) {
    if (!this.open || !this.puzzle) return false;
    if (code === 'Escape') { this.onSound('ui_back'); this.hide(); return true; }

    const p = this.puzzle;
    if (p.type === PUZZLE_TYPE.TERMINAL) {
      const map = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 };
      if (code in map) { this._submit({ choice: map[code] }); return true; }
    } else if (p.type === PUZZLE_TYPE.POWER) {
      const m = /^Digit([1-9])$/.exec(code);
      if (m) { this._submit({ node: Number(m[1]) - 1 }); return true; }
    } else if (p.type === PUZZLE_TYPE.CIRCUIT) {
      const n = p.size;
      if (code === 'ArrowRight') { this._cursor = Math.min(n * n - 1, this._cursor + 1); this.render(true); return true; }
      if (code === 'ArrowLeft') { this._cursor = Math.max(0, this._cursor - 1); this.render(true); return true; }
      if (code === 'ArrowDown') { this._cursor = Math.min(n * n - 1, this._cursor + n); this.render(true); return true; }
      if (code === 'ArrowUp') { this._cursor = Math.max(0, this._cursor - n); this.render(true); return true; }
      if (code === 'Space' || code === 'Enter') { this._submit({ index: this._cursor }); return true; }
    }
    return true;   // swallow everything else while a puzzle is open
  }

  _submit(action) {
    const result = this.onInput(this.objectId, action);
    if (!result) return;
    if (result.message) this._setMessage(result.message, result.ok ? 'good' : 'bad');
    this.onSound(result.ok ? 'hack_tick' : 'ui_error');
    if (this.puzzle && this.puzzle.solved) {
      this.onSound('hack_done');
      this._setMessage('ACCESS GRANTED', 'good');
      const solvedObject = this.objectId;
      setTimeout(() => {
        if (this.open) this.hide();
        this.onSolved(solvedObject);
      }, 700);
    }
    this.render(true);
  }

  /** Called every frame while open. */
  update(dt) {
    if (!this.open || !this.puzzle) return;
    if (this.timerEl) {
      const t = Math.max(0, this.puzzle.timeLeft);
      this.timerEl.textContent = t > 0 ? `${t.toFixed(1)}s` : '';
      this.timerEl.classList.toggle('urgent', t > 0 && t < 8);
    }
    if (this.puzzle.failed) {
      this._setMessage('BREACH FAILED - LOCKOUT', 'bad');
      this.onSound('ui_error');
      setTimeout(() => { if (this.open) this.hide(); }, 900);
      return;
    }
    this.render();
  }

  render(force = false) {
    if (!this.open || !this.puzzle || !this.bodyEl) return;
    const p = this.puzzle;
    const key = JSON.stringify(p.state) + this._cursor + p.solved;
    if (!force && key === this._lastRenderKey) return;
    this._lastRenderKey = key;

    switch (p.type) {
      case PUZZLE_TYPE.TERMINAL: this._renderTerminal(p); break;
      case PUZZLE_TYPE.POWER: this._renderPower(p); break;
      case PUZZLE_TYPE.CIRCUIT: this._renderCircuit(p); break;
      case PUZZLE_TYPE.MULTIPLAYER: this._renderMultiplayer(p); break;
      default: this.bodyEl.innerHTML = ''; break;
    }
  }

  _renderTerminal(p) {
    const s = p.state;
    this.bodyEl.innerHTML = `
      <div class="puz-terminal">
        <div class="puz-round">SEGMENT ${s.round + 1} / ${s.rounds}</div>
        <div class="puz-target">${s.target}</div>
        <div class="puz-label">MATCH THE CIPHER</div>
        <div class="puz-options">
          ${s.options.map((opt, i) => `
            <button class="puz-option${s.wrong === i ? ' wrong' : ''}" data-choice="${i}">
              <span class="puz-optkey">${i + 1}</span>
              <span class="puz-optval">${opt}</span>
            </button>`).join('')}
        </div>
      </div>`;
    this.bodyEl.querySelectorAll('.puz-option').forEach(btn => {
      btn.addEventListener('click', () => this._submit({ choice: Number(btn.dataset.choice) }));
    });
  }

  _renderPower(p) {
    const s = p.state;
    const nodes = [];
    for (let i = 0; i < s.nodes; i++) {
      const lit = s.lit === i;
      const wrong = s.wrong === i;
      nodes.push(`
        <button class="puz-node${lit ? ' lit' : ''}${wrong ? ' wrong' : ''}" data-node="${i}">
          <span class="puz-nodekey">${i + 1}</span>
        </button>`);
    }
    this.bodyEl.innerHTML = `
      <div class="puz-power">
        <div class="puz-label">${s.phase === 'SHOW' ? 'OBSERVE SEQUENCE' : 'REPEAT SEQUENCE'}</div>
        <div class="puz-nodes">${nodes.join('')}</div>
        <div class="puz-progress">
          <div class="puz-progress-fill" style="width:${(s.progress / s.length) * 100}%"></div>
        </div>
        <div class="puz-round">${s.progress} / ${s.length}</div>
      </div>`;
    this.bodyEl.querySelectorAll('.puz-node').forEach(btn => {
      btn.addEventListener('click', () => this._submit({ node: Number(btn.dataset.node) }));
    });
  }

  _renderCircuit(p) {
    const s = p.state;
    const n = s.size;
    const connected = new Set(s.connected);
    const cells = [];
    for (let i = 0; i < n * n; i++) {
      const mask = s.grid[i];
      const isSource = i === s.source;
      const isSink = i === s.sink;
      const live = connected.has(i);
      cells.push(`
        <button class="puz-cell${live ? ' live' : ''}${this._cursor === i ? ' cursor' : ''}${isSource ? ' source' : ''}${isSink ? ' sink' : ''}"
                data-index="${i}">
          ${this._pipeSVG(mask, live)}
          ${isSource ? '<span class="puz-tag">IN</span>' : ''}
          ${isSink ? '<span class="puz-tag">OUT</span>' : ''}
        </button>`);
    }
    this.bodyEl.innerHTML = `
      <div class="puz-circuit">
        <div class="puz-label">ROUTE POWER FROM IN TO OUT</div>
        <div class="puz-grid" style="grid-template-columns:repeat(${n}, 1fr)">${cells.join('')}</div>
      </div>`;
    this.bodyEl.querySelectorAll('.puz-cell').forEach(btn => {
      btn.addEventListener('click', () => {
        this._cursor = Number(btn.dataset.index);
        this._submit({ index: this._cursor });
      });
    });
  }

  /** Draw the conduit piece for a connection mask (1=up 2=right 4=down 8=left). */
  _pipeSVG(mask, live) {
    const color = live ? '#66ff9e' : '#39d0ff';
    const parts = [];
    const c = 24;
    if (mask & 0b0001) parts.push(`<line x1="${c}" y1="${c}" x2="${c}" y2="0"/>`);
    if (mask & 0b0010) parts.push(`<line x1="${c}" y1="${c}" x2="48" y2="${c}"/>`);
    if (mask & 0b0100) parts.push(`<line x1="${c}" y1="${c}" x2="${c}" y2="48"/>`);
    if (mask & 0b1000) parts.push(`<line x1="${c}" y1="${c}" x2="0" y2="${c}"/>`);
    return `<svg viewBox="0 0 48 48" width="100%" height="100%"
      stroke="${color}" stroke-width="6" stroke-linecap="round" fill="none">
      ${parts.join('')}<circle cx="24" cy="24" r="4" fill="${color}" stroke="none"/></svg>`;
  }

  _renderMultiplayer(p) {
    const s = p.state;
    const held = new Set(s.held);
    const switches = [];
    for (let i = 0; i < s.switches; i++) {
      switches.push(`<div class="puz-switch${held.has(i) ? ' held' : ''}">SWITCH ${i + 1}</div>`);
    }
    this.bodyEl.innerHTML = `
      <div class="puz-coop">
        <div class="puz-label">BOTH OPERATIVES MUST HOLD</div>
        <div class="puz-switches">${switches.join('')}</div>
        <div class="puz-progress"><div class="puz-progress-fill" style="width:${s.progress * 100}%"></div></div>
      </div>`;
  }
}
