import type { SkinThemeId, WeaponSpec, WeaponTierId } from '../core/types';

export const WEAPON_LOCK_BONUS_COINS = 25;
export const WEAPON_LOCK_BONUS_SQUAD = 1;
export const MAX_WEAPON_OVERCHARGE = 3;
export const WEAPON_OVERCHARGE_DPS_STEP = 0.14;

const OVERCHARGE_MK_LABELS: readonly string[] = ['', 'MK-II', 'MK-III', 'MK-IV'];
const OVERCHARGE_BADGE_SUFFIXES: readonly string[] = ['', ' ★II', ' ★III', ' ★IV'];

function clampOverchargeRank(overchargeRank?: number): number {
  if (typeof overchargeRank !== 'number' || !Number.isFinite(overchargeRank)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_WEAPON_OVERCHARGE, Math.floor(overchargeRank)));
}

export function getWeaponOverchargeMultiplier(overchargeRank: number): number {
  return 1 + clampOverchargeRank(overchargeRank) * WEAPON_OVERCHARGE_DPS_STEP;
}

export function getWeaponOverchargeLabel(overchargeRank: number): string {
  return OVERCHARGE_MK_LABELS[clampOverchargeRank(overchargeRank)] ?? '';
}

export const MAX_SQUAD_COUNT = 60;
export const MAX_VISUAL_SOLDIERS = 40;
export const MAX_ACTIVE_VOLLEY_EMITTERS = 26;
export const OVERFLOW_SQUAD_COIN_BONUS = 10;
export const COMMANDO_MODEL_SCALE = 1.66;
export const BASE_SOLDIER_BULLET_DAMAGE = 2.30;
export const PARALLEL_SHOT_RANGE = 48.0;

export interface ParallelShotTrajectory {
  vx: number;
  vz: number;
  maxAge: number;
}

/**
 * v8.0 Strictly Parallel Straight-Ahead "Garden Hose" Shot Trajectory:
 * Every bullet travels purely along world -Z (`vx = 0`, zero gravity, zero inherited lateral velocity)
 * so lateral swipes paint a crisp diagonal sweeping ribbon across the bridge!
 */
export function computeParallelShotTrajectory(
  projectileSpeed: number,
  maxRangeMeters = PARALLEL_SHOT_RANGE,
  out: ParallelShotTrajectory
): void {
  const safeSpeed = Math.max(1, projectileSpeed);
  out.vx = 0;
  out.vz = -safeSpeed;
  out.maxAge = Math.max(0.15, maxRangeMeters / safeSpeed);
}

export const WEAPON_SPECS: Readonly<Record<WeaponTierId, WeaponSpec>> = {
  1: {
    tier: 1,
    name: 'Sidearm Pistol',
    shortBadge: 'Lv1 PISTOL',
    pattern: 'SINGLE',
    fireRate: 2.85,
    damageMultiplier: 1.05,
    projectileSpeed: 25,
    pierceCount: 1,
    spreadRadians: 0.03,
    colorHex: 0x28f8dc,
    bossArmorFactor: 1.0,
  },
  2: {
    tier: 2,
    name: 'Tactical SMG',
    shortBadge: 'Lv2 SMG',
    pattern: 'SINGLE',
    fireRate: 3.65,
    damageMultiplier: 1.10,
    projectileSpeed: 27,
    pierceCount: 1,
    spreadRadians: 0.042,
    colorHex: 0x18dcff,
    bossArmorFactor: 1.0,
  },
  3: {
    tier: 3,
    name: 'Assault Rifle',
    shortBadge: 'Lv3 RIFLE',
    pattern: 'BURST_2',
    fireRate: 3.50,
    damageMultiplier: 1.52,
    projectileSpeed: 29,
    pierceCount: 1,
    spreadRadians: 0.038,
    colorHex: 0xff922b,
    bossArmorFactor: 1.0,
  },
  4: {
    tier: 4,
    name: 'Rotary Minigun',
    shortBadge: 'Lv4 MINIGUN',
    pattern: 'TWIN_CONVERGE',
    fireRate: 4.50,
    damageMultiplier: 1.60,
    projectileSpeed: 31,
    pierceCount: 1,
    spreadRadians: 0.038,
    colorHex: 0xff4d6d,
    bossArmorFactor: 1.0,
  },
  5: {
    tier: 5,
    name: 'Plasma Pulse Rifle',
    shortBadge: 'Lv5 PLASMA',
    pattern: 'PIERCING',
    fireRate: 3.80,
    damageMultiplier: 2.24,
    projectileSpeed: 34,
    pierceCount: 2,
    spreadRadians: 0.028,
    colorHex: 0x38f6ff,
    bossArmorFactor: 1.25,
  },
};

export const UNICORN_WEAPON_SPECS: Readonly<Record<WeaponTierId, WeaponSpec>> = {
  1: {
    ...WEAPON_SPECS[1],
    name: 'Sparkle Star Wand',
    shortBadge: 'Lv1 STAR WAND',
    colorHex: 0xff5cb8,
  },
  2: {
    ...WEAPON_SPECS[2],
    name: 'Spiral Unicorn Horn',
    shortBadge: 'Lv2 UNI-HORN',
    colorHex: 0xd966ff,
  },
  3: {
    ...WEAPON_SPECS[3],
    name: 'Pegasus Wing Wand',
    shortBadge: 'Lv3 WING WAND',
    colorHex: 0xffcf40,
  },
  4: {
    ...WEAPON_SPECS[4],
    name: 'Rainbow Prism Horn',
    shortBadge: 'Lv4 PRISM HORN',
    colorHex: 0xff3d9a,
  },
  5: {
    ...WEAPON_SPECS[5],
    name: 'Royal Alicorn Wand',
    shortBadge: 'Lv5 ALICORN',
    colorHex: 0xf74dff,
  },
};

export function getWeaponDisplaySpec(
  tier: WeaponTierId,
  skinTheme: SkinThemeId = 'TACTICAL'
): WeaponSpec {
  return skinTheme === 'UNICORN' ? UNICORN_WEAPON_SPECS[tier] : WEAPON_SPECS[tier];
}

export function formatWeaponBadge(
  tier: WeaponTierId,
  overchargeRank = 0,
  skinTheme: SkinThemeId = 'TACTICAL'
): string {
  const spec = getWeaponDisplaySpec(tier, skinTheme);
  const rank = clampOverchargeRank(overchargeRank);
  return rank > 0 ? `${spec.shortBadge}${OVERCHARGE_BADGE_SUFFIXES[rank]}` : spec.shortBadge;
}

export interface ArmoryWeaponMetrics {
  readonly shotsPerVolley: number;
  readonly effectiveFireRate: number;
  readonly damagePerProjectileMult: number;
  readonly sustainedDps: number;
}

/**
 * Computes honest per-projectile and sustained single-unit DPS metrics matching `computeSquadVolleyPlan`
 * so multi-bolt patterns (Lv3 BURST_2, Lv4 TWIN_CONVERGE) don't overstate DPS relative to Lv5 PIERCING.
 */
export function getArmoryWeaponMetrics(spec: WeaponSpec): ArmoryWeaponMetrics {
  const shotsPerVolley =
    spec.pattern === 'BURST_2' || spec.pattern === 'TWIN_CONVERGE' ? 2 : 1;
  const effectiveFireRate = spec.fireRate * shotsPerVolley;
  const damagePerProjectileMult = spec.damageMultiplier / shotsPerVolley;
  const sustainedDps = BASE_SOLDIER_BULLET_DAMAGE * spec.fireRate * spec.damageMultiplier;
  return {
    shotsPerVolley,
    effectiveFireRate,
    damagePerProjectileMult,
    sustainedDps,
  };
}

export interface WeaponPickupResolution {
  readonly equippedTier: WeaponTierId;
  readonly overchargeRank: number;
  readonly upgraded: boolean;
  readonly overcharged: boolean;
  readonly lockedBonusTriggered: boolean;
  readonly bonusCoins: number;
  readonly bonusSquad: number;
  readonly bannerText: string;
}

/**
 * v9.3.0 Always-Upgrade & Overcharge Pickup Rule:
 * - While below Lv5, every mid-run weapon drop advances at least +1 tier (or jumps directly to a higher drop tier).
 * - Once at Lv5, additional drops stack Overcharge ranks MK-II -> MK-IV (+18% DPS per rank).
 * - At max Lv5 MK-IV, extra drops convert into bonus Coins + Squad reinforcement.
 */
export function resolveWeaponPickup(
  currentTier: WeaponTierId,
  pickupTier: WeaponTierId,
  skinTheme: SkinThemeId = 'TACTICAL',
  currentOvercharge = 0
): WeaponPickupResolution {
  if (currentTier < 5) {
    const nextTier = Math.min(5, Math.max(currentTier + 1, pickupTier)) as WeaponTierId;
    const spec = getWeaponDisplaySpec(nextTier, skinTheme);
    return {
      equippedTier: nextTier,
      overchargeRank: 0,
      upgraded: true,
      overcharged: false,
      lockedBonusTriggered: false,
      bonusCoins: 0,
      bonusSquad: 0,
      bannerText: `${spec.shortBadge} EQUIPPED!`,
    };
  }

  const clampedOvercharge = clampOverchargeRank(currentOvercharge);
  if (clampedOvercharge < MAX_WEAPON_OVERCHARGE) {
    const nextRank = clampedOvercharge + 1;
    const mkLabel = getWeaponOverchargeLabel(nextRank);
    const stepPct = Math.round(WEAPON_OVERCHARGE_DPS_STEP * 100);
    return {
      equippedTier: 5,
      overchargeRank: nextRank,
      upgraded: true,
      overcharged: true,
      lockedBonusTriggered: false,
      bonusCoins: 0,
      bonusSquad: 0,
      bannerText:
        skinTheme === 'UNICORN'
          ? `MAGIC OVERCHARGE ${mkLabel}! +${stepPct}% DPS`
          : `OVERCHARGE ${mkLabel}! +${stepPct}% DPS`,
    };
  }

  return {
    equippedTier: 5,
    overchargeRank: MAX_WEAPON_OVERCHARGE,
    upgraded: false,
    overcharged: false,
    lockedBonusTriggered: true,
    bonusCoins: WEAPON_LOCK_BONUS_COINS,
    bonusSquad: WEAPON_LOCK_BONUS_SQUAD,
    bannerText:
      skinTheme === 'UNICORN'
        ? `MAX ALICORN MK-IV! +${WEAPON_LOCK_BONUS_COINS} COINS`
        : `MAX OVERCHARGE MK-IV! +${WEAPON_LOCK_BONUS_COINS} COINS`,
  };
}

export interface VolleyDamagePlan {
  readonly visualSoldiers: number;
  readonly activeEmitters: number;
  readonly projectilesPerEmitter: number;
  readonly damagePerProjectile: number;
  readonly intervalSeconds: number;
}

/**
 * Disciplined crowd-scale firing curve for 1..60 commandos:
 * - 1..6 front-cluster commandos fire at 1.0x efficiency
 * - 7..18 mid-cluster commandos fire at 0.70x efficiency
 * - 19..40 rear-cluster commandos fire at 0.48x efficiency
 * - 41..60 overflow super-squad ranks fire at 0.36x efficiency
 */
export function computeEffectiveFiringSquad(logicalSquad: number): number {
  if (typeof logicalSquad !== 'number' || !Number.isFinite(logicalSquad) || logicalSquad <= 0) {
    return 0;
  }
  if (logicalSquad <= 6) {
    return logicalSquad;
  }
  if (logicalSquad <= 18) {
    return 6 + (logicalSquad - 6) * 0.70;
  }
  if (logicalSquad <= 40) {
    return 6 + 12 * 0.70 + (logicalSquad - 18) * 0.48;
  }
  return 6 + 12 * 0.70 + 22 * 0.48 + (logicalSquad - 40) * 0.36;
}

/**
 * Computes 1:1 per-commando emitter streams and projectile damage for our 1-60 commando crowd
 * (rendering up to 40 physical soldier models while scaling total firepower cleanly up to 60).
 */
export function computeSquadVolleyPlan(
  logicalSquad: number,
  weaponTier: WeaponTierId,
  fireRateMultiplier: number,
  bulletPowerMultiplier: number,
  overchargeRank = 0
): VolleyDamagePlan {
  if (typeof logicalSquad !== 'number' || !Number.isFinite(logicalSquad) || logicalSquad <= 0) {
    return {
      visualSoldiers: 0,
      activeEmitters: 0,
      projectilesPerEmitter: 0,
      damagePerProjectile: 0,
      intervalSeconds: 1,
    };
  }

  const spec = WEAPON_SPECS[weaponTier];
  const clampedSquad = Math.min(logicalSquad, MAX_SQUAD_COUNT);
  const visualSoldiers = Math.min(clampedSquad, MAX_VISUAL_SOLDIERS);
  const activeEmitters = Math.min(clampedSquad, MAX_ACTIVE_VOLLEY_EMITTERS);

  const projectilesPerEmitter =
    spec.pattern === 'BURST_2' || spec.pattern === 'TWIN_CONVERGE' ? 2 : 1;

  const overchargeMult = getWeaponOverchargeMultiplier(overchargeRank);
  const perEventDamage =
    BASE_SOLDIER_BULLET_DAMAGE *
    bulletPowerMultiplier *
    spec.damageMultiplier *
    overchargeMult;
  const effectiveSquad = computeEffectiveFiringSquad(clampedSquad);
  const squadScale = effectiveSquad / activeEmitters;
  const damagePerProjectile = (perEventDamage / projectilesPerEmitter) * squadScale;

  const effectiveFireRate = Math.max(0.5, spec.fireRate * fireRateMultiplier);
  const intervalSeconds = 1 / effectiveFireRate;

  return {
    visualSoldiers,
    activeEmitters,
    projectilesPerEmitter,
    damagePerProjectile,
    intervalSeconds,
  };
}
