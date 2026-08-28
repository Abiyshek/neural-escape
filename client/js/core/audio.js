/**
 * client/js/core/audio.js
 * Procedural audio via the Web Audio API.
 *
 * Every sound is synthesised at runtime - no asset files, no licensing, nothing
 * to 404. If Web Audio is unavailable or blocked the manager degrades to a
 * no-op and the game keeps running, which is the stated requirement.
 */

export class AudioManager {
  constructor(settings = {}) {
    this.enabled = true;
    this.ready = false;
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.volumes = {
      master: settings.masterVolume ?? 0.7,
      music: settings.musicVolume ?? 0.45,
      sfx: settings.sfxVolume ?? 0.8
    };
    this.musicNodes = [];
    this.currentTrack = null;
    this._lastPlay = new Map();   // simple per-sound throttle
  }

  /** Must be called from a user gesture - browsers block audio otherwise. */
  init() {
    if (this.ready) return true;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { this.enabled = false; return false; }
      this.ctx = new Ctx();
      this.masterGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this._applyVolumes();
      this.ready = true;
      return true;
    } catch (err) {
      console.warn('[audio] unavailable:', err);
      this.enabled = false;
      return false;
    }
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setVolume(kind, value) {
    this.volumes[kind] = value;
    this._applyVolumes();
  }

  _applyVolumes() {
    if (!this.ready) return;
    this.masterGain.gain.value = this.volumes.master;
    this.musicGain.gain.value = this.volumes.music;
    this.sfxGain.gain.value = this.volumes.sfx;
  }

  _now() { return this.ctx.currentTime; }

  /** Core synth voice: one oscillator through a filter and an envelope. */
  _voice({
    type = 'sine', freq = 440, endFreq = null, duration = 0.2, gain = 0.3,
    attack = 0.005, filter = null, filterFreq = 1200, q = 1, dest = null, detune = 0
  }) {
    if (!this.ready || !this.enabled) return;
    const t = this._now();
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (detune) osc.detune.setValueAtTime(detune, t);
    if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), t + duration);

    let node = osc;
    if (filter) {
      const biquad = this.ctx.createBiquadFilter();
      biquad.type = filter;
      biquad.frequency.setValueAtTime(filterFreq, t);
      biquad.Q.value = q;
      osc.connect(biquad);
      node = biquad;
    }

    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0001, gain), t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    node.connect(env);
    env.connect(dest || this.sfxGain);
    osc.start(t);
    osc.stop(t + duration + 0.02);
    return osc;
  }

  /** Filtered white noise - footsteps, impacts, alarms. */
  _noise({ duration = 0.2, gain = 0.2, filterFreq = 1000, type = 'bandpass', q = 1, sweepTo = null }) {
    if (!this.ready || !this.enabled) return;
    const t = this._now();
    const frames = Math.max(1, Math.floor(this.ctx.sampleRate * duration));
    const buffer = this.ctx.createBuffer(1, frames, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const biquad = this.ctx.createBiquadFilter();
    biquad.type = type;
    biquad.frequency.setValueAtTime(filterFreq, t);
    if (sweepTo) biquad.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), t + duration);
    biquad.Q.value = q;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(gain, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    src.connect(biquad);
    biquad.connect(env);
    env.connect(this.sfxGain);
    src.start(t);
    src.stop(t + duration);
  }

  /** Throttle so a wall of identical events does not become a buzz. */
  _throttle(name, ms) {
    const now = performance.now();
    const last = this._lastPlay.get(name) || 0;
    if (now - last < ms) return false;
    this._lastPlay.set(name, now);
    return true;
  }

  play(name, opts = {}) {
    if (!this.ready || !this.enabled) return;
    switch (name) {
      case 'ui_hover':
        if (!this._throttle(name, 40)) return;
        this._voice({ type: 'square', freq: 660, duration: 0.05, gain: 0.05, filter: 'lowpass', filterFreq: 2200 });
        break;
      case 'ui_click':
        this._voice({ type: 'square', freq: 880, endFreq: 1320, duration: 0.09, gain: 0.09, filter: 'lowpass', filterFreq: 3000 });
        break;
      case 'ui_back':
        this._voice({ type: 'square', freq: 520, endFreq: 300, duration: 0.11, gain: 0.08, filter: 'lowpass', filterFreq: 2200 });
        break;
      case 'ui_error':
        this._voice({ type: 'sawtooth', freq: 180, endFreq: 110, duration: 0.22, gain: 0.12, filter: 'lowpass', filterFreq: 900 });
        break;
      case 'footstep':
        if (!this._throttle(name, opts.sprint ? 210 : 330)) return;
        this._noise({ duration: 0.07, gain: opts.sprint ? 0.09 : 0.05, filterFreq: 380 + Math.random() * 160, q: 1.4 });
        break;
      case 'dash':
        this._noise({ duration: 0.26, gain: 0.16, filterFreq: 2400, sweepTo: 380, type: 'lowpass' });
        this._voice({ type: 'sine', freq: 520, endFreq: 190, duration: 0.24, gain: 0.1 });
        break;
      case 'door_open':
        this._voice({ type: 'sawtooth', freq: 90, endFreq: 220, duration: 0.42, gain: 0.11, filter: 'lowpass', filterFreq: 700 });
        this._noise({ duration: 0.4, gain: 0.05, filterFreq: 900, sweepTo: 2200 });
        break;
      case 'door_locked':
        this._voice({ type: 'square', freq: 140, duration: 0.13, gain: 0.12, filter: 'lowpass', filterFreq: 500 });
        break;
      case 'hack_tick':
        if (!this._throttle(name, 110)) return;
        this._voice({ type: 'square', freq: 1200 + Math.random() * 500, duration: 0.035, gain: 0.045 });
        break;
      case 'hack_done':
        [660, 880, 1320].forEach((f, i) => setTimeout(() => this._voice({
          type: 'square', freq: f, duration: 0.13, gain: 0.09, filter: 'lowpass', filterFreq: 4000
        }), i * 70));
        break;
      case 'pickup':
        this._voice({ type: 'triangle', freq: 740, endFreq: 1180, duration: 0.14, gain: 0.11 });
        break;
      case 'heal':
        this._voice({ type: 'sine', freq: 420, endFreq: 760, duration: 0.34, gain: 0.11 });
        break;
      case 'emp':
        this._voice({ type: 'sawtooth', freq: 900, endFreq: 40, duration: 0.7, gain: 0.2, filter: 'lowpass', filterFreq: 2600 });
        this._noise({ duration: 0.6, gain: 0.13, filterFreq: 3000, sweepTo: 200, type: 'lowpass' });
        break;
      case 'scan':
        this._voice({ type: 'sine', freq: 300, endFreq: 1800, duration: 0.6, gain: 0.09 });
        break;
      case 'melee':
        this._noise({ duration: 0.1, gain: 0.16, filterFreq: 1400, q: 0.8 });
        break;
      case 'hit':
        this._noise({ duration: 0.14, gain: 0.2, filterFreq: 700, sweepTo: 180, type: 'lowpass' });
        this._voice({ type: 'square', freq: 160, endFreq: 70, duration: 0.16, gain: 0.13 });
        break;
      case 'enemy_alert':
        if (!this._throttle(name, 500)) return;
        this._voice({ type: 'square', freq: 980, endFreq: 1240, duration: 0.14, gain: 0.1 });
        break;
      case 'enemy_die':
        this._voice({ type: 'sawtooth', freq: 420, endFreq: 60, duration: 0.5, gain: 0.16, filter: 'lowpass', filterFreq: 1400 });
        break;
      case 'downed':
        this._voice({ type: 'sawtooth', freq: 260, endFreq: 55, duration: 1.1, gain: 0.2, filter: 'lowpass', filterFreq: 800 });
        break;
      case 'revive':
        [300, 480, 700, 940].forEach((f, i) => setTimeout(() => this._voice({
          type: 'triangle', freq: f, duration: 0.18, gain: 0.1
        }), i * 90));
        break;
      case 'alarm':
        if (!this._throttle(name, 900)) return;
        this._voice({ type: 'sawtooth', freq: 720, endFreq: 480, duration: 0.42, gain: 0.13, filter: 'bandpass', filterFreq: 900, q: 3 });
        break;
      case 'nexus_speak':
        this._voice({ type: 'sawtooth', freq: 70, duration: 0.3, gain: 0.07, filter: 'lowpass', filterFreq: 420 });
        break;
      case 'objective':
        [523, 659, 784].forEach((f, i) => setTimeout(() => this._voice({
          type: 'triangle', freq: f, duration: 0.24, gain: 0.1
        }), i * 110));
        break;
      case 'victory':
        [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this._voice({
          type: 'triangle', freq: f, duration: 0.5, gain: 0.13
        }), i * 160));
        break;
      case 'defeat':
        [392, 330, 262, 196].forEach((f, i) => setTimeout(() => this._voice({
          type: 'sawtooth', freq: f, duration: 0.6, gain: 0.12, filter: 'lowpass', filterFreq: 900
        }), i * 190));
        break;
      case 'level_up':
        [659, 784, 988, 1318].forEach((f, i) => setTimeout(() => this._voice({
          type: 'square', freq: f, duration: 0.22, gain: 0.09, filter: 'lowpass', filterFreq: 5000
        }), i * 90));
        break;
      default:
        break;
    }
  }

  /* ---------------- music ---------------- */

  /**
   * Ambient beds built from slow detuned drones plus a pulse. Tracks differ in
   * root note, pulse rate and brightness, which is enough to change the mood
   * between exploring, being hunted, and the boss.
   */
  playMusic(track) {
    if (!this.ready || !this.enabled) return;
    if (this.currentTrack === track) return;
    this.stopMusic();
    this.currentTrack = track;

    const presets = {
      menu: { root: 110, interval: 2.4, bright: 700, pulse: 0.9 },
      explore: { root: 82.4, interval: 3.2, bright: 520, pulse: 0.55 },
      alert: { root: 98, interval: 1.5, bright: 1100, pulse: 1.6 },
      boss: { root: 61.7, interval: 1.0, bright: 1500, pulse: 2.2 },
      victory: { root: 130.8, interval: 2.0, bright: 1400, pulse: 0.8 }
    };
    const preset = presets[track] || presets.explore;
    const t = this._now();

    // Two detuned drones create a slow beating pad.
    const filters = [];
    for (const detune of [-7, 7]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      osc.type = 'sawtooth';
      osc.frequency.value = preset.root;
      osc.detune.value = detune;
      filter.type = 'lowpass';
      filter.frequency.value = preset.bright;
      filter.Q.value = 2;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.07, t + 2.5);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicGain);
      osc.start(t);
      filters.push(filter);
      this.musicNodes.push({ osc, gain });
    }

    // A slow LFO opens and closes the filters so the pad breathes.
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 1 / preset.interval;
    lfoGain.gain.value = preset.bright * 0.45;
    lfo.connect(lfoGain);
    for (const filter of filters) lfoGain.connect(filter.frequency);
    lfo.start(t);
    this.musicNodes.push({ osc: lfo, gain: lfoGain });

    // Rhythmic pulse - the facility's heartbeat.
    this._pulseTimer = setInterval(() => {
      if (!this.ready) return;
      this._voice({
        type: 'sine', freq: preset.root * 2, endFreq: preset.root,
        duration: 0.3, gain: 0.05, dest: this.musicGain
      });
    }, (1000 / preset.pulse));
  }

  stopMusic() {
    if (this._pulseTimer) { clearInterval(this._pulseTimer); this._pulseTimer = null; }
    if (!this.ready) { this.currentTrack = null; return; }
    const t = this._now();
    for (const { osc, gain } of this.musicNodes) {
      try {
        gain.gain.cancelScheduledValues(t);
        gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
        osc.stop(t + 0.7);
      } catch { /* already stopped */ }
    }
    this.musicNodes = [];
    this.currentTrack = null;
  }
}
