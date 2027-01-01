import type {
  DifficultyTier,
  SaveDataV1,
  SkinThemeId,
  UpgradeKey,
  UpgradeLevels,
  WeaponTierId,
} from '../core/types';

export interface DifficultyProfile {
  readonly id: DifficultyTier;
  readonly label: string;
  readonly shortBadge: string;
  readonly coinMultiplier: number;
  readonly enemyHpMult: number;
  readonly enemySpeedMult: number;
  readonly waveCountMult: number;
  readonly drumHpMult: number;
  readonly gateCostMult: number;
  readonly bossHpMult: number;
  readonly bossTempoMult: number;
  readonly threatCadenceMult: number;
  readonly enemyBoltDamage: number;
  readonly chargerDamageBonus: number;
  /** Whether regular waves, Split Causeway echelons, and Boss escorts spawn ranged shooters. */
  readonly enableWaveShooters: boolean;
  /** Whether regular waves, Split Causeway echelons, and Boss escorts spawn 4.2x HP Heavy Juggernauts. */
  readonly enableWaveHeavies: boolean;
  /** Whether Heavy units perform telegraphed 3.1x Armored Lane Charger rushes. */
  readonly enableWaveChargers: boolean;
  /** Whether Mid-Bridge Brutes summon a 50% HP flank ambush wave. */
  readonly enableBruteAmbush: boolean;
  /** Number of Mid-Bridge Brutes / Causeway Goliaths spawned per sector (1 = single, 2 = twin duel, 3 = all). */
  readonly midBruteCount: 1 | 2 | 3;
  /** Seconds before shootable +/x gates start passively decaying after last bullet hit (Infinity = zero decay). */
  readonly gateDecayGraceSec: number;
  /** Whether colliding into a barricade deals full-sweep lethality or proportional attrition. */
  readonly lethalBarricadeCrash: boolean;
  /** Severity multiplier for proportional barricade crash losses (1.0 Normal, 1.45 Hard, 1.78 Nightmare). */
  readonly barricadeCrashSeverity: number;
}

export const DIFFICULTY_ORDER: ReadonlyArray<DifficultyTier> = [
  'NORMAL',
  'HARD',
  'NIGHTMARE',
];

export const DIFFICULTY_PROFILES: Readonly<Record<DifficultyTier, DifficultyProfile>> = {
  NORMAL: {
    id: 'NORMAL',
    label: 'Normal',
    shortBadge: 'NORMAL 1×',
    coinMultiplier: 1.0,
    enemyHpMult: 1.08,
    enemySpeedMult: 0.72,
    waveCountMult: 1.08,
    drumHpMult: 0.85,
    gateCostMult: 1.15,
    bossHpMult: 1.24,
    bossTempoMult: 0.90,
    threatCadenceMult: 0.92,
    enemyBoltDamage: 0,
    chargerDamageBonus: 0,
    enableWaveShooters: false,
    enableWaveHeavies: true,
    enableWaveChargers: false,
    enableBruteAmbush: false,
    midBruteCount: 1,
    gateDecayGraceSec: Infinity,
    lethalBarricadeCrash: false,
    barricadeCrashSeverity: 1.0,
  },
  HARD: {
    id: 'HARD',
    label: 'Hard',
    shortBadge: 'HARD 1.5×',
    coinMultiplier: 1.5,
    enemyHpMult: 1.65,
    enemySpeedMult: 0.84,
    waveCountMult: 1.24,
    drumHpMult: 1.38,
    gateCostMult: 2.10,
    bossHpMult: 1.45,
    bossTempoMult: 1.04,
    threatCadenceMult: 1.12,
    enemyBoltDamage: 0,
    chargerDamageBonus: 2,
    enableWaveShooters: false,
    enableWaveHeavies: true,
    enableWaveChargers: true,
    enableBruteAmbush: true,
    midBruteCount: 2,
    gateDecayGraceSec: 0.72,
    lethalBarricadeCrash: false,
    barricadeCrashSeverity: 1.45,
  },
  NIGHTMARE: {
    id: 'NIGHTMARE',
    label: 'Nightmare',
    shortBadge: 'NIGHTMARE 2.25×',
    coinMultiplier: 2.25,
    enemyHpMult: 2.25,
    enemySpeedMult: 0.94,
    waveCountMult: 1.35,
    drumHpMult: 1.85,
    gateCostMult: 2.75,
    bossHpMult: 1.62,
    bossTempoMult: 1.18,
    threatCadenceMult: 1.35,
    enemyBoltDamage: 0,
    chargerDamageBonus: 3,
    enableWaveShooters: false,
    enableWaveHeavies: true,
    enableWaveChargers: true,
    enableBruteAmbush: true,
    midBruteCount: 3,
    gateDecayGraceSec: 0.55,
    lethalBarricadeCrash: false,
    barricadeCrashSeverity: 1.78,
  },
};

export const NORMAL_STAGE10_ENEMY_SPEED_MULT = 0.84;
export const NORMAL_STAGE10_WAVE_COUNT_MULT = 1.24;
export const NORMAL_STAGE10_GATE_COST_MULT = 2.10;
export const NORMAL_STAGE10_ENEMY_HP_MULT = 1.65;
export const NORMAL_STAGE10_DRUM_HP_MULT = 1.38;
export const NORMAL_STAGE10_BOSS_HP_MULT = 1.45;
export const NORMAL_STAGE10_BOSS_TEMPO_MULT = 1.04;
export const NORMAL_STAGE10_THREAT_CADENCE_MULT = 1.12;

export function getDifficultyProfile(
  tier: DifficultyTier = 'NORMAL',
  stageNumber = 1
): DifficultyProfile {
  const base = DIFFICULTY_PROFILES[tier] ?? DIFFICULTY_PROFILES.NORMAL;
  if (base.id !== 'NORMAL' || !Number.isFinite(stageNumber) || stageNumber <= 1) {
    return base;
  }
  const hard = DIFFICULTY_PROFILES.HARD;
  const t = Math.max(0, Math.min(1, (Math.floor(stageNumber) - 1) / 9));
  const lerpClamped = (s1: number, s10: number, cap: number): number =>
    Number(Math.min(cap, s1 + (s10 - s1) * t).toFixed(4));
  return {
    ...base,
    enemyHpMult: lerpClamped(
      base.enemyHpMult,
      NORMAL_STAGE10_ENEMY_HP_MULT,
      hard.enemyHpMult
    ),
    enemySpeedMult: lerpClamped(
      base.enemySpeedMult,
      NORMAL_STAGE10_ENEMY_SPEED_MULT,
      hard.enemySpeedMult
    ),
    waveCountMult: lerpClamped(
      base.waveCountMult,
      NORMAL_STAGE10_WAVE_COUNT_MULT,
      hard.waveCountMult
    ),
    drumHpMult: lerpClamped(
      base.drumHpMult,
      NORMAL_STAGE10_DRUM_HP_MULT,
      hard.drumHpMult
    ),
    gateCostMult: lerpClamped(
      base.gateCostMult,
      NORMAL_STAGE10_GATE_COST_MULT,
      hard.gateCostMult
    ),
    bossHpMult: lerpClamped(
      base.bossHpMult,
      NORMAL_STAGE10_BOSS_HP_MULT,
      hard.bossHpMult
    ),
    bossTempoMult: lerpClamped(
      base.bossTempoMult,
      NORMAL_STAGE10_BOSS_TEMPO_MULT,
      hard.bossTempoMult
    ),
    threatCadenceMult: lerpClamped(
      base.threatCadenceMult,
      NORMAL_STAGE10_THREAT_CADENCE_MULT,
      hard.threatCadenceMult
    ),
  };
}

export function isSplitModeUnlocked(save: Pick<SaveDataV1, 'unlockedStage' | 'bestSplitStage'>): boolean {
  return save.unlockedStage >= 2 || save.bestSplitStage > 1;
}

export function isEndlessModeUnlocked(
  save: Pick<SaveDataV1, 'unlockedStage' | 'bestEndlessDistance'>
): boolean {
  return save.unlockedStage >= 2 || save.bestEndlessDistance > 0;
}

export function isDifficultyUnlocked(
  save: Pick<SaveDataV1, 'unlockedStage'>,
  tier: DifficultyTier
): boolean {
  if (tier === 'NORMAL') {
    return true;
  }
  if (tier === 'HARD') {
    return save.unlockedStage >= 2;
  }
  return save.unlockedStage >= 3;
}

export function isUnicornSkinUnlocked(
  save: Pick<SaveDataV1, 'unicornUnlocked' | 'unlockedStage'>
): boolean {
  return save.unicornUnlocked || save.unlockedStage >= 2;
}

export interface UpgradeSpec {
  readonly key: UpgradeKey;
  readonly title: string;
  readonly shortcutKey: '1' | '2' | '3' | '4';
  readonly baseCost: number;
  readonly costGrowth: number;
  readonly maxLevel: number;
  readonly description: string;
}

export const UPGRADE_COST_GROWTH = 1.28;
export const MAX_STARTING_SQUAD_LEVEL = 8;

export const UPGRADE_SPECS: Readonly<Record<UpgradeKey, UpgradeSpec>> = {
  fireRate: {
    key: 'fireRate',
    title: 'Fire Rate',
    shortcutKey: '1',
    baseCost: 30,
    costGrowth: 1.28,
    maxLevel: 999,
    description: 'Faster volley cadence',
  },
  bulletPower: {
    key: 'bulletPower',
    title: 'Ordnance',
    shortcutKey: '2',
    baseCost: 35,
    costGrowth: 1.30,
    maxLevel: 999,
    description: 'Higher shot damage',
  },
  warChest: {
    key: 'warChest',
    title: 'Bounty',
    shortcutKey: '3',
    baseCost: 35,
    costGrowth: 1.28,
    maxLevel: 999,
    description: 'Higher coin bounty',
  },
  startingSquad: {
    key: 'startingSquad',
    title: 'Vanguard',
    shortcutKey: '4',
    baseCost: 60,
    costGrowth: 1.38,
    maxLevel: MAX_STARTING_SQUAD_LEVEL,
    description: '+1 starting commando',
  },
};

export function getUpgradeDisplayTitle(
  key: UpgradeKey,
  skinTheme: SkinThemeId = 'TACTICAL'
): string {
  if (skinTheme === 'UNICORN') {
    switch (key) {
      case 'fireRate':
        return 'STAR RATE';
      case 'bulletPower':
        return 'MAGIC POWER';
      case 'warChest':
        return 'TREASURE';
      case 'startingSquad':
        return 'PINK GIRL';
    }
  }
  switch (key) {
    case 'fireRate':
      return 'FIRE RATE';
    case 'bulletPower':
      return 'ORDNANCE';
    case 'warChest':
      return 'BOUNTY';
    case 'startingSquad':
      return 'VANGUARD';
  }
}

export const UPGRADE_ORDER: ReadonlyArray<UpgradeKey> = [
  'fireRate',
  'bulletPower',
  'warChest',
  'startingSquad',
];

/**
 * Exact exponential upgrade cost curve per stat.
 */
export function computeUpgradeCost(key: UpgradeKey, currentLevel: number): number {
  const spec = UPGRADE_SPECS[key];
  const safeLevel = Math.max(0, Math.floor(currentLevel));
  return Math.round(spec.baseCost * Math.pow(spec.costGrowth, safeLevel));
}

/**
 * Tactile arcade fire-rate scaling (~+8%/lv early tapering smoothly) with an unbounded late linear tail
 * past Lv10 so every single upgrade purchase feels immediately punchy while keeping Nightmare winnable.
 */
export function getFireRateMultiplier(level: number): number {
  const l = Math.max(0, level);
  return 1 + (0.080 * l) / (1 + 0.025 * l) + Math.max(0, l - 10) * 0.020;
}

/**
 * Ordnance damage scaling (~+15%/lv early tapering smoothly) plus an unbounded linear tail past Lv10
 * so early investments deliver instant power spikes and late sectors stay rewarding.
 */
export function getBulletPowerMultiplier(level: number): number {
  const l = Math.max(0, level);
  return 1 + (0.150 * l) / (1 + 0.025 * l) + Math.max(0, l - 10) * 0.035;
}

export function getStartingSquadCount(level: number): number {
  return 1 + Math.min(MAX_STARTING_SQUAD_LEVEL, Math.max(0, Math.floor(level)));
}

export function getWarChestMultiplier(level: number): number {
  const l = Math.max(0, level);
  return 1 + (0.120 * l) / (1 + 0.020 * l);
}

export function formatUpgradeStatPreview(key: UpgradeKey, level: number): {
  currentLabel: string;
  nextLabel: string;
} {
  switch (key) {
    case 'fireRate':
      return {
        currentLabel: `+${Math.round((getFireRateMultiplier(level) - 1) * 100)}%`,
        nextLabel: `+${Math.round((getFireRateMultiplier(level + 1) - 1) * 100)}%`,
      };
    case 'bulletPower':
      return {
        currentLabel: `+${Math.round((getBulletPowerMultiplier(level) - 1) * 100)}%`,
        nextLabel: `+${Math.round((getBulletPowerMultiplier(level + 1) - 1) * 100)}%`,
      };
    case 'startingSquad': {
      const cur = getStartingSquadCount(level);
      const nxt = getStartingSquadCount(level + 1);
      return {
        currentLabel: `${cur}`,
        nextLabel: level >= MAX_STARTING_SQUAD_LEVEL ? 'MAX' : `${nxt}`,
      };
    }
    case 'warChest':
      return {
        currentLabel: `x${getWarChestMultiplier(level).toFixed(2)}`,
        nextLabel: `x${getWarChestMultiplier(level + 1).toFixed(2)}`,
      };
  }
}

export interface RunPayoutInput {
  readonly progressRatio: number;
  readonly stageNumber: number;
  readonly enemiesDefeated: number;
  readonly bonusCoinsCollected: number;
  readonly bossRewardCoins: number;
  readonly clearedStage: boolean;
  readonly warChestLevel: number;
  readonly difficultyMultiplier?: number;
}

export interface RunPayoutBreakdown {
  readonly distanceCoins: number;
  readonly killCoins: number;
  readonly bonusCoins: number;
  readonly warChestMultiplier: number;
  readonly difficultyMultiplier: number;
  readonly totalCoinsEarned: number;
}

/**
 * Computes end-of-run completion & distance bonus coins on top of live coins earned mid-bridge.
 * Stage Clear / Boss Chests contribute a meaningful ~45–55% clear spike so beating the Boss feels decisive.
 */
export function computeRunCoinPayout(input: RunPayoutInput): RunPayoutBreakdown {
  const clampedProgress = Math.max(0, input.progressRatio);
  const baseDistanceRate = 24 + input.stageNumber * 12;
  const distanceCoins = Math.max(10, Math.round(clampedProgress * baseDistanceRate));
  const killCoins = Math.round(input.enemiesDefeated * (1.2 + input.stageNumber * 0.35));
  const stageClearPart = input.clearedStage
    ? Math.round(input.bossRewardCoins * 0.45 + 45 * input.stageNumber)
    : 0;
  const bonusCoins = Math.round(input.bonusCoinsCollected + stageClearPart);
  const warChestMultiplier = getWarChestMultiplier(input.warChestLevel);
  const difficultyMultiplier = Math.max(1.0, input.difficultyMultiplier ?? 1.0);

  const subtotal = distanceCoins + killCoins + bonusCoins;
  const totalCoinsEarned = Math.round(subtotal * warChestMultiplier * difficultyMultiplier);

  return {
    distanceCoins,
    killCoins,
    bonusCoins,
    warChestMultiplier,
    difficultyMultiplier,
    totalCoinsEarned,
  };
}

export const LOSS_PAYOUT_WIN_CAP_RATIO = 0.8;

export interface StageWinPayoutEstimateInput {
  readonly stageNumber: number;
  readonly rawEnemyCoins: number;
  readonly rawBruteCoins: number;
  readonly bossRewardCoins: number;
  readonly bossSegments: number;
  readonly warChestLevel: number;
  readonly difficultyMultiplier?: number;
  readonly liveCoinScale?: number;
}

/**
 * Conservative deterministic baseline win payout for a stage at the given War Chest
 * level and difficulty multiplier, used to cap loss payouts at <= 80% of a stage win.
 */
export function estimateStageWinCoins(input: StageWinPayoutEstimateInput): number {
  const warChestMult = getWarChestMultiplier(input.warChestLevel);
  const diffMult = Math.max(1.0, input.difficultyMultiplier ?? 1.0);
  const liveScale = Math.max(0.01, input.liveCoinScale ?? 0.35);
  const expectedRawLive =
    Math.max(0, input.rawEnemyCoins) * 0.75 +
    Math.max(0, input.rawBruteCoins) * 0.85 +
    Math.max(0, input.bossRewardCoins) +
    Math.max(0, input.bossSegments) * 15;
  const expectedWinLiveCoins = Math.round(expectedRawLive * liveScale * warChestMult * diffMult);
  const clearPayout = computeRunCoinPayout({
    progressRatio: 1.0,
    stageNumber: input.stageNumber,
    enemiesDefeated: 0,
    bonusCoinsCollected: 0,
    bossRewardCoins: input.bossRewardCoins,
    clearedStage: true,
    warChestLevel: input.warChestLevel,
    difficultyMultiplier: diffMult,
  }).totalCoinsEarned;
  return Math.max(1, expectedWinLiveCoins + clearPayout);
}

/**
 * Caps a non-victory run's total coin payout strictly at <= 80% of that stage's win payout.
 */
export function computeLossPayoutCap(stageWinCoins: number): number {
  if (!Number.isFinite(stageWinCoins) || stageWinCoins <= 0) {
    return 0;
  }
  return Math.floor(stageWinCoins * LOSS_PAYOUT_WIN_CAP_RATIO);
}

export function attemptPurchaseUpgrade(
  coins: number,
  upgrades: UpgradeLevels,
  key: UpgradeKey
): { purchased: boolean; remainingCoins: number; nextUpgrades: UpgradeLevels; cost: number } {
  const spec = UPGRADE_SPECS[key];
  const currentLevel = upgrades[key];
  const cost = computeUpgradeCost(key, currentLevel);
  if (currentLevel >= spec.maxLevel || coins < cost) {
    return {
      purchased: false,
      remainingCoins: coins,
      nextUpgrades: upgrades,
      cost,
    };
  }

  return {
    purchased: true,
    remainingCoins: coins - cost,
    nextUpgrades: {
      ...upgrades,
      [key]: currentLevel + 1,
    },
    cost,
  };
}

/**
 * Formats large coin wallets, upgrade costs, and rewards cleanly with K / M / B suffixes
 * while keeping sub-1,000 values crisp integers (e.g. 292, 1.27K, 25.3K, 1.45M).
 */
export function formatCoinAmount(amount: number): string {
  if (!Number.isFinite(amount)) {
    return '0';
  }
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(Math.round(amount));
  if (abs < 1000) {
    return `${sign}${abs}`;
  }
  if (abs < 1_000_000) {
    const k = abs / 1000;
    const digits = k >= 100 ? 0 : k >= 10 ? 1 : 2;
    return `${sign}${k.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')}K`;
  }
  if (abs < 1_000_000_000) {
    const m = abs / 1_000_000;
    const digits = m >= 100 ? 0 : m >= 10 ? 1 : 2;
    return `${sign}${m.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')}M`;
  }
  const b = abs / 1_000_000_000;
  const digits = b >= 100 ? 0 : b >= 10 ? 1 : 2;
  return `${sign}${b.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')}B`;
}

/**
 * Formats obstacle & Brute HP: raw integers up to 9,999 (e.g. 90, 1900, 7300, 8508)
 * and K/M suffixes at 10,000+ so 4-digit tire & Brute HP plaques read just like classic arcade counters!
 */
export function formatObstacleHp(hp: number): string {
  if (!Number.isFinite(hp)) {
    return '0';
  }
  const val = Math.max(0, Math.ceil(hp));
  if (val < 10_000) {
    return `${val}`;
  }
  return formatCoinAmount(val);
}

export interface WeaponEvolutionMilestone {
  readonly requiredBulletPowerLevel: number;
  readonly tier: WeaponTierId;
}

/**
 * Permanent Starter Weapon Evolution milestones unlocked via Damage (`bulletPower`) upgrades:
 * - Lv0..4  -> Tier 1 (Sidearm Pistol / Star Wand)
 * - Lv5..11 -> Tier 2 (Tactical SMG / Spiral Unicorn Horn)
 * - Lv12+   -> Tier 3 (Assault Rifle / Wing Wand) — ensures late-campaign & Stage 10 Split openers feel crisp
 * Tier 4 (Rotary Minigun / Prism Horn) and Tier 5 (Plasma Pulse / Royal Alicorn) are earned mid-run!
 */
export const STARTER_WEAPON_EVOLUTION_MILESTONES: ReadonlyArray<WeaponEvolutionMilestone> = [
  { requiredBulletPowerLevel: 0, tier: 1 },
  { requiredBulletPowerLevel: 5, tier: 2 },
  { requiredBulletPowerLevel: 12, tier: 3 },
];

export function getStarterWeaponTier(bulletPowerLevel: number): WeaponTierId {
  const lvl = Math.max(0, Math.floor(bulletPowerLevel));
  let unlocked: WeaponTierId = 1;
  for (let i = 0; i < STARTER_WEAPON_EVOLUTION_MILESTONES.length; i++) {
    if (lvl >= STARTER_WEAPON_EVOLUTION_MILESTONES[i].requiredBulletPowerLevel) {
      unlocked = STARTER_WEAPON_EVOLUTION_MILESTONES[i].tier;
    }
  }
  return unlocked;
}

export interface WeaponEvolutionProgress {
  readonly currentTier: WeaponTierId;
  readonly nextTier: WeaponTierId | null;
  readonly currentStep: number;
  readonly requiredSteps: number;
  readonly nextLevel: number | null;
  readonly oneTapAway: boolean;
}

export function getWeaponEvolutionProgress(bulletPowerLevel: number): WeaponEvolutionProgress {
  const lvl = Math.max(0, Math.floor(bulletPowerLevel));
  let curIdx = 0;
  for (let i = 0; i < STARTER_WEAPON_EVOLUTION_MILESTONES.length; i++) {
    if (lvl >= STARTER_WEAPON_EVOLUTION_MILESTONES[i].requiredBulletPowerLevel) {
      curIdx = i;
    }
  }
  const cur = STARTER_WEAPON_EVOLUTION_MILESTONES[curIdx];
  const next = STARTER_WEAPON_EVOLUTION_MILESTONES[curIdx + 1] ?? null;
  if (!next) {
    return {
      currentTier: cur.tier,
      nextTier: null,
      currentStep: 1,
      requiredSteps: 1,
      nextLevel: null,
      oneTapAway: false,
    };
  }
  const requiredSteps = Math.max(1, next.requiredBulletPowerLevel - cur.requiredBulletPowerLevel);
  const currentStep = Math.max(
    0,
    Math.min(requiredSteps, lvl - cur.requiredBulletPowerLevel)
  );
  return {
    currentTier: cur.tier,
    nextTier: next.tier,
    currentStep,
    requiredSteps,
    nextLevel: next.requiredBulletPowerLevel,
    oneTapAway: lvl + 1 === next.requiredBulletPowerLevel,
  };
}

export const MAX_GEM_SOLDIER_BOOST = 3;
export const GEM_EVOLVE_MAX_GAP = 2;
const MAX_ENDLESS_BOSS_REWARD_COUNT = 1_000_000;

function sanitizeNonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.floor(value));
}

function sanitizeNonNegativeFloat(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, value);
}

export interface RunGemPayoutInput {
  readonly enemiesDefeated: number;
  readonly tiresBroken: number;
  readonly drumsAndNodesBroken: number;
  readonly bossHits: number;
  readonly bossSegmentsBroken: number;
  readonly clearedStage: boolean;
  readonly endlessBossesDefeated?: number;
  readonly progressRatio: number;
}

export interface RunGemPayout {
  readonly killGems: number;
  readonly tireBreakGems: number;
  readonly bossHitGems: number;
  readonly clearGems: number;
  readonly floorApplied: boolean;
  readonly totalGems: number;
}

/**
 * v9.3.0 Star Gems run payout:
 * Rewards kills, tire/drum/Split-node breaks, boss hits & armor segment breaks, and stage/endless clears.
 * Guarantees >= 1 Gem on an instant 0% defeat and >= 2 Gems once any combat, break, boss hit, clear,
 * or >= 8% bridge progress occurs.
 */
export function computeRunGemPayout(input: RunGemPayoutInput): RunGemPayout {
  const enemies = sanitizeNonNegativeInt(input.enemiesDefeated);
  const tires = sanitizeNonNegativeInt(input.tiresBroken);
  const drumsAndNodes = sanitizeNonNegativeInt(input.drumsAndNodesBroken);
  const bossHits = sanitizeNonNegativeInt(input.bossHits);
  const bossSegments = sanitizeNonNegativeInt(input.bossSegmentsBroken);
  const endlessBosses = sanitizeNonNegativeInt(input.endlessBossesDefeated);
  const cappedEndlessBosses = Math.min(MAX_ENDLESS_BOSS_REWARD_COUNT, endlessBosses);
  const clearedStage = Boolean(input.clearedStage);
  const progressRatio = sanitizeNonNegativeFloat(input.progressRatio);

  const totalBreaks = tires + drumsAndNodes;

  const killGems = Math.min(4, Math.floor(enemies / 75));
  const tireBreakGems = Math.min(3, Math.floor(totalBreaks / 4));
  const bossHitGems =
    Math.min(2, Math.floor(bossHits / 30)) +
    Math.min(2, Math.ceil(bossSegments / 3));
  const clearGems = (clearedStage ? 2 : 0) + cappedEndlessBosses * 2;

  const rawTotal = killGems + tireBreakGems + bossHitGems + clearGems;
  const hadCombatOrProgress =
    enemies > 0 ||
    totalBreaks > 0 ||
    bossHits > 0 ||
    bossSegments > 0 ||
    clearedStage ||
    cappedEndlessBosses > 0 ||
    progressRatio >= 0.08;
  const minFloor = hadCombatOrProgress ? 2 : 1;

  const floorApplied = rawTotal < minFloor;
  const totalGems = floorApplied ? minFloor : rawTotal;

  return {
    killGems,
    tireBreakGems,
    bossHitGems,
    clearGems,
    floorApplied,
    totalGems,
  };
}

/**
 * Escalating Star Gem cost for Hub `+1 SOLDIER` pre-run boosts:
 * 0 stacked -> 1 Gem, 1 stacked -> 2 Gems, 2 stacked -> 3 Gems (clamped to 1..MAX_GEM_SOLDIER_BOOST).
 */
export function getGemSoldierBoostCost(stackedCount: number): number {
  const safeStacked =
    typeof stackedCount === 'number' && Number.isFinite(stackedCount)
      ? Math.max(0, Math.min(MAX_GEM_SOLDIER_BOOST - 1, Math.floor(stackedCount)))
      : 0;
  return safeStacked + 1;
}

export interface GemEvolutionJumpOffer {
  readonly available: boolean;
  readonly currentLevel: number;
  readonly targetLevel: number;
  readonly targetTier: WeaponTierId;
  readonly remainingLevels: number;
  readonly gemCost: number;
}

/**
 * Returns an optional Star Gem Evolution Jump offer on the Damage card when bulletPower is
 * within 1..GEM_EVOLVE_MAX_GAP (1..2) levels of the next starter weapon evolution milestone
 * (v9.4.0 cap: Lv5 -> Tier 2; Tier 3/4/5 earned mid-run). Cost = remainingLevels * targetTier.
 */
export function getGemEvolutionJumpOffer(
  bulletPowerLevel: number
): GemEvolutionJumpOffer | null {
  const currentLevel = sanitizeNonNegativeInt(bulletPowerLevel);
  const evo = getWeaponEvolutionProgress(currentLevel);
  if (evo.nextTier === null || evo.nextLevel === null) {
    return null;
  }
  const remainingLevels = evo.nextLevel - currentLevel;
  if (remainingLevels < 1 || remainingLevels > GEM_EVOLVE_MAX_GAP) {
    return null;
  }
  return {
    available: true,
    currentLevel,
    targetLevel: evo.nextLevel,
    targetTier: evo.nextTier,
    remainingLevels,
    gemCost: remainingLevels * evo.nextTier,
  };
}

/**
 * Immutably spends Star Gems to jump bulletPower directly to the next starter weapon evolution milestone.
 * Returns { ok: false, save, offer } without mutation if no offer exists or gems are insufficient.
 */
export function attemptGemEvolutionJump(save: SaveDataV1): {
  ok: boolean;
  save: SaveDataV1;
  offer: GemEvolutionJumpOffer | null;
} {
  const offer = getGemEvolutionJumpOffer(save.upgrades.bulletPower);
  const currentGems = sanitizeNonNegativeInt(save.gems);
  if (!offer || !offer.available || currentGems < offer.gemCost) {
    return {
      ok: false,
      save,
      offer,
    };
  }

  const nextSave: SaveDataV1 = {
    ...save,
    gems: currentGems - offer.gemCost,
    upgrades: {
      ...save.upgrades,
      bulletPower: offer.targetLevel,
    },
    settings: {
      ...save.settings,
    },
  };

  return {
    ok: true,
    save: nextSave,
    offer,
  };
}
