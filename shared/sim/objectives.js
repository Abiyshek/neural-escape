/**
 * shared/sim/objectives.js
 * Objective tracking. Objectives are declarative: each one names a counter it
 * watches and a target value. Match bumps counters; the tracker decides when
 * something completes and what unlocks next. Keeping it data-driven means new
 * mission types need no new control flow.
 */

import { GAME_MODE, OBJECTIVE_STATE, OBJECT_TYPE } from '../constants.js';
import { PVP } from '../gameConfig.js';

export class ObjectiveTracker {
  constructor(opts = {}) {
    /** @type {Array<object>} */
    this.list = [];
    this.counters = Object.create(null);
    this.onChange = opts.onChange || (() => {});
    this.onComplete = opts.onComplete || (() => {});
  }

  add(def) {
    const objective = {
      id: def.id,
      label: def.label,
      counter: def.counter,
      target: def.target ?? 1,
      state: def.state || OBJECTIVE_STATE.ACTIVE,
      optional: !!def.optional,
      unlocks: def.unlocks || [],
      description: def.description || ''
    };
    this.list.push(objective);
    return objective;
  }

  get(id) { return this.list.find(o => o.id === id); }

  bump(counter, amount = 1) {
    this.counters[counter] = (this.counters[counter] || 0) + amount;
    this._evaluate();
  }

  set(counter, value) {
    this.counters[counter] = value;
    this._evaluate();
  }

  progressOf(objective) {
    const value = this.counters[objective.counter] || 0;
    return Math.min(1, value / objective.target);
  }

  _evaluate() {
    for (const objective of this.list) {
      if (objective.state !== OBJECTIVE_STATE.ACTIVE) continue;
      const value = this.counters[objective.counter] || 0;
      if (value >= objective.target) {
        objective.state = OBJECTIVE_STATE.COMPLETE;
        this.onComplete(objective);
        for (const id of objective.unlocks) {
          const next = this.get(id);
          if (next && next.state === OBJECTIVE_STATE.HIDDEN) next.state = OBJECTIVE_STATE.ACTIVE;
        }
        this.onChange(this.list);
      }
    }
  }

  get active() {
    return this.list.filter(o => o.state === OBJECTIVE_STATE.ACTIVE);
  }

  /** The one line the HUD shows in the top-right. */
  get primary() {
    return this.active.find(o => !o.optional) || this.active[0] || null;
  }

  get allRequiredComplete() {
    return this.list.filter(o => !o.optional).every(o => o.state === OBJECTIVE_STATE.COMPLETE);
  }

  /**
   * Wire form carries only what changes. Labels, targets and the optional flag
   * are derived from the seed, so every client already built them identically
   * in `buildObjectives` - shipping them 15x a second was a fifth of the packet.
   */
  serialize() {
    return {
      list: this.list.map(o => ({ id: o.id, state: o.state })),
      counters: { ...this.counters }
    };
  }

  applySnapshot(data) {
    if (!data) return;
    this.counters = { ...data.counters };
    for (const incoming of data.list || []) {
      const objective = this.get(incoming.id);
      if (objective) objective.state = incoming.state;
    }
  }
}

/**
 * Build the objective set for a mode. Returns a configured tracker.
 * `world` is used to size objectives against what the map actually contains.
 */
export function buildObjectives(mode, world, map, opts = {}) {
  const tracker = new ObjectiveTracker(opts);
  const objects = [...world.objects.values()];
  const generators = objects.filter(o => o.type === OBJECT_TYPE.GENERATOR).length;
  const terminals = objects.filter(o => o.type === OBJECT_TYPE.TERMINAL).length;
  const chips = objects.filter(o => o.chip).length;

  const addExit = (label = 'Reach the extraction lift') => {
    tracker.add({
      id: 'escape', label, counter: 'escaped', target: 1,
      description: 'The lift is the only way out of the facility.'
    });
  };

  switch (mode) {
    case GAME_MODE.TRAINING: {
      tracker.add({ id: 'move', label: 'Move with WASD', counter: 'moved', target: 1 });
      tracker.add({ id: 'loot', label: 'Collect 2 supplies', counter: 'items', target: 2 });
      if (terminals > 0) tracker.add({ id: 'hack', label: 'Hack a terminal', counter: 'hacked', target: 1 });
      if (generators > 0) tracker.add({ id: 'power', label: 'Bring a generator online', counter: 'generators', target: 1 });
      tracker.add({ id: 'ability', label: 'Use an ability', counter: 'abilities', target: 1 });
      addExit('Reach the training exit');
      break;
    }

    case GAME_MODE.PVP: {
      tracker.add({
        id: 'fragments',
        label: `Recover ${PVP.escapeKeyFragments} key fragments`,
        counter: 'fragments',
        target: PVP.escapeKeyFragments,
        description: 'The lift needs a complete key. So does everyone else.'
      });
      addExit('Escape first');
      break;
    }

    case GAME_MODE.CO_OP: {
      if (generators > 0) {
        tracker.add({
          id: 'power', label: `Restore power (${generators} generators)`,
          counter: 'generators', target: generators
        });
      }
      if (terminals > 0) {
        tracker.add({
          id: 'security', label: `Disable security (${Math.max(1, terminals - 1)} terminals)`,
          counter: 'hacked', target: Math.max(1, terminals - 1)
        });
      }
      tracker.add({ id: 'together', label: 'Keep the team alive', counter: 'teamWipe', target: 999, optional: true });
      addExit('Reach extraction together');
      break;
    }

    case GAME_MODE.AI_HUNTER: {
      tracker.add({
        id: 'survive', label: 'Survive the hunt', counter: 'survivedTicks', target: 999999, optional: true
      });
      if (terminals > 0) {
        tracker.add({ id: 'hack', label: `Breach ${Math.min(2, terminals)} terminals`, counter: 'hacked', target: Math.min(2, terminals) });
      }
      addExit('Escape before NEXUS closes the lift');
      break;
    }

    case GAME_MODE.DAILY_CHALLENGE: {
      if (chips > 0) {
        tracker.add({ id: 'chips', label: `Recover ${Math.ceil(chips / 2)} data chips`, counter: 'chips', target: Math.ceil(chips / 2) });
      }
      if (terminals > 0) tracker.add({ id: 'hack', label: 'Breach a terminal', counter: 'hacked', target: 1 });
      addExit();
      break;
    }

    case GAME_MODE.SINGLE_PLAYER:
    default: {
      const level = map.levelId || 1;
      // The campaign teaches one system per level, so objectives escalate.
      if (level >= 2 && terminals > 0) {
        tracker.add({
          id: 'hack', label: `Breach ${Math.min(terminals, level >= 4 ? 3 : 2)} terminals`,
          counter: 'hacked', target: Math.min(terminals, level >= 4 ? 3 : 2)
        });
      }
      if (generators > 0) {
        tracker.add({ id: 'power', label: `Restore power (${generators})`, counter: 'generators', target: generators });
      }
      if (map.boss) {
        tracker.add({
          id: 'core', label: 'Breach the AI core', counter: 'coreHacks', target: 3,
          description: 'NEXUS PRIME must be exposed before the reactor can be cut.'
        });
        tracker.add({ id: 'boss', label: 'Defeat NEXUS PRIME', counter: 'bossDown', target: 1 });
        addExit('Escape the collapsing facility');
      } else {
        addExit();
      }
      if (chips > 0) {
        tracker.add({
          id: 'chips', label: `Data chips ${0}/${chips}`, counter: 'chips', target: chips, optional: true
        });
      }
      break;
    }
  }

  return tracker;
}
