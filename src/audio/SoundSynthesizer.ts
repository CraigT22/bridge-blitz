import { type HapticStyleKind, triggerPlatformHaptic } from '../core/MobilePlatform';
import type { GameSettings, WeaponTierId } from '../core/types';

/**
 * Zero-dependency procedural Web Audio API sound synthesizer + mobile haptics wrapper.
 * Pre-allocates one shared 1.0s white-noise AudioBuffer on unlock (zero per-shot GC) to layer
 * crisp ballistic transients, barrel/tire shatter crunches, maul slams, and metallic coin chimes.
 */
export class SoundSynthesizer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: GameSettings;
  private lastShotSoundTime = 0;
  private lastGateTickTime = 0;
  private lastGateDecayTime = 0;
  private lastRicochetTime = 0;
  private lastCoinSoundTime = 0;
  private lastEnemyPopTime = 0;
  private lastEnemyShotTime = 0;
  private lastMicroHapticMs = 0;
  private noiseCursor = 0;

  constructor(settings: GameSettings) {
    this.settings = settings;
  }

  public updateSettings(settings: GameSettings): void {
    const wasMuted = this.settings.muted;
    this.settings = settings;
    if (wasMuted && !settings.muted) {
      this.unlockOnGesture();
    }
  }

  public setMuted(muted: boolean): void {
    this.updateSettings({ ...this.settings, muted });
  }

  private ensureOutputBus(ctx: AudioContext): AudioNode {
    if (!this.masterGain || !this.compressor) {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(12, ctx.currentTime);
      compressor.ratio.setValueAtTime(6, ctx.currentTime);
      compressor.attack.setValueAtTime(0.004, ctx.currentTime);
      compressor.release.setValueAtTime(0.14, ctx.currentTime);

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.9, ctx.currentTime);
      master.connect(compressor).connect(ctx.destination);
      this.masterGain = master;
      this.compressor = compressor;
    }
    return this.masterGain;
  }

  private outputNode(ctx: AudioContext): AudioNode {
    return this.ensureOutputBus(ctx);
  }

  public unlockOnGesture(): void {
    if (this.settings.muted || typeof window === 'undefined') {
      return;
    }
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx) {
        this.ensureOutputBus(this.ctx);
      }
      if (this.ctx && !this.noiseBuffer) {
        const sampleRate = Math.max(8000, Math.floor(this.ctx.sampleRate || 44100));
        const buf = this.ctx.createBuffer(1, sampleRate, sampleRate);
        const data = buf.getChannelData(0);
        let seed = 0x9e3779b9;
        for (let i = 0; i < sampleRate; i++) {
          seed = (seed * 1664525 + 1013904223) | 0;
          data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
        }
        this.noiseBuffer = buf;
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        void Promise.resolve(this.ctx.resume()).catch(() => {
          // Ignore browser/WebView autoplay policy rejections
        });
      }
    } catch {
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
    }
  }

  public vibrate(styleOrMs: HapticStyleKind | number = 12): void {
    if (!this.settings.haptics) {
      return;
    }
    triggerPlatformHaptic(styleOrMs);
  }

  /**
   * Throttled micro-haptic pulse (50ms cooldown) for crisp linear-actuator tactile ticks
   * on enemy pops, gate ticks, and rapid barrel hits without buzzing continuously.
   */
  public playMicroHapticTick(cooldownMs = 52): void {
    if (!this.settings.haptics) {
      return;
    }
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastMicroHapticMs < cooldownMs) {
      return;
    }
    this.lastMicroHapticMs = nowMs;
    triggerPlatformHaptic(6);
  }

  private ensureReady(): AudioContext | null {
    if (this.settings.muted || !this.ctx || this.ctx.state !== 'running') {
      return null;
    }
    this.ensureOutputBus(this.ctx);
    return this.ctx;
  }

  private playFilteredNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    peakGain: number
  ): void {
    if (!this.noiseBuffer || peakGain <= 0.0005) {
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.setValueAtTime(q, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    src.connect(filter).connect(gain).connect(this.outputNode(ctx));
    this.noiseCursor = (this.noiseCursor + 0.13) % 0.72;
    src.start(startTime, this.noiseCursor, duration + 0.01);
  }

  public playGunfire(tier: WeaponTierId, squadCount = 1): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastShotSoundTime < 0.052) {
      return;
    }
    this.lastShotSoundTime = now;

    const out = this.outputNode(ctx);
    // Subtle crowd-size harmonic presence (1 -> 40 commandos) without speaker clipping
    const crowdFactor = Math.min(1, Math.max(0, (squadCount - 1) / 39));
    const gainScale = 1 + crowdFactor * 0.28;
    const isUnicorn = this.settings.skinTheme === 'UNICORN';

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (tier === 5) {
      osc.type = isUnicorn ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(isUnicorn ? 1140 : 960, now);
      osc.frequency.exponentialRampToValueAtTime(isUnicorn ? 320 : 220, now + 0.068);
      gain.gain.setValueAtTime(0.054 * gainScale, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.068);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.072);
      this.playFilteredNoise(ctx, now, 0.032, 'bandpass', isUnicorn ? 3600 : 3200, 2.4, 0.022 * gainScale);
      return;
    }

    if (isUnicorn) {
      // Sparkling starlight pulse timbre distinct from Tactical Ops ordnance
      osc.type = tier >= 3 ? 'triangle' : 'sine';
      const starFreq = (tier === 4 ? 540 : tier === 3 ? 620 : tier === 2 ? 720 : 680) * (1 - crowdFactor * 0.04);
      osc.frequency.setValueAtTime(starFreq, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.052);
      gain.gain.setValueAtTime(0.042 * gainScale, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.056);
      this.playFilteredNoise(ctx, now, 0.024, 'bandpass', 3100, 1.9, 0.018 * gainScale);
      return;
    }

    osc.type = tier >= 3 ? 'sawtooth' : 'triangle';
    const startFreq = tier === 4 ? 275 : tier === 3 ? 220 : tier === 2 ? 320 : 295;
    osc.frequency.setValueAtTime(startFreq * (1 - crowdFactor * 0.06), now);
    osc.frequency.exponentialRampToValueAtTime(64, now + 0.048);

    gain.gain.setValueAtTime(0.044 * gainScale, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);

    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.052);

    // Punchy sub-bass body transient so ballistic shots feel weighty on mobile speakers
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(tier >= 3 ? 118 : 132, now);
    subOsc.frequency.exponentialRampToValueAtTime(46, now + 0.044);
    subGain.gain.setValueAtTime(0.046 * gainScale, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.046);
    subOsc.connect(subGain).connect(out);
    subOsc.start(now);
    subOsc.stop(now + 0.050);

    // Crisp ballistic snap transient
    const snapFreq = tier >= 3 ? 1850 : 2400;
    const snapGain = (tier === 4 ? 0.036 : 0.028) * gainScale;
    this.playFilteredNoise(ctx, now, 0.030, 'bandpass', snapFreq, 1.4, snapGain);
  }

  public playCoinPickup(): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastCoinSoundTime < 0.068) {
      return;
    }
    this.lastCoinSoundTime = now;

    const out = this.outputNode(ctx);
    const notes = [1318.51, 1760.0];
    const pitch = 0.95 + Math.random() * 0.10;
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const t = now + i * 0.032;
      osc.frequency.setValueAtTime(notes[i] * pitch, t);
      gain.gain.setValueAtTime(0.038, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.085);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.09);
    }
  }

  public playGateTick(currentValue: number): void {
    this.playMicroHapticTick(58);
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastGateTickTime < 0.038) {
      return;
    }
    this.lastGateTickTime = now;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const clampedVal = Math.max(-25, Math.min(35, currentValue));
    const freq =
      currentValue > 0 && currentValue < 4
        ? 540 + (currentValue - 1.0) * 320
        : 420 + (clampedVal + 25) * 11;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + 0.042);

    gain.gain.setValueAtTime(0.048, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.052);
  }

  public playGateDecayTick(currentValue: number): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastGateDecayTime < 0.058) {
      return;
    }
    this.lastGateDecayTime = now;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const clampedVal = Math.max(-25, Math.min(35, currentValue));
    const baseFreq =
      currentValue > 0 && currentValue < 4
        ? 440 + (currentValue - 1.0) * 190
        : 360 + (clampedVal + 25) * 7.5;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(140, baseFreq * 0.78), now + 0.044);

    gain.gain.setValueAtTime(0.032, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.048);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.052);
  }

  public playBarrelCrash(): void {
    this.vibrate('medium');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(170, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.16);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.18);

    this.playFilteredNoise(ctx, now, 0.12, 'bandpass', 780, 0.9, 0.075);
  }

  public playGateFlipChime(): void {
    this.vibrate('light');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const out = this.outputNode(ctx);
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const base = ctx.currentTime;
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = base + i * 0.045;
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.08, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.15);
    }
  }

  public playGateCollect(positive: boolean): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = positive ? 'triangle' : 'sawtooth';
    if (positive) {
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
    } else {
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(85, now + 0.18);
    }
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.2);
  }

  public playRicochet(): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastRicochetTime < 0.085) {
      return;
    }
    this.lastRicochetTime = now;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1350, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.035);
    gain.gain.setValueAtTime(0.022, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.045);
  }

  public playTireBreak(upgradedWeapon: boolean): void {
    this.vibrate('light');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const pop = ctx.createOscillator();
    const popGain = ctx.createGain();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(205, base);
    pop.frequency.exponentialRampToValueAtTime(52, base + 0.12);
    popGain.gain.setValueAtTime(0.11, base);
    popGain.gain.exponentialRampToValueAtTime(0.001, base + 0.13);
    pop.connect(popGain).connect(out);
    pop.start(base);
    pop.stop(base + 0.14);

    // Tactile crate/armor shatter crunch
    this.playFilteredNoise(ctx, base, 0.095, 'bandpass', 920, 0.9, 0.068);

    const tones = upgradedWeapon ? [587.33, 880, 1174.66] : [659.25, 987.77];
    for (let i = 0; i < tones.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const t = base + 0.04 + i * 0.05;
      osc.frequency.setValueAtTime(tones[i], t);
      gain.gain.setValueAtTime(0.075, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.14);
    }
  }

  public playEnemyPop(streak = 0, isGolden = false): void {
    this.playMicroHapticTick(isGolden ? 20 : 52);
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (!isGolden && now - this.lastEnemyPopTime < 0.045) {
      return;
    }
    this.lastEnemyPopTime = now;

    const out = this.outputNode(ctx);
    // C-major rising pentatonic streak pitch so rapid chains play an ascending arcade melody
    const pentatonic = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99];
    const noteIdx = Math.min(pentatonic.length - 1, Math.floor(Math.max(0, streak) / 5));
    const microRise = 1 + ((streak % 5) * 0.015);
    const startFreq = pentatonic[noteIdx] * microRise;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isGolden ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(92, startFreq * 0.46), now + 0.065);
    gain.gain.setValueAtTime(isGolden ? 0.075 : 0.048, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.072);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.076);
    this.playFilteredNoise(ctx, now, 0.036, 'lowpass', 1200, 1.0, 0.022);

    if (isGolden) {
      const shimmer = [1046.5, 1567.98];
      for (let i = 0; i < shimmer.length; i++) {
        const gOsc = ctx.createOscillator();
        const gGain = ctx.createGain();
        const t = now + i * 0.035;
        gOsc.type = 'triangle';
        gOsc.frequency.setValueAtTime(shimmer[i], t);
        gGain.gain.setValueAtTime(0.07, t);
        gGain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
        gOsc.connect(gGain).connect(out);
        gOsc.start(t);
        gOsc.stop(t + 0.15);
      }
    }
  }

  public playBarrelExplosion(): void {
    this.vibrate('medium');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.24);
    gain.gain.setValueAtTime(0.13, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.26);
    this.playFilteredNoise(ctx, now, 0.22, 'lowpass', 740, 1.1, 0.11);
  }

  public playOverdriveActivate(): void {
    this.vibrate('success');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const notes = [440, 659.25, 880, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = base + i * 0.04;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.055, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.19);
    }
  }

  public playBossDefeat(): void {
    this.vibrate('success');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    this.playFilteredNoise(ctx, base, 0.26, 'lowpass', 620, 0.8, 0.095);

    const chord = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    for (let i = 0; i < chord.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = base + i * 0.065;
      osc.frequency.setValueAtTime(chord[i], t);
      gain.gain.setValueAtTime(0.09, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.36);
    }
  }

  public playBossSalvoWarning(): void {
    this.vibrate('warning');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    for (let i = 0; i < 2; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      const t = base + i * 0.12;
      osc.frequency.setValueAtTime(540, t);
      osc.frequency.exponentialRampToValueAtTime(820, t + 0.09);
      gain.gain.setValueAtTime(0.055, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.10);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.11);
    }
  }

  public playBossSalvoImpact(dodged: boolean): void {
    if (!dodged) {
      this.vibrate('heavy');
    }
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const out = this.outputNode(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    if (dodged) {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.09);
      gain.gain.setValueAtTime(0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.11);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(165, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
      gain.gain.setValueAtTime(0.13, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.25);
      this.playFilteredNoise(ctx, now, 0.16, 'lowpass', 540, 1.1, 0.085);
    }
  }

  public playPlayerHit(): void {
    this.vibrate('heavy');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.16);
    this.playFilteredNoise(ctx, now, 0.10, 'bandpass', 480, 1.2, 0.075);
  }

  public playDefeat(): void {
    this.vibrate('warning');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const notes = [311.13, 277.18, 220.0, 146.83];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = base + i * 0.09;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.085, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.28);
    }
  }

  public playTapDeny(): void {
    this.vibrate('error');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    for (let i = 0; i < 2; i++) {
      const t = base + i * 0.05;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(175, t);
      osc.frequency.exponentialRampToValueAtTime(112, t + 0.085);
      gain.gain.setValueAtTime(0.055, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.088);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.092);
    }
  }

  public playUpgradeBuy(newLevel = 1): void {
    this.vibrate('light');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const pipStep = ((Math.max(1, newLevel) - 1) % 5) * 0.06;
    const pitchMult = 1 + pipStep;
    const tones = [587.33 * pitchMult, 783.99 * pitchMult, 1174.66 * pitchMult];
    for (let i = 0; i < tones.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = base + i * 0.042;
      osc.frequency.setValueAtTime(tones[i], t);
      gain.gain.setValueAtTime(0.072, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.14);
    }
  }

  public playUnicornVictoryFanfare(): void {
    this.vibrate('success');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i >= 4 ? 'sine' : 'triangle';
      const t = base + i * 0.068;
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(i === notes.length - 1 ? 0.095 : 0.072, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + (i === notes.length - 1 ? 0.55 : 0.28));
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + (i === notes.length - 1 ? 0.57 : 0.30));
    }
  }

  public playUnicornFireworkBurst(pitchStep = 0): void {
    this.vibrate('light');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    const out = this.outputNode(ctx);
    const mult = 1 + ((pitchStep % 4) - 1) * 0.08;

    // 1. Short rising whistle from the Unicorn Horn tip
    const whistle = ctx.createOscillator();
    const wGain = ctx.createGain();
    whistle.type = 'sine';
    whistle.frequency.setValueAtTime(420 * mult, now);
    whistle.frequency.exponentialRampToValueAtTime(1260 * mult, now + 0.085);
    wGain.gain.setValueAtTime(0.032, now);
    wGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    whistle.connect(wGain).connect(out);
    whistle.start(now);
    whistle.stop(now + 0.095);

    // 2. Crisp skyward firework thump + high sparkle crackle
    const burstTime = now + 0.075;
    const pop = ctx.createOscillator();
    const pGain = ctx.createGain();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(210 * mult, burstTime);
    pop.frequency.exponentialRampToValueAtTime(48, burstTime + 0.14);
    pGain.gain.setValueAtTime(0.085, burstTime);
    pGain.gain.exponentialRampToValueAtTime(0.001, burstTime + 0.15);
    pop.connect(pGain).connect(out);
    pop.start(burstTime);
    pop.stop(burstTime + 0.16);

    this.playFilteredNoise(ctx, burstTime, 0.18, 'bandpass', 2650 * mult, 1.4, 0.046);
  }

  public playEnemyShot(): void {
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const now = ctx.currentTime;
    if (now - this.lastEnemyShotTime < 0.095) {
      return;
    }
    this.lastEnemyShotTime = now;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(165, now + 0.085);
    gain.gain.setValueAtTime(0.038, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(this.outputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playBossEnrage(): void {
    this.vibrate('heavy');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const notes = [185, 246.94, 329.63, 440];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      const t = base + i * 0.055;
      osc.frequency.setValueAtTime(notes[i], t);
      osc.frequency.exponentialRampToValueAtTime(notes[i] * 1.18, t + 0.22);
      gain.gain.setValueAtTime(0.068, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.26);
    }
    this.playFilteredNoise(ctx, base, 0.28, 'lowpass', 720, 1.2, 0.085);
  }

  public playGemSpend(isEvolutionJump = false): void {
    this.vibrate(isEvolutionJump ? 'success' : 'light');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const notes = isEvolutionJump
      ? [1046.5, 1318.51, 1567.98, 2093.0, 2637.02]
      : [1046.5, 1318.51, 1567.98, 2093.0];

    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const t = base + i * 0.034;
      const isPeak = i === notes.length - 1;
      const decay = isPeak ? 0.26 : 0.16;
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(isPeak ? 0.064 : 0.056, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + decay);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + decay + 0.015);
    }

    this.playFilteredNoise(ctx, base, 0.032, 'bandpass', 4600, 3.2, 0.016);
  }

  public playWeaponOvercharge(overchargeRank = 1): void {
    this.vibrate('success');
    const ctx = this.ensureReady();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    const out = this.outputNode(ctx);
    const safeRank = Number.isFinite(overchargeRank) ? Math.floor(overchargeRank) : 1;
    const pitch = 1 + Math.max(0, Math.min(2, safeRank - 1)) * 0.085;
    const notes = [659.25, 987.77, 1318.51, 1975.53];

    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i < 2 ? 'triangle' : 'sine';
      const t = base + i * 0.038;
      osc.frequency.setValueAtTime(notes[i] * pitch, t);
      gain.gain.setValueAtTime(0.062, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.22);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.24);
    }

    this.playFilteredNoise(ctx, base + 0.06, 0.05, 'bandpass', 3800, 2.4, 0.02);
  }
}
