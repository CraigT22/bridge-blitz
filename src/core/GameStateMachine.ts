import type { GameState } from './types';

export type StateChangeListener = (next: GameState, prev: GameState) => void;

export const WIPEOUT_SLOWMO_DURATION = 0.35;
export const WIPEOUT_TIME_SCALE = 0.28;
export const HIT_STOP_MAX_DURATION = 0.09;
export const HIT_STOP_TIME_SCALE = 0.06;

export class GameStateMachine {
  private current: GameState = 'PRE_RUN';
  private pausedFromState: 'RUNNING' | 'BOSS_FIGHT' = 'RUNNING';
  private wipeoutTimer = 0;
  private wipeoutModalReady = false;
  private hitStopTimer = 0;
  private readonly listeners: StateChangeListener[] = [];

  public get state(): GameState {
    return this.current;
  }

  public get resumeTargetState(): 'RUNNING' | 'BOSS_FIGHT' {
    return this.pausedFromState;
  }

  public get isWipeoutModalReady(): boolean {
    return this.current === 'DEFEAT' && this.wipeoutModalReady;
  }

  public get isHitStopActive(): boolean {
    return (
      (this.current === 'RUNNING' || this.current === 'BOSS_FIGHT') &&
      this.hitStopTimer > 0
    );
  }

  public get timeScale(): number {
    if (this.current === 'PAUSED') {
      return 0.0;
    }
    if (this.current === 'DEFEAT' && !this.wipeoutModalReady) {
      return WIPEOUT_TIME_SCALE;
    }
    if (
      (this.current === 'RUNNING' || this.current === 'BOSS_FIGHT') &&
      this.hitStopTimer > 0
    ) {
      return HIT_STOP_TIME_SCALE;
    }
    return 1.0;
  }

  public triggerHitStop(durationSeconds: number): void {
    if (this.current !== 'RUNNING' && this.current !== 'BOSS_FIGHT') {
      return;
    }
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      return;
    }
    const clamped = Math.min(HIT_STOP_MAX_DURATION, Math.max(0, durationSeconds));
    if (clamped > this.hitStopTimer) {
      this.hitStopTimer = clamped;
    }
  }

  public onChange(listener: StateChangeListener): void {
    this.listeners.push(listener);
  }

  public pause(): boolean {
    if (this.current !== 'RUNNING' && this.current !== 'BOSS_FIGHT') {
      return false;
    }
    this.pausedFromState = this.current;
    this.transitionTo('PAUSED');
    return true;
  }

  public resume(): boolean {
    if (this.current !== 'PAUSED') {
      return false;
    }
    this.transitionTo(this.pausedFromState);
    return true;
  }

  public transitionTo(next: GameState): void {
    if (this.current === next) {
      return;
    }
    const prev = this.current;
    this.current = next;

    if (next !== 'RUNNING' && next !== 'BOSS_FIGHT') {
      this.hitStopTimer = 0;
    }

    if (next === 'DEFEAT') {
      this.wipeoutTimer = WIPEOUT_SLOWMO_DURATION;
      this.wipeoutModalReady = false;
    } else if (next !== 'PAUSED') {
      this.wipeoutTimer = 0;
      this.wipeoutModalReady = false;
    }

    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](next, prev);
    }
  }

  /**
   * Advances real-time transition timers (such as micro hit-stop and the 0.8s slow-motion wipeout reveal).
   * Returns true on the exact frame the wipeout slow-motion finishes so the summary modal opens.
   */
  public tickRealTime(realDt: number): boolean {
    if (
      (this.current === 'RUNNING' || this.current === 'BOSS_FIGHT') &&
      this.hitStopTimer > 0
    ) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - Math.max(0, realDt));
    }
    if (this.current === 'DEFEAT' && !this.wipeoutModalReady) {
      this.wipeoutTimer -= realDt;
      if (this.wipeoutTimer <= 0) {
        this.wipeoutTimer = 0;
        this.wipeoutModalReady = true;
        return true;
      }
    }
    return false;
  }
}
