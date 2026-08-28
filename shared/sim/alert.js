/**
 * shared/sim/alert.js
 * Facility-wide security alert level.
 *
 * The alert is a single "heat" number that rises from player noise, sightings,
 * hacks and kills, and decays when the player is unobserved. Heat maps onto five
 * discrete levels which in turn scale enemy speed and view distance (see
 * ALERT_CONFIG). One number, visible consequences - easy for the player to model.
 */

import { ALERT, ALERT_NAME } from '../constants.js';
import { ALERT_CONFIG } from '../gameConfig.js';
import { clamp } from '../utils.js';

export class AlertSystem {
  constructor(opts = {}) {
    this.heat = 0;
    this.level = ALERT.GREEN;
    this.previousLevel = ALERT.GREEN;
    this.difficultyMul = opts.difficultyMul || 1;
    this.blackoutTimer = 0;
    this.lastChangeAt = 0;
    this.totalDetections = 0;
    /** Last confirmed player position, shared with every robot. */
    this.sharedTarget = null;
    this.onChange = opts.onChange || null;
  }

  get name() { return ALERT_NAME[this.level]; }
  get isBlackout() { return this.level === ALERT.BLACKOUT; }

  addHeat(amount, reason = '') {
    this.heat = clamp(this.heat + amount * this.difficultyMul, 0, 120);
    this.lastReason = reason;
  }

  reportSighting(player, now) {
    this.addHeat(ALERT_CONFIG.heatPerSighting, 'sighting');
    this.totalDetections++;
    this.sharedTarget = { x: player.x, y: player.y, t: now, id: player.id };
  }

  reportNoise() { this.addHeat(ALERT_CONFIG.heatPerNoise, 'noise'); }
  reportHack() { this.addHeat(ALERT_CONFIG.heatPerHack, 'hack'); }
  reportKill() { this.addHeat(ALERT_CONFIG.heatPerKill, 'kill'); }

  /** NEXUS can force the facility into lockdown regardless of player heat. */
  forceBlackout(duration = ALERT_CONFIG.blackoutDuration) {
    this.blackoutTimer = duration;
    this.heat = Math.max(this.heat, ALERT_CONFIG.thresholds[ALERT.BLACKOUT]);
  }

  update(dt, { anyPlayerSeen = false, now = 0 } = {}) {
    if (this.blackoutTimer > 0) {
      this.blackoutTimer -= dt;
      this.heat = Math.max(this.heat, ALERT_CONFIG.thresholds[ALERT.BLACKOUT]);
    } else if (!anyPlayerSeen) {
      this.heat = Math.max(0, this.heat - ALERT_CONFIG.decayPerSecond * dt);
    }

    // Stale shared target: robots stop trusting old intel after a few seconds.
    if (this.sharedTarget && now - this.sharedTarget.t > 8) this.sharedTarget = null;

    const next = this._levelForHeat(this.heat);
    if (next !== this.level) {
      this.previousLevel = this.level;
      this.level = next;
      this.lastChangeAt = now;
      if (this.onChange) this.onChange(this.level, this.previousLevel);
    }
  }

  _levelForHeat(heat) {
    let level = ALERT.GREEN;
    for (let i = ALERT_CONFIG.thresholds.length - 1; i >= 0; i--) {
      if (heat >= ALERT_CONFIG.thresholds[i]) { level = i; break; }
    }
    return level;
  }

  serialize() {
    return { h: Math.round(this.heat), l: this.level, b: Math.round(this.blackoutTimer * 10) / 10 };
  }

  applySnapshot(data) {
    if (!data) return;
    this.heat = data.h;
    this.blackoutTimer = data.b || 0;
    if (data.l !== this.level) {
      this.previousLevel = this.level;
      this.level = data.l;
      if (this.onChange) this.onChange(this.level, this.previousLevel);
    }
  }
}
