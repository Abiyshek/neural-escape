/**
 * client/js/core/progression.js
 * XP, levels and unlocks.
 *
 * Progression deliberately grants *variety* (abilities, classes, cosmetics),
 * never raw power numbers - so a level 40 operative and a level 1 operative are
 * matched on skill in PvP, which is the balance requirement in the design.
 */

import { PROGRESSION, ABILITIES, CLASSES } from '../../../shared/gameConfig.js';

/** XP required to advance from `level` to `level + 1`. */
export function xpForLevel(level) {
  if (level >= PROGRESSION.maxLevel) return Infinity;
  return Math.round(PROGRESSION.xpCurveBase * Math.pow(level, PROGRESSION.xpCurvePow));
}

export function totalXpToReach(level) {
  let total = 0;
  for (let l = 1; l < level; l++) total += xpForLevel(l);
  return total;
}

export class ProgressionManager {
  constructor(save) {
    this.save = save;
  }

  get level() { return this.save.profile.level; }
  get xp() { return this.save.profile.xp; }
  get xpNeeded() { return xpForLevel(this.level); }
  get xpRatio() {
    const need = this.xpNeeded;
    return need === Infinity ? 1 : Math.min(1, this.xp / need);
  }

  /**
   * Award XP and resolve any level ups.
   * @returns {{gained:number, levels:number[], unlocks:object[]}}
   */
  awardXP(amount) {
    const profile = this.save.profile;
    profile.xp += amount;
    profile.totalXp += amount;

    const levels = [];
    const unlocks = [];
    let guard = 0;
    while (profile.level < PROGRESSION.maxLevel && profile.xp >= xpForLevel(profile.level) && guard++ < 100) {
      profile.xp -= xpForLevel(profile.level);
      profile.level++;
      levels.push(profile.level);
      unlocks.push(...this._applyUnlocksFor(profile.level));
    }
    if (profile.level >= PROGRESSION.maxLevel) profile.xp = 0;
    this.save.save();
    return { gained: amount, levels, unlocks };
  }

  _applyUnlocksFor(level) {
    const granted = [];
    for (const unlock of PROGRESSION.unlocks) {
      if (unlock.level !== level) continue;
      const bucket = unlock.type === 'ability' ? 'abilities'
        : unlock.type === 'class' ? 'classes' : 'cosmetics';
      const list = this.save.unlocks[bucket];
      if (!list.includes(unlock.id)) {
        list.push(unlock.id);
        granted.push(unlock);
      }
    }
    return granted;
  }

  hasAbility(id) { return this.save.unlocks.abilities.includes(id); }
  hasClass(id) { return this.save.unlocks.classes.includes(id); }
  hasCosmetic(id) { return this.save.unlocks.cosmetics.includes(id); }

  /** Abilities the player can actually take into a match, in a stable order. */
  unlockedAbilities() {
    return Object.keys(ABILITIES).filter(id => this.hasAbility(id));
  }

  availableClasses() {
    return Object.keys(CLASSES).map(id => ({
      id,
      ...CLASSES[id],
      unlocked: this.hasClass(id),
      requiredLevel: (PROGRESSION.unlocks.find(u => u.type === 'class' && u.id === id) || {}).level || 1
    }));
  }

  /** What the player is working toward - shown on the menu. */
  nextUnlock() {
    return PROGRESSION.unlocks.find(u => u.level > this.level) || null;
  }

  /** Full ladder for the progression screen. */
  unlockLadder() {
    return PROGRESSION.unlocks.map(u => ({
      ...u,
      owned: u.type === 'ability' ? this.hasAbility(u.id)
        : u.type === 'class' ? this.hasClass(u.id)
        : this.hasCosmetic(u.id)
    }));
  }

  /**
   * Loadout for a match: the class signature ability plus every unlocked
   * general ability. The shared Player constructor merges in the class ability,
   * so this only needs the generics.
   */
  loadoutFor(classId) {
    const abilities = this.unlockedAbilities();
    const cls = CLASSES[classId];
    if (cls && !abilities.includes(cls.ability)) abilities.push(cls.ability);
    return abilities;
  }
}
