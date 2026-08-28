/**
 * client/js/ui/hud.js
 * DOM heads-up display.
 *
 * The HUD is DOM rather than canvas on purpose: text stays crisp at any DPI,
 * it costs nothing per frame when values have not changed, and it keeps UI
 * concerns out of the renderer. Every setter is change-guarded so a 60fps loop
 * does not thrash layout.
 */

import { ALERT_NAME, GAME_MODE, ITEM, OBJECT_TYPE, DOOR_TYPE, PLAYER_STATE } from '../../../shared/constants.js';
import { ABILITIES, ITEMS, PLAYER, PVP } from '../../../shared/gameConfig.js';
import { clamp, formatClock } from '../../../shared/utils.js';

const $ = (id) => document.getElementById(id);

const ALERT_CLASS = ['alert-green', 'alert-yellow', 'alert-orange', 'alert-red', 'alert-blackout'];

export class HUD {
  constructor() {
    this.el = {
      root: $('hud'),
      name: $('hud-name'),
      healthFill: $('hud-health-fill'),
      healthText: $('hud-health-text'),
      staminaFill: $('hud-stamina-fill'),
      energyFill: $('hud-energy-fill'),
      level: $('hud-level'),
      xpFill: $('hud-xp-fill'),
      objectiveTitle: $('hud-objective-title'),
      objectiveProgress: $('hud-objective-progress'),
      objectiveList: $('hud-objective-list'),
      timer: $('hud-timer'),
      alert: $('hud-alert'),
      alertBar: $('hud-alert-bar'),
      inventory: $('hud-inventory'),
      abilities: $('hud-abilities'),
      prompt: $('hud-prompt'),
      promptBar: $('hud-prompt-bar'),
      toasts: $('hud-toasts'),
      nexus: $('hud-nexus'),
      nexusText: $('hud-nexus-text'),
      team: $('hud-team'),
      fps: $('hud-fps'),
      downed: $('hud-downed'),
      downedTimer: $('hud-downed-timer'),
      pvp: $('hud-pvp'),
      pvpKey: $('hud-pvp-key'),
      pvpStandings: $('hud-pvp-standings'),
      pvpSabotage: $('hud-pvp-sabotage'),
      spectate: $('hud-spectate'),
      spectateTitle: $('hud-spectate-title'),
      spectateSub: $('hud-spectate-sub'),
      boss: $('hud-boss'),
      bossFill: $('hud-boss-fill'),
      bossPhase: $('hud-boss-phase'),
      collapse: $('hud-collapse'),
      collapseTimer: $('hud-collapse-timer'),
      vignette: $('hud-vignette')
    };
    this._cache = {};
    this._toasts = [];
    this._nexusTimer = 0;
    this._invSignature = '';
    this._abilitySignature = '';
    this._objectiveSignature = '';
    this._teamSignature = '';
    this._pvpSignature = '';
  }

  show() { if (this.el.root) this.el.root.classList.remove('hidden'); }
  hide() { if (this.el.root) this.el.root.classList.add('hidden'); }

  _set(key, el, value) {
    if (!el) return;
    if (this._cache[key] === value) return;
    this._cache[key] = value;
    el.textContent = value;
  }

  _width(key, el, ratio) {
    if (!el) return;
    const pct = `${clamp(ratio, 0, 1) * 100}%`;
    if (this._cache[key] === pct) return;
    this._cache[key] = pct;
    el.style.width = pct;
  }

  /* ------------------------------------------------------------------ */

  update(match, player, dt, extra = {}) {
    if (!player) return;
    this._updateVitals(player);
    this._updateProgression(extra.progression);
    this._updateObjectives(match);
    this._updateTimer(match);
    this._updateAlert(match);
    this._updateInventory(player);
    this._updateAbilities(player);
    this._updatePrompt(match, player);
    this._updateTeam(match, player);
    this._updatePvP(match, player);
    this._updateSpectate(match, player, extra);
    this._updateDowned(player);
    this._updateBoss(match);
    this._updateToasts(dt);
    this._updateNexus(dt);
    this._updateVignette(player);
    if (extra.fps !== undefined && this.el.fps) {
      this._set('fps', this.el.fps, `${extra.fps} FPS`);
    }
  }

  _updateVitals(player) {
    this._set('name', this.el.name, player.name);
    this._width('hp', this.el.healthFill, player.health / player.maxHealth);
    this._set('hpText', this.el.healthText, `${Math.max(0, Math.ceil(player.health))}/${player.maxHealth}`);
    this._width('sta', this.el.staminaFill, player.stamina / player.maxStamina);
    this._width('en', this.el.energyFill, player.energy / player.maxEnergy);

    if (this.el.healthFill) {
      const ratio = player.health / player.maxHealth;
      const cls = ratio < 0.25 ? 'critical' : ratio < 0.55 ? 'warn' : '';
      if (this._cache.hpCls !== cls) {
        this._cache.hpCls = cls;
        this.el.healthFill.className = `bar-fill health ${cls}`;
      }
    }
  }

  _updateProgression(progression) {
    if (!progression) return;
    this._set('lvl', this.el.level, `LV ${progression.level}`);
    this._width('xp', this.el.xpFill, progression.xpRatio);
  }

  _updateObjectives(match) {
    const primary = match.objectives.primary;
    this._set('objTitle', this.el.objectiveTitle, primary ? primary.label : 'ESCAPE');
    if (primary) {
      const value = match.objectives.counters[primary.counter] || 0;
      const text = primary.target > 1 ? `${Math.min(value, primary.target)} / ${primary.target}` : '';
      this._set('objProg', this.el.objectiveProgress, text);
    } else {
      this._set('objProg', this.el.objectiveProgress, '');
    }

    if (!this.el.objectiveList) return;
    const sig = match.objectives.list
      .map(o => `${o.id}:${o.state}:${match.objectives.counters[o.counter] || 0}`).join('|');
    if (sig === this._objectiveSignature) return;
    this._objectiveSignature = sig;

    this.el.objectiveList.innerHTML = '';
    for (const o of match.objectives.list) {
      if (o.state === 'HIDDEN') continue;
      const row = document.createElement('div');
      const done = o.state === 'COMPLETE';
      row.className = `objective-row${done ? ' done' : ''}${o.optional ? ' optional' : ''}`;
      const value = match.objectives.counters[o.counter] || 0;
      const suffix = o.target > 1 && !done ? ` (${Math.min(value, o.target)}/${o.target})` : '';
      row.innerHTML = `<span class="marker">${done ? '&#10003;' : '&#9679;'}</span><span>${o.label}${suffix}</span>`;
      this.el.objectiveList.appendChild(row);
    }
  }

  _updateTimer(match) {
    if (!this.el.timer) return;
    const value = match.timeLimit > 0
      ? formatClock(Math.max(0, match.timeLimit - match.time))
      : formatClock(match.time);
    this._set('timer', this.el.timer, value);
    const urgent = match.timeLimit > 0 && (match.timeLimit - match.time) < 60;
    if (this._cache.timerUrgent !== urgent) {
      this._cache.timerUrgent = urgent;
      this.el.timer.classList.toggle('urgent', urgent);
    }
  }

  _updateAlert(match) {
    const level = match.alert.level;
    const name = ALERT_NAME[level];
    this._set('alert', this.el.alert, name);
    if (this._cache.alertCls !== level) {
      this._cache.alertCls = level;
      if (this.el.alert) this.el.alert.className = `alert-badge ${ALERT_CLASS[level]}`;
    }
    this._width('alertBar', this.el.alertBar, match.alert.heat / 100);
  }

  _updateInventory(player) {
    if (!this.el.inventory) return;
    const entries = Object.entries(player.inventory).filter(([, c]) => c > 0);
    const sig = entries.map(([k, v]) => `${k}${v}`).join(',');
    if (sig === this._invSignature) return;
    this._invSignature = sig;

    this.el.inventory.innerHTML = '';
    const order = Object.keys(ITEMS);
    entries.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    entries.forEach(([item, count], i) => {
      const def = ITEMS[item];
      const slot = document.createElement('div');
      slot.className = 'inv-slot';
      slot.style.setProperty('--slot-color', def.color);
      const hotkey = i < 4 ? `${i + 1}` : '';
      slot.innerHTML = `
        <span class="inv-key">${hotkey}</span>
        <span class="inv-icon" style="background:${def.color}"></span>
        <span class="inv-name">${def.name}</span>
        <span class="inv-count">${count}</span>`;
      slot.title = def.desc;
      this.el.inventory.appendChild(slot);
    });
  }

  _updateAbilities(player) {
    if (!this.el.abilities) return;
    const sig = player.abilities.map(a =>
      `${a}:${Math.ceil(player.cooldownOf(a))}:${player.isEffectActive(a) ? 1 : 0}`).join(',');
    if (sig === this._abilitySignature) return;
    this._abilitySignature = sig;

    this.el.abilities.innerHTML = '';
    for (const id of player.abilities) {
      const def = ABILITIES[id];
      if (!def) continue;
      const cd = player.cooldownOf(id);
      const ready = cd <= 0 && player.energy >= def.energy;
      const active = player.isEffectActive(id);
      const cell = document.createElement('div');
      cell.className = `ability${ready ? ' ready' : ''}${active ? ' active' : ''}`;
      cell.style.setProperty('--ability-color', def.color);
      cell.innerHTML = `
        <span class="ability-key">${def.key}</span>
        <span class="ability-name">${def.name}</span>
        ${cd > 0 ? `<span class="ability-cd">${cd.toFixed(1)}</span>` : ''}
        <span class="ability-cost">${def.energy}</span>`;
      cell.title = def.desc;
      this.el.abilities.appendChild(cell);
    }
  }

  /** Context prompt: what pressing E would actually do right now. */
  _updatePrompt(match, player) {
    if (!this.el.prompt) return;
    const target = player.interactTarget;
    let text = '';
    let progress = 0;

    if (!player.alive) {
      text = '';
    } else if (target) {
      if (target.kind === 'revive') {
        text = `Hold [E] to revive ${target.target.name}`;
        progress = target.target.reviveProgress;
      } else if (target.kind === 'door') {
        const door = target.target;
        if (door.forcedLockedUntil > match.time) text = 'SEALED';
        else if (!door.locked) text = 'Press [E] to open';
        else if (door.type === DOOR_TYPE.LOCKED) {
          text = player.hasItem('ACCESS_CARD') ? 'Press [E] to use Access Card' : 'LOCKED - Access Card required';
        } else if (door.type === DOOR_TYPE.SECURITY) {
          text = 'Hold [E] to hack security door';
          progress = player.hackProgress;
        } else if (door.type === DOOR_TYPE.EMERGENCY) {
          text = match.world.powerRestored ? 'Press [E] to open' : 'EMERGENCY LOCK - restore power';
        } else if (door.type === DOOR_TYPE.MULTIPLAYER) {
          text = 'Requires two operatives';
        }
      } else {
        const obj = target.target;
        switch (obj.type) {
          case OBJECT_TYPE.LOOT: text = 'Press [E] to collect'; break;
          case OBJECT_TYPE.TERMINAL: text = 'Press [E] to breach terminal'; break;
          case OBJECT_TYPE.CORE: text = 'Press [E] to breach AI core'; break;
          case OBJECT_TYPE.GENERATOR:
            text = 'Hold [E] to bring generator online';
            progress = player.hackProgress;
            break;
          case OBJECT_TYPE.EXIT:
            text = obj.active ? 'EXTRACTION READY' : 'LIFT OFFLINE';
            break;
          default: break;
        }
      }
    }

    const visible = !!text;
    if (this._cache.promptVisible !== visible) {
      this._cache.promptVisible = visible;
      this.el.prompt.classList.toggle('hidden', !visible);
    }
    this._set('promptText', this.el.prompt.querySelector('.prompt-text'), text);
    if (this.el.promptBar) {
      this.el.promptBar.style.width = `${clamp(progress, 0, 1) * 100}%`;
      this.el.promptBar.parentElement.classList.toggle('hidden', progress <= 0);
    }
  }

  _updateTeam(match, localPlayer) {
    if (!this.el.team) return;
    const others = [...match.players.values()].filter(p => p.id !== localPlayer.id);
    if (others.length === 0) {
      if (this._teamSignature !== 'none') {
        this._teamSignature = 'none';
        this.el.team.innerHTML = '';
        this.el.team.classList.add('hidden');
      }
      return;
    }
    this.el.team.classList.remove('hidden');
    const sig = others.map(p => `${p.id}${Math.round(p.health)}${p.state}`).join(',');
    if (sig === this._teamSignature) return;
    this._teamSignature = sig;

    this.el.team.innerHTML = '';
    for (const p of others) {
      const row = document.createElement('div');
      const status = p.state === PLAYER_STATE.DOWNED ? 'downed'
        : p.state === PLAYER_STATE.DEAD ? 'dead'
        : p.state === PLAYER_STATE.ESCAPED ? 'escaped' : '';
      row.className = `team-row ${status}`;
      row.style.setProperty('--team-color', p.color);
      row.innerHTML = `
        <span class="team-name">${p.name}</span>
        <span class="team-bar"><span class="team-fill" style="width:${(p.health / p.maxHealth) * 100}%"></span></span>
        <span class="team-status">${status ? status.toUpperCase() : `${Math.ceil(p.health)}`}</span>`;
      this.el.team.appendChild(row);
    }
  }

  /**
   * PvP panel: who is winning, and what you can do about it.
   * Standings rank by key fragments then by escape order, so the panel answers
   * the only question that matters in a race - am I ahead?
   */
  _updatePvP(match, player) {
    if (!this.el.pvp) return;
    const isPvP = match.mode === GAME_MODE.PVP;
    if (this._cache.pvpMode !== isPvP) {
      this._cache.pvpMode = isPvP;
      this.el.pvp.classList.toggle('hidden', !isPvP);
      if (isPvP) this._renderSabotageRack(player);
    }
    if (!isPvP) return;

    const need = PVP.escapeKeyFragments;
    const have = player.countItem(ITEM.KEY_FRAGMENT);
    this._set('pvpKey', this.el.pvpKey, `KEY ${Math.min(have, need)}/${need}`);
    if (this.el.pvpKey) this.el.pvpKey.classList.toggle('complete', have >= need);

    const rows = [...match.players.values()]
      .map(p => ({
        p,
        frags: p.countItem(ITEM.KEY_FRAGMENT),
        place: match.escapeOrder.indexOf(p.id)
      }))
      .sort((a, b) => {
        if (a.place >= 0 || b.place >= 0) {
          if (a.place < 0) return 1;
          if (b.place < 0) return -1;
          return a.place - b.place;
        }
        return b.frags - a.frags;
      });

    const sig = rows.map(r => `${r.p.id}${r.frags}${r.place}${r.p.state}`).join('|');
    if (sig !== this._pvpSignature) {
      this._pvpSignature = sig;
      this.el.pvpStandings.innerHTML = rows.map((r, i) => {
        const me = r.p.id === player.id;
        const status = r.place >= 0 ? `#${r.place + 1} OUT`
          : r.p.state === 'DEAD' ? 'DOWN'
          : `${r.frags}/${need}`;
        return `<div class="pvp-row${me ? ' me' : ''}${r.place >= 0 ? ' escaped' : ''}"
                     style="--pvp-color:${r.p.color}">
                  <span class="pvp-pos">${i + 1}</span>
                  <span class="pvp-name">${r.p.name}</span>
                  <span class="pvp-frags">${status}</span>
                </div>`;
      }).join('');
    }

    // Sabotage affordability is the only thing that changes frame to frame.
    const cells = player.countItem(ITEM.ENERGY_CELL);
    const affordable = cells >= PVP.sabotageCost;
    if (this._cache.pvpAfford !== affordable) {
      this._cache.pvpAfford = affordable;
      this.el.pvpSabotage.classList.toggle('broke', !affordable);
    }
  }

  _renderSabotageRack(player) {
    if (!this.el.pvpSabotage) return;
    const options = [
      { key: 'Z', kind: 'LOCK', label: 'Seal Door', desc: "Slams the door nearest a rival." },
      { key: 'X', kind: 'REVEAL', label: 'Expose', desc: 'Marks a rival through walls.' },
      { key: 'C', kind: 'TRAP', label: 'Trap', desc: 'Drops a trap at a rival position.' },
      { key: 'V', kind: 'ALERT', label: 'Spike Alert', desc: 'Sics the facility on a rival.' }
    ];
    this.el.pvpSabotage.innerHTML = options.map(o => `
      <div class="sab" title="${o.desc}">
        <span class="sab-key">${o.key}</span>
        <span class="sab-label">${o.label}</span>
      </div>`).join('');
  }

  /** Shown when the local operative is out but the match is still running. */
  _updateSpectate(match, player, extra) {
    if (!this.el.spectate) return;
    const out = player.escaped || player.state === PLAYER_STATE.DEAD;
    const stillRunning = match.state === 'PLAYING';
    const show = out && stillRunning && match.players.size > 1;
    if (this._cache.spectating !== show) {
      this._cache.spectating = show;
      this.el.spectate.classList.toggle('hidden', !show);
      if (show) {
        this._set('specTitle', this.el.spectateTitle, player.escaped ? 'EXTRACTED' : 'TERMINATED');
      }
    }
    if (!show) return;
    const watching = extra && extra.spectateTarget;
    this._set('specSub', this.el.spectateSub,
      watching ? `Watching ${watching}` : 'Waiting for the match to end...');
  }

  _updateDowned(player) {
    if (!this.el.downed) return;
    const downed = player.state === PLAYER_STATE.DOWNED;
    if (this._cache.downed !== downed) {
      this._cache.downed = downed;
      this.el.downed.classList.toggle('hidden', !downed);
    }
    if (downed) {
      this._set('downedT', this.el.downedTimer, Math.ceil(player.downedTimer).toString());
    }
  }

  _updateBoss(match) {
    if (!this.el.boss) return;
    const active = match.boss && match.boss.started;
    if (this._cache.bossActive !== !!active) {
      this._cache.bossActive = !!active;
      this.el.boss.classList.toggle('hidden', !active);
    }
    if (!active) return;
    this._width('bossHp', this.el.bossFill, match.boss.healthRatio);
    const label = match.boss.vulnerable ? `${match.boss.phaseName} - CORE EXPOSED` : match.boss.phaseName;
    this._set('bossPhase', this.el.bossPhase, `PHASE ${match.boss.phase + 1}/5 - ${label}`);

    if (this.el.collapse) {
      const collapsing = match.boss.collapsing;
      if (this._cache.collapsing !== collapsing) {
        this._cache.collapsing = collapsing;
        this.el.collapse.classList.toggle('hidden', !collapsing);
      }
      if (collapsing) {
        this._set('collapseT', this.el.collapseTimer, formatClock(Math.max(0, match.boss.collapseTimer)));
      }
    }
  }

  /** Red edge vignette as health drops - readable without looking at the bar. */
  _updateVignette(player) {
    if (!this.el.vignette) return;
    const ratio = player.health / player.maxHealth;
    const intensity = ratio < 0.5 ? (0.5 - ratio) * 2 : 0;
    const value = intensity.toFixed(2);
    if (this._cache.vignette === value) return;
    this._cache.vignette = value;
    this.el.vignette.style.opacity = value;
  }

  /* ---------------- toasts & NEXUS ---------------- */

  toast(text, kind = 'info', duration = 3) {
    if (!this.el.toasts || !text) return;
    const node = document.createElement('div');
    node.className = `toast toast-${kind}`;
    node.textContent = text;
    this.el.toasts.appendChild(node);
    this._toasts.push({ node, life: duration });
    // Never let a spam of events build an unbounded list.
    while (this._toasts.length > 6) {
      const oldest = this._toasts.shift();
      oldest.node.remove();
    }
  }

  _updateToasts(dt) {
    for (let i = this._toasts.length - 1; i >= 0; i--) {
      const t = this._toasts[i];
      t.life -= dt;
      if (t.life <= 0.4) t.node.classList.add('fading');
      if (t.life <= 0) {
        t.node.remove();
        this._toasts.splice(i, 1);
      }
    }
  }

  nexusSpeak(line, duration = 6) {
    if (!this.el.nexus || !line) return;
    this.el.nexus.classList.remove('hidden');
    this.el.nexus.classList.add('speaking');
    if (this.el.nexusText) this.el.nexusText.textContent = line;
    this._nexusTimer = duration;
  }

  _updateNexus(dt) {
    if (this._nexusTimer <= 0) return;
    this._nexusTimer -= dt;
    if (this._nexusTimer <= 0 && this.el.nexus) {
      this.el.nexus.classList.remove('speaking');
      this.el.nexus.classList.add('hidden');
    }
  }

  clear() {
    for (const t of this._toasts) t.node.remove();
    this._toasts = [];
    this._cache = {};
    this._invSignature = '';
    this._abilitySignature = '';
    this._objectiveSignature = '';
    this._teamSignature = '';
    this._pvpSignature = '';
    if (this.el.nexus) this.el.nexus.classList.add('hidden');
  }
}
