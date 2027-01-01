export type GameState = 'PRE_RUN' | 'RUNNING' | 'BOSS_FIGHT' | 'PAUSED' | 'VICTORY' | 'DEFEAT';

export type MenuTabId = 'BATTLE' | 'UPGRADES' | 'ARMORY' | 'MAP';

export type ArmorySubTabId = 'WEAPONS' | 'BOSSES';

export type BossChassisId =
  | 'WARDEN_MECH'
  | 'SIEGE_TANK'
  | 'KRAKEN_WALKER'
  | 'SOVEREIGN_TITAN';

export type GameMode = 'CAMPAIGN' | 'SPLIT_CAUSEWAY' | 'ENDLESS';

export type DifficultyTier = 'NORMAL' | 'HARD' | 'NIGHTMARE';

export type BoardLayout = 'STANDARD_BRIDGE' | 'SPLIT_CAUSEWAY';

export type EnemyVisualRank = 0 | 1 | 2;

export type SplitNodeReward =
  | { readonly kind: 'GATE'; readonly operator: 'ADD' | 'MUL'; readonly value: number }
  | { readonly kind: 'WEAPON'; readonly weaponTier: WeaponTierId }
  | { readonly kind: 'COINS'; readonly coins: number };

export interface SplitBarrelNodeDefinition {
  readonly barrelHp: number;
  readonly reward: SplitNodeReward;
}

export interface SplitHordeEchelonDefinition {
  readonly startZ: number;
  readonly rows: number;
  readonly cols: number;
  readonly rank: EnemyVisualRank;
  readonly hpPerUnit: number;
  readonly speed: number;
  readonly coinPerKill: number;
  readonly rowSpacingZ?: number;
  readonly shooterRatio?: number;
  readonly chargerRatio?: number;
}

export type SplitLaneCount = 2 | 3;

export interface SplitCausewayDefinition {
  readonly laneCount?: SplitLaneCount;
  readonly siegeColumnSpan: number;
  readonly marchSpeed: number;
  readonly dividerStartZ: number;
  readonly dividerLength: number;
  readonly leftQueue: ReadonlyArray<SplitBarrelNodeDefinition>;
  /** v8.8.0 High-stakes Right-Lane Mega-Jackpot vault tire-stack queue (+15 / x2.0 / +50 / Lv4-5 Weapons) */
  readonly rightQueue?: ReadonlyArray<SplitBarrelNodeDefinition>;
  readonly rightEchelons: ReadonlyArray<SplitHordeEchelonDefinition>;
  readonly goliathSpawns: ReadonlyArray<MidBridgeBruteDefinition>;
}

export type WeaponTierId = 1 | 2 | 3 | 4 | 5;

export type ProjectilePattern = 'SINGLE' | 'BURST_2' | 'TWIN_CONVERGE' | 'PIERCING';

export interface WeaponSpec {
  readonly tier: WeaponTierId;
  readonly name: string;
  readonly shortBadge: string;
  readonly pattern: ProjectilePattern;
  readonly fireRate: number;
  readonly damageMultiplier: number;
  readonly projectileSpeed: number;
  readonly pierceCount: number;
  readonly spreadRadians: number;
  readonly colorHex: number;
  readonly bossArmorFactor: number;
  /** Multiplier against Heavy Juggernauts, Tire Barricades, Brutes, and Bosses (Lv3 Rifle armor-piercing specialty). */
  readonly armorBonus: number;
  /** Per-hit micro-knockback distance in meters against regular enemies (scaled down on heavies). */
  readonly knockbackStrength: number;
}

export type GateOperator = 'ADD' | 'MUL' | 'DIV';

export type LaneSide = 'LEFT' | 'CENTER' | 'RIGHT';

export type ObstacleLane = 'LEFT' | 'CENTER' | 'RIGHT' | 'LEFT_MID' | 'RIGHT_MID';

export type DrumRewardType = 'COINS' | 'WEAPON' | 'RECRUIT';

export interface GateDefinition {
  readonly operator: GateOperator;
  readonly initialValue: number;
  readonly damagePerIncrement: number;
  readonly isLocked: boolean;
  /** Optional per-gate upper ceiling for shootable ADD/MUL gates (clamped by global safety ceiling). */
  readonly maxValue?: number;
  /** Hides operator/value behind a mystery '?' curtain until shot or within close range */
  readonly isMystery?: boolean;
  /** Optional lateral oscillation amplitude (meters) & angular frequency (rad/s) */
  readonly oscillateAmp?: number;
  readonly oscillateSpeed?: number;
}

export interface GatePairDefinition {
  readonly z: number;
  readonly left: GateDefinition | null;
  readonly center?: GateDefinition | null;
  readonly right: GateDefinition | null;
  /** Optional full-bridge shootable gate (e.g. X1.0 -> X1.7 fractional multiplier across roadway) */
  readonly full?: GateDefinition | null;
}

export interface SupplyDrumDefinition {
  readonly z: number;
  readonly lane: ObstacleLane;
  readonly hp: number;
  readonly rewardType: DrumRewardType;
  /** Coin payout, WeaponTierId (2..5), or recruit soldier count */
  readonly rewardValue: number;
  /** Forward rolling speed toward the squad (+Z m/s) on Standard Bridge */
  readonly rollSpeed?: number;
  /** v8.2 Red-banded Spiked Hazard Drum: heavier HP, heavy lethal-capable crash casualties, minimal scrap on shatter */
  readonly isHazard?: boolean;
}

export interface TireStackDefinition {
  readonly z: number;
  readonly lane: 'LEFT' | 'CENTER' | 'RIGHT';
  readonly breakCount: number;
  readonly weaponTier?: WeaponTierId;
  readonly coinReward?: number;
}

export type WildcardModifierId =
  | 'NONE'
  | 'SPREAD_FAN'
  | 'BLAST_BOLTS'
  | 'COIN_FRENZY'
  | 'SHIELD_AEGIS'
  | 'AIR_STRIKE';

export interface WildcardOrbDefinition {
  readonly z: number;
  readonly lane: LaneSide | 'CENTER';
  readonly modifier: Exclude<WildcardModifierId, 'NONE'>;
}

export type EnemyArchetypeId = 0 | 1 | 2;

export type WaveFormation =
  | 'STANDARD'
  | 'SHIELD_PHALANX'
  | 'PINCER_FLANK'
  | 'WEDGE_BLITZ'
  | 'FIRING_SQUAD'
  | 'HORDE_TIDAL_WAVE';

export interface EnemyWaveDefinition {
  readonly z: number;
  readonly lane: LaneSide | 'CENTER';
  readonly count: number;
  readonly hpPerEnemy: number;
  readonly speed: number;
  readonly heavyCount?: number;
  readonly vanguardRatio?: number;
  readonly coinPerKill?: number;
  /** Number of backline ranged shooters firing telegraphed lane bolts */
  readonly shooterCount?: number;
  /** Number of heavy vanguard chargers capable of telegraphed lane sprints */
  readonly chargerCount?: number;
  /** Maximum rear-tail length (meters) this wave should stretch along -Z to stay clear of trailing walls/gates */
  readonly maxDepthMeters?: number;
  /** In-wave volatile fuel barrels that blast nearby grunts on shatter */
  readonly explosiveBarrels?: number;
  /** Weaving golden pinata runners that burst for 8x coins on kill */
  readonly goldenRunners?: number;
  /** v8.3 Tactical enemy wave formation geometry & combat behavior */
  readonly formation?: WaveFormation;
}

export interface BossDefinition {
  readonly name: string;
  readonly chassis: BossChassisId;
  readonly primaryHex: number;
  readonly accentHex: number;
  readonly trimHex: number;
  readonly maxHp: number;
  readonly segments: number;
  readonly advanceSpeed: number;
  readonly salvoLanes: 1 | 2;
  readonly salvoInterval: number;
  readonly salvoDamage: number;
  readonly rewardCoins: number;
}

export interface MidBridgeBruteDefinition {
  readonly z: number;
  readonly name: string;
  readonly maxHp: number;
  readonly speed: number;
  readonly clubDamage: number;
  readonly coinReward: number;
  /** Optional starting lateral lane X (e.g. ±2.25 for Twin Giant Brute duels) */
  readonly initialX?: number;
  /** Optional staggered initial attack delay in seconds so Twin Brutes alternate club swings */
  readonly startAttackDelay?: number;
}

export interface StageDefinition {
  readonly stageNumber: number;
  readonly title: string;
  readonly boardLayout?: BoardLayout;
  readonly trackLength: number;
  readonly supplyDrums: SupplyDrumDefinition[];
  readonly gatePairs: GatePairDefinition[];
  readonly tireStacks: TireStackDefinition[];
  readonly enemyWaves: EnemyWaveDefinition[];
  readonly wildcardOrbs?: ReadonlyArray<WildcardOrbDefinition>;
  readonly midBrute?: MidBridgeBruteDefinition;
  readonly midBrutes?: ReadonlyArray<MidBridgeBruteDefinition>;
  readonly splitCauseway?: SplitCausewayDefinition;
  readonly boss: BossDefinition;
}

export type UpgradeKey = 'fireRate' | 'bulletPower' | 'startingSquad' | 'warChest';

export interface UpgradeLevels {
  fireRate: number;
  bulletPower: number;
  startingSquad: number;
  warChest: number;
}

export type SkinThemeId = 'TACTICAL' | 'UNICORN';

export type GraphicsQuality = 'hd' | 'med';

export interface GameSettings {
  muted: boolean;
  haptics: boolean;
  skinTheme: SkinThemeId;
  skinDefaultV72Applied?: boolean;
  quality: GraphicsQuality;
}

export interface SaveDataV1 {
  version: 1;
  coins: number;
  gems: number;
  unlockedStage: number;
  selectedStage: number;
  selectedMode: GameMode;
  difficulty: DifficultyTier;
  splitCausewayStage: number;
  bestSplitStage: number;
  unicornUnlocked: boolean;
  ftueStep: number;
  critLaneHintShown?: boolean;
  upgrades: UpgradeLevels;
  highScoreSquad: number;
  bestEndlessDistance: number;
  settings: GameSettings;
}

export interface RunSummary {
  outcome: 'VICTORY' | 'DEFEAT';
  mode: GameMode;
  difficulty: DifficultyTier;
  stageNumber: number;
  distanceMeters: number;
  progressRatio: number;
  enemiesDefeated: number;
  drumsBroken: number;
  gatesFlipped: number;
  peakSquad: number;
  liveCoinsEarned: number;
  distanceCoins: number;
  killCoins: number;
  bonusCoins: number;
  warChestMultiplier: number;
  difficultyMultiplier: number;
  totalCoinsEarned: number;
  gemsEarned?: number;
  secondChanceUsed?: boolean;
}

export interface TelemetrySnapshot {
  state: GameState;
  mode: GameMode;
  difficulty: DifficultyTier;
  boardLayout: BoardLayout;
  stage: number;
  coins: number;
  liveCoinsThisRun: number;
  logicalSquad: number;
  visualSquad: number;
  squadX: number;
  squadZ: number;
  progress: number;
  weaponTier: WeaponTierId;
  weaponBadge: string;
  bruteHp: number;
  bruteMaxHp: number;
  marchHaltedByBrute: boolean;
  recommendedDodgeX: number | null;
  bossHp: number;
  bossMaxHp: number;
  bossEnraged: boolean;
  splitQueueRemaining: number;
  splitRightAlive: number;
  splitClosestThreatZ: number | null;
  drumsBrokenThisRun: number;
  gatesFlippedThisRun: number;
  tiresBrokenThisRun: number;
  weaponLocksTriggeredThisRun: number;
  enemiesDefeatedThisRun: number;
  bossSalvosDodgedThisRun: number;
  enemyShotsDodgedThisRun: number;
  activeEnemyBolts: number;
  activeBullets: number;
  activeParticles: number;
  skinTheme: SkinThemeId;
  wildcard?: WildcardModifierId;
  comboStreak?: number;
  overdriveActive?: boolean;
  feverCharge?: number;
  feverActive?: boolean;
  shieldActive?: boolean;
  secondChanceUsed?: boolean;
  gems?: number;
  weaponOvercharge?: number;
  queuedBonusSoldiers?: number;
  quality?: GraphicsQuality;
  splitLaneCount?: SplitLaneCount;
  activeSlideRewards?: number;
  upgrades: UpgradeLevels;
}
