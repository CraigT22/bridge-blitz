import type { SceneManager, ScreenProjection } from './SceneManager';

export type PopupVariant = 'positive' | 'negative' | 'gold' | 'cyan';

export const MAX_ACTIVE_POPUPS = 4;

const COALESCE_WINDOW_SEC = 0.30;
const COALESCE_DIST_X = 2.4;
const COALESCE_DIST_Z = 3.8;
const THROTTLE_WINDOW_SEC = 0.24;
const THROTTLE_DIST_X = 2.0;
const THROTTLE_DIST_Z = 3.2;
const REPLACE_CLUSTER_DIST_X = 1.35;
const REPLACE_CLUSTER_DIST_Z = 2.2;
const HIGH_PRIORITY_DEDUP_SEC = 0.22;
const LOW_PRIORITY_FRESH_GUARD_SEC = 0.12;
const MAX_STACK_NUDGE_Y = 1.65;
const STACK_NUDGE_STEP_Y = 0.48;
const SIGNED_INT_PATTERN = /^([+-])(\d+)$/;

interface PooledPopupNode {
  el: HTMLDivElement;
  active: boolean;
  worldX: number;
  worldY: number;
  baseWorldY: number;
  worldZ: number;
  age: number;
  maxAge: number;
  halfWidthPx: number;
  baseScale: number;
  variant: PopupVariant;
  text: string;
  numericValue: number | null;
  highPriority: boolean;
  spawnOrder: number;
}

const _screenProj: ScreenProjection = { x: 0, y: 0, visible: false };

function parseSignedInteger(text: string): number | null {
  const match = SIGNED_INT_PATTERN.exec(text.trim());
  if (!match) {
    return null;
  }
  const magnitude = Number(match[2]);
  if (!Number.isSafeInteger(magnitude)) {
    return null;
  }
  const value = match[1] === '-' ? -magnitude : magnitude;
  return Object.is(value, -0) ? 0 : value;
}

function estimateHalfWidthPx(text: string, variant: PopupVariant): number {
  const charPx = variant === 'gold' || variant === 'cyan' ? 14.2 : 12.2;
  return Math.max(48, text.length * charPx * 0.5 + 12);
}

function isOlderSlot(candidate: PooledPopupNode, incumbent: PooledPopupNode): boolean {
  if (candidate.age !== incumbent.age) {
    return candidate.age > incumbent.age;
  }
  return candidate.spawnOrder < incumbent.spawnOrder;
}

export class CombatTextOverlay {
  private readonly pool: PooledPopupNode[] = [];
  private spawnSeq = 0;

  constructor(container: HTMLElement) {
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      const el = document.createElement('div');
      el.className = 'combat-popup';
      el.style.opacity = '0';
      container.appendChild(el);
      this.pool.push({
        el,
        active: false,
        worldX: 0,
        worldY: 0,
        baseWorldY: 0,
        worldZ: 0,
        age: 0,
        maxAge: 0.75,
        halfWidthPx: 64,
        baseScale: 1.0,
        variant: 'positive',
        text: '',
        numericValue: null,
        highPriority: false,
        spawnOrder: 0,
      });
    }
  }

  public get activeCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      if (this.pool[i].active) {
        count++;
      }
    }
    return count;
  }

  public spawn(
    worldX: number,
    worldY: number,
    worldZ: number,
    text: string,
    variant: PopupVariant,
    duration = 0.82,
    scale = 1.0
  ): void {
    if (
      !Number.isFinite(worldX) ||
      !Number.isFinite(worldY) ||
      !Number.isFinite(worldZ) ||
      !text ||
      text.trim().length === 0
    ) {
      return;
    }

    const safeDuration =
      Number.isFinite(duration) && duration > 0 ? Math.max(0.15, Math.min(4.0, duration)) : 0.82;
    const safeScale =
      Number.isFinite(scale) && scale > 0 ? Math.max(0.6, Math.min(2.0, scale)) : 1.0;
    const highPriority = safeScale >= 1.25 || safeDuration >= 1.05;
    const numericValue = highPriority ? null : parseSignedInteger(text);

    // Step A: Signed-integer coalescing for rapid nearby low-priority coin/clash popups (+N / -N)
    if (!highPriority && numericValue !== null) {
      const incomingPositive = text.trim().startsWith('+');
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        const other = this.pool[i];
        if (
          other.active &&
          !other.highPriority &&
          other.numericValue !== null &&
          other.variant === variant &&
          other.text.trim().startsWith('+') === incomingPositive &&
          other.age < COALESCE_WINDOW_SEC &&
          Math.abs(other.worldX - worldX) < COALESCE_DIST_X &&
          Math.abs(other.worldZ - worldZ) < COALESCE_DIST_Z
        ) {
          const combined = other.numericValue + numericValue;
          if (!Number.isSafeInteger(combined)) {
            return;
          }
          const formatted =
            combined > 0
              ? `+${combined}`
              : combined < 0
                ? `${combined}`
                : incomingPositive
                  ? '+0'
                  : '-0';
          other.numericValue = combined;
          other.text = formatted;
          other.el.textContent = formatted;
          other.worldX = other.worldX * 0.4 + worldX * 0.6;
          other.worldZ = other.worldZ * 0.4 + worldZ * 0.6;
          other.age = 0;
          other.maxAge = Math.max(other.maxAge, safeDuration);
          other.halfWidthPx = estimateHalfWidthPx(formatted, variant);
          return;
        }
      }
    }

    // Step B: Spatial + temporal throttling and tight same-spot cluster refresh
    if (highPriority) {
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        const other = this.pool[i];
        if (
          other.active &&
          other.highPriority &&
          other.text === text &&
          other.age < HIGH_PRIORITY_DEDUP_SEC
        ) {
          other.age = 0;
          other.maxAge = Math.max(other.maxAge, safeDuration);
          return;
        }
      }
    } else {
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        const other = this.pool[i];
        if (
          !other.active ||
          other.highPriority ||
          other.age >= THROTTLE_WINDOW_SEC ||
          Math.abs(other.worldX - worldX) >= THROTTLE_DIST_X ||
          Math.abs(other.worldZ - worldZ) >= THROTTLE_DIST_Z
        ) {
          continue;
        }
        if (other.variant === variant && other.text === text) {
          return;
        }
        if (
          other.numericValue === null &&
          numericValue === null &&
          other.variant === variant &&
          Math.abs(other.worldX - worldX) < REPLACE_CLUSTER_DIST_X &&
          Math.abs(other.worldZ - worldZ) < REPLACE_CLUSTER_DIST_Z
        ) {
          other.text = text;
          other.el.textContent = text;
          other.worldX = other.worldX * 0.4 + worldX * 0.6;
          other.worldZ = other.worldZ * 0.4 + worldZ * 0.6;
          other.age = 0;
          other.maxAge = safeDuration;
          other.baseScale = safeScale;
          other.halfWidthPx = estimateHalfWidthPx(text, variant);
          return;
        }
      }
    }

    // Step C: Priority-aware slot allocation capped strictly at MAX_ACTIVE_POPUPS (8)
    let slot: PooledPopupNode | null = null;
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      if (!this.pool[i].active) {
        slot = this.pool[i];
        break;
      }
    }

    if (!slot) {
      let oldestLow: PooledPopupNode | null = null;
      let oldestHigh: PooledPopupNode | null = null;
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        const candidate = this.pool[i];
        if (!candidate.highPriority) {
          if (!oldestLow || isOlderSlot(candidate, oldestLow)) {
            oldestLow = candidate;
          }
        } else if (!oldestHigh || isOlderSlot(candidate, oldestHigh)) {
          oldestHigh = candidate;
        }
      }

      if (highPriority) {
        slot = oldestLow ?? oldestHigh;
      } else {
        if (!oldestLow || oldestLow.age < LOW_PRIORITY_FRESH_GUARD_SEC) {
          return;
        }
        slot = oldestLow;
      }
    }

    if (!slot) {
      return;
    }

    // Step D: Bounded anti-overlap vertical nudge so nearby popups never form sky-high towers
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      const other = this.pool[i];
      if (
        other !== slot &&
        other.active &&
        other.age < 0.45 &&
        Math.abs(other.worldX - worldX) < 1.6 &&
        Math.abs(other.worldZ - worldZ) < 2.8
      ) {
        const maxY = other.baseWorldY + MAX_STACK_NUDGE_Y;
        if (other.worldY < maxY) {
          other.worldY = Math.min(maxY, other.worldY + STACK_NUDGE_STEP_Y);
        }
      }
    }

    // Step E: Populate slot with vertical lane slotting (statusCallout / squadGain / enemyDamage)
    // bounded strictly under worldY + MAX_STACK_NUDGE_Y so popups stay compact and never overlap
    const laneOffsetY = highPriority
      ? 0.80
      : variant === 'positive' || variant === 'negative'
        ? 0.34
        : 0.0;
    slot.active = true;
    slot.worldX = worldX;
    slot.baseWorldY = worldY;
    slot.worldY = Math.min(worldY + MAX_STACK_NUDGE_Y, worldY + laneOffsetY);
    slot.worldZ = worldZ;
    slot.age = 0;
    slot.maxAge = safeDuration;
    slot.baseScale = safeScale;
    slot.variant = variant;
    slot.text = text;
    slot.numericValue = numericValue;
    slot.highPriority = highPriority;
    slot.spawnOrder = ++this.spawnSeq;
    slot.halfWidthPx = estimateHalfWidthPx(text, variant);
    slot.el.textContent = text;
    slot.el.className = `combat-popup combat-popup--${variant}`;
  }

  public update(dt: number, sceneManager: Pick<SceneManager, 'projectToScreen'>): void {
    if (!Number.isFinite(dt) || dt < 0) {
      return;
    }

    const viewW =
      typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? window.innerWidth
        : 412;
    const viewH =
      typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
        ? window.innerHeight
        : 915;

    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      const slot = this.pool[i];
      if (!slot.active) {
        continue;
      }
      slot.age += dt;
      if (slot.age >= slot.maxAge) {
        slot.active = false;
        slot.numericValue = null;
        slot.highPriority = false;
        slot.text = '';
        slot.el.style.opacity = '0';
        continue;
      }

      const t = slot.age / slot.maxAge;
      const floatY = slot.worldY + t * 1.45;
      sceneManager.projectToScreen(slot.worldX, floatY, slot.worldZ, _screenProj);

      if (
        !_screenProj.visible ||
        !Number.isFinite(_screenProj.x) ||
        !Number.isFinite(_screenProj.y)
      ) {
        slot.el.style.opacity = '0';
        continue;
      }

      const edgePad = 12;
      const maxUsableW = Math.max(64, viewW - edgePad * 2);
      const rawAnimScale =
        (t < 0.16 ? 0.75 + (t / 0.16) * 0.35 : 1.1 - t * 0.12) * slot.baseScale;
      const fitScale = Math.min(1, maxUsableW / Math.max(1, slot.halfWidthPx * 2 * rawAnimScale));
      const animScale = rawAnimScale * fitScale;
      const marginX = Math.min(viewW * 0.5, slot.halfWidthPx * animScale + edgePad);
      const marginY = 64;
      const clampedX = Math.max(
        marginX,
        Math.min(Math.max(marginX, viewW - marginX), _screenProj.x)
      );
      const clampedY = Math.max(
        marginY,
        Math.min(Math.max(marginY, viewH - marginY), _screenProj.y)
      );

      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      slot.el.style.opacity = alpha.toFixed(2);
      slot.el.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -50%) scale(${animScale.toFixed(2)})`;
    }
  }

  public clear(): void {
    this.spawnSeq = 0;
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      const slot = this.pool[i];
      slot.active = false;
      slot.age = 0;
      slot.numericValue = null;
      slot.highPriority = false;
      slot.text = '';
      slot.spawnOrder = 0;
      slot.el.textContent = '';
      slot.el.style.opacity = '0';
    }
  }

  public dispose(): void {
    this.clear();
    for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
      const el = this.pool[i].el;
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }
  }
}
