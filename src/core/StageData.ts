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
  SplitLaneCount,
  SplitNodeReward,
  StageDefinition,
  SupplyDrumDefinition,
  TireStackDefinition,
  WeaponTierId,
} from './types';
import { DIFFICULTY_PROFILES, getDifficultyProfile } from '../math/progressionMath';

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
      breakCount: Math.max(56, Math.round(leftHp)),
      weaponTier: weaponLane === 'LEFT' ? weaponTier : undefined,
      coinReward: weaponLane === 'LEFT' ? undefined : sideCoins,
    },
    {
      z,
      lane: 'CENTER',
      breakCount: Math.max(56, Math.round(centerHp)),
      weaponTier: weaponLane === 'CENTER' ? weaponTier : undefined,
      coinReward: weaponLane === 'CENTER' ? undefined : sideCoins,
    },
    {
      z,
      lane: 'RIGHT',
      breakCount: Math.max(56, Math.round(rightHp)),
      weaponTier: weaponLane === 'RIGHT' ? weaponTier : undefined,
      coinReward: weaponLane === 'RIGHT' ? undefined : sideCoins,
    },
  ];
}

interface MarathonSectorSeed {
  readonly stageNumber: number;
  readonly title: string;
  readonly boardLayout: BoardLayout;
  readonly splitLaneCount?: SplitLaneCount;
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
  bruteCoins: number,
  laneCount: SplitLaneCount = 3
): SplitCausewayDefinition {
  const d = DIFFICULTY_MULTIPLIER_V6;
  // Harmonized Split Causeway pacing (~3.85-4.50 m/s, ~260-295m span; 32m opener gives ~8s to crack initial pods!)
  const siegeColumnSpan = Math.round(264 + (stageIdx - 1) * 4);
  const marchSpeed = Math.min(4.52, Math.max(3.85, enemyBaseSpeed * 1.24 + stageIdx * 0.04));

  // Earned incremental tactical progression across all 28 Left-Lane Ordnance Nodes
  const rewardPattern: ReadonlyArray<SplitNodeReward> = [
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'WEAPON', weaponTier: 2 },
    { kind: 'GATE', operator: 'MUL', value: 1.25 },
    { kind: 'GATE', operator: 'ADD', value: 2 },
    { kind: 'WEAPON', weaponTier: 3 },
    { kind: 'COINS', coins: Math.max(12, Math.round(75 * hpScale * 0.25)) },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'GATE', operator: 'MUL', value: 1.25 },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'WEAPON', weaponTier: 4 },
    { kind: 'COINS', coins: Math.max(12, Math.round(125 * hpScale * 0.25)) },
    { kind: 'GATE', operator: 'ADD', value: 3 },
    { kind: 'GATE', operator: 'MUL', value: 1.28 },
    { kind: 'GATE', operator: 'ADD', value: 4 },
    { kind: 'WEAPON', weaponTier: 5 },
    { kind: 'COINS', coins: Math.max(12, Math.round(180 * hpScale * 0.25)) },
    { kind: 'GATE', operator: 'MUL', value: 1.28 },
    { kind: 'GATE', operator: 'ADD', value: 4 },
    { kind: 'GATE', operator: 'MUL', value: 1.30 },
    { kind: 'COINS', coins: Math.max(12, Math.round(240 * hpScale * 0.25)) },
    { kind: 'GATE', operator: 'ADD', value: 5 },
    { kind: 'GATE', operator: 'MUL', value: 1.30 },
    { kind: 'GATE', operator: 'ADD', value: 5 },
    { kind: 'COINS', coins: Math.max(12, Math.round(310 * hpScale * 0.25)) },
    { kind: 'GATE', operator: 'MUL', value: 1.35 },
    { kind: 'GATE', operator: 'ADD', value: 6 },
    { kind: 'GATE', operator: 'MUL', value: 1.35 },
  ];

  // Calibrated smooth 28-node curve: crisp early/mid pods so Lv1-5 squads snowball cleanly into Lv3-4 weapons!
  const baseQueueHps = [
    95, 130, 175, 230, 300, 390, 510, 660, 840, 1060, 1320, 1620, 1980, 2380,
    2840, 3360, 3940, 4580, 5280, 6040, 6860, 7740, 8680, 9680, 10760, 11900, 13120, 14400,
  ];

  const leftQueue: SplitBarrelNodeDefinition[] = [];
  for (let i = 0; i < rewardPattern.length; i++) {
    const stageFactor = i < 4 ? Math.pow(hpScale, 0.44) : Math.pow(hpScale, 0.70);
    const barrelHp = Math.max(80, Math.round(baseQueueHps[i] * stageFactor));
    leftQueue.push({
      barrelHp,
      reward: rewardPattern[i],
    });
  }

  // High-Stakes Right-Lane Mega-Jackpot Vault Queue (tempting, crackable 3.5s..8s vaults instead of 200k statues)
  const rightJackpotPattern: ReadonlyArray<{ hp: number; reward: SplitNodeReward }> = [
    { hp: 560, reward: { kind: 'GATE', operator: 'ADD', value: 15 } },
    { hp: 980, reward: { kind: 'GATE', operator: 'MUL', value: 1.45 } },
    { hp: 1520, reward: { kind: 'WEAPON', weaponTier: 4 } },
    { hp: 2200, reward: { kind: 'GATE', operator: 'ADD', value: 18 } },
    { hp: 3000, reward: { kind: 'COINS', coins: Math.max(18, Math.round(450 * hpScale * 0.25)) } },
    { hp: 3920, reward: { kind: 'WEAPON', weaponTier: 5 } },
    { hp: 4980, reward: { kind: 'GATE', operator: 'ADD', value: 26 } },
    { hp: 6180, reward: { kind: 'GATE', operator: 'MUL', value: 1.50 } },
    { hp: 7500, reward: { kind: 'COINS', coins: Math.max(24, Math.round(920 * hpScale * 0.25)) } },
    { hp: 9000, reward: { kind: 'GATE', operator: 'ADD', value: 32 } },
    { hp: 10650, reward: { kind: 'GATE', operator: 'MUL', value: 1.55 } },
    { hp: 12500, reward: { kind: 'COINS', coins: Math.max(36, Math.round(1650 * hpScale * 0.25)) } },
  ];
  const rightQueue: SplitBarrelNodeDefinition[] =
    laneCount === 2
      ? []
      : rightJackpotPattern.map((entry) => ({
          barrelHp: Math.max(360, Math.round(entry.hp * Math.pow(hpScale, 0.72))),
          reward: entry.reward,
        }));

  // 28 Escalating Right-Lane Echelons (~980-1150 troopers): generous opener (+2s buffer) -> ~70s siege climax
  const rightEchelons: SplitHordeEchelonDefinition[] = [];
  let cursorZ = Number((32.0 + marchSpeed * 2.0).toFixed(1));
  const totalEchelons = 28;
  const rhythmCurve = [0.80, 1.08, 0.88, 1.22] as const;
  for (let e = 0; e < totalEchelons; e++) {
    const progress = e / (totalEchelons - 1);
    const rhythm = rhythmCurve[e % 4];
    let rank: EnemyVisualRank = 1;
    if (e === 0 || (e >= 3 && e % 4 === 3 && e < 25)) {
      rank = 0; // Fast Horned Volt-Trim Vanguard Raiders
    } else if (e === 2 || (e >= 6 && e % 4 === 2) || e >= 25) {
      rank = 2; // Towering 1.65x Horned Ironclad Enforcers
    }

    const baseCols =
      rank === 2
        ? e < 8
          ? 3
          : 5
        : e === 0
          ? 3
          : e <= 3
            ? 4
            : e <= 14
              ? 5
              : 6;
    const baseRows =
      rank === 2
        ? e < 8
          ? 3
          : 5
        : Math.max(5, Math.min(13, Math.round((5.4 + progress * 7.0) * rhythm)));
    const rowSpacingZ =
      rank === 2
        ? 1.12
        : Number((1.10 - progress * 0.16).toFixed(2));
    const echelonGrowth = 1 + Math.pow(progress, 1.26) * 2.05;
    const rankHpMul =
      rank === 2
        ? e <= 4
          ? 1.72
          : 2.10
        : rank === 0
          ? e === 0
            ? 0.65
            : 0.86
          : e === 1
            ? 0.78
            : 1.02;
    // Ease early echelons on high-hpScale late stages (Stages 4-10) so squads can crack starter pods before clash
    const openerEase = e < 5 && hpScale > 1.15 ? 0.60 + e * 0.095 : 1.0;
    const hpPerUnit = Math.max(
      10,
      Math.round(enemyBaseHp * d * 0.80 * openerEase * echelonGrowth * rankHpMul)
    );
    const unitSpeed =
      rank === 2 ? marchSpeed * 0.92 : rank === 0 ? marchSpeed * 1.06 : marchSpeed;
    // Balanced coin yield per kill (prevents Stage 2 farming 3x Stages 1 & 3)
    const coinPerKill =
      rank === 2
        ? Math.max(5, Math.round((coinBase + 2) * 1.35))
        : Math.max(2, Math.round(coinBase * 0.55) + Math.floor(progress * 2));

    rightEchelons.push({
      startZ: Number(cursorZ.toFixed(1)),
      rows: baseRows,
      cols: baseCols,
      rank,
      hpPerUnit,
      speed: Number(unitSpeed.toFixed(2)),
      coinPerKill,
      rowSpacingZ,
      shooterRatio: 0,
      chargerRatio: rank === 2 ? 0.54 : 0,
    });

    const depthSpan = baseRows * rowSpacingZ;
    const gapZ = e <= 2 ? 2.8 : 2.35 + (stageIdx - 1) * 0.06;
    cursorZ += depthSpan + gapZ;
  }

  const effectiveSiegeSpan = Math.max(siegeColumnSpan, Math.round(cursorZ * 0.94));

  const fastBruteSpeed = Math.min(3.55, Math.max(3.20, bruteSpeed * 1.28));
  const goliathSpawns: MidBridgeBruteDefinition[] = [
    {
      z: -Math.round(effectiveSiegeSpan * 0.34),
      name: `${bruteName} Alpha`,
      maxHp: Math.round(bruteMaxHp * 0.42),
      speed: Number(fastBruteSpeed.toFixed(2)),
      clubDamage: Math.max(10, bruteDamage),
      coinReward: Math.round(bruteCoins * 0.85),
    },
    {
      z: -Math.round(effectiveSiegeSpan * 0.64),
      name: bruteName,
      maxHp: Math.round(bruteMaxHp * 0.54),
      speed: Number(Math.min(3.65, fastBruteSpeed + 0.12).toFixed(2)),
      clubDamage: bruteDamage + 2,
      coinReward: bruteCoins,
    },
    {
      z: -Math.round(effectiveSiegeSpan * 0.88),
      name: `${bruteName} Prime`,
      maxHp: Math.round(bruteMaxHp * 0.70),
      speed: Number(Math.min(3.75, fastBruteSpeed + 0.22).toFixed(2)),
      clubDamage: bruteDamage + 3,
      coinReward: Math.round(bruteCoins * 1.25),
    },
  ];

  return {
    laneCount,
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
 * Builds a punchy, commercial-length (`650m–820m`, ~65–90s) 2-Act Viaduct Sector
 * with an immediate 1.8s opening engagement, Dilemma & Oscillating/Mystery Holo-Gates,
 * 2-Lane Spiked Barrel Gauntlets, Collectible Wildcard Orbs, and Boss Arena finale.
 */
function buildMarathonSector(seed: MarathonSectorSeed): StageDefinition {
  const d = DIFFICULTY_MULTIPLIER_V6;
  const actSpan = Math.min(234, Math.round(186 + (seed.stageNumber - 1) * 5));
  const trackLength = Math.round(actSpan * 2) + 28;

  const supplyDrums: SupplyDrumDefinition[] = [];
  const gatePairs: GatePairDefinition[] = [];
  const tireStacks: TireStackDefinition[] = [];
  const enemyWaves: EnemyWaveDefinition[] = [];

  const offCenterCycle: ReadonlyArray<'LEFT' | 'RIGHT'> = ['LEFT', 'RIGHT'];
  const laneCycle: ReadonlyArray<'LEFT' | 'CENTER' | 'RIGHT'> = ['LEFT', 'RIGHT', 'CENTER', 'LEFT'];

  for (let act = 0; act < 2; act++) {
    const actBaseZ = -act * actSpan;
    const actMul = 1 + act * 0.38;
    const s = Math.pow(seed.hpScale, 0.80) * actMul;
    const k = seed.gateK * d * (1 + act * 0.34);

    const earlyWeapon = Math.min(
      5,
      2 + Math.floor((seed.stageNumber - 1) / 3) + act
    ) as WeaponTierId;
    const midWeapon = Math.min(5, earlyWeapon + 1) as WeaponTierId;
    const lateWeapon = Math.min(5, midWeapon + 1) as WeaponTierId;

    const shieldLeftFirst = (seed.stageNumber + act) % 2 === 0;
    const wave1ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['LEFT', 'RIGHT'] : ['CENTER', 'LEFT'];
    const gate2ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['CENTER', 'RIGHT'] : ['LEFT', 'RIGHT'];
    const wave2ShieldLanes: readonly ['LEFT' | 'CENTER' | 'RIGHT', 'LEFT' | 'CENTER' | 'RIGHT'] =
      shieldLeftFirst ? ['RIGHT', 'CENTER'] : ['RIGHT', 'LEFT'];

    if (act === 0) {
      supplyDrums.push(
        // Opening V-trio right behind the 12m opener gate for immediate 3.5s gratification
        ...drumV3(
          actBaseZ - 23.0,
          92 * Math.pow(seed.hpScale, 0.65),
          145 * s,
          96 * Math.pow(seed.hpScale, 0.65),
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: 14, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          1.75
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.175),
          128 * Math.pow(seed.hpScale, 0.75),
          210 * s,
          136 * Math.pow(seed.hpScale, 0.75),
          { type: 'RECRUIT', val: 1 },
          { type: 'COINS', val: Math.round(55 + seed.stageNumber * 18) },
          { type: 'WEAPON', val: earlyWeapon },
          1.95
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.268),
          wave1ShieldLanes[0],
          wave1ShieldLanes[1],
          185 * s,
          155 * s,
          { type: 'COINS', val: 16, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          2.15
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.42),
          gate2ShieldLanes[0],
          gate2ShieldLanes[1],
          225 * s,
          195 * s,
          { type: 'COINS', val: 18, isHazard: true },
          { type: 'COINS', val: Math.round(68 + seed.stageNumber * 20) },
          2.25
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.545),
          wave2ShieldLanes[0],
          wave2ShieldLanes[1],
          210 * s,
          250 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: 20, isHazard: true },
          2.35
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.795),
          275 * s,
          245 * s,
          265 * s,
          { type: 'COINS', val: Math.round(90 + seed.stageNumber * 28) },
          { type: 'RECRUIT', val: 2 },
          { type: 'WEAPON', val: midWeapon },
          2.25
        )
      );
    } else {
      supplyDrums.push(
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.065),
          240 * s,
          295 * s,
          250 * s,
          { type: 'WEAPON', val: earlyWeapon },
          { type: 'COINS', val: 24, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          2.2
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.125),
          265 * s,
          335 * s,
          275 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: Math.round((64 + seed.stageNumber * 20) * 1.35) },
          { type: 'WEAPON', val: midWeapon },
          2.3
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.268),
          wave1ShieldLanes[0],
          wave1ShieldLanes[1],
          310 * s,
          280 * s,
          { type: 'COINS', val: 25, isHazard: true },
          { type: 'RECRUIT', val: 2 },
          2.45
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.42),
          gate2ShieldLanes[0],
          gate2ShieldLanes[1],
          340 * s,
          315 * s,
          { type: 'COINS', val: 28, isHazard: true },
          { type: 'RECRUIT', val: 3 },
          2.55
        ),
        ...rollingShieldPair(
          actBaseZ - Math.round(actSpan * 0.545),
          wave2ShieldLanes[0],
          wave2ShieldLanes[1],
          330 * s,
          370 * s,
          { type: 'RECRUIT', val: 2 },
          { type: 'COINS', val: 30, isHazard: true },
          2.6
        ),
        ...drumV3(
          actBaseZ - Math.round(actSpan * 0.795),
          355 * s,
          320 * s,
          365 * s,
          { type: 'COINS', val: Math.round((95 + seed.stageNumber * 28) * 1.4) },
          { type: 'RECRUIT', val: 3 },
          { type: 'WEAPON', val: lateWeapon },
          2.45
        )
      );
    }

    const startFrac = Math.max(
      0.50,
      Number((0.75 - (seed.stageNumber - 1) * 0.015).toFixed(2))
    );
    const lockedPenalty = 6 + Math.floor(seed.stageNumber * 0.5) + act * 2;
    const shootableStartNeg = -(3 + act + Math.floor((seed.stageNumber - 1) / 3));
    const swapSides = (seed.stageNumber + act) % 2 === 0;

    // Immediate opening choice gate at 12m in Act 0
    const gate1Pair: GatePairDefinition =
      act === 0
        ? {
            z: actBaseZ - 12,
            left: {
              operator: 'ADD',
              initialValue: 3 + Math.floor((seed.stageNumber - 1) / 3),
              damagePerIncrement: 10,
              isLocked: true,
            },
            right: shootMulGate(startFrac, 4.8 * k),
          }
        : {
            z: actBaseZ - Math.round(actSpan * 0.165),
            left: swapSides ? lockedDivGate(2) : { ...shootMulGate(0.35, 14.5 * k), isMystery: seed.stageNumber >= 2 },
            right: swapSides ? { ...shootMulGate(0.35, 14.5 * k), isMystery: seed.stageNumber >= 2 } : lockedDivGate(2),
          };

    const gate2Cost = (act === 0 ? 11 : 16) * k;
    gatePairs.push(
      gate1Pair,
      {
        z: actBaseZ - Math.round(actSpan * 0.455),
        left: swapSides
          ? lockedPenaltyAddGate(lockedPenalty)
          : { ...addGate(shootableStartNeg, gate2Cost), oscillateAmp: seed.stageNumber >= 3 ? 0.85 : 0, oscillateSpeed: 1.5 },
        right: swapSides
          ? { ...addGate(shootableStartNeg, gate2Cost), oscillateAmp: seed.stageNumber >= 3 ? 0.85 : 0, oscillateSpeed: 1.5 }
          : lockedPenaltyAddGate(lockedPenalty),
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.860),
        left: swapSides ? shootMulGate(0.55, 13.5 * k) : lockedDivGate(2),
        right: swapSides ? lockedDivGate(2) : shootMulGate(0.55, 13.5 * k),
      }
    );

    const wLaneA =
      act === 0
        ? offCenterCycle[seed.stageNumber % 2]
        : laneCycle[(seed.stageNumber + act) % 4];
    const wLaneB = laneCycle[(seed.stageNumber + act + 1) % 4];
    const wallHpA = (act === 0 ? 175 : 320) * s;
    const wallHpB = (act === 0 ? 255 : 430) * s;

    tireStacks.push(
      ...tireWall3(
        actBaseZ - Math.round(actSpan * 0.390),
        wLaneA === 'LEFT' ? wallHpA : wallHpA * 1.38,
        wLaneA === 'CENTER' ? wallHpA : wallHpA * 1.40,
        wLaneA === 'RIGHT' ? wallHpA : wallHpA * 1.38,
        wLaneA,
        midWeapon,
        Math.round((95 + seed.stageNumber * 28) * (1 + act * 0.3))
      ),
      ...tireWall3(
        actBaseZ - Math.round(actSpan * 0.665),
        wLaneB === 'LEFT' ? wallHpB : wallHpB * 1.24,
        wLaneB === 'CENTER' ? wallHpB : wallHpB * 1.26,
        wLaneB === 'RIGHT' ? wallHpB : wallHpB * 1.24,
        wLaneB,
        lateWeapon,
        Math.round((135 + seed.stageNumber * 38) * (1 + act * 0.35))
      )
    );

    const waveSpeed = Math.min(4.15, seed.enemyBaseSpeed + act * 0.16);
    const waveActMul = 1 + act * 0.38;
    const waveHp = seed.enemyBaseHp * d * waveActMul * 0.92;
    const stageExtraUnits = Math.floor((seed.stageNumber - 1) * 3.0);
    const stageHeavyExtra = Math.floor(seed.stageNumber / 2);

    const actBaseCounts: readonly [number, number, number, number][] = [
      [44, 96, 84, 160],
      [116, 188, 160, 260],
    ];
    const [b1, b2, b3, b4] = actBaseCounts[act];
    const w1Count = Math.min(280, b1 + Math.floor(stageExtraUnits * 0.6));
    const w2Count = Math.min(280, b2 + stageExtraUnits);
    const w3Count = Math.min(280, b3 + Math.floor(stageExtraUnits * 0.8));
    const w4Count = Math.min(280, b4 + stageExtraUnits);

    enemyWaves.push(
      {
        z: actBaseZ - Math.round(actSpan * 0.310),
        lane: 'CENTER',
        formation: act === 1 ? 'PINCER_FLANK' : 'WEDGE_BLITZ',
        count: w1Count,
        hpPerEnemy: Math.max(8, Math.round(waveHp * (act === 0 ? 0.54 : 0.86))),
        heavyCount: Math.min(Math.floor(w1Count * 0.20), (act === 0 ? 4 : 10) + stageHeavyExtra),
        vanguardRatio: 0.44,
        speed: Number((waveSpeed + 0.14).toFixed(2)),
        coinPerKill: seed.coinBase + act,
        shooterCount: 0,
        chargerCount: 2 + act,
        maxDepthMeters: act === 0 ? 36 : 48,
        explosiveBarrels: act === 0 ? 1 : 2,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.585),
        lane: 'CENTER',
        formation: 'SHIELD_PHALANX',
        count: w2Count,
        hpPerEnemy: Math.max(10, Math.round(waveHp * (act === 0 ? 0.72 : 0.96))),
        heavyCount: Math.min(Math.floor(w2Count * 0.22), 8 + stageHeavyExtra + act * 4),
        vanguardRatio: 0.32,
        speed: Number((waveSpeed + 0.08).toFixed(2)),
        coinPerKill: seed.coinBase + act + 1,
        shooterCount: 0,
        chargerCount: 3 + act,
        maxDepthMeters: act === 0 ? 46 : 62,
        explosiveBarrels: 2,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.735),
        lane: 'CENTER',
        formation: act === 0 ? 'PINCER_FLANK' : 'WEDGE_BLITZ',
        count: w3Count,
        hpPerEnemy: Math.max(12, Math.round(waveHp * (act === 0 ? 0.82 : 1.04))),
        heavyCount: Math.min(Math.floor(w3Count * 0.22), 8 + stageHeavyExtra + act * 4),
        vanguardRatio: 0.34,
        speed: Number((waveSpeed + 0.18).toFixed(2)),
        coinPerKill: seed.coinBase + act + 2,
        shooterCount: 0,
        chargerCount: 3 + act,
        maxDepthMeters: act === 0 ? 48 : 60,
        explosiveBarrels: 2,
      },
      {
        z: actBaseZ - Math.round(actSpan * 0.985),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: w4Count,
        hpPerEnemy: Math.max(14, Math.round(waveHp * (act === 0 ? 0.94 : 1.14))),
        heavyCount: Math.min(Math.floor(w4Count * 0.22), 12 + stageHeavyExtra + act * 5),
        vanguardRatio: 0.30,
        speed: Number((waveSpeed + 0.22).toFixed(2)),
        coinPerKill: seed.coinBase + act + 3,
        shooterCount: 0,
        chargerCount: 4 + act,
        maxDepthMeters: act === 0 ? 64 : 80,
        explosiveBarrels: 3,
      }
    );
  }

  const primaryBrute: MidBridgeBruteDefinition = {
    z: -Math.round(actSpan * 1.12),
    name: seed.bruteName,
    maxHp: Math.round(seed.bruteMaxHp * 0.85),
    speed: seed.bruteSpeed,
    clubDamage: seed.bruteDamage,
    coinReward: seed.bruteCoins,
  };

  const midBrutes: MidBridgeBruteDefinition[] = [
    {
      z: -Math.round(actSpan * 0.625),
      name: `${seed.bruteName} Vanguard`,
      maxHp: Math.round(seed.bruteMaxHp * 0.45),
      speed: Math.max(2.35, seed.bruteSpeed - 0.05),
      clubDamage: Math.max(8, seed.bruteDamage - 1),
      coinReward: Math.round(seed.bruteCoins * 0.75),
    },
    primaryBrute,
    {
      z: -Math.round(actSpan * 1.625),
      name: `${seed.bruteName} Warden`,
      maxHp: Math.round(seed.bruteMaxHp * 1.10),
      speed: Math.min(3.15, seed.bruteSpeed + 0.14),
      clubDamage: seed.bruteDamage + 2,
      coinReward: Math.round(seed.bruteCoins * 1.25),
    },
  ];

  const wildcardOrbs = [
    { z: -Math.round(actSpan * 0.34), lane: 'LEFT' as const, modifier: 'SHIELD_AEGIS' as const },
    { z: -Math.round(actSpan * 0.92), lane: 'RIGHT' as const, modifier: 'SPREAD_FAN' as const },
    {
      z: -Math.round(actSpan * 1.50),
      lane: seed.stageNumber % 2 === 0 ? ('LEFT' as const) : ('RIGHT' as const),
      modifier: seed.stageNumber % 2 === 0 ? ('AIR_STRIKE' as const) : ('BLAST_BOLTS' as const),
    },
  ];

  const splitLaneCount: SplitLaneCount =
    seed.splitLaneCount ?? (Math.ceil(seed.stageNumber / 2) % 2 === 1 ? 2 : 3);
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
          seed.bruteCoins,
          splitLaneCount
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
    wildcardOrbs,
    midBrute: primaryBrute,
    midBrutes,
    splitCauseway,
    boss: {
      ...seed.boss,
      salvoDamage: 0,
    },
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
/**
 * Smooth Normal-difficulty campaign enemy base HP per stage (Stages 1..10),
 * kept strictly separate from CAMPAIGN_STAGES so Hard & Nightmare retain pre-Phase-2 curves.
 * Odd stages (1, 3, 5, 7, 9) are Standard Bridge; even stages (2, 4, 6, 8, 10) are Split Causeway.
 */
export const NORMAL_CAMPAIGN_ENEMY_BASE_HP: Readonly<Record<number, number>> = {
  1: 40.0,
  2: 13.0,
  3: 88.0,
  4: 29.0,
  5: 132.0,
  6: 65.0,
  7: 190.0,
  8: 82.0,
  9: 229.0,
  10: 88.0,
};

export function applyDifficultyToStage(
  stage: StageDefinition,
  difficulty: DifficultyTier,
  orbRotationSeed = 0
): StageDefinition {
  const prof = getDifficultyProfile(difficulty, stage.stageNumber);
  const normBase = DIFFICULTY_PROFILES.NORMAL;
  const isNormal = prof.id === 'NORMAL';
  const isEndlessStage = stage.title.startsWith('Endless');
  const isEndlessHazardWave = isEndlessStage && stage.stageNumber >= 2;
  const isStandardMarathon =
    isNormal && stage.boardLayout === 'STANDARD_BRIDGE' && stage.enemyWaves.length >= 8;

  const scaleGate = (
    g: GateDefinition | null | undefined,
    gateZ = -999
  ): GateDefinition | null | undefined => {
    if (!g) return g;
    if (g.isLocked) return { ...g };
    const effectiveGateCostMult =
      prof.id === 'HARD' && Math.abs(gateZ) <= 60 ? 1.6 : prof.gateCostMult;
    return {
      ...g,
      maxValue: g.maxValue ?? (g.operator === 'MUL' ? 2.4 : 26),
      damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * effectiveGateCostMult)),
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
        ...g,
        operator: 'MUL',
        initialValue: Math.max(0.55, g.initialValue),
        maxValue: g.maxValue ?? 1.4,
        damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * prof.gateCostMult * 0.78)),
        isLocked: false,
      };
    }
    return {
      ...g,
      operator: 'ADD',
      initialValue: g.initialValue < 0 ? Math.max(-3 - actIdx, g.initialValue) : g.initialValue,
      maxValue: g.maxValue ?? (16 + actIdx * 8),
      damagePerIncrement: Math.max(5, Math.round(g.damagePerIncrement * prof.gateCostMult * 0.80)),
      isLocked: false,
    };
  };

  const scaleBrute = (b: MidBridgeBruteDefinition): MidBridgeBruteDefinition => ({
    ...b,
    maxHp: Math.max(500, Math.round(b.maxHp * prof.bossHpMult)),
    speed: Number((b.speed * (prof.enemySpeedMult + 0.10)).toFixed(2)),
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
    coinReward: Math.max(20, Math.round(b.coinReward * 0.28)),
  });

  if (isStandardMarathon) {
    const sNum = stage.stageNumber;
    const coinStage = isEndlessStage ? Math.min(5, sNum) : sNum;
    const trackLen = isEndlessStage ? 276 : 384 + (Math.min(10, sNum) - 1) * 10;
    const zScale = trackLen / 540;
    const zAt = (meters: number): number => -Math.max(11, Math.round(meters * zScale));
    const stageMul = Math.max(1, 1 + (sNum - 1) * 0.14);
    const drumMul = stageMul * prof.drumHpMult;
    const gateCostPressure = prof.gateCostMult / normBase.gateCostMult;
    const waveCountPressure = prof.waveCountMult / normBase.waveCountMult;
    const gateScale = Math.max(1, (1 + (sNum - 1) * 0.12) * gateCostPressure);
    const normalStageBaseHp = !isEndlessStage ? NORMAL_CAMPAIGN_ENEMY_BASE_HP[sNum] : undefined;
    const baseEnemyHp =
      normalStageBaseHp !== undefined
        ? Math.max(12, Math.round(normalStageBaseHp * prof.enemyHpMult))
        : Math.max(12, Math.round((stage.enemyWaves[0]?.hpPerEnemy ?? 13) * prof.enemyHpMult));
    const baseEnemySpeed = Number(((stage.enemyWaves[0]?.speed ?? 3.1) * prof.enemySpeedMult).toFixed(2));
    const baseCoin = Math.max(1, Math.round((stage.enemyWaves[0]?.coinPerKill ?? 3) * 0.25));
    const baseBrute =
      stage.midBrute ??
      stage.midBrutes?.[Math.floor((stage.midBrutes.length || 1) / 2)] ??
      stage.midBrutes?.[0];
    const useTwinBrutes = sNum >= 4;
    // Stages 1-3: Single telegraphed Siege Goliath duel; Stage 4+: Twin Siege Goliaths!
    const twinFrac = !isEndlessStage && sNum >= 7 ? 0.31 : 0.38;
    const bruteHpEach = baseBrute
      ? Math.max(
          500,
          Math.round(
            baseBrute.maxHp *
              (useTwinBrutes ? twinFrac : sNum >= 2 ? 0.46 : 0.24) *
              prof.bossHpMult
          )
        )
      : Math.round((useTwinBrutes ? 4200 : 3400) * stageMul);
    const bruteSpeed = baseBrute
      ? Number(Math.max(2.05, baseBrute.speed * 0.86).toFixed(2))
      : 2.05;
    const bruteClubDmg = baseBrute
      ? Math.max(7, Math.min(!isEndlessStage && sNum >= 7 ? 11 : 18, Math.round(baseBrute.clubDamage * 0.85)))
      : 8;
    const bruteCoinsEach = baseBrute ? Math.round(baseBrute.coinReward * 0.28) : 75;
    const bruteZ = zAt(262); // ~48.5% checkpoint (safe clearance ahead of Beat 7 and Wave 4)
    const twinBrutes: MidBridgeBruteDefinition[] = useTwinBrutes
      ? [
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
        ]
      : [
          {
            z: bruteZ,
            name: baseBrute?.name ?? 'Siege Goliath',
            maxHp: bruteHpEach,
            speed: bruteSpeed,
            clubDamage: bruteClubDmg,
            coinReward: bruteCoinsEach,
            initialX: 0,
            startAttackDelay: 0.45,
          },
        ];

    const earlyWallWeapon: WeaponTierId = sNum === 1 ? 2 : 3;
    const lateWallWeapon: WeaponTierId = sNum >= 3 ? 5 : 4;
    const normalGates: GatePairDefinition[] = [
      // Beat 1: Immediate gratifying binary choice (+2 locked vs flippable 0/-2 even on Run 1!)
      {
        z: -11,
        left: {
          operator: 'ADD',
          initialValue: 2,
          damagePerIncrement: 10,
          isLocked: true,
        },
        right: {
          operator: 'ADD',
          initialValue: sNum === 1 ? 0 : -2,
          damagePerIncrement: Math.max(5, Math.round(6 * gateScale)),
          maxValue: 8 + Math.min(6, sNum),
          isLocked: false,
        },
      },
      // Beat 1c: Full-span -3 rescue gate on Campaign & Endless Wave 1; 3-lane steer check (center DIV 2) on Endless Wave 2+
      isEndlessHazardWave
        ? {
            z: zAt(54),
            left: {
              operator: 'ADD',
              initialValue: 4,
              damagePerIncrement: Math.max(5, Math.round(6 * gateScale)),
              maxValue: 12,
              isLocked: false,
            },
            center: {
              operator: 'DIV',
              initialValue: 2,
              damagePerIncrement: 9999,
              isLocked: true,
            },
            right: {
              operator: 'ADD',
              initialValue: 3,
              damagePerIncrement: Math.max(5, Math.round(6 * gateScale)),
              maxValue: 12,
              isLocked: false,
            },
          }
        : {
            z: zAt(54),
            left: null,
            right: null,
            full: {
              operator: 'ADD',
              initialValue: -3,
              damagePerIncrement: Math.max(5, Math.round(5 * gateScale)),
              maxValue: 10 + Math.min(8, sNum * 2),
              isLocked: false,
            },
          },
      // Beat 4: 3-Lane Arcade Gate Row (+2 | -12 or DIV 2 in Endless Wave 2+ | -8)
      {
        z: zAt(188),
        left: {
          operator: 'ADD',
          initialValue: 2,
          damagePerIncrement: Math.max(12, Math.round(16 * gateScale)),
          maxValue: 14 + Math.min(10, sNum * 2),
          isLocked: false,
        },
        center: isEndlessHazardWave
          ? {
              operator: 'DIV',
              initialValue: 2,
              damagePerIncrement: 9999,
              isLocked: true,
            }
          : {
              operator: 'ADD',
              initialValue: -12,
              damagePerIncrement: Math.max(10, Math.round(14 * gateScale)),
              maxValue: 16 + Math.min(10, sNum * 2),
              isLocked: false,
            },
        right: {
          operator: 'ADD',
          initialValue: -8,
          damagePerIncrement: Math.max(10, Math.round(14 * gateScale)),
          maxValue: 18 + Math.min(10, sNum * 2),
          isLocked: false,
          isMystery: sNum >= 2,
        },
      },
      // Beat 7: Split Risk/Reward Rescue Gate behind Brute (+4 safe vs shootable X0.75 -> max X1.4)
      {
        z: zAt(302),
        left: {
          operator: 'ADD',
          initialValue: 4,
          damagePerIncrement: 12,
          isLocked: true,
        },
        right: {
          operator: 'MUL',
          initialValue: 0.75,
          damagePerIncrement: Math.max(16, Math.round(22 * gateScale)),
          maxValue: 1.4,
          isLocked: false,
          isMystery: sNum >= 2,
        },
      },
      // Beat 9: Risk/Reward Blue vs Shootable Multiplier Split Gate (X0.65 -> max X1.4)
      {
        z: zAt(392),
        left: {
          operator: 'ADD',
          initialValue: 4,
          damagePerIncrement: 12,
          isLocked: true,
        },
        right: {
          operator: 'MUL',
          initialValue: 0.65,
          damagePerIncrement: Math.max(18, Math.round(24 * gateScale)),
          maxValue: 1.4,
          isLocked: false,
        },
      },
      // Beat 10: Final 3-Lane Gate Row (+3 locked | -12 or DIV 2 in Endless Wave 2+ | +2)
      {
        z: zAt(464),
        left: {
          operator: 'ADD',
          initialValue: 3,
          damagePerIncrement: 12,
          isLocked: true,
        },
        center: isEndlessHazardWave
          ? {
              operator: 'DIV',
              initialValue: 2,
              damagePerIncrement: 9999,
              isLocked: true,
            }
          : {
              operator: 'ADD',
              initialValue: -12,
              damagePerIncrement: Math.max(14, Math.round(18 * gateScale)),
              maxValue: 22 + Math.min(10, sNum * 2),
              isLocked: false,
              oscillateAmp: sNum >= 3 ? 0.65 : 0,
              oscillateSpeed: 1.15,
            },
        right: {
          operator: 'ADD',
          initialValue: 2,
          damagePerIncrement: Math.max(16, Math.round(20 * gateScale)),
          maxValue: 20 + Math.min(10, sNum * 2),
          isLocked: false,
        },
      },
    ];

    const normalTires: TireStackDefinition[] = [
      // Beat 3: 3-lane barricade wall with crackable center Weapon pickup (Lv2 SMG on S1 -> Lv3 Rifle on S2+)
      ...tireWall3(
        zAt(106),
        Math.round(118 * drumMul),
        Math.round(76 * drumMul),
        Math.round(118 * drumMul),
        'CENTER',
        earlyWallWeapon,
        Math.round(36 * stageMul)
      ),
      // Beat 9: Late 3-lane barricade wall with center Weapon Tier 4/5 pickup
      ...tireWall3(
        zAt(410),
        Math.round(440 * drumMul),
        Math.round(320 * drumMul),
        Math.round(440 * drumMul),
        'CENTER',
        lateWallWeapon,
        Math.round(56 * stageMul)
      ),
    ];

    const normalDrums: SupplyDrumDefinition[] = [
      // Beat 1b: Opening +2 recruit pod cleanly breakable on Run 1 (Endless Wave 2+ puts spiked hazard in center)
      {
        z: -24,
        lane: 'CENTER',
        hp: Math.max(18, Math.round((isEndlessHazardWave ? 95 : 24) * drumMul)),
        rewardType: isEndlessHazardWave ? 'COINS' : 'RECRUIT',
        rewardValue: isEndlessHazardWave ? 18 : 2,
        rollSpeed: isEndlessHazardWave ? 2.1 : 1.15,
        isHazard: isEndlessHazardWave,
      },
      // Beat 2: Center recruit barrel rolling through opening wave (Endless Wave 2+: spiked hazard)
      {
        z: zAt(82),
        lane: 'CENTER',
        hp: Math.max(36, Math.round((isEndlessHazardWave ? 140 : 44) * drumMul)),
        rewardType: isEndlessHazardWave ? 'COINS' : 'RECRUIT',
        rewardValue: isEndlessHazardWave ? 20 : 2,
        rollSpeed: isEndlessHazardWave ? 2.3 : 1.35,
        isHazard: isEndlessHazardWave,
      },
      // Beat 4: 3-lane weapon-topped rolling barrels ahead of Wave 2
      ...drumV3(
        zAt(134),
        Math.round(110 * drumMul),
        Math.round(92 * drumMul),
        Math.round(125 * drumMul),
        { type: 'COINS', val: Math.round(22 * stageMul) },
        isEndlessHazardWave
          ? { type: 'COINS', val: Math.round(18 * stageMul), isHazard: true }
          : { type: 'RECRUIT', val: 2 },
        { type: 'WEAPON', val: 3 },
        1.65
      ),
      // Beat 5: 2-lane barrels ahead of Mid-Bridge Brute
      ...rollingShieldPair(
        zAt(232),
        'LEFT',
        'RIGHT',
        Math.round(220 * drumMul),
        Math.round(190 * drumMul),
        { type: 'COINS', val: Math.round(14 * stageMul), isHazard: true },
        { type: 'COINS', val: Math.round(30 * stageMul) },
        1.8
      ),
      // Beat 8: 3 Giant Rolling Barrels plowing through Wave 4 horde!
      ...drumV3(
        zAt(354),
        Math.round(290 * drumMul),
        Math.round(255 * drumMul),
        Math.round(310 * drumMul),
        { type: 'COINS', val: Math.round(36 * stageMul) },
        { type: 'WEAPON', val: 4 },
        { type: 'COINS', val: Math.round(16 * stageMul), isHazard: true },
        2.0
      ),
      // Beat 10a: Pre-climax 3-lane barrels with Tier 5 Plasma weapon
      ...drumV3(
        zAt(474),
        Math.round(360 * drumMul),
        Math.round(320 * drumMul),
        Math.round(380 * drumMul),
        { type: 'COINS', val: Math.round(42 * stageMul) },
        { type: 'WEAPON', val: 5 },
        { type: 'COINS', val: Math.round(18 * stageMul), isHazard: true },
        2.0
      ),
      // Beat 10b: 3 Finale Giant Rolling Barrels plowing through Climax Wave 6!
      ...drumV3(
        zAt(508),
        Math.round(410 * drumMul),
        Math.round(370 * drumMul),
        Math.round(410 * drumMul),
        { type: 'COINS', val: Math.round(46 * stageMul) },
        { type: 'RECRUIT', val: 3 },
        { type: 'COINS', val: Math.round(20 * stageMul), isHazard: true },
        2.1
      ),
    ];

    const isNormalStage1 = !isEndlessStage && sNum === 1;
    const isNormalS3 = !isEndlessStage && sNum === 3;
    const isNormalS5 = !isEndlessStage && sNum === 5;
    const isNormalMidStd = isNormalS3 || isNormalS5;
    const midCountBoost = isNormalS3 ? 1.18 : isNormalS5 ? 1.18 : 1.0;
    const scaleWaveCount = (baseCount: number): number =>
      Math.min(380, Math.max(12, Math.round(baseCount * waveCountPressure * midCountBoost)));
    const climaxCount = scaleWaveCount(Math.min(340, 280 + Math.min(40, (sNum - 1) * 6)));
    const lateWaveCoin = baseCoin + Math.floor((coinStage - 1) / 3);
    const lateHordeMult = isEndlessStage ? 1 + Math.min(9, Math.max(0, sNum - 1)) * 0.16 : 1.0;
    const w1Mul = isNormalStage1
      ? 0.16
      : isEndlessStage
        ? 0.34
        : isNormalS3
          ? 0.48
          : isNormalS5
            ? 0.52
            : 0.36;
    const w2Mul = isNormalStage1
      ? 0.21
      : isEndlessStage
        ? 0.50
        : isNormalS3
          ? 0.72
          : isNormalS5
            ? 0.78
            : 0.54;
    const w3Mul = isNormalStage1
      ? 0.30
      : isEndlessStage
        ? 0.76
        : isNormalS3
          ? 1.08
          : isNormalS5
            ? 1.18
            : 0.80;
    const w4Mul = isNormalStage1
      ? 0.34
      : isEndlessStage
        ? 1.66
        : isNormalS3
          ? 2.12
          : isNormalS5
            ? 2.38
            : 2.20;
    const w5Mul = isNormalStage1
      ? 0.46
      : isEndlessStage
        ? 1.98
        : isNormalS3
          ? 2.28
          : isNormalS5
            ? 2.50
            : 2.40;
    const w6Mul = 2.60;
    const normalWaves: EnemyWaveDefinition[] = [
      // Wave 1: Exhilarating opening scout river right after Beat 1c gate
      {
        z: zAt(74),
        lane: 'CENTER',
        formation: 'WEDGE_BLITZ',
        count: scaleWaveCount(26),
        hpPerEnemy: Math.max(8, Math.round(baseEnemyHp * w1Mul)),
        heavyCount: 0,
        vanguardRatio: 0.40,
        speed: Number((baseEnemySpeed * 0.88).toFixed(2)),
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 22,
        explosiveBarrels: 1,
        goldenRunners: 1,
      },
      // Wave 2: Armored vanguard column with Heavies ahead of the 3-lane gate row
      {
        z: zAt(156),
        lane: 'CENTER',
        formation: 'WEDGE_BLITZ',
        count: scaleWaveCount(64),
        hpPerEnemy: Math.max(10, Math.round(baseEnemyHp * w2Mul)),
        heavyCount: 2 + Math.floor(sNum / 3),
        vanguardRatio: 0.40,
        speed: baseEnemySpeed,
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 32,
        explosiveBarrels: 2,
        goldenRunners: 1,
      },
      // Wave 3: Shield Phalanx with Heavies right before Twin Giant Brute Duel
      {
        z: zAt(218),
        lane: 'CENTER',
        formation: 'SHIELD_PHALANX',
        count: scaleWaveCount(126),
        hpPerEnemy: Math.max(16, Math.round(baseEnemyHp * w3Mul)),
        heavyCount: 5 + Math.floor(sNum / 2),
        vanguardRatio: 0.34,
        speed: Number((baseEnemySpeed * 1.03).toFixed(2)),
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 42,
        explosiveBarrels: 2,
        goldenRunners: 1,
      },
      // Wave 4: Post-Twin-Brute heavy streaming river with rolling barrels
      {
        z: zAt(336),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: scaleWaveCount(196),
        hpPerEnemy: Math.max(24, Math.round(baseEnemyHp * w4Mul * lateHordeMult)),
        heavyCount: (isNormalMidStd ? 12 : 8) + Math.floor(sNum / 2),
        vanguardRatio: 0.30,
        speed: Number(
          (baseEnemySpeed * (isNormalS5 ? 1.12 : isNormalS3 ? 1.10 : 1.05)).toFixed(2)
        ),
        coinPerKill: baseCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 52,
        explosiveBarrels: isNormalS5 ? 2 : 3,
        goldenRunners: 2,
      },
      // Wave 5: Dual pincer flank rivers behind Barricade Wall #2
      {
        z: zAt(426),
        lane: 'CENTER',
        formation: 'PINCER_FLANK',
        count: scaleWaveCount(158),
        hpPerEnemy: Math.max(28, Math.round(baseEnemyHp * w5Mul * lateHordeMult)),
        heavyCount: (isNormalMidStd ? 14 : 10) + Math.floor(sNum / 2),
        vanguardRatio: 0.36,
        speed: Number(
          (baseEnemySpeed * (isNormalS5 ? 1.14 : isNormalS3 ? 1.12 : 1.07)).toFixed(2)
        ),
        coinPerKill: lateWaveCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: 40,
        explosiveBarrels: 2,
        goldenRunners: 1,
      },
      // Wave 6: Climax Tidal River with Heavy vanguard & finale barrels
      {
        z: zAt(486),
        lane: 'CENTER',
        formation: 'HORDE_TIDAL_WAVE',
        count: climaxCount,
        hpPerEnemy: Math.max(32, Math.round(baseEnemyHp * w6Mul * lateHordeMult)),
        heavyCount: isNormalStage1 ? 2 : (isNormalMidStd ? 18 : 14) + sNum,
        vanguardRatio: isNormalStage1 ? 0.55 : 0.28,
        speed: Number(
          (
            baseEnemySpeed *
            (isNormalStage1 ? 0.80 : isNormalS5 ? 1.15 : isNormalS3 ? 1.14 : 1.09)
          ).toFixed(2)
        ),
        coinPerKill: lateWaveCoin,
        shooterCount: 0,
        chargerCount: 0,
        maxDepthMeters: isNormalStage1 ? 120 : 72,
        explosiveBarrels: isNormalStage1 ? 5 : isNormalS5 ? 2 : 3,
        goldenRunners: 2,
      },
    ];

    const orbDeck = [
      'SHIELD_AEGIS',
      'SPREAD_FAN',
      'BLAST_BOLTS',
      'AIR_STRIKE',
      'COIN_FRENZY',
    ] as const;
    const safeSeed = Number.isFinite(orbRotationSeed) ? Math.max(0, Math.floor(orbRotationSeed)) : 0;
    const orbOffset = (sNum - 1 + safeSeed) % orbDeck.length;
    const normalOrbs = [
      { z: zAt(118), lane: 'LEFT' as const, modifier: orbDeck[orbOffset % orbDeck.length] },
      { z: zAt(242), lane: 'RIGHT' as const, modifier: orbDeck[(orbOffset + 1) % orbDeck.length] },
      { z: zAt(374), lane: 'LEFT' as const, modifier: orbDeck[(orbOffset + 2) % orbDeck.length] },
      { z: zAt(476), lane: 'RIGHT' as const, modifier: orbDeck[(orbOffset + 3) % orbDeck.length] },
    ];

    return {
      ...stage,
      trackLength: trackLen,
      supplyDrums: normalDrums,
      gatePairs: normalGates,
      tireStacks: normalTires,
      enemyWaves: normalWaves,
      wildcardOrbs: normalOrbs,
      midBrute: twinBrutes[0],
      midBrutes: twinBrutes,
      boss: {
        ...stage.boss,
        maxHp: Math.max(1000, Math.round(stage.boss.maxHp * prof.bossHpMult)),
        rewardCoins: Math.max(60, Math.round(stage.boss.rewardCoins * 0.50)),
        advanceSpeed: Number(
          (stage.boss.advanceSpeed * Math.min(1.24, prof.enemySpeedMult)).toFixed(2)
        ),
        salvoInterval: Number(
          Math.max(0.74, stage.boss.salvoInterval / prof.bossTempoMult).toFixed(2)
        ),
        salvoDamage: 0,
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
      const halfHp = Math.max(500, Math.round(centerBrute.maxHp * 0.48));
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

  const waveUnitCap = prof.enableWaveHeavies ? 360 : 380;

  let scaledSplitCauseway: SplitCausewayDefinition | undefined;
  if (stage.splitCauseway) {
    const sc = stage.splitCauseway;
    const totalEch = Math.max(1, sc.rightEchelons.length);
    const swarmRhythm = [0.80, 1.12, 0.88, 1.22] as const;
    const splitSpeedPressure = isNormal ? prof.enemySpeedMult / normBase.enemySpeedMult : 1.0;
    const splitWavePressure = isNormal ? prof.waveCountMult / normBase.waveCountMult : 1.0;
    // Stationary Split Causeway slides smoothly with per-stage pressure while staying <= Hard (1.05)
    const splitSpeedMult = isNormal
      ? isEndlessStage
        ? Number(Math.min(1.36, 1.24 * splitSpeedPressure).toFixed(4))
        : Math.min(1.05, Number((0.98 * splitSpeedPressure).toFixed(4)))
      : prof.id === 'HARD'
        ? 1.05
        : 1.13;
    const effectiveLaneCount: SplitLaneCount = sc.laneCount ?? 3;
    const isNormalCampaignSplit =
      isNormal && !isEndlessStage && NORMAL_CAMPAIGN_ENEMY_BASE_HP[stage.stageNumber] !== undefined;
    const normalSplitBaseHp = isNormalCampaignSplit
      ? NORMAL_CAMPAIGN_ENEMY_BASE_HP[stage.stageNumber]
      : null;
    const endlessSplitStartShift = isEndlessStage ? 24.0 : 0;
    let reflowCursorZ = Math.max(12.0, (sc.rightEchelons[0]?.startZ ?? 24.0) - endlessSplitStartShift);

    const scaleSplitGoliath = (b: MidBridgeBruteDefinition): MidBridgeBruteDefinition => ({
      ...scaleBrute(b),
      speed: Number((b.speed * splitSpeedMult).toFixed(2)),
    });

    const splitCoinFactor = 0.20;
    const scaledEchelons: SplitHordeEchelonDefinition[] = sc.rightEchelons.map((ech, idx) => {
      const normalizedCoinPerKill = Math.max(1, Math.round(ech.coinPerKill * splitCoinFactor));
      const progress = totalEch > 1 ? idx / (totalEch - 1) : 1;
      const computeNormalCampaignSplitHp = (rank: EnemyVisualRank): number => {
        const growthExp =
          stage.stageNumber === 4
            ? 0.85
            : stage.stageNumber === 6
              ? 1.08
              : stage.stageNumber === 8
                ? 0.96
                : 2.2;
        const echelonGrowth = 1 + Math.pow(progress, growthExp) * 4.5;
        const rankHpMul =
          rank === 2
            ? idx <= 4
              ? 1.65
              : 2.15
            : rank === 0
              ? idx === 0
                ? 0.62
                : 0.86
              : idx === 1
                ? 0.76
                : 1.02;
        const openerEase =
          stage.stageNumber === 4
            ? idx < 6
              ? 0.78 + (idx / 6) * 0.22
              : 1.0
            : stage.stageNumber === 8
              ? idx < 8
                ? 0.57 + (idx / 8) * 0.38
                : 1.0
              : stage.stageNumber === 6
                ? idx < 12
                  ? 0.44 + (idx / 12) * 0.50
                  : 1.0
                : stage.stageNumber === 10
                  ? idx < 14
                    ? 0.28 + (idx / 14) * 0.60
                    : 1.0
                  : idx < 16
                    ? 0.07 + (idx / 16) * 0.52
                    : 1.0;
        return Math.max(
          8,
          Math.round(
            normalSplitBaseHp! *
              0.78 *
              openerEase *
              echelonGrowth *
              rankHpMul *
              prof.enemyHpMult
          )
        );
      };

      if (!prof.enableWaveHeavies) {
        const rhythm = swarmRhythm[idx % 4];
        const wasHeavy = ech.rank === 2;
        const normalizedHp = wasHeavy ? ech.hpPerUnit / 2.25 : ech.hpPerUnit;
        const nextCols =
          idx <= 1
            ? 3
            : idx <= 5
              ? 4
              : idx <= 15
                ? 5
                : 6;
        const nextRows = Math.max(
          5,
          Math.min(14, Math.round((5.4 + progress * 7.4) * rhythm * splitWavePressure))
        );
        const rowSpacingZ = Number((1.10 - progress * 0.16).toFixed(2));
        const startZ = Number(reflowCursorZ.toFixed(1));
        const gapZ = idx <= 2 ? 2.8 : 2.4;
        reflowCursorZ += nextRows * rowSpacingZ + gapZ;

        return {
          ...ech,
          startZ,
          rank: wasHeavy ? (1 as EnemyVisualRank) : ech.rank,
          cols: nextCols,
          rows: nextRows,
          rowSpacingZ,
          hpPerUnit:
            normalSplitBaseHp !== null
              ? computeNormalCampaignSplitHp(wasHeavy ? 1 : ech.rank)
              : Math.max(8, Math.round(normalizedHp * prof.enemyHpMult)),
          speed: Number((ech.speed * splitSpeedMult).toFixed(2)),
          coinPerKill: normalizedCoinPerKill,
          shooterRatio: 0,
          chargerRatio: 0,
        };
      }
      const scaledCols =
        isNormalCampaignSplit && stage.stageNumber === 4
          ? Math.min(7, ech.cols + 1)
          : ech.cols;
      const scaledRows = isNormal
        ? Math.max(ech.rows, Math.min(15, Math.round(ech.rows * splitWavePressure)))
        : ech.rows;
      const adjustedStartZ =
        endlessSplitStartShift > 0
          ? Number(Math.max(12.0, ech.startZ - endlessSplitStartShift).toFixed(1))
          : ech.startZ;
      return {
        ...ech,
        startZ: adjustedStartZ,
        cols: scaledCols,
        rows: scaledRows,
        hpPerUnit:
          normalSplitBaseHp !== null
            ? computeNormalCampaignSplitHp(ech.rank)
            : Math.max(6, Math.round(ech.hpPerUnit * prof.enemyHpMult)),
        speed: Number((ech.speed * splitSpeedMult).toFixed(2)),
        coinPerKill: normalizedCoinPerKill,
        shooterRatio: 0,
        chargerRatio:
          prof.enableWaveChargers && ech.rank === 2
            ? Number(
                Math.min(
                  0.80,
                  (ech.chargerRatio ?? 0.54) * Math.sqrt(prof.threatCadenceMult)
                ).toFixed(2)
              )
            : 0,
      };
    });

    const nextSiegeSpan = !prof.enableWaveHeavies
      ? Math.max(sc.siegeColumnSpan, Math.round(reflowCursorZ * 0.94))
      : sc.siegeColumnSpan;
    const leftQueuePodFactor = isNormalCampaignSplit
      ? stage.stageNumber === 8
        ? 3.80
        : stage.stageNumber === 4
          ? 3.55
          : stage.stageNumber === 6
            ? 1.12
            : stage.stageNumber === 10
              ? 0.83
              : 0.40
      : isEndlessStage && stage.stageNumber === 2
        ? 0.65
        : 1.0;
    const rightQueuePodFactor = isNormalCampaignSplit && effectiveLaneCount === 3 ? 1.65 : 1.0;
    scaledSplitCauseway = {
      ...sc,
      laneCount: effectiveLaneCount,
      siegeColumnSpan: nextSiegeSpan,
      marchSpeed: Number((sc.marchSpeed * splitSpeedMult).toFixed(2)),
      leftQueue: sc.leftQueue.map((node) => ({
        ...node,
        reward: { ...node.reward },
        barrelHp: Math.max(80, Math.round(node.barrelHp * prof.drumHpMult * leftQueuePodFactor)),
      })),
      rightQueue:
        effectiveLaneCount === 2
          ? []
          : (sc.rightQueue ?? []).map((node) => ({
              ...node,
              reward: { ...node.reward },
              barrelHp: Math.max(
                360,
                Math.round(node.barrelHp * prof.drumHpMult * rightQueuePodFactor)
              ),
            })),
      rightEchelons: scaledEchelons,
      goliathSpawns:
        isNormal && sc.goliathSpawns.length >= 2
          ? [
              scaleSplitGoliath({
                ...sc.goliathSpawns[0],
                z: -Math.round(nextSiegeSpan * 0.44),
              }),
              scaleSplitGoliath({
                ...sc.goliathSpawns[1],
                z: -Math.round(nextSiegeSpan * 0.78),
              }),
            ]
          : prof.midBruteCount === 1 && sc.goliathSpawns.length > 0
            ? [
                scaleSplitGoliath({
                  ...(sc.goliathSpawns[Math.floor(sc.goliathSpawns.length / 2)] ??
                    sc.goliathSpawns[0]),
                  z: -Math.round(nextSiegeSpan * 0.56),
                }),
              ]
            : sc.goliathSpawns.map(scaleSplitGoliath),
    };
  }

  const baseDrums = stage.supplyDrums;
  const baseGates = stage.gatePairs;
  const baseTires = stage.tireStacks;
  const baseWaves = stage.enemyWaves;
  const isSplitStage = stage.boardLayout === 'SPLIT_CAUSEWAY';
  const baseStandardWaveCoin = Math.max(
    1,
    Math.round((stage.enemyWaves[0]?.coinPerKill ?? 3) * 0.25)
  );
  const coinStageCap = isEndlessStage ? Math.min(5, stage.stageNumber) : stage.stageNumber;
  const maxStandardWaveCoin = baseStandardWaveCoin + Math.floor((coinStageCap - 1) / 3);

  return {
    ...stage,
    trackLength: effectiveTrackLength,
    supplyDrums: baseDrums.map((dr) => ({
      ...dr,
      hp: Math.max(10, Math.round(dr.hp * prof.drumHpMult)),
      rewardValue:
        !isSplitStage && dr.rewardType === 'COINS'
          ? Math.max(5, Math.round(dr.rewardValue * 0.25))
          : dr.rewardValue,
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
        left: scaleGate(gp.left, gp.z) ?? null,
        center: gp.center ? scaleGate(gp.center, gp.z) ?? null : gp.center,
        right: scaleGate(gp.right, gp.z) ?? null,
        full: gp.full
          ? isNormal
            ? transformNormalGateSide(gp.full, actIdx)
            : scaleGate(gp.full, gp.z)
          : gp.full,
      };
    }),
    tireStacks: baseTires.map((ts) => ({
      ...ts,
      breakCount: Math.max(90, Math.round(ts.breakCount * prof.drumHpMult)),
      coinReward:
        !isSplitStage && ts.coinReward !== undefined
          ? Math.max(10, Math.round(ts.coinReward * 0.25))
          : ts.coinReward,
    })),
    enemyWaves: baseWaves.map((wv, wvIdx) => {
      const rawScaled = Math.round(wv.count * prof.waveCountMult);
      const scaledCount = Math.min(waveUnitCap, rawScaled);
      const scaledHeavy = prof.enableWaveHeavies
        ? Math.min(
            Math.floor(scaledCount * 0.28),
            Math.round((wv.heavyCount ?? 4) * prof.waveCountMult)
          )
        : 0;
      const scaledChargers =
        prof.enableWaveChargers && scaledHeavy > 0
          ? Math.min(
              scaledHeavy,
              Math.round((wv.chargerCount ?? 2) * prof.threatCadenceMult)
            )
          : 0;
      const barrels =
        wv.explosiveBarrels ?? (scaledCount >= 200 ? 3 : scaledCount >= 90 ? 2 : 1);
      const golden =
        wv.goldenRunners ??
        (scaledCount >= 200 ? 2 : scaledCount >= 40 && wvIdx % 2 === 1 ? 1 : 0);
      return {
        ...wv,
        count: scaledCount,
        heavyCount: scaledHeavy,
        hpPerEnemy: Math.max(5, Math.round(wv.hpPerEnemy * prof.enemyHpMult)),
        speed: Number((wv.speed * prof.enemySpeedMult).toFixed(2)),
        coinPerKill: Math.min(
          maxStandardWaveCoin,
          Math.max(1, Math.round((wv.coinPerKill ?? 3) * 0.25))
        ),
        shooterCount: 0,
        chargerCount: scaledChargers,
        explosiveBarrels: barrels,
        goldenRunners: golden,
      };
    }),
    wildcardOrbs: stage.wildcardOrbs?.map((orb) => ({ ...orb })),
    midBrute: scaledPrimaryBrute,
    midBrutes: scaledMidBrutes,
    splitCauseway: scaledSplitCauseway,
    boss: {
      ...stage.boss,
      maxHp: Math.max(1000, Math.round(stage.boss.maxHp * prof.bossHpMult)),
      rewardCoins: Math.max(60, Math.round(stage.boss.rewardCoins * 0.50)),
      advanceSpeed: Number(
        (stage.boss.advanceSpeed * Math.min(1.24, prof.enemySpeedMult)).toFixed(2)
      ),
      salvoInterval: Number(
        Math.max(0.74, stage.boss.salvoInterval / prof.bossTempoMult).toFixed(2)
      ),
      salvoDamage: 0,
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
      maxHp: 16000,
      segments: 6,
      advanceSpeed: 1.50,
      salvoLanes: 2,
      salvoInterval: 1.24,
      salvoDamage: 10,
      rewardCoins: 420,
    },
  }),
  buildMarathonSector({
    stageNumber: 2,
    title: 'Stormwall Split Causeway',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 288,
    hpScale: 1.22,
    gateK: 1.16,
    negGateBase: -26,
    posGateBase: 2,
    enemyBaseHp: 18.5,
    enemyBaseSpeed: 3.12,
    coinBase: 4,
    bruteName: 'Breacher Goliath',
    bruteMaxHp: 13800,
    bruteSpeed: 2.54,
    bruteDamage: 11,
    bruteCoins: 360,
    boss: {
      name: 'Stormwall Enforcer',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x1e2d3e,
      accentHex: 0xff3b5c,
      trimHex: 0x28f8dc,
      maxHp: 19500,
      segments: 6,
      advanceSpeed: 1.55,
      salvoLanes: 2,
      salvoInterval: 1.20,
      salvoDamage: 11,
      rewardCoins: 540,
    },
  }),
  buildMarathonSector({
    stageNumber: 3,
    title: 'Obsidian Truss Marathon',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 296,
    hpScale: 1.46,
    gateK: 1.35,
    negGateBase: -28,
    posGateBase: 3,
    enemyBaseHp: 22.5,
    enemyBaseSpeed: 3.18,
    coinBase: 4,
    bruteName: 'Crimson Goliath',
    bruteMaxHp: 17000,
    bruteSpeed: 2.60,
    bruteDamage: 12,
    bruteCoins: 440,
    boss: {
      name: 'Crimson Juggernaut',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x5c1428,
      accentHex: 0x1c2736,
      trimHex: 0xffb830,
      maxHp: 23000,
      segments: 7,
      advanceSpeed: 1.60,
      salvoLanes: 2,
      salvoInterval: 1.16,
      salvoDamage: 12,
      rewardCoins: 680,
    },
  }),
  buildMarathonSector({
    stageNumber: 4,
    title: 'Thunderhead Divide',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 304,
    hpScale: 1.72,
    gateK: 1.56,
    negGateBase: -30,
    posGateBase: 3,
    enemyBaseHp: 27.0,
    enemyBaseSpeed: 3.26,
    coinBase: 5,
    bruteName: 'Ironclad Goliath',
    bruteMaxHp: 20500,
    bruteSpeed: 2.68,
    bruteDamage: 13,
    bruteCoins: 540,
    boss: {
      name: 'Volt-Core Siege Mech',
      chassis: 'WARDEN_MECH',
      primaryHex: 0x1e2838,
      accentHex: 0xff2e58,
      trimHex: 0xffc938,
      maxHp: 26500,
      segments: 7,
      advanceSpeed: 1.64,
      salvoLanes: 2,
      salvoInterval: 1.12,
      salvoDamage: 13,
      rewardCoins: 840,
    },
  }),
  buildMarathonSector({
    stageNumber: 5,
    title: 'Tempest Cable Viaduct',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 312,
    hpScale: 2.02,
    gateK: 1.80,
    negGateBase: -32,
    posGateBase: 3,
    enemyBaseHp: 32.0,
    enemyBaseSpeed: 3.34,
    coinBase: 6,
    bruteName: 'Tempest Goliath',
    bruteMaxHp: 24500,
    bruteSpeed: 2.74,
    bruteDamage: 14,
    bruteCoins: 660,
    boss: {
      name: 'Tempest Arachnid',
      chassis: 'KRAKEN_WALKER',
      primaryHex: 0x1a2c42,
      accentHex: 0x28f8dc,
      trimHex: 0xff3b5c,
      maxHp: 30500,
      segments: 8,
      advanceSpeed: 1.68,
      salvoLanes: 2,
      salvoInterval: 1.08,
      salvoDamage: 14,
      rewardCoins: 1020,
    },
  }),
  buildMarathonSector({
    stageNumber: 6,
    title: 'Twin-Bulkhead Overwatch',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 318,
    hpScale: 2.34,
    gateK: 2.06,
    negGateBase: -34,
    posGateBase: 3,
    enemyBaseHp: 38.0,
    enemyBaseSpeed: 3.42,
    coinBase: 6,
    bruteName: 'Overwatch Goliath',
    bruteMaxHp: 29000,
    bruteSpeed: 2.80,
    bruteDamage: 14,
    bruteCoins: 800,
    boss: {
      name: 'Aegis Dreadnought',
      chassis: 'SIEGE_TANK',
      primaryHex: 0x223246,
      accentHex: 0xe62454,
      trimHex: 0x38f6ff,
      maxHp: 34500,
      segments: 8,
      advanceSpeed: 1.72,
      salvoLanes: 2,
      salvoInterval: 1.04,
      salvoDamage: 14,
      rewardCoins: 1240,
    },
  }),
  buildMarathonSector({
    stageNumber: 7,
    title: 'Abyssal Strait Span',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 324,
    hpScale: 2.70,
    gateK: 2.35,
    negGateBase: -36,
    posGateBase: 4,
    enemyBaseHp: 44.5,
    enemyBaseSpeed: 3.50,
    coinBase: 7,
    bruteName: 'Abyssal Goliath',
    bruteMaxHp: 34000,
    bruteSpeed: 2.86,
    bruteDamage: 15,
    bruteCoins: 960,
    boss: {
      name: 'Kraken Command Rig',
      chassis: 'KRAKEN_WALKER',
      primaryHex: 0x162030,
      accentHex: 0xff2854,
      trimHex: 0x28f8dc,
      maxHp: 38500,
      segments: 9,
      advanceSpeed: 1.76,
      salvoLanes: 2,
      salvoInterval: 1.00,
      salvoDamage: 15,
      rewardCoins: 1480,
    },
  }),
  buildMarathonSector({
    stageNumber: 8,
    title: 'Vortex Partition Causeway',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 330,
    hpScale: 3.10,
    gateK: 2.66,
    negGateBase: -38,
    posGateBase: 4,
    enemyBaseHp: 52.0,
    enemyBaseSpeed: 3.58,
    coinBase: 8,
    bruteName: 'Vortex Goliath',
    bruteMaxHp: 39500,
    bruteSpeed: 2.94,
    bruteDamage: 16,
    bruteCoins: 1140,
    boss: {
      name: 'Obsidian Sovereign',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x181c28,
      accentHex: 0xe62048,
      trimHex: 0xffb830,
      maxHp: 42500,
      segments: 9,
      advanceSpeed: 1.80,
      salvoLanes: 2,
      salvoInterval: 0.96,
      salvoDamage: 16,
      rewardCoins: 1800,
    },
  }),
  buildMarathonSector({
    stageNumber: 9,
    title: 'Plasma Horizon Viaduct',
    boardLayout: 'STANDARD_BRIDGE',
    baseSpan: 336,
    hpScale: 3.54,
    gateK: 3.00,
    negGateBase: -40,
    posGateBase: 4,
    enemyBaseHp: 60.0,
    enemyBaseSpeed: 3.66,
    coinBase: 9,
    bruteName: 'Horizon Goliath',
    bruteMaxHp: 45500,
    bruteSpeed: 3.02,
    bruteDamage: 17,
    bruteCoins: 1360,
    boss: {
      name: 'Hyperion Warlord',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x1e2c42,
      accentHex: 0x28f8dc,
      trimHex: 0xffc845,
      maxHp: 46500,
      segments: 10,
      advanceSpeed: 1.84,
      salvoLanes: 2,
      salvoInterval: 0.93,
      salvoDamage: 17,
      rewardCoins: 2200,
    },
  }),
  buildMarathonSector({
    stageNumber: 10,
    title: 'Omega Stormwall Citadel',
    boardLayout: 'SPLIT_CAUSEWAY',
    baseSpan: 342,
    hpScale: 4.02,
    gateK: 3.38,
    negGateBase: -42,
    posGateBase: 4,
    enemyBaseHp: 69.0,
    enemyBaseSpeed: 3.74,
    coinBase: 10,
    bruteName: 'Omega Goliath',
    bruteMaxHp: 52000,
    bruteSpeed: 3.10,
    bruteDamage: 18,
    bruteCoins: 1650,
    boss: {
      name: 'Apex Sovereign Mech',
      chassis: 'SOVEREIGN_TITAN',
      primaryHex: 0x2c1c38,
      accentHex: 0xff2858,
      trimHex: 0x28f8dc,
      maxHp: 50000,
      segments: 10,
      advanceSpeed: 1.88,
      salvoLanes: 2,
      salvoInterval: 0.90,
      salvoDamage: 18,
      rewardCoins: 2800,
    },
  }),
];

export function getCampaignStage(stageNumber: number): StageDefinition {
  const safeStage = Number.isFinite(stageNumber) ? Math.floor(stageNumber) : 1;
  const idx = Math.max(0, Math.min(CAMPAIGN_STAGES.length - 1, safeStage - 1));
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
  const sNum = Number.isFinite(stageNumber) ? Math.max(1, Math.floor(stageNumber)) : 1;
  const scale = Math.pow(1.20, sNum - 1);
  const archetype = ENDLESS_CHASSIS_ROTATION[(sNum - 1) % ENDLESS_CHASSIS_ROTATION.length];
  const titleName = SPLIT_CAUSEWAY_TITLES[(sNum - 1) % SPLIT_CAUSEWAY_TITLES.length];
  const splitLaneCount: SplitLaneCount = sNum % 2 === 1 ? 2 : 3;

  return buildMarathonSector({
    stageNumber: sNum,
    title: titleName,
    boardLayout: 'SPLIT_CAUSEWAY',
    splitLaneCount,
    baseSpan: Math.min(345, 286 + sNum * 6),
    hpScale: 1.0 * scale,
    gateK: scale,
    negGateBase: -(22 + sNum * 2),
    posGateBase: Math.min(5, 2 + Math.floor(sNum / 3)),
    enemyBaseHp: 15.5 * scale,
    enemyBaseSpeed: Math.min(3.75, 3.05 + sNum * 0.07),
    coinBase: 3 + sNum,
    bruteName: `Causeway-${sNum} Goliath`,
    bruteMaxHp: Math.round(11500 * scale),
    bruteSpeed: Math.min(3.10, 2.48 + sNum * 0.06),
    bruteDamage: Math.min(18, 10 + Math.floor(sNum / 2)),
    bruteCoins: Math.round(310 * scale),
    boss: {
      name: `Causeway-${sNum} ${archetype.label}`,
      chassis: archetype.chassis,
      primaryHex: archetype.primaryHex,
      accentHex: archetype.accentHex,
      trimHex: archetype.trimHex,
      maxHp: Math.round(16500 * Math.pow(1.18, sNum - 1)),
      segments: Math.min(10, 6 + Math.floor(sNum / 2)),
      advanceSpeed: Math.min(1.96, 1.52 + sNum * 0.04),
      salvoLanes: 2,
      salvoInterval: Math.max(0.86, 1.22 - (sNum - 1) * 0.04),
      salvoDamage: Math.min(18, 10 + Math.floor(sNum / 2)),
      rewardCoins: Math.round(420 + sNum * 125 * scale),
    },
  });
}

/**
 * Generates deterministic 2-Act escalating sectors for Endless Viaduct Mode,
 * alternating Standard Midnight Viaduct (odd waves) & Split Causeway (even waves)!
 */
export const ENDLESS_WAVE_BASE_SCALE = 1.2;
export const ENDLESS_WAVE_GROWTH_BASE = 2.52;
export const ENDLESS_WAVE_SPEED_GROWTH = 1.03;
export const ENDLESS_COIN_CAP_WAVE = 5;

export function generateEndlessWaveStage(waveNumber: number): StageDefinition {
  const w = Number.isFinite(waveNumber) ? Math.max(1, Math.floor(waveNumber)) : 1;
  const scale = ENDLESS_WAVE_BASE_SCALE * Math.pow(ENDLESS_WAVE_GROWTH_BASE, w - 1);
  const speedScale = Math.pow(ENDLESS_WAVE_SPEED_GROWTH, w - 1);
  const coinWave = Math.min(ENDLESS_COIN_CAP_WAVE, w);
  const coinScale = Math.pow(1.20, coinWave - 1);
  const archetype = ENDLESS_CHASSIS_ROTATION[(w - 1) % ENDLESS_CHASSIS_ROTATION.length];
  const boardLayout: BoardLayout = w % 2 === 0 ? 'SPLIT_CAUSEWAY' : 'STANDARD_BRIDGE';
  const splitLaneCount: SplitLaneCount = Math.ceil(w / 2) % 2 === 1 ? 2 : 3;

  return buildMarathonSector({
    stageNumber: w,
    title: boardLayout === 'SPLIT_CAUSEWAY' ? `Endless Causeway ${w}` : `Endless Viaduct ${w}`,
    boardLayout,
    splitLaneCount,
    baseSpan: 296,
    hpScale: Math.pow(1.45, w - 1) * 1.4,
    gateK: Math.pow(1.35, w - 1),
    negGateBase: -(22 + w * 2),
    posGateBase: Math.min(5, 2 + Math.floor(w / 3)),
    enemyBaseHp:
      (boardLayout === 'SPLIT_CAUSEWAY' ? (w === 2 ? 4.2 : 13.5) : 15.0) * scale,
    enemyBaseSpeed: Number(Math.min(6.5, 3.05 * speedScale).toFixed(2)),
    coinBase: 3 + coinWave,
    bruteName: `Wave-${w} Goliath`,
    bruteMaxHp: Math.round(11200 * Math.pow(ENDLESS_WAVE_GROWTH_BASE, w - 1) * 1.25),
    bruteSpeed: Number(Math.min(4.8, 2.46 * speedScale).toFixed(2)),
    bruteDamage: Math.min(18, 10 + Math.floor(w / 2)),
    bruteCoins: Math.round(290 * coinScale),
    boss: {
      name: `Sector-${w} ${archetype.label}`,
      chassis: archetype.chassis,
      primaryHex: archetype.primaryHex,
      accentHex: archetype.accentHex,
      trimHex: archetype.trimHex,
      maxHp: Math.round(16000 * Math.pow(1.75, w - 1) * 1.15),
      segments: Math.min(10, 6 + Math.floor(w / 2)),
      advanceSpeed: Number(Math.min(3.2, 1.50 * speedScale).toFixed(2)),
      salvoLanes: 2,
      salvoInterval: Math.max(0.86, 1.22 - (w - 1) * 0.04),
      salvoDamage: Math.min(18, 10 + Math.floor(w / 2)),
      rewardCoins: Math.round(410 + coinWave * 120 * coinScale),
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
