/**
 * client/js/core/input.js
 * Keyboard + mouse capture. Produces the same input packet shape the shared
 * simulation consumes, so local play and networked play use one code path.
 */

import { emptyInput } from '../../../shared/sim/player.js';

const DEFAULT_BINDINGS = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  dash: ['Space'],
  interact: ['KeyE'],
  ability: ['KeyQ'],
  secondary: ['KeyF'],
  attack: ['KeyR'],
  pause: ['Escape'],
  map: ['Tab'],
  inventory: ['KeyI'],
  slot1: ['Digit1'],
  slot2: ['Digit2'],
  slot3: ['Digit3'],
  slot4: ['Digit4']
};

export class InputManager {
  constructor(target = window) {
    this.target = target;
    this.bindings = { ...DEFAULT_BINDINGS };
    this.keys = new Set();
    this.pressed = new Set();     // edge: went down this frame
    this.released = new Set();
    this.mouse = { x: 0, y: 0, worldX: 0, worldY: 0, down: false, clicked: false };
    this.enabled = true;
    /** When a modal (puzzle, menu) is open the game must not eat the keys. */
    this.captured = false;
    this.seq = 0;
    this._listeners = [];

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onMouseMove = this._onMouseMove.bind(this);
    this._onMouseDown = this._onMouseDown.bind(this);
    this._onMouseUp = this._onMouseUp.bind(this);
  }

  attach() {
    this.target.addEventListener('keydown', this._onKeyDown);
    this.target.addEventListener('keyup', this._onKeyUp);
    this.target.addEventListener('blur', this._onBlur);
    this.target.addEventListener('mousemove', this._onMouseMove);
    this.target.addEventListener('mousedown', this._onMouseDown);
    this.target.addEventListener('mouseup', this._onMouseUp);
  }

  detach() {
    this.target.removeEventListener('keydown', this._onKeyDown);
    this.target.removeEventListener('keyup', this._onKeyUp);
    this.target.removeEventListener('blur', this._onBlur);
    this.target.removeEventListener('mousemove', this._onMouseMove);
    this.target.removeEventListener('mousedown', this._onMouseDown);
    this.target.removeEventListener('mouseup', this._onMouseUp);
  }

  /** Subscribe to raw key presses (used by menus and puzzle overlays). */
  onKey(handler) {
    this._listeners.push(handler);
    return () => {
      const i = this._listeners.indexOf(handler);
      if (i >= 0) this._listeners.splice(i, 1);
    };
  }

  _onKeyDown(e) {
    // Never swallow the browser's own shortcuts.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Tab' || e.code === 'Space') e.preventDefault();

    const repeat = e.repeat;
    if (!repeat) {
      this.keys.add(e.code);
      this.pressed.add(e.code);
    }
    for (const handler of [...this._listeners]) handler(e.code, e.key, repeat);
  }

  _onKeyUp(e) {
    this.keys.delete(e.code);
    this.released.add(e.code);
  }

  _onBlur() {
    this.keys.clear();     // dropping focus must not leave the player sprinting
  }

  _onMouseMove(e) {
    this.mouse.x = e.clientX;
    this.mouse.y = e.clientY;
  }

  _onMouseDown() { this.mouse.down = true; this.mouse.clicked = true; }
  _onMouseUp() { this.mouse.down = false; }

  isDown(action) {
    if (this.captured) return false;
    const codes = this.bindings[action];
    if (!codes) return false;
    return codes.some(c => this.keys.has(c));
  }

  wasPressed(action) {
    if (this.captured) return false;
    const codes = this.bindings[action];
    if (!codes) return false;
    return codes.some(c => this.pressed.has(c));
  }

  /** Build the input packet for this frame. */
  buildInput() {
    const input = emptyInput();
    if (!this.enabled || this.captured) return input;
    input.seq = ++this.seq;
    input.up = this.isDown('up');
    input.down = this.isDown('down');
    input.left = this.isDown('left');
    input.right = this.isDown('right');
    input.sprint = this.isDown('sprint');
    input.interact = this.isDown('interact');
    input.dash = this.wasPressed('dash');
    input.ability = this.wasPressed('ability');
    input.secondary = this.wasPressed('secondary');
    input.attack = this.wasPressed('attack');
    input.aimX = this.mouse.worldX;
    input.aimY = this.mouse.worldY;
    return input;
  }

  /** Call once at the end of every frame to clear edge state. */
  endFrame() {
    this.pressed.clear();
    this.released.clear();
    this.mouse.clicked = false;
  }

  setBindings(bindings) {
    this.bindings = { ...DEFAULT_BINDINGS, ...bindings };
  }
}
