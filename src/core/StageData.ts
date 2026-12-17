import type {
  BoardLayout,
  BossChassisId,
  BossDefinition,
  DifficultyTier,
  EnemyVisualRank,
  EnemyWaveDefinition,
  GateDefinition,
  GatePairDefinition,
  MidBridgeBruteDefinition,
  SplitBarrelNodeDefinition,
  SplitCausewayDefinition,
  SplitHordeEchelonDefinition,
  SplitNodeReward,
  StageDefinition,
  SupplyDrumDefinition,
  TireStackDefinition,
  WeaponTierId,
} from './types';
import { getDifficultyProfile } from '../math/progressionMath';

/** Global difficulty baseline multiplier preserved & escalated in v8.2 Skill+Progression Overhaul. */
export const DIFFICULTY_MULTIPLIER_V6 = 1.5;
/** Global marathon viaduct span multiplier (400% full-length tactical viaducts). */
export const BOARD_LENGTH_MULTIPLIER_V6 = 4.0;

function addGate(initialValue: number, damagePerIncrement: number): GateDefinition {
  return {
    operator: 'ADD',
    initialValue,
    damagePerIncrement: Math.max(5, Math.round(damagePerIncrement)),
    isLocked: false,
  };
}

function lockedPenaltyAddGate(penaltyValue: number): GateDefinition {
  return {
    operator: 'ADD',
    initialValue: -Math.max(4, Math.abs(Math.round(penaltyValue))),
    damagePerIncrement: 9999,
    isLocked: true,
  };
}

function lockedDivGate(divisor = 2): GateDefinition {
  return {
    operator: 'DIV',
    initialValue: Math.max(2, Math.round(divisor)),
    damagePerIncrement: 9999,
    isLocked: true,
  };
}

function shootMulGate(initialValue: number, damagePerIncrement: number): GateDefinition {
  return {
    operator: 'MUL',
    initialValue,
    damagePerIncrement: Math.max(8, Math.round(damagePerIncrement)),
    isLocked: false,
  };
}

function drumV3(
  zCenter: number,
  leftHp: number,
  centerHp: number,
  rightHp: number,
  leftReward: { type: 'COINS' | 'WEAPON' | 'RECRUIT'; val: number; isHazard?: boolean },
  centerReward: { type: 'COINS' | 'WEAPON' | 'RECRUIT'; val: number; isHazard?: boolean },
  rightReward: { type: 'COINS' | 'WEAPON' | 'RECRUIT'; val: number; isHazard?: boolean },
  rollSpeed = 3.4
): SupplyDrumDefinition[] {
  return [
    {
      z: zCenter,
      lane: 'CENTER',
      hp: Math.max(12, Math.round(centerHp)),
      rewardType: centerReward.type,
      rewardValue: centerReward.val,
      rollSpeed,
      isHazard: Boolean(centerReward.isHazard),
    },
    {
      z: zCenter - 2.6,
      lane: 'LEFT',
      hp: Math.max(12, Math.round(leftHp)),
      rewardType: leftReward.type,
      rewardValue: leftReward.val,
      rollSpeed: Number((rollSpeed + 0.16).toFixed(2)),
      isHazard: Boolean(leftReward.isHazard),
    },
    {
      z: zCenter - 2.6,
      lane: 'RIGHT',
      hp: Math.max(12, Math.round(rightHp)),
      rewardType: rightReward.type,
      rewardValue: rightReward.val,
      rollSpeed: Number((rollSpeed + 0.16).toFixed(2)),
      isHazard: Boolean(rightReward.isHazard),
    },
  ];
}

function rollingShieldPair(
  zLead: number,
  laneA: 'LEFT' | 'CENTER' | 'RIGHT',
  laneB: 'LEFT' | 'CENTER' | 'RIGHT',
  hpA: number,
  hpB: number,
  rewardA: { type: 'COINS' | 'WEAPON' | 'RECRUIT'; val: number; isHazard?: boolean },
  rewardB: { type: 'COINS' | 'WEAPON' | 'RECRUIT'; val: number; isHazard?: boolean },
  rollSpeed = 3.9
): SupplyDrumDefinition[] {
  return [
    {
      z: zLead,
      lane: laneA,
      hp: Math.max(24, Math.round(hpA)),
      rewardType: rewardA.type,
      rewardValue: rewardA.val,
      rollSpeed,
      isHazard: Boolean(rewardA.isHazard),
    },
    {
      z: zLead - 2.2,
      lane: laneB,
      hp: Math.max(24, Math.round(hpB)),
      rewardType: rewardB.type,
      rewardValue: rewardB.val,
      rollSpeed: Number((rollSpeed + 0.24).toFixed(2)),
      isHazard: Boolean(rewardB.isHazard),
    },
  ];
}

function tireWall3(
  z: number,
  leftHp: number,
  centerHp: number,
  rightHp: number,
  weaponLane: 'LEFT' | 'CENTER' | 'RIGHT',
  weaponTier: WeaponTierId,
  sideCoins: number
): TireStackDefinition[] {
  return [
    {
      z,
      lane: 'LEFT',
      breakCount: Math.max(115, Math.round(leftHp)),
      weaponTier: weaponLane === 'LEFT' ? weaponTier : undefined,
      coinReward: weaponLane === 'LEFT' ? undefined : sideCoins,
    },
    {
      z,
      lane: 'CENTER',
      breakCount: Math.max(115, Math.round(centerHp)),
      weaponTier: weaponLane === 'CENTER' ? weaponTier : undefined,
      coinReward: weaponLane === 'CENTER' ? undefined : sideCoins,
    },
    {
      z,
      lane: 'RIGHT',
      breakCount: Math.max(115, Math.round(rightHp)),
      weaponTier: weaponLane === 'RIGHT' ? weaponTier : undefined,
      coinReward: weaponLane === 'RIGHT' ? undefined : sideCoins,
    },
  ];
}

interface MarathonSectorSeed {
  readonly stageNumber: number;
  readonly title: string;
  readonly boardLayout: BoardLayout;
  readonly baseSpan: number;
  readonly hpScale: number;
  readonly gateK: number;
  readonly negGateBase: number;
  readonly posGateBase: number;
  readonly enemyBaseHp: number;
  readonly enemyBaseSpeed: number;
  readonly coinBase: number;
  readonly bruteName: string;
  readonly bruteMaxHp: number;
  readonly bruteSpeed: number;
  readonly bruteDamage: number;
  readonly bruteCoins: number;
  readonly boss: BossDefinition;
}

/**
 * Builds a 28-node Left-Lane `[Hex Ordnance Pod + Holo-Gate / Weapon]` conveyor queue and 26-echelon
 * Right-Lane Syndicate siege battalion + `3` Breacher Siege Goliaths for Split Causeway boards.
 *
 * v8.2 Full Difficulty Parity:
 * - Tougher Left-Column ordnance pods (damage strictly persistent — zero passive decay!)
 * - Faster Right-Column battalions with active Ranged Shooters & Armored Lane Chargers!
 */
function buildSplitCausewayDefinition(
  stageIdx: number,
  hpScale: number,
  enemyBaseHp: number,
  enemyBaseSpeed: number,
  coinBase: number,
  bruteName: string,
  bruteMaxHp: number,
  bruteSpeed: number,
  bruteDamage: number,
  bruteCoins: number
): SplitCausewayDefinition {
  const d = DIFFICULTY_MULTIPLIER_V6;
  const siegeColumnSpan = Math.round((352 + (stageIdx - 1) * 9) * 1.30);
  const baseMarchSpeed = Math.min(6.45, Math.max(5.55, enemyBaseSpeed * 1.92 + stageIdx * 0.09));
  const marchSpeed = baseMarchSpeed * 1.30;

  // Earned incremental tactical progression across all 28 Left-Lane Ordnance Nodes
  const rewardPattern: ReadonlyArray<SplitNodeReward> = [
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'WEAPON', weaponTier: 2 },
    { kind: 'GATE', operator: 'MUL', value: 1.4 },
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'WEAPON', weaponTier: 3 },
    { kind: 'COINS', coins: Math.round(80 * hpScale) },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'GATE', operator: 'MUL', value: 1.4 },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'WEAPON', weaponTier: 4 },
    { kind: 'COINS', coins: Math.round(135 * hpScale) },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'GATE', operator: 'MUL', value: 1.5 },
    { kind: 'GATE', operator: 'ADD', value: 4 },
    { kind: 'WEAPON', weaponTier: 5 },
    { kind: 'COINS', coins: Math.round(195 * hpScale) },
    { kind: 'GATE', operator: 'MUL', value: 1.5 },
    { kind: 'GATE', operator: 'ADD', value: 4 },
    { kind: 'GATE', operator: 'MUL', value: 1.5 },
    { kind: 'COINS', coins: Math.round(260 * hpScale) },
    { kind: 'GATE', operator: 'ADD', value: 5 },
    { kind: 'GATE', operator: 'MUL', value: 1.5 },
    { kind: 'GATE', operator: 'ADD', value: 5 },
    { kind: 'COINS', coins: Math.round(330 * hpScale) },
    { kind: 'GATE', operator: 'MUL', value: 2 },
    { kind: 'GATE', operator: 'ADD', value: 6 },
    { kind: 'GATE', operator: 'MUL', value: 2 },
  ];

  // Calibrated to v8.2 weapon DPS curve so every node demands sharp left/right straddling & timing!
  const baseQueueHps = [
    18, 34, 62, 108, 175, 265, 380, 535, 740, 1010, 1360, 1820, 2400, 3150,
    4080, 5250, 6700, 8450, 10600, 13200, 16300, 20000, 24400, 29600, 35800, 43200, 52000, 62500,
  ];

  const powerUpEarnFactor = 1.65;
  const leftQueue: SplitBarrelNodeDefinition[] = [];
  for (let i = 0; i < rewardPattern.length; i++) {
    const stageFactor = i === 0 ? Math.pow(hpScale, 0.62) : Math.pow(hpScale, 0.88);
    const barrelHp = Math.max(
      42,
      Math.round(baseQueueHps[i] * d * stageFactor * powerUpEarnFactor)
    );
    leftQueue.push({
      barrelHp,
      reward: rewardPattern[i],
    });
  }

  // v8.8.0 High-Stakes Right-Lane Mega-Jackpot Vault Queue (+15 / x2.0 / +30 / +50 / Lv4-5 Weapons / Mega Coins)
  const rightJackpotPattern: ReadonlyArray<{ hp: number; reward: SplitNodeReward }> = [
    { hp: 820, reward: { kind: 'GATE', operator: 'ADD', value: 15 } },
    { hp: 1950, reward: { kind: 'GATE', operator: 'MUL', value: 2 } },
    { hp: 3400, reward: { kind: 'WEAPON', weaponTier: 4 } },
    { hp: 5600, reward: { kind: 'GATE', operator: 'ADD', value: 30 } },
    { hp: 8500, reward: { kind: 'COINS', coins: Math.round(480 * hpScale) } },
    { hp: 12200, reward: { kind: 'WEAPON', weaponTier: 5 } },
    { hp: 16800, reward: { kind: 'GATE', operator: 'ADD', value: 50 } },
    { hp: 23500, reward: { kind: 'GATE', operator: 'MUL', value: 2.5 } },
    { hp: 33000, reward: { kind: 'COINS', coins: Math.round(980 * hpScale) } },
    { hp: 46000, reward: { kind: 'GATE', operator: 'ADD', value: 50 } },
    { hp: 64000, reward: { kind: 'GATE', operator: 'MUL', value: 3 } },
    { hp: 88000, reward: { kind: 'COINS', coins: Math.round(1850 * hpScale) } },
  ];
  const rightQueue: SplitBarrelNodeDefinition[] = rightJackpotPattern.map((entry) => ({
    barrelHp: Math.max(450, Math.round(entry.hp * Math.pow(hpScale, 0.85))),
    reward: entry.reward,
  }));

  // 32 Escalating Right-Lane Echelons: sparse opening scouts -> rhythmic variance -> long streaming siege columns!
  const rightEchelons: SplitHordeEchelonDefinition[] = [];
  let cursorZ = 22.0;
  const totalEchelons = 32;
  const rhythmCurve = [0.78, 1.08, 0.86, 1.24] as const;
  for (let e = 0; e < totalEchelons; e++) {
    const progress = e / (totalEchelons - 1);
    const rhythm = rhythmCurve[e % 4];
    let rank: EnemyVisualRank = 1;
    if (e === 0 || (e >= 3 && e % 4 === 3 && e < 29)) {
      rank = 0; // Fast Horned Volt-Trim Vanguard Raiders
    } else if (e === 2 || (e >= 6 && e % 4 === 2) || e >= 29) {
      rank = 2; // Towering 1.65x Horned Ironclad Enforcers (Armored Chargers on Hard/Nightmare)
    }

    const baseCols =
      rank === 2
        ? e < 8
          ? 4
          : 6
        : e === 0
          ? 3
          : e <= 4
            ? 4
            : e <= 14
              ? 6
              : 7;
    const baseRows =
      rank === 2
        ? e < 8
          ? 2
          : 3
        : Math.max(2, Math.min(7, Math.round((2.4 + progress * 4.2) * rhythm)));
    const rowSpacingZ =
      rank === 2
        ? 1.48
        : Number((1.58 - progress * 0.30).toFixed(2));
    const echelonGrowth = 1 + Math.pow(progress, 1.38) * 2.55;
    const rankHpMul =
      rank === 2 ? 2.45 : rank === 0 ? (e === 0 ? 0.65 : 0.88) : 1.0;
    const hpPerUnit = Math.max(
      12,
      Math.round(enemyBaseHp * d * 1.18 * echelonGrowth * rankHpMul)
    );
    const unitSpeed =
      rank === 2 ? marchSpeed * 0.98 : rank === 0 ? marchSpeed * 1.12 : marchSpeed;
    const coinPerKill =
      rank === 2
        ? Math.round((coinBase + 2) * 3.0)
        : Math.max(3, coinBase + Math.floor(progress * 4));

    rightEchelons.push({
      startZ: Number(cursorZ.toFixed(1)),
      rows: baseRows,
      cols: baseCols,
      rank,
      hpPerUnit,
      speed: Number(unitSpeed.toFixed(2)),
      coinPerKill,
      rowSpacingZ,
      shooterRatio: rank === 2 ? 0 : 0.28,
      chargerRatio: rank === 2 ? 0.62 : 0,
    });

    const depthSpan = baseRows * rowSpacingZ;
    const gapZ = e <= 2 ? 10.2 : 8.8 + (stageIdx - 1) * 0.18;
    cursorZ += depthSpan + gapZ;
  }

  const effectiveSiegeSpan = Math.max(siegeColumnSpan, Math.round(cursorZ * 0.92));

  const fastBruteSpeed = Math.min(4.75, Math.max(3.95, bruteSpeed * 1.72)) * 1.30;
  const goliathSpawns: MidBridgeBruteDefinition[] = [
    {
      z: -Math.round(effectiveSiegeSpan * 0.34),
      name: `${bruteName} Alpha`,
      maxHp: Math.round(bruteMaxHp * 0.30),
      speed: Number(fastBruteSpeed.toFixed(2)),
      clubDamage: Math.max(10, bruteDamage),
      coinReward: Math.round(bruteCoins * 0.8),
    },
    {
      z: -Math.round(effectiveSiegeSpan * 0.64),
      name: bruteName,
      maxHp: Math.round(bruteMaxHp * 0.50),
      speed: Number(Math.min(6.25, fastBruteSpeed + 0.22).toFixed(2)),
      clubDamage: bruteDamage + 1,
      coinReward: bruteCoins,
    },
    {
      z: -Math.round(effectiveSiegeSpan * 0.88),
      name: `${bruteName} Prime`,
      maxHp: Math.round(bruteMaxHp * 0.72),
      speed: Number(Math.min(6.45, fastBruteSpeed + 0.40).toFixed(2)),
      clubDamage: bruteDamage + 3,
      coinReward: Math.round(bruteCoins * 1.25),
    },
  ];

  return {
    siegeColumnSpan: effectiveSiegeSpan,
    marchSpeed: Number(marchSpeed.toFixed(2)),
    dividerStartZ: 7.4,
    dividerLength: 108,
    leftQueue,
    rightQueue,
    rightEchelons,
    goliathSpawns,
  };
}

/**
 * Builds a 400%-length (`1,120m..1,368m`) 4-Act Midnight Storm Viaduct Sector
 * with v8.2 Dilemma & Trap Gates, 2-Lane Spiked Barrel Gauntlets, Ranged Shooters & Armored Chargers,
 * while strictly preserving v7.4 `>= 42m` gate-to-wave clearance!
 */
function buildMarathonSector(seed: MarathonSectorSeed): StageDefinition {
  const d = DIFFICULTY_MULTIPLIER_V6;
  const actSpan = Math.max(380, Math.round(seed.baseSpan * 1.36));
  const trackLength = Math.round(actSpan * BOARD_LENGTH_MULTIPLIER_V6) + 38;

  const supplyDrums: SupplyDrumDefinition[] = [];
  const gatePairs: GatePairDefinition[] = [];
  const tireStacks: TireStackDefinition[] = [];
  const enemyWaves: EnemyWaveDefinition[] = [];

  const offCenterCycle: ReadonlyArray<'LEFT' | 'RIGHT'> = ['LEFT', 'RIGHT'];
  const laneCycle: ReadonlyArray<'LEFT' | 'CENTER' | 'RIGHT'> = ['LEFT', 'RIGHT', 'CENTER', 'LEFT'];

  for (let act = 0; act < 4; act++) {
    const actBaseZ = -act * actSpan;
    const actMul = 1 + act * 0.48;
    const s = seed.hpScale * d * actMul;
    const k = seed.gateK * d * (1 + act * 0.36);

    const earlyWeapon = Math.min(
      5,
      2 + Math.floor((seed.stageNumber - 1) / 3) + Math.floor(act / 2)
    ) as WeaponTierId;
    const midWeapon = Math.min(5, earlyWeapon + 1) as WeaponTierId;
    const lateWeapon = Math.min(5, midWeapon + (act >= 1 ? 1 : 0)) as WeaponTierId;

    // 3 V-Trio Rolling Barrel Formations + 3 Two-Lane Spiked Rolling Gauntlets per Act
    // (15 rolling barrels/Act = 60 rolling barrels total in strictly monotonic -Z order!)
    // Preserves v7.4 >= 42m gate-to-wave clearance untouched.
    const shieldLeftFirst = (seed.stageNumber + act) % 2 === 0;
    const wave1ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['LEFT', 'RIGHT'] : ['CENTER', 'LEFT'];
    const gate2ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['CENTER', 'RIGHT'] : ['LEFT', 'RIGHT'];
    const wave2ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['RIGHT', 'CENTER'] : ['RIGHT', 'LEFT'];

    if (act === 0) {
      supplyDrums.push(
        // Opening V-trio: fresh 1-girl starter can focus one flank (+1) while dodging center Spiked Hazard Drum!
        ...drumV3(
          actBaseZ - 18.0,
          12 * Math.pow(seed.hpScale, 0.65),
          68 * s,
          13 * Math.pow(seed.hpScale, 0.65),
          { type: 'RECRUIT', val: 1 },
          { type: 'COINS', val: 12, isHazard: true },
          { type: 'RECRUIT', val: 1 },
          3.0
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.115),
          22 * Math.pow(seed.hpScale, 0.78),
          170 * s,
          24 * Math.pow(seed.hpScale, 0.78),
          { type: 'RECRUIT', val: 1 },
          { type: 'COINS', val: Math.round(52 + seed.stageNumber * 18) },
          { type: 'WEAPON', val: earlyWeapon },
          3.45
        ),
        // 2-Lane Rolling Gauntlet ahead of Wave 1 (0.310): Spiked Hazard + Recruit!
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.268),
          wave1ShieldLanes[0],
          wave1ShieldLanes[1],
          92 * s,
          22 * s,
          { type: 'COINS', val: 15, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          3.85
        ),
        // 2-Lane Rolling Gauntlet ahead of Gate 2 (0.468): Spiked Hazard + Coin Cache!
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.432),
          gate2ShieldLanes[0],
          gate2ShieldLanes[1],
          118 * s,
          78 * s,
          { type: 'COINS', val: 18, isHazard: true },
          { type: 'COINS', val: Math.round(64 + seed.stageNumber * 20) },
          4.05
        ),
        // 2-Lane Rolling Gauntlet ahead of Wave 2 (0.585): Recruit + Spiked Hazard!
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.545),
          wave2ShieldLanes[0],
          wave2ShieldLanes[1],
          90 * s,
          136 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: 20, isHazard: true },
          4.15
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.795),
          155 * s,
          130 * s,
          145 * s,
          { type: 'COINS', val: Math.round(85 + seed.stageNumber * 28) },
          { type: 'RECRUIT', val: 2 },
          { type: 'WEAPON', val: midWeapon },
          3.85
        )
      );
    } else {
      supplyDrums.push(
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.065),
          115 * s,
          185 * s,
          120 * s,
          { type: 'WEAPON', val: earlyWeapon },
          { type: 'COINS', val: 24, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          3.65
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.125),
          118 * s,
          245 * s,
          132 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: Math.round((52 + seed.stageNumber * 18) * (1 + act * 0.35)) },
          { type: 'WEAPON', val: midWeapon },
          3.8
        ),
        // 2-Lane Rolling Gauntlet ahead of Wave 1 (0.310)
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.268),
          wave1ShieldLanes[0],
          wave1ShieldLanes[1],
          175 * s,
          142 * s,
          { type: 'COINS', val: 25, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          4.15
        ),
        // 2-Lane Double-Hazard / High-Stakes Gauntlet ahead of Gate 2 (0.468)
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.432),
          gate2ShieldLanes[0],
          gate2ShieldLanes[1],
          195 * s,
          act >= 2 ? 215 * s : 165 * s,
          { type: 'COINS', val: 28, isHazard: true },
          act >= 2
            ? { type: 'COINS', val: 28, isHazard: true }
            : { type: 'RECRUIT', val: 2 },
          4.35
        ),
        // 2-Lane Rolling Gauntlet ahead of Wave 2 (0.585)
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.545),
          wave2ShieldLanes[0],
          wave2ShieldLanes[1],
          178 * s,
          225 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: 30, isHazard: true },
          4.45
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.795),
          165 * s,
          135 * s,
          175 * s,
          { type: 'COINS', val: Math.round((88 + seed.stageNumber * 28) * (1 + act * 0.4)) },
          { type: 'RECRUIT', val: act >= 3 ? 3 : 2 },
          { type: 'WEAPON', val: lateWeapon },
          4.05
        )
      );
    }

    // 3 Dilemma & Trap Holo-Gate Pairs per Act (12 Gate Pairs total, >= 42m away from all waves!)
    // - Act 0 Gate 1: Full-span red shootable MUL (X0.70) requiring sustained focus-fire to rescue above X1.0!
    // - Acts 1-3 Gate 1: Locked Red ÷2 Trap vs. Tough Shootable MUL (X0.30)!
    // - All Acts Gate 2: Locked Red Penalty (-7..-16) vs. Shootable Negative ADD (-4..-8) — neither side is free!
    // - All Acts Gate 3: Locked Red ÷2 Trap vs. Tough Shootable MUL (X0.40)!
    const startFrac = Math.max(
      0.40,
      Number((0.70 - (seed.stageNumber - 1) * 0.015).toFixed(2))
    );
    const lockedPenalty = 7 + Math.floor(seed.stageNumber * 0.6) + act * 2;
    const shootableStartNeg = -(4 + act + Math.floor((seed.stageNumber - 1) / 3));
    const swapSides = (seed.stageNumber + act) % 2 === 0;

    const gate1Pair: GatePairDefinition =
      act === 0
        ? {
            z: actBaseZ - Math.round(actSpan * 0.195),
            left: null,
            right: null,
            full: shootMulGate(startFrac, 5.5 * k),
          }
        : {
            z: actBaseZ - Math.round(actSpan * 0.195),
            left: swapSides ? lockedDivGate(2) : shootMulGate(0.30, 16.5 * k),
            right: swapSides ? shootMulGate(0.30, 16.5 * k) : lockedDivGate(2),
          };

    const gate2Cost = (act === 0 ? 13 : 18.5) * k;
    gatePairs.push(
      gate1Pair,
      {
        z: actBaseZ - Math.round(actSpan * 0.468),
        left: swapSides
          ? lockedPenaltyAddGate(lockedPenalty)
          : addGate(shootableStartNeg, gate2Cost),
        right: swapSides
          ? addGate(shootableStartNeg, gate2Cost)
          : lockedPenaltyAddGate(lockedPenalty),
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.865),
        left: swapSides ? shootMulGate(0.50, 15 * k) : lockedDivGate(2),
        right: swapSides ? lockedDivGate(2) : shootMulGate(0.50, 15 * k),
      }
    );

    // 2 Three-Lane Modular Hex-Chevron Blast Barricades per Act (8 Walls = 24 Barricades total!)
    const wLaneA =
      act === 0
        ? offCenterCycle[seed.stageNumber % 2]
        : laneCycle[(seed.stageNumber + act) % 4];
    const wLaneB = laneCycle[(seed.stageNumber + act + 1) % 4];
    const wallHpA = (act === 0 ? 70 : 255) * s;
    const wallHpB = (act === 0 ? 130 : 355) * s;

    tireStacks.push(
      ...tireWall3(
        actBaseZ - Math.round(actSpan * 0.390),
        wLaneA === 'LEFT' ? wallHpA : wallHpA * 1.48,
        wLaneA === 'CENTER' ? wallHpA : wallHpA * 1.52,
        wLaneA === 'RIGHT' ? wallHpA : wallHpA * 1.48,
        wLaneA,
        midWeapon,
        Math.round((95 + seed.stageNumber * 28) * (1 + act * 0.3))
      ),
      ...tireWall3(
        actBaseZ - Math.round(actSpan * 0.665),
        wLaneB === 'LEFT' ? wallHpB : wallHpB * 1.28,
        wLaneB === 'CENTER' ? wallHpB : wallHpB * 1.32,
        wLaneB === 'RIGHT' ? wallHpB : wallHpB * 1.28,
        wLaneB,
        lateWeapon,
        Math.round((135 + seed.stageNumber * 38) * (1 + act * 0.35))
      )
    );

    // 16 Open-Road Escalating Waves per Sector (sparse opening scouts -> rhythmic ebb & flow -> massive long tidal rivers!):
    // Strictly >= 42m clear of every GatePair and cleanly bounded ahead of trailing Tire Walls & Mid-Bridge Brutes!
    // Cycles all 5 formations: WEDGE_BLITZ, SHIELD_PHALANX, PINCER_FLANK, FIRING_SQUAD, HORDE_TIDAL_WAVE!
    const waveSpeed = Math.min(4.25, seed.enemyBaseSpeed + act * 0.16);
    const waveActMul = 1 + act * 0.44;
    const waveHp = seed.enemyBaseHp * d * waveActMul;
    const stageExtraUnits = Math.floor((seed.stageNumber - 1) * 1.4);
    const stageHeavyExtra = Math.floor(seed.stageNumber / 2);

    const actBaseCounts: readonly [number, number, number, number][] = [
      [14, 28, 20, 48],  // Act 0: sparse scouts -> skirmish -> quick dip -> Act 0 surge
      [32, 64, 44, 88],  // Act 1: brisk vanguard -> deep phalanx -> flank breather -> Act 1 river
      [52, 96, 68, 118], // Act 2: dual-flank stream -> big phalanx -> agile dip -> Act 2 tidal wave
      [76, 122, 92, 144], // Act 3: heavy assault -> huge column -> flank push -> colossal Act 3 finale
    ];
    const [b1, b2, b3, b4] = actBaseCounts[act];
    const w1Count = Math.min(144, b1 + Math.floor(stageExtraUnits * 0.6));
    const w2Count = Math.min(144, b2 + stageExtraUnits);
    const w3Count = Math.min(144, b3 + Math.floor(stageExtraUnits * 0.8));
    const w4Count = Math.min(144, b4 + stageExtraUnits);

    enemyWaves.push(
      {
        z: actBaseZ - Math.round(actSpan * 0.310),
        lane: 'CENTER',
        formation: act === 2 ? 'PINCER_FLANK' : 'WEDGE_BLITZ',
        count: w1Count,
        hpPerEnemy: Math.max(11, Math.round(waveHp * (act === 0 ? 0.54 : act === 1 ? 0.82 : act === 2 ? 0.88 : 0.96))),
        heavyCount: Math.min(Math.floor(w1Count * 0.24), (act === 0 ? 3 : 7) + stageHeavyExtra + act * 3),
        vanguardRatio: 0.44,
        speed: Number((waveSpeed + 0.14).toFixed(2)),
        coinPerKill: seed.coinBase + act,
        shooterCount: Math.min(Math.floor(w1Count * 0.35), 4 + act * 4),
        chargerCount: 2 + act,
        maxDepthMeters: 26,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.582),
        lane: 'CENTER',
        formation: 'SHIELD_PHALANX',
        count: w2Count,
        hpPerEnemy: Math.max(15, Math.round(waveHp * (act === 0 ? 0.72 : act === 1 ? 0.92 : act === 2 ? 0.98 : 1.05))),
        heavyCount: Math.min(Math.floor(w2Count * 0.28), 6 + stageHeavyExtra + act * 4),
        vanguardRatio: 0.32,
        speed: Number((waveSpeed + 0.08).toFixed(2)),
        coinPerKill: seed.coinBase + act + 1,
        shooterCount: Math.min(Math.floor(w2Count * 0.35), 8 + act * 4),
        chargerCount: 3 + act,
        maxDepthMeters: act === 1 ? 20 : 26,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.745),
        lane: 'CENTER',
        formation: act === 0 ? 'PINCER_FLANK' : 'FIRING_SQUAD',
        count: w3Count,
        hpPerEnemy: Math.max(18, Math.round(waveHp * (act === 0 ? 0.84 : act === 1 ? 1.00 : act === 2 ? 1.04 : 1.10))),
        heavyCount: Math.min(Math.floor(w3Count * 0.26), 6 + stageHeavyExtra + act * 4),
        vanguardRatio: 0.34,
        speed: Number((waveSpeed + 0.20).toFixed(2)),
        coinPerKill: seed.coinBase + act + 2,
        shooterCount: Math.min(Math.floor(w3Count * 0.38), (act === 0 ? 6 : 14) + act * 4),
        chargerCount: 3 + act,
        maxDepthMeters: 32,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.978),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: w4Count,
        hpPerEnemy: Math.max(21, Math.round(waveHp * (act === 0 ? 0.96 : act === 1 ? 1.12 : act === 2 ? 1.16 : 1.22))),
        heavyCount: Math.min(Math.floor(w4Count * 0.26), 10 + stageHeavyExtra + act * 4),
        vanguardRatio: 0.30,
        speed: Number((waveSpeed + 0.24).toFixed(2)),
        coinPerKill: seed.coinBase + act + 3,
        shooterCount: Math.min(Math.floor(w4Count * 0.35), 12 + act * 4),
        chargerCount: 4 + act,
        maxDepthMeters: act >= 2 ? 38 : 30,
      }
    );
  }

  const primaryBrute: MidBridgeBruteDefinition = {
    z: -Math.round(actSpan * 1.625),
    name: seed.bruteName,
    maxHp: seed.bruteMaxHp,
    speed: seed.bruteSpeed,
    clubDamage: seed.bruteDamage,
    coinReward: seed.bruteCoins,
  };

  const midBrutes: MidBridgeBruteDefinition[] = [
    {
      z: -Math.round(actSpan * 0.625),
      name: `${seed.bruteName} Vanguard`,
      maxHp: Math.round(seed.bruteMaxHp * 0.43),
      speed: Math.max(2.35, seed.bruteSpeed - 0.05),
      clubDamage: Math.max(8, seed.bruteDamage - 1),
      coinReward: Math.round(seed.bruteCoins * 0.75),
    },
    primaryBrute,
    {
      z: -Math.round(actSpan * 3.625),
      name: `${seed.bruteName} Warden`,
      maxHp: Math.round(seed.bruteMaxHp * 1.30),
      speed: Math.min(3.25, seed.bruteSpeed + 0.18),
      clubDamage: seed.bruteDamage + 2,
      coinReward: Math.round(seed.bruteCoins * 1.3),
    },
  ];

  const splitCauseway =
    seed.boardLayout === 'SPLIT_CAUSEWAY'
      ? buildSplitCausewayDefinition(
          seed.stageNumber,
          seed.hpScale,
          seed.enemyBaseHp,
          seed.enemyBaseSpeed,
          seed.coinBase,
          seed.bruteName,
          seed.bruteMaxHp,
          seed.bruteSpeed,
          seed.bruteDamage,
          seed.bruteCoins
        )
      : undefined;

  return {
    stageNumber: seed.stageNumber,
    title: seed.title,
    boardLayout: seed.boardLayout,
    trackLength,
    supplyDrums,
    gatePairs,
    tireStacks,
    enemyWaves,
    midBrute: primaryBrute,
    midBrutes,
    splitCauseway,
    boss: seed.boss,
  };
}

/**
 * Applies the selected Hub Difficulty Tier (`NORMAL` / `HARD` / `NIGHTMARE`) cleanly
 * across Standard Bridge, Split Causeway, and Endless StageDefinitions!
 *
 * v8.5 Swarm Overhaul:
 * - `NORMAL`: Huge squishier swarms (+55% count, ~40% lower HP), zero wave shooters/heavies/chargers,
 *   1 mid-bridge Brute checkpoint (-20% HP, no flank ambush), ~18% softer drums/gates/barricades,
 *   and -20% Final Boss HP across all 3 modes.
 * - `HARD` & `NIGHTMARE`: Full tactical challenge tiers with ranged shooters, Heavy Juggernauts,
 *   Armored Lane Chargers, and all 3 Mid-Bridge Brutes on a smooth escalating curve.
 */
export function applyDifficultyToStage(
  stage: StageDefinition,
  difficulty: DifficultyTier
): StageDefinition {
  const prof = getDifficultyProfile(difficulty);
  const isNormal = prof.id === 'NORMAL';
  const isStandardMarathon =
    isNormal && stage.boardLayout === 'STANDARD_BRIDGE' && stage.enemyWaves.length >= 16;

  const scaleGate = (g: GateDefinition | null | undefined): GateDefinition | null | undefined => {
    if (!g) return g;
    if (g.isLocked) return g;
    return {
      ...g,
      damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * prof.gateCostMult)),
    };
  };

  // On Normal, replace punitive Locked traps with true Risk/Reward Blue vs Shootable Gate choices
  const transformNormalGateSide = (
    g: GateDefinition | null | undefined,
    actIdx: number
  ): GateDefinition | null | undefined => {
    if (!g) return g;
    if (g.isLocked) {
      return {
        operator: 'ADD',
        initialValue: 3 + actIdx * 2,
        damagePerIncrement: 10,
        isLocked: true,
      };
    }
    if (g.operator === 'MUL') {
      return {
        operator: 'MUL',
        initialValue: Math.max(0.55, g.initialValue),
        damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * prof.gateCostMult * 0.78)),
        isLocked: false,
      };
    }
    return {
      operator: 'ADD',
      initialValue: g.initialValue < 0 ? Math.max(-3 - actIdx, g.initialValue) : g.initialValue,
      damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * prof.gateCostMult * 0.80)),
      isLocked: false,
    };
  };

  const scaleBrute = (b: MidBridgeBruteDefinition): MidBridgeBruteDefinition => ({
    ...b,
    maxHp: Math.max(500, Math.round(b.maxHp * prof.bossHpMult)),
    speed: Number((b.speed * prof.enemySpeedMult).toFixed(2)),
    clubDamage: Math.max(
      6,
      Math.min(
        22,
        Math.round(
          b.clubDamage *
            (prof.id === 'NORMAL' ? 0.85 : 0.95 + prof.bossTempoMult * 0.2)
        )
      )
    ),
  });

  if (isStandardMarathon) {
    const sNum = stage.stageNumber;
    const trackLen = 540 + (sNum - 1) * 16;
    const zScale = trackLen / 540;
    const zAt = (meters: number): number => -Math.round(meters * zScale);
    const stageMul = Math.max(1, 1 + (sNum - 1) * 0.14);
    const gateScale = Math.max(1, 1 + (sNum - 1) * 0.12);
    const baseEnemyHp = Math.max(5, Math.round((stage.enemyWaves[0]?.hpPerEnemy ?? 11) * prof.enemyHpMult));
    const baseEnemySpeed = Number(((stage.enemyWaves[0]?.speed ?? 3.1) * prof.enemySpeedMult).toFixed(2));
    const baseCoin = stage.enemyWaves[0]?.coinPerKill ?? 3;
    const baseBrute =
      stage.midBrute ??
      stage.midBrutes?.[Math.floor((stage.midBrutes.length || 1) / 2)] ??
      stage.midBrutes?.[0];
    const bruteHpEach = baseBrute
      ? Math.max(500, Math.round(baseBrute.maxHp * 0.44))
      : Math.round(4900 * stageMul);
    const bruteSpeed = baseBrute
      ? Number((baseBrute.speed * prof.enemySpeedMult).toFixed(2))
      : 2.3;
    const bruteClubDmg = baseBrute
      ? Math.max(6, Math.min(18, Math.round(baseBrute.clubDamage * 0.78)))
      : 8;
    const bruteCoinsEach = baseBrute ? Math.round(baseBrute.coinReward * 0.65) : 180;
    const bruteZ = zAt(262); // ~48.5% checkpoint — Twin Giant Brutes side-by-side!
    const twinBrutes: MidBridgeBruteDefinition[] = [
      {
        z: bruteZ,
        name: baseBrute?.name ?? 'Siege Goliath',
        maxHp: bruteHpEach,
        speed: bruteSpeed,
        clubDamage: bruteClubDmg,
        coinReward: bruteCoinsEach,
        initialX: -2.25,
        startAttackDelay: 0.35,
      },
      {
        z: bruteZ,
        name: baseBrute?.name ?? 'Siege Goliath',
        maxHp: bruteHpEach,
        speed: bruteSpeed,
        clubDamage: bruteClubDmg,
        coinReward: bruteCoinsEach,
        initialX: 2.25,
        startAttackDelay: 1.15,
      },
    ];

    const lateWallWeapon: WeaponTierId = sNum >= 3 ? 5 : 4;
    const normalGates: GatePairDefinition[] = [
      // Beat 1 (~00:00-00:05): Unobstructed opening full-span -8 surge gate (zero decay -> rockets to +12..+22!)
      {
        z: zAt(38),
        left: null,
        right: null,
        full: {
          operator: 'ADD',
          initialValue: -8,
          damagePerIncrement: Math.max(1.2, Number((1.25 * gateScale).toFixed(2))),
          isLocked: false,
        },
      },
      // Beat 4 (~00:17): 3-Lane Arcade Gate Row (+1 | -18 | -12)
      {
        z: zAt(188),
        left: {
          operator: 'ADD',
          initialValue: 1,
          damagePerIncrement: Math.max(6.5, Number((8.5 * gateScale).toFixed(2))),
          isLocked: false,
        },
        center: {
          operator: 'ADD',
          initialValue: -18,
          damagePerIncrement: Math.max(5.0, Number((6.2 * gateScale).toFixed(2))),
          isLocked: false,
        },
        right: {
          operator: 'ADD',
          initialValue: -12,
          damagePerIncrement: Math.max(5.0, Number((6.2 * gateScale).toFixed(2))),
          isLocked: false,
        },
      },
      // Beat 7 (~00:48): Full-span dramatic red X0.10 rescue multiplier gate waiting right behind Twin Brutes!
      {
        z: zAt(302),
        left: null,
        right: null,
        full: {
          operator: 'MUL',
          initialValue: 0.1,
          damagePerIncrement: Math.max(16.0, Number((20.0 * gateScale).toFixed(2))),
          isLocked: false,
        },
      },
      // Beat 9 (~01:02): Risk/Reward Blue vs Shootable Multiplier Split Gate
      {
        z: zAt(396),
        left: {
          operator: 'ADD',
          initialValue: 5,
          damagePerIncrement: 10,
          isLocked: true,
        },
        right: {
          operator: 'MUL',
          initialValue: 0.55,
          damagePerIncrement: Math.max(14.0, Number((18.0 * gateScale).toFixed(2))),
          isLocked: false,
        },
      },
      // Beat 10 (~01:09): Final 3-Lane Gate Row (+3 locked | -14 | +2)
      {
        z: zAt(462),
        left: {
          operator: 'ADD',
          initialValue: 3,
          damagePerIncrement: 10,
          isLocked: true,
        },
        center: {
          operator: 'ADD',
          initialValue: -14,
          damagePerIncrement: Math.max(7.5, Number((9.0 * gateScale).toFixed(2))),
          isLocked: false,
        },
        right: {
          operator: 'ADD',
          initialValue: 2,
          damagePerIncrement: Math.max(9.0, Number((11.0 * gateScale).toFixed(2))),
          isLocked: false,
        },
      },
    ];

    const normalTires: TireStackDefinition[] = [
      // Beat 3: 3-lane barricade wall with center golden Weapon Tier 2 pickup
      ...tireWall3(
        zAt(102),
        Math.round(92 * stageMul),
        Math.round(58 * stageMul),
        Math.round(92 * stageMul),
        'CENTER',
        2,
        Math.round(90 * stageMul)
      ),
      // Beat 9: Late 3-lane barricade wall with center Weapon Tier 4/5 pickup
      ...tireWall3(
        zAt(416),
        Math.round(230 * stageMul),
        Math.round(165 * stageMul),
        Math.round(230 * stageMul),
        'CENTER',
        lateWallWeapon,
        Math.round(150 * stageMul)
      ),
    ];

    const normalDrums: SupplyDrumDefinition[] = [
      // Beat 2: Soft center recruit barrel right behind opening scout horde
      {
        z: zAt(76),
        lane: 'CENTER',
        hp: Math.max(12, Math.round(18 * stageMul)),
        rewardType: 'RECRUIT',
        rewardValue: 2,
        rollSpeed: 2.35,
        isHazard: false,
      },
      // Beat 4: 3-lane weapon-topped rolling barrels ahead of Wave 2
      ...drumV3(
        zAt(132),
        Math.round(62 * stageMul),
        Math.round(46 * stageMul),
        Math.round(68 * stageMul),
        { type: 'COINS', val: Math.round(65 * stageMul) },
        { type: 'RECRUIT', val: 2 },
        { type: 'WEAPON', val: 3 },
        3.15
      ),
      // Beat 5: 2-lane barrels ahead of Twin Brutes
      ...rollingShieldPair(
        zAt(232),
        'LEFT',
        'RIGHT',
        Math.round(96 * stageMul),
        Math.round(86 * stageMul),
        { type: 'COINS', val: Math.round(40 * stageMul), isHazard: true },
        { type: 'COINS', val: Math.round(95 * stageMul) },
        3.45
      ),
      // Beat 8: 3 Giant Rolling Barrels plowing straight through colossal Wave 4 horde!
      ...drumV3(
        zAt(354),
        Math.round(118 * stageMul),
        Math.round(96 * stageMul),
        Math.round(126 * stageMul),
        { type: 'COINS', val: Math.round(115 * stageMul) },
        { type: 'WEAPON', val: 4 },
        { type: 'COINS', val: Math.round(50 * stageMul), isHazard: true },
        4.0
      ),
      // Beat 10a: Pre-climax 3-lane barrels with Tier 5 Plasma weapon
      ...drumV3(
        zAt(472),
        Math.round(135 * stageMul),
        Math.round(115 * stageMul),
        Math.round(145 * stageMul),
        { type: 'COINS', val: Math.round(130 * stageMul) },
        { type: 'WEAPON', val: 5 },
        { type: 'COINS', val: Math.round(55 * stageMul), isHazard: true },
        3.65
      ),
      // Beat 10b: 3 Finale Giant Rolling Barrels plowing straight through Climax Wave 6!
      ...drumV3(
        zAt(506),
        Math.round(148 * stageMul),
        Math.round(128 * stageMul),
        Math.round(148 * stageMul),
        { type: 'COINS', val: Math.round(145 * stageMul) },
        { type: 'RECRUIT', val: 3 },
        { type: 'COINS', val: Math.round(60 * stageMul), isHazard: true },
        4.2
      ),
    ];

    const climaxCount = Math.min(224, 218 + Math.min(6, sNum - 1));
    const normalWaves: EnemyWaveDefinition[] = [
      // Wave 1: Crisp opening scout pack right after the -8 surge gate
      {
        z: zAt(62),
        lane: 'CENTER',
        formation: 'WEDGE_BLITZ',
        count: 18,
        hpPerEnemy: Math.max(5, Math.round(baseEnemyHp * 0.85)),
        heavyCount: 0,
        vanguardRatio: 0.45,
        speed: Number((baseEnemySpeed * 0.96).toFixed(2)),
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 16,
        explosiveBarrels: 0,
        goldenRunners: 0,
      },
      // Wave 2: Brisk vanguard push ahead of the 3-lane gate row
      {
        z: zAt(156),
        lane: 'CENTER',
        formation: 'WEDGE_BLITZ',
        count: 48,
        hpPerEnemy: Math.max(6, Math.round(baseEnemyHp * 1.05)),
        heavyCount: 0,
        vanguardRatio: 0.42,
        speed: baseEnemySpeed,
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 22,
        explosiveBarrels: 1,
        goldenRunners: 1,
      },
      // Wave 3: Phalanx vanguard right before Twin Giant Brute Duel
      {
        z: zAt(218),
        lane: 'CENTER',
        formation: 'SHIELD_PHALANX',
        count: 68,
        hpPerEnemy: Math.max(7, Math.round(baseEnemyHp * 1.18)),
        heavyCount: 0,
        vanguardRatio: 0.36,
        speed: Number((baseEnemySpeed * 1.03).toFixed(2)),
        coinPerKill: baseCoin + 1,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 24,
        explosiveBarrels: 1,
        goldenRunners: 1,
      },
      // Wave 4: Colossal post-X0.10 tidal horde with 3 rolling barrels plowing straight through!
      {
        z: zAt(336),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: 144,
        hpPerEnemy: Math.max(8, Math.round(baseEnemyHp * 1.32)),
        heavyCount: 0,
        vanguardRatio: 0.32,
        speed: Number((baseEnemySpeed * 1.06).toFixed(2)),
        coinPerKill: baseCoin + 1,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 30,
        explosiveBarrels: 2,
        goldenRunners: 1,
      },
      // Wave 5: Pincer flank wave behind Barricade Wall #2
      {
        z: zAt(436),
        lane: 'CENTER',
        formation: 'PINCER_FLANK',
        count: 96,
        hpPerEnemy: Math.max(9, Math.round(baseEnemyHp * 1.44)),
        heavyCount: 0,
        vanguardRatio: 0.38,
        speed: Number((baseEnemySpeed * 1.08).toFixed(2)),
        coinPerKill: baseCoin + 2,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 24,
        explosiveBarrels: 1,
        goldenRunners: 1,
      },
      // Wave 6: Climax Tidal Horde (218-224 grunts) with 3 finale rolling barrels plowing through!
      {
        z: zAt(490),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: climaxCount,
        hpPerEnemy: Math.max(10, Math.round(baseEnemyHp * 1.56)),
        heavyCount: 0,
        vanguardRatio: 0.28,
        speed: Number((baseEnemySpeed * 1.1).toFixed(2)),
        coinPerKill: baseCoin + 2,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 34,
        explosiveBarrels: 2,
        goldenRunners: 2,
      },
    ];

    return {
      ...stage,
      trackLength: trackLen,
      supplyDrums: normalDrums,
      gatePairs: normalGates,
      tireStacks: normalTires,
      enemyWaves: normalWaves,
      midBrute: twinBrutes[0],
      midBrutes: twinBrutes,
      boss: {
        ...stage.boss,
        maxHp: Math.max(1000, Math.round(stage.boss.maxHp * prof.bossHpMult)),
        advanceSpeed: Number(
          (stage.boss.advanceSpeed * Math.min(1.24, prof.enemySpeedMult)).toFixed(2)
        ),
        salvoInterval: Number(
          Math.max(0.74, stage.boss.salvoInterval / prof.bossTempoMult).toFixed(2)
        ),
        salvoDamage: stage.boss.salvoDamage,
      },
    };
  }

  const effectiveTrackLength = stage.trackLength;

  const scaledPrimaryBrute = stage.midBrute ? scaleBrute(stage.midBrute) : undefined;
  let scaledMidBrutes: MidBridgeBruteDefinition[] | undefined;
  if (stage.midBrutes && stage.midBrutes.length > 0) {
    if (prof.midBruteCount === 1) {
      const centerBrute =
        stage.midBrute ??
        stage.midBrutes[Math.floor(stage.midBrutes.length / 2)] ??
        stage.midBrutes[0];
      scaledMidBrutes = [scaleBrute(centerBrute)];
    } else if (prof.midBruteCount === 2 && stage.midBrutes.length >= 2) {
      const centerBrute =
        stage.midBrute ??
        stage.midBrutes[Math.floor(stage.midBrutes.length / 2)] ??
        stage.midBrutes[0];
      const halfHp = Math.max(500, Math.round(centerBrute.maxHp * 0.44));
      scaledMidBrutes = [
        scaleBrute({ ...centerBrute, maxHp: halfHp, initialX: -2.25, startAttackDelay: 0.35 }),
        scaleBrute({ ...centerBrute, maxHp: halfHp, initialX: 2.25, startAttackDelay: 1.15 }),
      ];
    } else {
      scaledMidBrutes = stage.midBrutes.map(scaleBrute);
    }
  } else if (scaledPrimaryBrute) {
    scaledMidBrutes = [scaledPrimaryBrute];
  }

  const waveUnitCap = prof.enableWaveHeavies ? 192 : 224;

  let scaledSplitCauseway: SplitCausewayDefinition | undefined;
  if (stage.splitCauseway) {
    const sc = stage.splitCauseway;
    const totalEch = Math.max(1, sc.rightEchelons.length);
    const swarmRhythm = [0.76, 1.12, 0.84, 1.28] as const;
    let reflowCursorZ = isNormal ? 34.0 : (sc.rightEchelons[0]?.startZ ?? 22.0);

    const scaledEchelons: SplitHordeEchelonDefinition[] = sc.rightEchelons.map((ech, idx) => {
      if (!prof.enableWaveHeavies) {
        const progress = totalEch > 1 ? idx / (totalEch - 1) : 1;
        const rhythm = swarmRhythm[idx % 4];
        const wasHeavy = ech.rank === 2;
        const normalizedHp = wasHeavy ? ech.hpPerUnit / 2.45 : ech.hpPerUnit;
        const nextCols =
          idx <= 1
            ? 3
            : idx <= 5
              ? 4
              : idx <= 13
                ? 5 + (idx % 2)
                : idx <= 23
                  ? 6 + (idx % 2)
                  : 7 + (idx % 2);
        const nextRows = Math.max(
          2,
          Math.min(11, Math.round((2.6 + progress * 6.8) * rhythm))
        );
        const rowSpacingZ = Number((1.62 - progress * 0.34).toFixed(2));
        const startZ = Number(reflowCursorZ.toFixed(1));
        const gapZ = idx <= 3 ? 10.6 : idx <= 12 ? 9.4 : 8.4;
        reflowCursorZ += nextRows * rowSpacingZ + gapZ;

        return {
          ...ech,
          startZ,
          rank: wasHeavy ? (1 as EnemyVisualRank) : ech.rank,
          cols: nextCols,
          rows: nextRows,
          rowSpacingZ,
          hpPerUnit: Math.max(6, Math.round(normalizedHp * prof.enemyHpMult)),
          speed: Number((ech.speed * (isNormal ? 0.64 : prof.enemySpeedMult)).toFixed(2)),
          coinPerKill: wasHeavy
            ? Math.max(3, Math.round(ech.coinPerKill / 2.4))
            : ech.coinPerKill,
          shooterRatio: 0,
          chargerRatio: 0,
        };
      }
      return {
        ...ech,
        hpPerUnit: Math.max(10, Math.round(ech.hpPerUnit * prof.enemyHpMult)),
        speed: Number((ech.speed * prof.enemySpeedMult).toFixed(2)),
        shooterRatio:
          !prof.enableWaveShooters || ech.rank === 2
            ? 0
            : Number(
                Math.min(
                  0.42,
                  (ech.shooterRatio ?? 0.28) * Math.sqrt(prof.threatCadenceMult)
                ).toFixed(2)
              ),
        chargerRatio:
          prof.enableWaveChargers && ech.rank === 2
            ? Number(
                Math.min(
                  0.85,
                  (ech.chargerRatio ?? 0.62) * Math.sqrt(prof.threatCadenceMult)
                ).toFixed(2)
              )
            : 0,
      };
    });

    const nextSiegeSpan = !prof.enableWaveHeavies
      ? Math.max(sc.siegeColumnSpan, Math.round(reflowCursorZ * 0.92))
      : sc.siegeColumnSpan;
    const normalOpenerBarrelHps = [26, 62, 118] as const;
    const stageMul = Math.max(1, 1 + (stage.stageNumber - 1) * 0.08);

    const normalSplitSpeed = Math.min(
      5.15,
      Number((sc.marchSpeed * 0.64 + (stage.stageNumber - 1) * 0.08).toFixed(2))
    );
    scaledSplitCauseway = {
      ...sc,
      siegeColumnSpan: nextSiegeSpan,
      marchSpeed: isNormal
        ? normalSplitSpeed
        : Number((sc.marchSpeed * prof.enemySpeedMult).toFixed(2)),
      leftQueue: sc.leftQueue.map((node, i) => ({
        ...node,
        barrelHp:
          isNormal && i < 3
            ? Math.round(normalOpenerBarrelHps[i] * stageMul)
            : Math.max(32, Math.round(node.barrelHp * prof.drumHpMult)),
      })),
      rightQueue: sc.rightQueue?.map((node) => ({
        ...node,
        barrelHp: Math.max(320, Math.round(node.barrelHp * prof.drumHpMult)),
      })),
      rightEchelons: scaledEchelons,
      goliathSpawns:
        (isNormal || prof.midBruteCount === 1) && sc.goliathSpawns.length > 0
          ? [
              scaleBrute({
                ...(sc.goliathSpawns[Math.floor(sc.goliathSpawns.length / 2)] ??
                  sc.goliathSpawns[0]),
                z: -Math.round(nextSiegeSpan * 0.56),
              }),
            ]
          : sc.goliathSpawns.map(scaleBrute),
    };
  }

  const baseDrums = stage.supplyDrums;
  const baseGates = stage.gatePairs;
  const baseTires = stage.tireStacks;
  const baseWaves = stage.enemyWaves;

  return {
    ...stage,
    trackLength: effectiveTrackLength,
    supplyDrums: baseDrums.map((dr) => ({
      ...dr,
      hp: Math.max(10, Math.round(dr.hp * prof.drumHpMult)),
      rollSpeed: dr.rollSpeed
        ? Number((dr.rollSpeed * prof.enemySpeedMult).toFixed(2))
        : undefined,
    })),
    gatePairs: baseGates.map((gp, gpIdx) => {
      const actIdx = Math.floor(gpIdx / 3);
      if (isNormal && !gp.full) {
        return {
          ...gp,
          left: transformNormalGateSide(gp.left, actIdx) ?? null,
          center: gp.center ? transformNormalGateSide(gp.center, actIdx) ?? null : gp.center,
          right: transformNormalGateSide(gp.right, actIdx) ?? null,
        };
      }
      return {
        ...gp,
        left: scaleGate(gp.left) ?? null,
        center: gp.center ? scaleGate(gp.center) ?? null : gp.center,
        right: scaleGate(gp.right) ?? null,
        full: gp.full
          ? isNormal
            ? transformNormalGateSide(gp.full, actIdx)
            : scaleGate(gp.full)
          : gp.full,
      };
    }),
    tireStacks: baseTires.map((ts) => ({
      ...ts,
      breakCount: Math.max(90, Math.round(ts.breakCount * prof.drumHpMult)),
    })),
    enemyWaves: baseWaves.map((wv, wvIdx) => {
      const rawScaled = Math.round(wv.count * prof.waveCountMult);
      const scaledCount = Math.min(waveUnitCap, rawScaled);
      const scaledHeavy = prof.enableWaveHeavies
        ? Math.min(
            Math.floor(scaledCount * 0.34),
            Math.round((wv.heavyCount ?? 4) * prof.waveCountMult)
          )
        : 0;
      const scaledShooters = prof.enableWaveShooters
        ? Math.min(
            Math.floor((scaledCount - scaledHeavy) * 0.48),
            Math.round((wv.shooterCount ?? 6) * prof.threatCadenceMult)
          )
        : 0;
      const scaledChargers =
        prof.enableWaveChargers && scaledHeavy > 0
          ? Math.min(
              scaledHeavy,
              Math.round((wv.chargerCount ?? 2) * prof.threatCadenceMult)
            )
          : 0;
      const barrels = wv.explosiveBarrels ?? (scaledCount >= 112 ? 2 : scaledCount >= 52 ? 1 : 0);
      const golden =
        wv.goldenRunners ??
        (scaledCount >= 135 ? 2 : scaledCount >= 32 && wvIdx % 2 === 1 ? 1 : 0);
      return {
        ...wv,
        count: scaledCount,
        heavyCount: scaledHeavy,
        hpPerEnemy: Math.max(5, Math.round(wv.hpPerEnemy * prof.enemyHpMult)),
        speed: Number((wv.speed * prof.enemySpeedMult).toFixed(2)),
        shooterCount: scaledShooters,
        chargerCount: scaledChargers,
        explosiveBarrels: barrels,
        goldenRunners: golden,
      };
    }),
    midBrute: scaledPrimaryBrute,
    midBrutes: scaledMidBrutes,
    splitCauseway: scaledSplitCauseway,
    boss: {
      ...stage.boss,
      maxHp: Math.max(1000, Math.round(stage.boss.maxHp * prof.bossHpMult)),
      advanceSpeed: Number(
        (stage.boss.advanceSpeed * Math.min(1.24, prof.enemySpeedMult)).toFixed(2)
      ),
      salvoInterval: Number(
        Math.max(0.74, stage.boss.salvoInterval / prof.bossTempoMult).toFixed(2)
      ),
      salvoDamage:
        prof.id === 'NORMAL'
          ? stage.boss.salvoDamage
          : Math.min(
              24,
              Math.round(stage.boss.salvoDamage * (0.9 + prof.bossTempoMult * 0.25))
            ),
    },
  };
}

/**
 * 10 Escalating Bridge Blitz v8.3 Sectors — Massive Tactical Hordes & High-Intensity Overhaul:
 * - Odd Sectors (1, 3, 5, 7, 9): 24 massive tactical waves/sector (34..136+ units) across 5 formations
 * - Even Sectors (2, 4, 6, 8, 10): 32-echelon Split Causeway Sieges (~875 troopers) + 18k..92k HP Bosses!
 */
export const CAMPAIGN_STAGES: ReadonlyArray<StageDefinition> = [
  buildMarathonSector({
    stageNumber: 1,
    title: 'Midnight Viaduct Outpost',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 280,
    hpScale: 1.0,
    gateK: 1.0,
    negGateBase: -24,
    posGateBase: 2,
    enemyBaseHp: 15.0,
    enemyBaseSpeed: 3.05,
    coinBase: 3,
    bruteName: 'Siege Goliath',
    bruteMaxHp: 11200,
    bruteSpeed: 2.48,
    bruteDamage: 10,
    bruteCoins: 280,
    boss: {
      name: 'Obsidian Warden Mk-I',
      chassis: 'WARDEN_MECH',
      primaryHex: 0x243448,
      accentHex: 0xe62454,
      trimHex: 0x28f8dc,
      maxHp: 18000,
      segments: 6,
      advanceSpeed: 1.56,
      salvoLanes: 2,
      salvoInterval: 1.22,
      salvoDamage: 10,
      rewardCoins: 360,
    },
  }),
  buildMarathonSector({
    stageNumber: 2,
    title: 'Stormwall Split Causeway',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 288,
    hpScale: 1.24,
    gateK: 1.18,
    negGateBase: -26,
    posGateBase: 2,
    enemyBaseHp: 19.0,
    enemyBaseSpeed: 3.14,
    coinBase: 4,
    bruteName: 'Breacher Goliath',
    bruteMaxHp: 14500,
    bruteSpeed: 2.56,
    bruteDamage: 11,
    bruteCoins: 360,
    boss: {
      name: 'Stormwall Enforcer',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x1e2d3e,
      accentHex: 0xff3b5c,
      trimHex: 0x28f8dc,
      maxHp: 24000,
      segments: 6,
      advanceSpeed: 1.62,
      salvoLanes: 2,
      salvoInterval: 1.18,
      salvoDamage: 11,
      rewardCoins: 460,
    },
  }),
  buildMarathonSector({
    stageNumber: 3,
    title: 'Obsidian Truss Marathon',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 296,
    hpScale: 1.52,
    gateK: 1.40,
    negGateBase: -28,
    posGateBase: 3,
    enemyBaseHp: 24.0,
    enemyBaseSpeed: 3.22,
    coinBase: 5,
    bruteName: 'Crimson Goliath',
    bruteMaxHp: 18500,
    bruteSpeed: 2.64,
    bruteDamage: 12,
    bruteCoins: 440,
    boss: {
      name: 'Crimson Juggernaut',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x5c1428,
      accentHex: 0x1c2736,
      trimHex: 0xffb830,
      maxHp: 30500,
      segments: 7,
      advanceSpeed: 1.67,
      salvoLanes: 2,
      salvoInterval: 1.14,
      salvoDamage: 12,
      rewardCoins: 580,
    },
  }),
  buildMarathonSector({
    stageNumber: 4,
    title: 'Thunderhead Divide',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 304,
    hpScale: 1.84,
    gateK: 1.64,
    negGateBase: -30,
    posGateBase: 3,
    enemyBaseHp: 29.5,
    enemyBaseSpeed: 3.30,
    coinBase: 6,
    bruteName: 'Ironclad Goliath',
    bruteMaxHp: 23000,
    bruteSpeed: 2.72,
    bruteDamage: 13,
    bruteCoins: 540,
    boss: {
      name: 'Volt-Core Siege Mech',
      chassis: 'WARDEN_MECH',
      primaryHex: 0x1e2838,
      accentHex: 0xff2e58,
      trimHex: 0xffc938,
      maxHp: 37500,
      segments: 7,
      advanceSpeed: 1.72,
      salvoLanes: 2,
      salvoInterval: 1.10,
      salvoDamage: 13,
      rewardCoins: 720,
    },
  }),
  buildMarathonSector({
    stageNumber: 5,
    title: 'Tempest Cable Viaduct',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 312,
    hpScale: 2.20,
    gateK: 1.92,
    negGateBase: -32,
    posGateBase: 3,
    enemyBaseHp: 36.0,
    enemyBaseSpeed: 3.39,
    coinBase: 7,
    bruteName: 'Tempest Goliath',
    bruteMaxHp: 28000,
    bruteSpeed: 2.80,
    bruteDamage: 14,
    bruteCoins: 660,
    boss: {
      name: 'Tempest Arachnid',
      chassis: 'KRAKEN_WALKER',
      primaryHex: 0x1a2c42,
      accentHex: 0x28f8dc,
      trimHex: 0xff3b5c,
      maxHp: 46000,
      segments: 8,
      advanceSpeed: 1.78,
      salvoLanes: 2,
      salvoInterval: 1.06,
      salvoDamage: 14,
      rewardCoins: 900,
    },
  }),
  buildMarathonSector({
    stageNumber: 6,
    title: 'Twin-Bulkhead Overwatch',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 318,
    hpScale: 2.60,
    gateK: 2.22,
    negGateBase: -34,
    posGateBase: 3,
    enemyBaseHp: 43.5,
    enemyBaseSpeed: 3.48,
    coinBase: 8,
    bruteName: 'Overwatch Goliath',
    bruteMaxHp: 33500,
    bruteSpeed: 2.88,
    bruteDamage: 14,
    bruteCoins: 800,
    boss: {
      name: 'Aegis Dreadnought',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x223246,
      accentHex: 0xe62454,
      trimHex: 0x38f6ff,
      maxHp: 54500,
      segments: 8,
      advanceSpeed: 1.83,
      salvoLanes: 2,
      salvoInterval: 1.02,
      salvoDamage: 14,
      rewardCoins: 1120,
    },
  }),
  buildMarathonSector({
    stageNumber: 7,
    title: 'Abyssal Strait Span',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 324,
    hpScale: 3.05,
    gateK: 2.55,
    negGateBase: -36,
    posGateBase: 4,
    enemyBaseHp: 52.0,
    enemyBaseSpeed: 3.57,
    coinBase: 10,
    bruteName: 'Abyssal Goliath',
    bruteMaxHp: 39500,
    bruteSpeed: 2.96,
    bruteDamage: 15,
    bruteCoins: 960,
    boss: {
      name: 'Kraken Command Rig',
      chassis: 'KRAKEN_WALKER',
      primaryHex: 0x162030,
      accentHex: 0xff2854,
      trimHex: 0x28f8dc,
      maxHp: 63500,
      segments: 9,
      advanceSpeed: 1.88,
      salvoLanes: 2,
      salvoInterval: 0.98,
      salvoDamage: 15,
      rewardCoins: 1380,
    },
  }),
  buildMarathonSector({
    stageNumber: 8,
    title: 'Vortex Partition Causeway',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 330,
    hpScale: 3.55,
    gateK: 2.92,
    negGateBase: -38,
    posGateBase: 4,
    enemyBaseHp: 61.5,
    enemyBaseSpeed: 3.66,
    coinBase: 12,
    bruteName: 'Vortex Goliath',
    bruteMaxHp: 46500,
    bruteSpeed: 3.04,
    bruteDamage: 16,
    bruteCoins: 1140,
    boss: {
      name: 'Obsidian Sovereign',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x181c28,
      accentHex: 0xe62048,
      trimHex: 0xffb830,
      maxHp: 72500,
      segments: 9,
      advanceSpeed: 1.94,
      salvoLanes: 2,
      salvoInterval: 0.95,
      salvoDamage: 16,
      rewardCoins: 1700,
    },
  }),
  buildMarathonSector({
    stageNumber: 9,
    title: 'Plasma Horizon Viaduct',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 336,
    hpScale: 4.12,
    gateK: 3.34,
    negGateBase: -40,
    posGateBase: 4,
    enemyBaseHp: 72.0,
    enemyBaseSpeed: 3.74,
    coinBase: 14,
    bruteName: 'Horizon Goliath',
    bruteMaxHp: 54000,
    bruteSpeed: 3.12,
    bruteDamage: 17,
    bruteCoins: 1360,
    boss: {
      name: 'Hyperion Warlord',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x1e2c42,
      accentHex: 0x28f8dc,
      trimHex: 0xffc845,
      maxHp: 82000,
      segments: 10,
      advanceSpeed: 2.00,
      salvoLanes: 2,
      salvoInterval: 0.91,
      salvoDamage: 17,
      rewardCoins: 2050,
    },
  }),
  buildMarathonSector({
    stageNumber: 10,
    title: 'Omega Stormwall Citadel',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 342,
    hpScale: 4.78,
    gateK: 3.80,
    negGateBase: -42,
    posGateBase: 4,
    enemyBaseHp: 84.0,
    enemyBaseSpeed: 3.84,
    coinBase: 17,
    bruteName: 'Omega Goliath',
    bruteMaxHp: 62000,
    bruteSpeed: 3.20,
    bruteDamage: 18,
    bruteCoins: 1650,
    boss: {
      name: 'Apex Sovereign Mech',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x2c1c38,
      accentHex: 0xff2858,
      trimHex: 0x28f8dc,
      maxHp: 92000,
      segments: 10,
      advanceSpeed: 2.06,
      salvoLanes: 2,
      salvoInterval: 0.88,
      salvoDamage: 18,
      rewardCoins: 2600,
    },
  }),
];

export function getCampaignStage(stageNumber: number): StageDefinition {
  const idx = Math.max(
    0,
    Math.min(CAMPAIGN_STAGES.length - 1, Math.floor(stageNumber) - 1)
  );
  return CAMPAIGN_STAGES[idx];
}

const ENDLESS_CHASSIS_ROTATION: ReadonlyArray<{
  chassis: BossChassisId;
  label: string;
  primaryHex: number;
  accentHex: number;
  trimHex: number;
}> = [
  { chassis: 'WARDEN_MECH', label: 'Warden', primaryHex: 0x243448, accentHex: 0xe62454, trimHex: 0x28f8dc },
  { chassis: 'SIEGE_TANK', label: 'Juggernaut', primaryHex: 0x4e1a2c, accentHex: 0xff4d6d, trimHex: 0xffc938 },
  { chassis: 'KRAKEN_WALKER', label: 'Kraken', primaryHex: 0x1c2e44, accentHex: 0x28f8dc, trimHex: 0xff3b5c },
  { chassis: 'SOVEREIGN_TITAN', label: 'Sovereign', primaryHex: 0x2c1c3a, accentHex: 0xffc938, trimHex: 0x28f8dc },
];

const SPLIT_CAUSEWAY_TITLES: ReadonlyArray<string> = [
  'Stormwall Split Causeway',
  'Thunderhead Divide',
  'Obsidian Bulkhead Wall',
  'Crimson Breach Corridor',
  'Twin-Channel Viaduct',
  'Tempest Shield Causeway',
  'Abyssal Siege Partition',
  'Vortex Gatehouse',
  'Hyperion Split Span',
  'Omega Stormwall Citadel',
];

/**
 * Dedicated Split Causeway Mode generator (`SPLIT_CAUSEWAY` mode on Hub, Stages 1..infinity).
 */
export function generateSplitCausewayStage(stageNumber: number): StageDefinition {
  const sNum = Math.max(1, Math.floor(stageNumber));
  const scale = Math.pow(1.22, sNum - 1);
  const archetype = ENDLESS_CHASSIS_ROTATION[(sNum - 1) % ENDLESS_CHASSIS_ROTATION.length];
  const titleName = SPLIT_CAUSEWAY_TITLES[(sNum - 1) % SPLIT_CAUSEWAY_TITLES.length];

  return buildMarathonSector({
    stageNumber: sNum,
    title: titleName,
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: Math.min(345, 286 + sNum * 6),
    hpScale: 1.0 * scale,
    gateK: scale,
    negGateBase: -(22 + sNum * 2),
    posGateBase: Math.min(5, 2 + Math.floor(sNum / 3)),
    enemyBaseHp: 15.5 * scale,
    enemyBaseSpeed: Math.min(3.85, 3.05 + sNum * 0.08),
    coinBase: 3 + sNum * 2,
    bruteName: `Causeway-${sNum} Goliath`,
    bruteMaxHp: Math.round(11800 * Math.pow(1.22, sNum - 1)),
    bruteSpeed: Math.min(3.18, 2.48 + sNum * 0.06),
    bruteDamage: Math.min(18, 10 + Math.floor(sNum / 2)),
    bruteCoins: Math.round(310 * scale),
    boss: {
      name: `Causeway-${sNum} ${archetype.label}`,
      chassis: archetype.chassis,
      primaryHex: archetype.primaryHex,
      accentHex: archetype.accentHex,
      trimHex: archetype.trimHex,
      maxHp: Math.round(19000 * Math.pow(1.24, sNum - 1)),
      segments: Math.min(10, 6 + Math.floor(sNum / 2)),
      advanceSpeed: Math.min(2.08, 1.58 + sNum * 0.045),
      salvoLanes: 2,
      salvoInterval: Math.max(0.86, 1.22 - (sNum - 1) * 0.04),
      salvoDamage: Math.min(18, 10 + Math.floor(sNum / 2)),
      rewardCoins: Math.round(360 + sNum * 115 * scale),
    },
  });
}

/**
 * Generates deterministic 400%-length escalating sectors for Endless Viaduct Mode,
 * alternating Standard Midnight Viaduct (odd waves) & Split Causeway (even waves)!
 */
export function generateEndlessWaveStage(waveNumber: number): StageDefinition {
  const w = Math.max(1, Math.floor(waveNumber));
  const scale = Math.pow(1.22, w - 1);
  const archetype = ENDLESS_CHASSIS_ROTATION[(w - 1) % ENDLESS_CHASSIS_ROTATION.length];
  const boardLayout: BoardLayout = w % 2 === 0 ? 'SPLIT_CAUSEWAY' : 'STANDARD_BRIDGE';

  return buildMarathonSector({
    stageNumber: w,
    title: boardLayout === 'SPLIT_CAUSEWAY' ? `Endless Causeway ${w}` : `Endless Viaduct ${w}`,
    boardLayout,
    baseSpan: 296,
    hpScale: scale,
    gateK: scale,
    negGateBase: -(22 + w * 2),
    posGateBase: Math.min(5, 2 + Math.floor(w / 3)),
    enemyBaseHp: 15.0 * scale,
    enemyBaseSpeed: Math.min(3.85, 3.05 + w * 0.075),
    coinBase: 3 + w * 2,
    bruteName: `Wave-${w} Goliath`,
    bruteMaxHp: Math.round(11400 * scale),
    bruteSpeed: Math.min(3.18, 2.46 + w * 0.06),
    bruteDamage: Math.min(18, 10 + Math.floor(w / 2)),
    bruteCoins: Math.round(290 * scale),
    boss: {
      name: `Sector-${w} ${archetype.label}`,
      chassis: archetype.chassis,
      primaryHex: archetype.primaryHex,
      accentHex: archetype.accentHex,
      trimHex: archetype.trimHex,
      maxHp: Math.round(18500 * Math.pow(1.24, w - 1)),
      segments: Math.min(10, 6 + Math.floor(w / 2)),
      advanceSpeed: Math.min(2.08, 1.56 + w * 0.045),
      salvoLanes: 2,
      salvoInterval: Math.max(0.86, 1.22 - (w - 1) * 0.04),
      salvoDamage: Math.min(18, 10 + Math.floor(w / 2)),
      rewardCoins: Math.round(350 + w * 110 * scale),
    },
  });
}

const UNICORN_BOSS_NAME_MAP: Readonly<Record<string, string>> = {
  'Obsidian Warden Mk-I': 'Sapphire Charger Stallion',
  'Stormwall Enforcer': 'Emerald Chariot Unicorn',
  'Crimson Juggernaut': 'Cobalt Chariot Stallion',
  'Volt-Core Siege Mech': 'Verdant Knight Stallion',
  'Tempest Arachnid': 'Tempest Pegasus Alicorn',
  'Aegis Dreadnought': 'Aegis Chariot War-Unicorn',
  'Kraken Command Rig': 'Sky-Wing Pegasus Alicorn',
  'Obsidian Sovereign': 'Royal Crowned Alicorn',
  'Hyperion Warlord': 'Emerald King Alicorn',
  'Apex Sovereign Mech': 'Omega Sovereign Alicorn',
};

const UNICORN_ARCHETYPE_LABELS: Readonly<Record<BossChassisId, string>> = {
  WARDEN_MECH: 'CHARGER STALLION',
  SIEGE_TANK: 'CHARIOT WAR-UNICORN',
  KRAKEN_WALKER: 'WINGED PEGASUS ALICORN',
  SOVEREIGN_TITAN: 'CROWNED SOVEREIGN ALICORN',
};

export interface BossVisualProfile {
  readonly name: string;
  readonly archetypeLabel: string;
  readonly primaryHex: number;
  readonly accentHex: number;
  readonly trimHex: number;
}

export function getBossVisualProfile(
  def: BossDefinition,
  skinTheme: 'TACTICAL' | 'UNICORN'
): BossVisualProfile {
  if (skinTheme !== 'UNICORN') {
    const tacticalLabels: Record<BossChassisId, string> = {
      WARDEN_MECH: 'BIPEDAL MECH',
      SIEGE_TANK: 'HEAVY SIEGE TANK',
      KRAKEN_WALKER: 'ARACHNID WALKER',
      SOVEREIGN_TITAN: 'SOVEREIGN TITAN',
    };
    return {
      name: def.name,
      archetypeLabel: tacticalLabels[def.chassis],
      primaryHex: def.primaryHex,
      accentHex: def.accentHex,
      trimHex: def.trimHex,
    };
  }

  let mappedName = UNICORN_BOSS_NAME_MAP[def.name];
  if (!mappedName) {
    mappedName = def.name
      .replace('Warden', 'Charger Stallion')
      .replace('Juggernaut', 'Chariot Unicorn')
      .replace('Kraken', 'Pegasus Alicorn')
      .replace('Sovereign', 'Crowned Alicorn');
  }

  const isGreenLead =
    def.name.includes('Stormwall') ||
    def.name.includes('Volt') ||
    def.name.includes('Kraken') ||
    def.name.includes('Hyperion');

  return {
    name: mappedName,
    archetypeLabel: UNICORN_ARCHETYPE_LABELS[def.chassis],
    primaryHex: isGreenLead ? 0x16b852 : 0x1864f2,
    accentHex: isGreenLead ? 0x1864f2 : 0x1ec95b,
    trimHex: def.chassis === 'SOVEREIGN_TITAN' ? 0xffd84d : 0xffcf38,
  };
}
