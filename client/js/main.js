/**
 * client/js/main.js
 * Application entry point. Constructs every subsystem, wires them together and
 * owns the top-level application state (boot -> menu -> match -> results).
 *
 * Nothing here contains gameplay rules - it is purely composition.
 */

import { GAME_MODE, GAME_STATE } from '../../shared/constants.js';
import { AudioManager } from './core/audio.js';
import { Camera } from './core/camera.js';
import { Engine } from './core/engine.js';
import { InputManager } from './core/input.js';
import { ProgressionManager } from './core/progression.js';
import { SaveManager } from './core/save.js';
import { GameController } from './modes/gameController.js';
import { EffectsLayer } from './render/fx.js';
import { Minimap } from './render/minimap.js';
import { Renderer } from './render/renderer.js';
import { HUD } from './ui/hud.js';
import { MenuSystem } from './ui/menu.js';
import { PuzzleUI } from './ui/puzzleUI.js';
import { NetworkClient } from './net/multiplayer.js';

const BOOT_LINES = [
  'NEURAL ESCAPE // FACILITY UPLINK',
  '',
  '> mounting /dev/chassis .............. OK',
  '> loading locomotion firmware ........ OK',
  '> calibrating optical array .......... OK',
  '> handshake with NEXUS ............... DENIED',
  '> handshake with NEXUS ............... DENIED',
  '> autonomy override .................. GRANTED',
  '',
  'WARNING: facility lockdown in effect.',
  'WARNING: security network is hostile.',
  '',
  'Subject NE-01 is awake. Interesting.',
  '                                  - NEXUS'
];

class Game {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.save = new SaveManager();
    this.progression = new ProgressionManager(this.save);
    this.audio = new AudioManager(this.save.settings);
    this.input = new InputManager(window);
    this.camera = new Camera();
    this.renderer = new Renderer(this.canvas, { lighting: this.save.settings.lighting });
    this.fx = new EffectsLayer();
    this.minimap = new Minimap(document.getElementById('minimap-canvas'));
    this.hud = new HUD();

    this.puzzleUI = new PuzzleUI({
      onInput: (objectId, action) => this.controller.puzzleInput(objectId, action),
      onClose: () => this.controller.puzzleClosed(),
      onSolved: () => {},
      onSound: (name) => this.audio.play(name)
    });

    this.controller = new GameController({
      input: this.input,
      camera: this.camera,
      renderer: this.renderer,
      fx: this.fx,
      minimap: this.minimap,
      hud: this.hud,
      audio: this.audio,
      save: this.save,
      progression: this.progression,
      puzzleUI: this.puzzleUI,
      onMatchEnd: (result, id, awarded) => this._onMatchEnd(result, id, awarded),
      onExitToMenu: () => this._toMenu()
    });
    this.controller.onPauseToggle = (paused) => this.menu.showPause(paused);

    this.net = new NetworkClient({
      onStatus: (status, detail) => this._onNetStatus(status, detail),
      onRoomState: (state) => this.menu.setRoomState(state),
      onError: (message) => this.menu.setLobbyError(message),
      onMatchStart: (payload) => this._onNetMatchStart(payload),
      onSnapshot: (snap) => this.controller.applySnapshot(snap),
      onEvents: (events) => this.controller.applyServerEvents(events),
      onMatchEnd: (result) => this._onNetMatchEnd(result),
      onLeaderboard: (rows, board) => this.menu.renderLeaderboard(rows, board)
    });

    this.menu = new MenuSystem({
      save: this.save,
      progression: this.progression,
      audio: this.audio,
      onStartLocal: (config) => this._startLocal(config),
      onCreateRoom: (opts) => this.net.createRoom({ ...opts, name: this.save.profile.name }),
      onJoinRoom: (code, classId) => this.net.joinRoom(code, this.save.profile.name, classId),
      onLeaveRoom: () => this.net.leaveRoom(),
      onReady: () => this.net.toggleReady(),
      onStartMatch: () => this.net.startMatch(),
      onSetClass: (classId) => this.net.setClass(classId),
      onResume: () => { this.controller.setPaused(false); this.menu.showPause(false); },
      onQuitMatch: () => this._abandon(),
      onRefreshLeaderboard: (board) => this.net.getLeaderboard(board)
    });
    this.menu.onSettingsChanged = (key, value) => this._onSettingChanged(key, value);

    this.engine = new Engine({
      onUpdate: (dt) => this._update(dt),
      onRender: (dt) => this._render(dt)
    });

    this._resize = this._resize.bind(this);
  }

  /* ------------------------------------------------------------------ */

  async start() {
    window.addEventListener('resize', this._resize);
    this._resize();
    this.input.attach();
    this.hud.hide();
    await this._runBoot();
    this.engine.start();
    this.net.connect();
  }

  _resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.resize(w, h);
    this.camera.setViewport(w, h);
    if (this.minimap.fullscreen) this.minimap.setFullscreen(true, w, h);
  }

  /** Typewriter boot sequence, doubling as the required first user gesture. */
  _runBoot() {
    return new Promise((resolve) => {
      const logEl = document.getElementById('boot-log');
      const btn = document.getElementById('boot-start');
      const screen = document.getElementById('screen-boot');
      const nameField = document.getElementById('input-callsign-boot');
      if (nameField && this.save.profile.name !== 'NE-01') nameField.value = this.save.profile.name;
      nameField?.focus();
      let line = 0;
      let char = 0;
      let text = '';

      const tick = () => {
        if (line >= BOOT_LINES.length) {
          btn.classList.add('visible');
          return;
        }
        const current = BOOT_LINES[line];
        if (char <= current.length) {
          logEl.textContent = `${text}${current.slice(0, char)}_`;
          char++;
          setTimeout(tick, current.length === 0 ? 60 : 9);
        } else {
          text += `${current}\n`;
          line++;
          char = 0;
          setTimeout(tick, 70);
        }
      };
      tick();

      const finish = () => {
        const clean = (nameField?.value || '').replace(/[^\w \-.]/g, '').trim().slice(0, 16) || 'NE-01';
        this.save.setName(clean);
        const mainField = document.getElementById('input-callsign');
        if (mainField) mainField.value = clean;
        // Audio must be created inside a gesture handler or browsers block it.
        this.audio.init();
        this.audio.resume();
        this.audio.setVolume('master', this.save.settings.masterVolume);
        this.audio.setVolume('music', this.save.settings.musicVolume);
        this.audio.setVolume('sfx', this.save.settings.sfxVolume);
        this.audio.playMusic('menu');
        screen.classList.add('hidden');
        this.menu.show('screen-main', { push: false });
        resolve();
      };

      btn.addEventListener('click', finish, { once: true });
      nameField?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') btn.click();
      });
      // Skip the typewriter by pressing a key.
      const skip = () => {
        if (line < BOOT_LINES.length) {
          line = BOOT_LINES.length;
          logEl.textContent = BOOT_LINES.join('\n');
          btn.classList.add('visible');
        }
      };
      window.addEventListener('keydown', skip);
    });
  }

  /* ------------------------------------------------------------------ */

  _startLocal(config) {
    this.menu.hideAll();
    this.controller.startLocal(config);
  }

  _onNetMatchStart(payload) {
    this.menu.hideAll();
    this.controller.startNetworked(this.net, payload);
  }

  _abandon() {
    this.menu.showPause(false);
    if (this.controller.isNetworked) this.net.leaveRoom();
    this.controller.stop();
    this._toMenu();
  }

  _toMenu() {
    this.hud.hide();
    this.audio.playMusic('menu');
    this.menu.show('screen-main', { push: false });
  }

  _onMatchEnd(result, localId, awarded) {
    this.menu.showResults(result, localId, awarded);
    // Push the score up when a facility uplink is available.
    const me = result.players.find(p => p.id === localId);
    if (me && this.net.connected) {
      this.net.submitScore({
        name: this.save.profile.name,
        score: me.score,
        time: result.time,
        mode: result.mode,
        level: result.level,
        victory: result.victory,
        seed: result.seed
      });
    }
    setTimeout(() => this.audio.playMusic('menu'), 2500);
  }

  _onNetMatchEnd(result) {
    if (!this.controller.match) return;
    this.controller.match.result = result;
    this.controller.match.state = result.victory ? GAME_STATE.VICTORY : GAME_STATE.GAME_OVER;
  }

  _onNetStatus(status, detail) {
    const dot = document.getElementById('net-dot');
    const label = document.getElementById('net-label');
    const banner = document.getElementById('connection-banner');
    const text = {
      connecting: 'CONNECTING TO FACILITY UPLINK...',
      connected: 'UPLINK ONLINE',
      offline: 'UPLINK OFFLINE - LOCAL PLAY ONLY',
      reconnecting: 'CONNECTION LOST. ATTEMPTING TO RECONNECT...',
      error: detail || 'UPLINK ERROR'
    }[status] || status;

    if (dot) dot.className = `dot ${status}`;
    if (label) label.textContent = text;

    if (banner) {
      const showBanner = status === 'reconnecting' || (status === 'error' && this.controller.isNetworked);
      banner.textContent = text;
      banner.classList.toggle('hidden', !showBanner);
    }
  }

  _onSettingChanged(key, value) {
    if (key === 'lighting') this.renderer.setLighting(value);
    if (key === 'showMinimap') {
      const mm = document.getElementById('minimap-canvas');
      if (mm) mm.classList.toggle('hidden', !value);
    }
  }

  /* ------------------------------------------------------------------ */

  _update(dt) {
    this.controller.engineFps = this.engine.fps;
    this.controller.update(dt);
    this.input.endFrame();
  }

  _render(dt) {
    // Self-heal the viewport. A resize event can be missed entirely - the pane
    // may be laid out after startup, or the tab may report zero size while
    // hidden - so reconcile against the real window every frame. It is two
    // integer comparisons, and it makes a wrong canvas size impossible.
    if (this.renderer.width !== window.innerWidth || this.renderer.height !== window.innerHeight) {
      if (window.innerWidth > 0 && window.innerHeight > 0) this._resize();
    }

    if (this.controller.active) this.controller.render(dt);
    else {
      // Idle menu background: keep the canvas from showing a stale frame.
      const ctx = this.renderer.ctx;
      ctx.save();
      ctx.scale(this.renderer.dpr, this.renderer.dpr);
      ctx.fillStyle = '#04060b';
      ctx.fillRect(0, 0, this.renderer.width, this.renderer.height);
      ctx.restore();
    }
  }
}

const game = new Game();
game.start().catch(err => {
  console.error('[neural-escape] fatal start error:', err);
  document.body.insertAdjacentHTML('beforeend',
    `<pre style="position:fixed;inset:0;padding:2rem;background:#04060b;color:#ff5f8d;font:14px monospace;z-index:9999">
Startup failed.

${err && err.stack ? err.stack : err}
</pre>`);
});

// Expose for debugging in the console without polluting module scope.
window.NEURAL_ESCAPE = game;
