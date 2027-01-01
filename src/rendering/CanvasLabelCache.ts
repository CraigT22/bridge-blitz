import * as THREE from 'three';
import type { GateOperator, SkinThemeId, WeaponTierId } from '../core/types';
import { formatGateLabel, isNegativeGateState } from '../math/gateMath';
import { formatCoinAmount, formatObstacleHp } from '../math/progressionMath';
import { getWeaponDisplaySpec } from '../math/weaponMath';

function traceChamferRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}

function createHeadlessTexture(): THREE.CanvasTexture {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.needsUpdate = true;
  return tex as unknown as THREE.CanvasTexture;
}

export class EditableGateTexture {
  public readonly canvas: HTMLCanvasElement | null;
  public readonly ctx: CanvasRenderingContext2D | null;
  public readonly texture: THREE.CanvasTexture;
  private lastSignature = '';
  private lastCriticalSig = '';
  private lastUploadTs = -1000;
  private consecutiveRapidUploads = 0;

  constructor(wide = false) {
    if (typeof document === 'undefined') {
      this.canvas = null;
      this.ctx = null;
      this.texture = createHeadlessTexture();
      return;
    }
    this.canvas = document.createElement('canvas');
    this.canvas.width = wide ? 1024 : 640;
    this.canvas.height = 264;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
  }

  public redrawIfDirty(
    operator: GateOperator,
    value: number,
    isLocked: boolean,
    ringProgress: number,
    flashIntensity: number,
    panelWidthMeters = 4.76,
    decayFlashIntensity = 0,
    accentStyle: 'DEFAULT' | 'JACKPOT' = 'DEFAULT',
    isMystery = false,
    isMaxed = false
  ): void {
    if (!this.ctx || !this.canvas) {
      return;
    }
    const isShootable = !isLocked && operator !== 'DIV';
    const clampedProgress = isShootable ? Math.max(0, Math.min(1, ringProgress)) : 0;
    const progressBucket = Math.round(clampedProgress * 10);
    const valKey = operator === 'MUL' ? Math.round(value * 100) : Math.round(value);
    const flashFlag = flashIntensity > 0.15 ? 1 : 0;
    const decayFlag = decayFlashIntensity > 0.15 ? 1 : 0;
    const widthBucket = Math.round(panelWidthMeters * 10);
    const isJackpotFlag = accentStyle === 'JACKPOT' || isMaxed ? 1 : 0;
    const mysteryFlag = isMystery ? 1 : 0;
    const maxedFlag = isMaxed ? 1 : 0;
    const criticalSig = `${operator}:${valKey}:${isLocked ? 1 : 0}:${isJackpotFlag}:${mysteryFlag}:${maxedFlag}`;
    const sig = `${criticalSig}:${progressBucket}:${flashFlag}:${decayFlag}:${widthBucket}`;
    if (sig === this.lastSignature) {
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const isCriticalChange = criticalSig !== this.lastCriticalSig;
    if (now - this.lastUploadTs >= 70) {
      this.consecutiveRapidUploads = 0;
    } else if (!isCriticalChange && this.consecutiveRapidUploads >= 1) {
      return;
    } else if (!isCriticalChange) {
      this.consecutiveRapidUploads++;
    }
    this.lastSignature = sig;
    this.lastCriticalSig = criticalSig;
    this.lastUploadTs = now;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Orthographic world-proportioned virtual width so dynamic 20%..80% split panels never stretch text!
    const virtW = Math.max(190, h * (panelWidthMeters / 2.48));
    const isNeg = isMystery ? false : isNegativeGateState(operator, value, isLocked);
    const isJackpot = !isNeg && (accentStyle === 'JACKPOT' || isMystery || isMaxed);
    const nearFlip =
      !isMystery &&
      !isMaxed &&
      isShootable &&
      isNeg &&
      ((operator === 'ADD' && Math.round(value) === -1) ||
        (operator === 'MUL' && value >= 0.90));

    ctx.save();
    ctx.scale(w / virtW, 1);

    // Hex-Grid Tactical Holo-Shield Field:
    // Emerald-Teal (#18f2c8) positive polarity vs Gold-Amber Jackpot/Mystery (#ffd244) vs Crimson-Magenta (#ff245c) breach hazard polarity
    const grad = ctx.createLinearGradient(0, 6, 0, h - 6);
    if (isMystery) {
      grad.addColorStop(0.0, 'rgba(182, 102, 255, 0.28)');
      grad.addColorStop(0.32, 'rgba(130, 56, 232, 0.44)');
      grad.addColorStop(0.75, 'rgba(84, 28, 178, 0.64)');
      grad.addColorStop(1.0, 'rgba(255, 214, 78, 0.90)');
    } else if (isNeg) {
      grad.addColorStop(0.0, 'rgba(255, 36, 92, 0.22)');
      grad.addColorStop(0.22, 'rgba(232, 24, 78, 0.34)');
      grad.addColorStop(0.65, 'rgba(184, 16, 62, 0.50)');
      grad.addColorStop(0.92, 'rgba(142, 10, 48, 0.68)');
      grad.addColorStop(1.0, 'rgba(255, 72, 118, 0.88)');
    } else if (isJackpot) {
      grad.addColorStop(0.0, 'rgba(255, 236, 120, 0.28)');
      grad.addColorStop(0.24, 'rgba(255, 198, 56, 0.42)');
      grad.addColorStop(0.66, 'rgba(230, 138, 22, 0.56)');
      grad.addColorStop(0.92, 'rgba(192, 96, 12, 0.72)');
      grad.addColorStop(1.0, 'rgba(255, 240, 140, 0.94)');
    } else {
      grad.addColorStop(0.0, 'rgba(24, 242, 200, 0.22)');
      grad.addColorStop(0.22, 'rgba(18, 208, 212, 0.34)');
      grad.addColorStop(0.65, 'rgba(12, 152, 198, 0.48)');
      grad.addColorStop(0.92, 'rgba(8, 108, 168, 0.66)');
      grad.addColorStop(1.0, 'rgba(64, 250, 224, 0.88)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(3, 8, virtW - 6, h - 14);

    // Subtle tactical diagonal holo-grid scanlines
    ctx.strokeStyle = isMystery
      ? 'rgba(234, 188, 255, 0.24)'
      : isNeg
        ? 'rgba(255, 130, 160, 0.16)'
        : isJackpot
          ? 'rgba(255, 242, 168, 0.24)'
          : 'rgba(130, 255, 236, 0.16)';
    ctx.lineWidth = 2;
    for (let gx = -h; gx < virtW + h; gx += 44) {
      ctx.beginPath();
      ctx.moveTo(gx, 10);
      ctx.lineTo(gx + h * 0.45, h - 10);
      ctx.stroke();
    }

    // Crisp top laser emitter bar (+ urgent golden top/bottom shimmer trim when 1 step from flipping red->green or JACKPOT)
    if (nearFlip) {
      const topGold = ctx.createLinearGradient(0, 6, 0, 34);
      topGold.addColorStop(0.0, 'rgba(255, 228, 94, 0.92)');
      topGold.addColorStop(0.45, 'rgba(255, 210, 64, 0.38)');
      topGold.addColorStop(1.0, 'rgba(255, 196, 48, 0.0)');
      ctx.fillStyle = topGold;
      ctx.fillRect(3, 6, virtW - 6, 28);

      const botGold = ctx.createLinearGradient(0, h - 46, 0, h - 6);
      botGold.addColorStop(0.0, 'rgba(255, 196, 48, 0.0)');
      botGold.addColorStop(0.55, 'rgba(255, 218, 72, 0.42)');
      botGold.addColorStop(1.0, 'rgba(255, 238, 122, 0.95)');
      ctx.fillStyle = botGold;
      ctx.fillRect(3, h - 46, virtW - 6, 40);

      ctx.fillStyle = '#ffe86b';
      ctx.fillRect(3, 5, virtW - 6, 6);
      ctx.strokeStyle = 'rgba(255, 228, 94, 0.88)';
      ctx.lineWidth = 4;
      ctx.strokeRect(5, 8, virtW - 10, h - 14);
    } else if (isJackpot) {
      ctx.fillStyle = '#ffe86b';
      ctx.fillRect(3, 6, virtW - 6, 5);
      ctx.strokeStyle = 'rgba(255, 232, 110, 0.82)';
      ctx.lineWidth = 3;
      ctx.strokeRect(5, 8, virtW - 10, h - 14);
    } else {
      ctx.fillStyle = isNeg ? 'rgba(255, 128, 158, 0.92)' : 'rgba(138, 255, 236, 0.92)';
      ctx.fillRect(3, 6, virtW - 6, 4);
    }

    // Chamfered corner telemetry ticks
    const tickCol = nearFlip || isJackpot ? '#ffe86b' : isNeg ? '#ff8ca8' : '#8cffeb';
    ctx.fillStyle = tickCol;
    ctx.fillRect(6, 14, 18, 3);
    ctx.fillRect(virtW - 24, 14, 18, 3);

    if (flashFlag) {
      const cx = virtW * 0.5;
      const cy = h * 0.48;
      const centerGrad = ctx.createRadialGradient(
        cx,
        cy,
        10,
        cx,
        cy,
        Math.max(virtW, h) * 0.56
      );
      if (nearFlip) {
        centerGrad.addColorStop(0, 'rgba(255, 240, 148, 0.18)');
        centerGrad.addColorStop(0.65, 'rgba(255, 214, 72, 0.07)');
        centerGrad.addColorStop(1, 'rgba(255, 196, 48, 0.0)');
      } else if (isNeg) {
        centerGrad.addColorStop(0, 'rgba(255, 212, 124, 0.16)');
        centerGrad.addColorStop(0.65, 'rgba(255, 76, 124, 0.06)');
        centerGrad.addColorStop(1, 'rgba(255, 36, 92, 0.0)');
      } else {
        centerGrad.addColorStop(0, 'rgba(116, 255, 240, 0.18)');
        centerGrad.addColorStop(0.65, 'rgba(32, 248, 212, 0.07)');
        centerGrad.addColorStop(1, 'rgba(24, 242, 200, 0.0)');
      }
      ctx.fillStyle = centerGrad;
      ctx.fillRect(3, 8, virtW - 6, h - 14);

      ctx.strokeStyle = nearFlip
        ? 'rgba(255, 228, 94, 0.58)'
        : isNeg
          ? 'rgba(255, 92, 138, 0.54)'
          : 'rgba(42, 255, 226, 0.54)';
      ctx.lineWidth = 14;
      ctx.strokeRect(7, 11, virtW - 14, h - 20);

      ctx.strokeStyle = nearFlip ? '#fff08c' : isNeg ? '#ff86aa' : '#64fff0';
      ctx.lineWidth = 5;
      ctx.strokeRect(5, 9, virtW - 10, h - 16);
    } else if (decayFlag) {
      const decayGrad = ctx.createLinearGradient(0, 10, 0, h - 6);
      decayGrad.addColorStop(0, 'rgba(255, 180, 56, 0.34)');
      decayGrad.addColorStop(0.55, 'rgba(255, 76, 106, 0.24)');
      decayGrad.addColorStop(1, 'rgba(255, 36, 78, 0.38)');
      ctx.fillStyle = decayGrad;
      ctx.fillRect(3, 8, virtW - 6, h - 14);
    }

    if (isMaxed && isShootable) {
      const barX = 6;
      const barW = virtW - 12;
      const barH = 26;
      const barY = h - 32;
      const goldGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
      goldGrad.addColorStop(0.0, '#d98a12');
      goldGrad.addColorStop(0.5, '#ffe86b');
      goldGrad.addColorStop(1.0, '#d98a12');
      ctx.fillStyle = goldGrad;
      ctx.fillRect(barX, barY, barW, barH);
      ctx.strokeStyle = '#fff8c8';
      ctx.lineWidth = 2;
      ctx.strokeRect(barX, barY, barW, barH);
      ctx.fillStyle = '#1b1000';
      ctx.font = '900 18px "Segoe UI", Roboto, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('★ MAX ★', virtW * 0.5, barY + barH * 0.5 + 1);
    } else if (isShootable) {
      const barX = 6;
      const barW = virtW - 12;
      const barH = 16;
      const barY = h - 22;

      ctx.fillStyle = 'rgba(5, 12, 22, 0.80)';
      ctx.fillRect(barX, barY, barW, barH);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      for (let q = 1; q <= 3; q++) {
        ctx.fillRect(barX + Math.round((barW * q) / 4), barY + 2, 2, barH - 4);
      }

      if (clampedProgress > 0.001) {
        const innerW = Math.max(0, barW - 4);
        const fillW = Math.max(6, innerW * clampedProgress);
        const fillGrad = ctx.createLinearGradient(barX + 2, 0, barX + 2 + barW, 0);
        if (isNeg) {
          fillGrad.addColorStop(0.0, '#ffae34');
          fillGrad.addColorStop(0.58, '#ffe45e');
          fillGrad.addColorStop(1.0, '#ffffff');
        } else {
          fillGrad.addColorStop(0.0, '#4afff0');
          fillGrad.addColorStop(0.62, '#92ffd6');
          fillGrad.addColorStop(1.0, '#ffe45e');
        }
        ctx.fillStyle = fillGrad;
        ctx.fillRect(barX + 2, barY + 2, fillW, barH - 4);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fillRect(barX + 2, barY + 2, fillW, 3.5);
        const tipW = Math.min(6, fillW);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(barX + 2 + fillW - tipW, barY + 1, tipW, barH - 2);

        const glowGrad = ctx.createLinearGradient(0, barY - 12, 0, barY);
        glowGrad.addColorStop(0, 'rgba(255, 255, 255, 0.0)');
        glowGrad.addColorStop(
          1,
          isNeg ? 'rgba(255, 228, 94, 0.34)' : 'rgba(74, 255, 240, 0.32)'
        );
        ctx.fillStyle = glowGrad;
        ctx.fillRect(barX + 2, barY - 12, fillW, 12);
      }

      ctx.strokeStyle = nearFlip
        ? '#ffe86b'
        : isNeg
          ? 'rgba(255, 148, 174, 0.90)'
          : 'rgba(116, 255, 238, 0.92)';
      ctx.lineWidth = 2;
      ctx.strokeRect(barX, barY, barW, barH);
    } else {
      ctx.fillStyle = isNeg
        ? 'rgba(255, 128, 158, 0.92)'
        : isJackpot
          ? 'rgba(255, 232, 107, 0.94)'
          : 'rgba(138, 255, 236, 0.92)';
      ctx.fillRect(3, h - 11, virtW - 6, 6);
    }

    const label = isMystery ? '? ? ?' : formatGateLabel(operator, value, isLocked);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let fontPx = Math.round(Math.max(108, Math.min(156, 98 + virtW * 0.080)));
    ctx.font = `900 ${fontPx}px "Segoe UI", Roboto, system-ui, sans-serif`;
    const maxTextW = Math.max(124, virtW - 38);
    const measuredW = ctx.measureText(label).width;
    if (measuredW > maxTextW) {
      fontPx = Math.max(72, Math.floor(fontPx * (maxTextW / measuredW)));
      ctx.font = `900 ${fontPx}px "Segoe UI", Roboto, system-ui, sans-serif`;
    }
    const textY = h * (isShootable ? 0.48 : 0.50);
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3;
    ctx.lineWidth = Math.max(14, Math.round(fontPx * 0.145));
    ctx.strokeStyle = isJackpot ? '#1a0d04' : '#070d16';
    ctx.strokeText(label, virtW / 2, textY);
    ctx.fillStyle = isMystery ? '#ffe86b' : isJackpot ? '#fffce8' : '#f4fcff';
    ctx.fillText(label, virtW / 2, textY);

    ctx.restore();
    this.texture.needsUpdate = true;
  }
}

/**
 * Chamfered Dark-Glass Tactical HUD HP Plaque (replaces fiery-orange cartoon bubble digits
 * on Armored Hex Ordnance Pods & Modular Blast Barricades):
 * Translucent obsidian-slate oct-plate + glowing electric-teal / volt-amber corner bracket frame
 * + razor-sharp white/cyan numerals!
 */
export class EditableArcadeHpTexture {
  public readonly canvas: HTMLCanvasElement | null;
  public readonly ctx: CanvasRenderingContext2D | null;
  public readonly texture: THREE.CanvasTexture;
  private lastSignature = '';
  private lastUploadTs = -1000;
  private consecutiveRapidUploads = 0;

  constructor() {
    if (typeof document === 'undefined') {
      this.canvas = null;
      this.ctx = null;
      this.texture = createHeadlessTexture();
      return;
    }
    this.canvas = document.createElement('canvas');
    this.canvas.width = 416;
    this.canvas.height = 224;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
  }

  public redrawIfDirty(remainingHp: number, hitFlash = 0): void {
    if (!this.ctx || !this.canvas) {
      return;
    }
    const shown = Math.max(0, Math.ceil(remainingHp));
    const flashFlag = hitFlash > 0.25 ? 1 : 0;
    const sig = `${shown}:${flashFlag}`;
    if (sig === this.lastSignature) {
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const isCritical = this.lastSignature === '' || shown === 0;
    if (now - this.lastUploadTs >= 70) {
      this.consecutiveRapidUploads = 0;
    } else if (!isCritical && this.consecutiveRapidUploads >= 1) {
      return;
    } else if (!isCritical) {
      this.consecutiveRapidUploads++;
    }
    this.lastSignature = sig;
    this.lastUploadTs = now;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const text = formatObstacleHp(shown);
    const fontSize =
      text.length >= 5 ? 96 : text.length === 4 ? 114 : text.length === 3 ? 132 : 146;

    // Chamfered Dark-Glass Tactical Telemetry Plate
    const padX = 28;
    const padY = 26;
    const pw = w - padX * 2;
    const ph = h - padY * 2;
    traceChamferRect(ctx, padX, padY, pw, ph, 24);
    ctx.fillStyle = flashFlag ? 'rgba(32, 62, 88, 0.90)' : 'rgba(8, 16, 28, 0.86)';
    ctx.fill();

    ctx.lineWidth = 6;
    ctx.strokeStyle = flashFlag ? '#ffd25a' : '#28f2d4';
    ctx.stroke();

    // Inner volt-amber / cyan corner accents
    ctx.fillStyle = flashFlag ? '#ffffff' : '#ffb838';
    ctx.fillRect(padX + 26, padY + 6, 44, 4);
    ctx.fillRect(padX + pw - 70, padY + ph - 10, 44, 4);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontSize}px "Segoe UI", Roboto, system-ui, sans-serif`;
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3;

    ctx.lineWidth = 16;
    ctx.strokeStyle = '#050a12';
    ctx.strokeText(text, w / 2, h / 2 + 4);

    ctx.fillStyle = flashFlag ? '#fff6c8' : '#eefcff';
    ctx.fillText(text, w / 2, h / 2 + 4);

    this.texture.needsUpdate = true;
  }
}

export class EditableTirePlaqueTexture extends EditableArcadeHpTexture {}

const _badgeTexCache = new Map<string, THREE.CanvasTexture>();

export function createStaticWeaponBadgeTexture(
  tier: WeaponTierId,
  skinTheme: SkinThemeId = 'TACTICAL'
): THREE.CanvasTexture {
  const cacheKey = `${skinTheme}:${tier}`;
  const cached = _badgeTexCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (typeof document === 'undefined') {
    const tex = createHeadlessTexture();
    _badgeTexCache.set(cacheKey, tex);
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 336;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable');
  }

  const spec = getWeaponDisplaySpec(tier, skinTheme);
  const hex = `#${spec.colorHex.toString(16).padStart(6, '0')}`;

  traceChamferRect(ctx, 8, 10, 320, 76, 16);
  ctx.fillStyle = skinTheme === 'UNICORN' ? 'rgba(34, 10, 44, 0.94)' : 'rgba(8, 15, 26, 0.94)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = hex;
  ctx.stroke();

  const badgeText = spec.shortBadge.toUpperCase();
  const fontSize = badgeText.length >= 13 ? 30 : badgeText.length >= 11 ? 33 : 35;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${fontSize}px "Segoe UI", Roboto, system-ui, sans-serif`;
  ctx.fillStyle = hex;
  ctx.fillText(badgeText, 168, 49);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  _badgeTexCache.set(cacheKey, tex);
  return tex;
}

const _coinBadgeTexCache = new Map<string, THREE.CanvasTexture>();

export function createStaticCoinBadgeTexture(
  coins: number,
  skinTheme: SkinThemeId = 'TACTICAL'
): THREE.CanvasTexture {
  const safeCoins = Math.max(1, Math.round(coins));
  const cacheKey = `${skinTheme}:${safeCoins}`;
  const cached = _coinBadgeTexCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (typeof document === 'undefined') {
    const tex = createHeadlessTexture();
    _coinBadgeTexCache.set(cacheKey, tex);
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 336;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable');
  }

  traceChamferRect(ctx, 8, 10, 320, 76, 16);
  ctx.fillStyle = 'rgba(32, 20, 6, 0.95)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#ffd84a';
  ctx.stroke();

  // Crisp golden octagonal bullion icon on left
  const cx = 56;
  const cy = 48;
  const r = 21;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const ang = ((i * 2 + 1) * Math.PI) / 8;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#ffd238';
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = '#180d02';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
  ctx.fillStyle = skinTheme === 'UNICORN' ? '#ff72cf' : '#28f8dc';
  ctx.fill();

  const label = `+${formatCoinAmount(safeCoins)}`;
  const fontSize = label.length >= 6 ? 34 : 40;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${fontSize}px "Segoe UI", Roboto, system-ui, sans-serif`;
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#160a02';
  ctx.strokeText(label, 198, 50);
  ctx.fillStyle = '#ffe97d';
  ctx.fillText(label, 198, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  _coinBadgeTexCache.set(cacheKey, tex);
  return tex;
}

