import * as THREE from 'three';
import { SoundSynthesizer } from '../audio/SoundSynthesizer';
import { BossEntity } from '../entities/BossEntity';
import { EnemyProjectileSystem } from '../entities/EnemyProjectileSystem';
import { type EliminatedEnemyEvent, EnemyWaveSlot } from '../entities/EnemyWave';
import { GatePairSlot } from '../entities/GatePair';
import { MidBridgeBrute } from '../entities/MidBridgeBrute';
import {
  SplitCausewayController,
  type SplitSlidePickupClaim,
} from '../entities/SplitCausewayController';
import { SquadController } from '../entities/SquadController';
import { SupplyDrumSlot } from '../entities/SupplyDrum';
import {
  computeBarricadeCrashAttrition,
  TireWeaponStackSlot,
} from '../entities/TireWeaponStack';
import {
  type ActiveWildcardOrbKind,
  WildcardOrbSystem,
} from '../entities/WildcardOrbSystem';
import { computeSquadOuterRadius } from '../math/formationMath';
import { formatGateLabel, resolveGateSquadCount } from '../math/gateMath';
import {
  attemptGemEvolutionJump,
  attemptPurchaseUpgrade,
  computeLossPayoutCap,
  computeRunCoinPayout,
  computeRunGemPayout,
  estimateStageWinCoins,
  formatCoinAmount,
  formatUpgradeStatPreview,
  getBulletPowerMultiplier,
  getDifficultyProfile,
  getFireRateMultiplier,
  getGemSoldierBoostCost,
  getStarterWeaponTier,
  getStartingSquadCount,
  getUpgradeDisplayTitle,
  getWarChestMultiplier,
  isDifficultyUnlocked,
  isEndlessModeUnlocked,
  isSplitModeUnlocked,
  isUnicornSkinUnlocked,
  MAX_GEM_SOLDIER_BOOST,
  UPGRADE_ORDER,
} from '../math/progressionMath';
import {
  COMMANDO_MODEL_SCALE,
  formatWeaponBadge,
  getWeaponDisplaySpec,
  getWeaponOverchargeLabel,
  getWeaponOverchargeMultiplier,
  MAX_OVERFLOW_EVENT_BASE_COINS,
  MAX_SQUAD_COUNT,
  MAX_VISUAL_SOLDIERS,
  OVERFLOW_SQUAD_COIN_BONUS,
  PLASMA_KILL_SPLASH_RADIUS,
  PLASMA_KILL_SPLASH_RATIO,
  resolveWeaponPickup,
  WEAPON_SPECS,
} from '../math/weaponMath';
import { BridgeEnvironment } from '../rendering/BridgeEnvironment';
import { CombatTextOverlay } from '../rendering/CombatTextOverlay';
import { CombatVfxRenderer } from '../rendering/CombatVfxRenderer';
import { FlyingWeaponSystem } from '../rendering/FlyingWeaponSystem';
import { InstancedBatchRenderer } from '../rendering/InstancedBatchRenderer';
import {
  SceneManager,
  type CameraFramingMode,
  type ScreenProjection,
} from '../rendering/SceneManager';
import {
  createShowcaseWeaponGroup,
  type ShowcaseWeaponRig,
} from '../rendering/WeaponRigFactory';
import { HudController } from '../ui/HudController';
import { GameLoop } from './GameLoop';
import { GameStateMachine } from './GameStateMachine';
import { InputController } from './InputController';
import { BulletPool, ParticlePool, RagdollPool } from './ObjectPool';
import { SaveManager } from './SaveManager';
import {
  applyDifficultyToStage,
  CAMPAIGN_STAGES,
  generateEndlessWaveStage,
  generateSplitCausewayStage,
  getBossVisualProfile,
  getCampaignStage,
} from './StageData';
import type {
  BoardLayout,
  DifficultyTier,
  GameMode,
  GraphicsQuality,
  MenuTabId,
  MidBridgeBruteDefinition,
  RunSummary,
  SkinThemeId,
  SplitLaneCount,
  SplitNodeReward,
  StageDefinition,
  TelemetrySnapshot,
  UpgradeKey,
  WeaponTierId,
  WildcardModifierId,
} from './types';

const MAX_SUPPLY_DRUMS = 28;
const MAX_GATE_PAIRS = 6;
const MAX_TIRE_STACKS = 12;
const MAX_ENEMY_WAVES = 8;
const MAX_MID_BRUTES = 2;
const RAINBOW_SPARK_HEX = [
  0xff295c,
  0xff8c1a,
  0xffe82b,
  0x22eb6a,
  0x249dff,
  0xb83bff,
] as const;
const BEST_PROGRESS_STORAGE_KEY = 'bridge_blitz_best_progress_v1';

/**
 * Pure non-negative delta credit helper ensuring Second Chance revives never
 * double-credit Star Gems already granted on an earlier Defeat in the same run.
 */
export function computeRunGemCreditDelta(
  totalRunGems: number,
  alreadyCreditedGems: number
): number {
  const safeTotal =
    Number.isFinite(totalRunGems) && totalRunGems > 0 ? Math.floor(totalRunGems) : 0;
  const safeCredited =
    Number.isFinite(alreadyCreditedGems) && alreadyCreditedGems > 0
      ? Math.floor(alreadyCreditedGems)
      : 0;
  return Math.max(0, safeTotal - safeCredited);
}

export class BridgeBlitzGame {
  private readonly saveManager = new SaveManager();
  private readonly stateMachine = new GameStateMachine();
  private readonly sound: SoundSynthesizer;
  private readonly sceneManager: SceneManager;
  private readonly bridgeEnv: BridgeEnvironment;
  private readonly bulletPool = new BulletPool(2600);
  private readonly particlePool = new ParticlePool(1200);
  private readonly ragdollPool = new RagdollPool(96);
  private readonly batchRenderer: InstancedBatchRenderer;
  private readonly vfx: CombatVfxRenderer;
  private readonly flyingWeapons: FlyingWeaponSystem;
  private readonly enemyProjectiles: EnemyProjectileSystem;
  private readonly wildcardOrbs = new WildcardOrbSystem();
  private readonly combatText: CombatTextOverlay;

  private readonly squad = new SquadController();
  private readonly supplyDrums: SupplyDrumSlot[] = [];
  private readonly gatePairs: GatePairSlot[] = [];
  private readonly tireStacks: TireWeaponStackSlot[] = [];
  private readonly enemyWaves: EnemyWaveSlot[] = [];
  private readonly midBrutes: MidBridgeBrute[] = [
    new MidBridgeBrute(0),
    new MidBridgeBrute(1),
  ];
  private readonly splitCauseway = new SplitCausewayController();
  private readonly boss: BossEntity;

  private readonly hud: HudController;
  private readonly input: InputController;
  private readonly loop: GameLoop;

  private activeStageDef: StageDefinition;
  private activeMenuTab: MenuTabId = 'BATTLE';
  private hubPreviewWeaponTier: WeaponTierId = 1;
  private commandoFacingYaw = 0;

  // Streaming cursors for 400%-longer (1,120m-1,368m) bridges & Split Causeway Goliath waves
  private nextDrumCursor = 0;
  private nextGateCursor = 0;
  private nextTireCursor = 0;
  private nextWaveCursor = 0;
  private nextBruteCursor = 0;

  private sectorBaseZ = 0;
  private endlessWave = 1;
  private elapsedTime = 0;
  private coinFountainTimer = 0;
  private celebrateHopTimer = 0;
  private squadGoldGlowTimer = 0;
  private killCoinPopCooldown = 0;
  private readonly weaponEvolutionGroup = new THREE.Group();
  private readonly weaponEvolutionRigs: Record<
    SkinThemeId,
    Partial<Record<WeaponTierId, ShowcaseWeaponRig>>
  > = { TACTICAL: {}, UNICORN: {} };
  private activeWeaponEvolutionRig: ShowcaseWeaponRig | null = null;
  private weaponEvolutionTimer = 0;
  private bulletSparkTick = 0;
  private simulatedSteerDelta = 0;

  // Zero-GC scratch containers & bound callbacks for hot loops
  private readonly coinTargetNdc = { x: 0.82, y: 0.89 };
  private readonly debugProjLeft: ScreenProjection = { x: 0, y: 0, visible: false };
  private readonly debugProjRight: ScreenProjection = { x: 0, y: 0, visible: false };
  private readonly debugProjHorizon: ScreenProjection = { x: 0, y: 0, visible: false };
  private readonly debugProjFeet: ScreenProjection = { x: 0, y: 0, visible: false };
  private readonly debugProjHead: ScreenProjection = { x: 0, y: 0, visible: false };

  private readonly handleMagnetCoinArrived = (amount: number): void => {
    const wallet = this.saveManager.getData().coins;
    this.hud.recordMagnetizedCoinArrival(amount, wallet, this.liveCoinsThisRun);
    this.sound.playCoinPickup();
  };

  private readonly handleFlyingWeaponArrived = (
    tier: WeaponTierId,
    squadX: number,
    squadZ: number
  ): void => {
    const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
    this.celebrateHopTimer = 0.42;
    this.sceneManager.addShake(0.28);
    this.vfx.spawnShockwave(squadX, squadZ, 4.3, 0.44, isUnicorn ? 0xff4fa8 : 0xffd84d);
    this.vfx.spawnShockwave(squadX, squadZ, 2.9, 0.32, isUnicorn ? 0xffe44d : 0x38f6ff);
    this.vfx.spawnImpactSplash(squadX, 1.38, squadZ, 2.15, isUnicorn ? 0xff9ee8 : 0xffe46b);
    if (isUnicorn) {
      this.spawnRainbowSparkles(squadX, 1.45, squadZ, 24, 7.2);
    } else {
      this.spawnGoldConfettiShower(squadX, 1.32, squadZ, 20);
    }
    this.applyWeaponDrop(tier, squadX, squadZ);
  };

  private readonly handleFlyingWeaponTrailSpark = (
    x: number,
    y: number,
    z: number,
    tier: WeaponTierId
  ): void => {
    const trailCap = this.graphicsQuality === 'med' ? 540 : 1080;
    if (this.particlePool.activeCount >= trailCap) {
      return;
    }
    const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
    const colorHex = isUnicorn
      ? RAINBOW_SPARK_HEX[this.rainbowSparkCursor++ % RAINBOW_SPARK_HEX.length]
      : tier >= 4
        ? 0x38f6ff
        : 0xffdf4d;
    this.particlePool.spawn(x, y, z, 0, 1.2, 0.6, -4.5, 0.24, 0.16, colorHex);
  };

  private readonly handleSplitSlidePickupClaimed = (
    claim: SplitSlidePickupClaim
  ): void => {
    const { reward, x, z, isRightMegaVault } = claim;
    const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
    this.celebrateHopTimer = 0.38;
    this.hud.flashScreenFeedback('powerup');
    const burstHex = isRightMegaVault ? 0xffd244 : 0x28f8dc;

    if (reward.kind === 'GATE') {
      this.gatesFlippedThisRun++;
      this.sceneManager.addFovKick(isRightMegaVault ? 3.8 : 2.6);
      const prevSquad = this.squad.logicalCount;
      const nextSquad = resolveGateSquadCount(
        prevSquad,
        reward.operator,
        reward.value
      );
      const delta = nextSquad - prevSquad;
      const label = formatGateLabel(reward.operator, reward.value, true);

      this.applySquadCountWithOverflow(nextSquad, x, z);
      this.sound.playGateCollect(true);
      this.vfx.spawnShockwave(
        x,
        z,
        isRightMegaVault ? 4.4 : 3.1,
        0.40,
        isRightMegaVault ? 0xffd244 : 0x18f2c8
      );
      if (isRightMegaVault) {
        this.squadGoldGlowTimer = 0.95;
        this.batchRenderer.setSquadGoldGlow(1.0);
        this.spawnGoldConfettiShower(x, 1.5, z, 22);
      }
      this.particlePool.spawnBurst(
        x,
        1.15,
        z,
        isRightMegaVault ? 26 : 18,
        isRightMegaVault ? 6.8 : 5.8,
        burstHex,
        0.16,
        0.48
      );
      const deltaLabel = delta > 0 ? ` (+${delta})` : '';
      this.combatText.spawn(
        x,
        2.05,
        z,
        isRightMegaVault ? `VAULT ${label}!${deltaLabel}` : `${label}!${deltaLabel}`,
        isRightMegaVault ? 'gold' : 'positive',
        isRightMegaVault ? 1.18 : 1.02
      );
    } else if (reward.kind === 'WEAPON') {
      this.sceneManager.addShake(0.24);
      this.vfx.spawnShockwave(x, z, 3.8, 0.38, isUnicorn ? 0xff4fa8 : 0xffd84d);
      this.vfx.spawnImpactSplash(
        x,
        1.32,
        z,
        2.0,
        isUnicorn ? 0xff9ee8 : 0xffe46b
      );
      if (isUnicorn) {
        this.spawnRainbowSparkles(x, 1.4, z, 20, 6.8);
      } else {
        this.spawnGoldConfettiShower(x, 1.3, z, 16);
      }
      this.applyWeaponDrop(reward.weaponTier, x, z);
    } else {
      this.sound.playGateCollect(true);
      this.vfx.spawnShockwave(
        x,
        z,
        isRightMegaVault ? 4.0 : 2.9,
        0.36,
        0xffd244
      );
      this.spawnGoldConfettiShower(x, 1.45, z, isRightMegaVault ? 24 : 12);
      this.awardLiveCoins(reward.coins, x, z, true, isRightMegaVault ? 8 : 5);
    }
  };

  private graphicsQuality: GraphicsQuality = 'hd';
  private suppressBridgeLaunchUntilTs = 0;

  // Per-run counters
  private liveCoinsThisRun = 0;
  private liveCoinCarry = 0;
  private liveCoinsUnscaledThisRun = 0;
  private isRun1ThisAttempt = false;
  private run1FreeOverdriveTriggered = false;
  private run1GateHintActive = false;
  private bruteSwingsThisRun = 0;
  private drumsBrokenThisRun = 0;
  private enemiesDefeatedThisRun = 0;
  private gatesFlippedThisRun = 0;
  private gatesCollectedThisRun = 0;
  private tiresBrokenThisRun = 0;
  private weaponLocksThisRun = 0;
  private bossHitsThisRun = 0;
  private bossSegmentsBrokenThisRun = 0;
  private endlessBossesDefeatedThisRun = 0;
  private gemsCreditedThisRun = 0;
  private runGemBoostSoldiers = 0;
  private bossSalvosDodgedThisRun = 0;
  private enemyShotsDodgedThisRun = 0;
  private killStreak = 0;
  private killStreakTimer = 0;
  private lastSyncedComboStreak = -1;
  private lastSyncedComboFever = false;
  private activeWildcard: WildcardModifierId = 'NONE';
  private wildcardTimer = 0;
  private wildcardCycleCursor = 0;
  private lastSyncedWildcard: WildcardModifierId = 'NONE';
  private lastSyncedWildcardSec = -1;
  private overdriveWasActive = false;
  private feverCharge = 0;
  private feverActiveTimer = 0;
  private squadShieldCharges = 0;
  private reviveInvulnTimer = 0;
  private secondChanceUsedThisRun = false;
  private pendingSecondChanceEligible = false;
  private pendingReviveTargetState: 'RUNNING' | 'BOSS_FIGHT' = 'RUNNING';
  private pendingSummary: RunSummary | null = null;
  private pendingPrevBestProgress = 0;
  private runOrbRotationCounter = 0;
  private peakSquadThisRun = 1;
  private readonly aimGuideMesh: THREE.Mesh;
  private readonly aimGuideMat: THREE.MeshBasicMaterial;
  private aimGuideOpacity = 0;
  private readonly bestProgressByKey = new Map<string, number>();

  constructor() {
    const canvasContainer = document.getElementById('canvas-container');
    const combatTextContainer = document.getElementById('combat-text-layer');
    if (!canvasContainer || !combatTextContainer) {
      throw new Error('Required root DOM containers missing');
    }

    const initialSave = this.saveManager.getData();
    this.loadBestProgress();
    this.sound = new SoundSynthesizer(initialSave.settings);
    this.sceneManager = new SceneManager(canvasContainer);

    this.bridgeEnv = new BridgeEnvironment();
    this.sceneManager.scene.add(this.bridgeEnv.root);
    this.sceneManager.setArmorySurfaceMaps(
      this.bridgeEnv.textures.armoryDeckNormal,
      this.bridgeEnv.textures.armoryDeckRoughness
    );

    this.batchRenderer = new InstancedBatchRenderer(
      this.sceneManager.scene,
      this.bulletPool.capacity,
      this.particlePool.capacity
    );
    this.vfx = new CombatVfxRenderer(this.sceneManager.scene);
    this.flyingWeapons = new FlyingWeaponSystem(this.sceneManager.scene);
    this.enemyProjectiles = new EnemyProjectileSystem(this.sceneManager.scene);
    this.sceneManager.scene.add(this.wildcardOrbs.root);
    this.combatText = new CombatTextOverlay(combatTextContainer);

    // Subtle world-space Touch-Drag Lane-Aim Guide ribbon (NormalBlending, zero-GC)
    const aimGuideGeo = new THREE.PlaneGeometry(0.42, 16.0);
    aimGuideGeo.rotateX(-Math.PI / 2);
    this.aimGuideMat = new THREE.MeshBasicMaterial({
      color: 0x38f6ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.aimGuideMesh = new THREE.Mesh(aimGuideGeo, this.aimGuideMat);
    this.aimGuideMesh.visible = false;
    this.aimGuideMesh.renderOrder = 3;
    this.sceneManager.scene.add(this.aimGuideMesh);

    for (let i = 0; i < MAX_SUPPLY_DRUMS; i++) {
      const drum = new SupplyDrumSlot(i);
      this.supplyDrums.push(drum);
      this.sceneManager.scene.add(drum.root);
    }
    for (let i = 0; i < MAX_GATE_PAIRS; i++) {
      const pair = new GatePairSlot(i);
      this.gatePairs.push(pair);
      this.sceneManager.scene.add(pair.root);
    }
    for (let i = 0; i < MAX_TIRE_STACKS; i++) {
      const stack = new TireWeaponStackSlot(i);
      this.tireStacks.push(stack);
      this.sceneManager.scene.add(stack.root);
    }
    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      this.enemyWaves.push(new EnemyWaveSlot(i));
    }
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      this.sceneManager.scene.add(this.midBrutes[i].root);
    }
    this.sceneManager.scene.add(this.splitCauseway.root);
    this.weaponEvolutionGroup.visible = false;
    this.sceneManager.scene.add(this.weaponEvolutionGroup);
    this.boss = new BossEntity(this.sceneManager.scene);

    this.activeStageDef = applyDifficultyToStage(
      getCampaignStage(initialSave.selectedStage),
      initialSave.difficulty,
      this.runOrbRotationCounter
    );

    this.hud = new HudController({
      onStartMarch: () => this.startRunIfStaging(),
      onStartMarchPointerDown: (pointerId, clientX) => {
        this.input.beginExternalDrag(pointerId, clientX);
        this.startRunIfStaging();
      },
      onBuyUpgrade: (key) => this.handleBuyUpgrade(key),
      onBuyGemSoldier: () => this.handleBuyGemSoldier(),
      onBuyGemEvolve: () => this.handleBuyGemEvolve(),
      onSelectMode: (mode) => this.handleSelectMode(mode),
      onSelectDifficulty: (tier) => this.handleSelectDifficulty(tier),
      onSelectStageDirect: (stageNum) => this.handleSelectStageDirect(stageNum),
      onHubStateChange: (info) => {
        this.activeMenuTab = info.tab;
        this.hubPreviewWeaponTier = info.hubPreviewWeaponTier;
        this.hud.setArmoryFocusMode(info.tab === 'ARMORY');
        if (info.tab === 'ARMORY') {
          if (info.armorySubTab === 'WEAPONS') {
            this.sceneManager.configureArmoryWeapon(info.armoryWeaponTier);
          } else {
            const stageIdx = Math.max(
              0,
              Math.min(CAMPAIGN_STAGES.length - 1, info.armoryBossStage - 1)
            );
            this.sceneManager.configureArmoryBoss(CAMPAIGN_STAGES[stageIdx].boss);
          }
        }
      },
      onPauseRequest: () => this.handlePauseRequest(),
      onResumeRequest: () => this.handleResumeRequest(),
      onRestartRequest: () => this.handleRestartSector(),
      onRetreatToHubRequest: () => this.handleRetreatToHub(),
      onToggleSkin: () => this.handleToggleSkin(),
      onToggleMute: () => this.handleToggleMute(),
      onToggleHaptics: () => this.handleToggleHaptics(),
      onToggleQuality: () => this.handleToggleQuality(),
      onExportSave: () => this.handleExportSave(),
      onResetSave: () => this.handleResetSave(),
      onSummaryContinue: () => {
        this.hud.playIrisWipe(() => this.handleSummaryContinue());
      },
      onSummaryRetry: () => {
        this.hud.playIrisWipe(() => {
          this.hud.hideSummaryModal();
          this.prepareStagingArea();
          this.startRunIfStaging();
        });
      },
      onSummarySecondChance: () => this.handleUseSecondChance(),
      onDismissFtue: (step) => this.handleDismissFtue(step),
      onFireworkLaunchSound: (pitchStep) =>
        this.sound.playUnicornFireworkBurst(pitchStep),
    });

    this.stateMachine.onChange((next) => {
      this.hud.syncTopHudForState(next);
    });

    this.input = new InputController(canvasContainer, {
      onStartRequest: () => this.startRunIfStaging(),
      onBridgePointerLaunch: () => {
        if (this.stateMachine.state !== 'PRE_RUN') {
          return;
        }
        if (performance.now() < this.suppressBridgeLaunchUntilTs) {
          this.input.cancelActivePointer();
          return;
        }
        if (this.hud.isSettingsOpen) {
          this.hud.closeSettingsDrawer();
          this.suppressBridgeLaunchUntilTs = performance.now() + 260;
          this.input.cancelActivePointer();
          return;
        }
        if (this.hud.isModePopoverOpen) {
          this.hud.closeModePopover();
          this.suppressBridgeLaunchUntilTs = performance.now() + 260;
          this.input.cancelActivePointer();
          return;
        }
        if (this.activeMenuTab !== 'BATTLE') {
          return;
        }
        this.startRunIfStaging();
      },
      onMenuCanvasDrag: (dxPixels) => {
        if (this.stateMachine.state === 'PRE_RUN' && this.activeMenuTab === 'ARMORY') {
          this.sceneManager.rotateArmoryTurntable(dxPixels * 0.012);
        }
      },
      onTogglePause: () => {
        if (this.stateMachine.state === 'PAUSED') {
          this.handleResumeRequest();
        } else if (
          this.stateMachine.state === 'RUNNING' ||
          this.stateMachine.state === 'BOSS_FIGHT'
        ) {
          this.handlePauseRequest();
        }
      },
      onUpgradeShortcut: (idx) => {
        if (this.stateMachine.state === 'PRE_RUN') {
          this.handleBuyUpgrade(UPGRADE_ORDER[idx]);
        }
      },
      onFirstGesture: () => this.sound.unlockOnGesture(),
      onContinueModal: () => {
        if (this.hud.isUnicornPreCardSplashActive) {
          this.hud.revealUnicornVictoryCardEarly();
          return;
        }
        if (
          this.stateMachine.state === 'VICTORY' ||
          this.stateMachine.isWipeoutModalReady
        ) {
          this.handleSummaryContinue();
        }
      },
      getProjectedBridgeSpanPx: () =>
        this.sceneManager.getProjectedBridgeSpanPx(this.squad.renderZ),
    });

    this.applyGraphicsQuality(initialSave.settings.quality);
    this.applySkinTheme(initialSave.settings.skinTheme);
    this.prepareStagingArea();

    this.loop = new GameLoop(
      (fixedDt) => this.fixedUpdate(fixedDt),
      (realDt, alpha) => this.renderFrame(realDt, alpha)
    );
    this.loop.start();
  }

  private get activeBoardLayout(): BoardLayout {
    return this.activeStageDef.boardLayout ?? 'STANDARD_BRIDGE';
  }

  private getActiveBossDisplayName(theme: SkinThemeId): string {
    return getBossVisualProfile(this.activeStageDef.boss, theme).name;
  }

  private getStageBruteDefs(
    stage: StageDefinition
  ): ReadonlyArray<MidBridgeBruteDefinition> {
    if (stage.boardLayout === 'SPLIT_CAUSEWAY' && stage.splitCauseway) {
      return stage.splitCauseway.goliathSpawns;
    }
    if (stage.midBrutes && stage.midBrutes.length > 0) {
      return stage.midBrutes;
    }
    return stage.midBrute ? [stage.midBrute] : [];
  }

  private anyBruteAlive(): boolean {
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      const b = this.midBrutes[i];
      if (b.active && !b.defeated && b.hp > 0) {
        return true;
      }
    }
    return false;
  }

  private getHaltingBruteZ(squadZ: number): number | null {
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      return null;
    }
    let closestZ: number | null = null;
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      const b = this.midBrutes[i];
      if (b.isHaltingMarch(squadZ)) {
        if (closestZ === null || b.z > closestZ) {
          closestZ = b.z;
        }
      }
    }
    return closestZ;
  }

  private isAnyBruteHaltingMarch(squadZ: number): boolean {
    return this.getHaltingBruteZ(squadZ) !== null;
  }

  private getPrimaryBruteTelemetry(): { hp: number; maxHp: number } {
    let best: MidBridgeBrute | null = null;
    let bestZ = -999999;
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      const b = this.midBrutes[i];
      if (b.active && !b.defeated && b.hp > 0 && b.z > bestZ) {
        best = b;
        bestZ = b.z;
      }
    }
    if (best) {
      return { hp: best.hp, maxHp: best.maxHp };
    }
    return { hp: 0, maxHp: this.midBrutes[0].maxHp };
  }

  private computeSectorProgressRatio(): number {
    const state = this.stateMachine.state;
    if (state === 'VICTORY') {
      return 1;
    }
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      const effectiveState =
        state === 'PAUSED' ? this.stateMachine.resumeTargetState : state;
      if (effectiveState === 'BOSS_FIGHT' || this.splitCauseway.retractedForBoss) {
        return 1;
      }
      return this.splitCauseway.getProgress();
    }
    return Math.max(
      0,
      Math.min(1, (this.sectorBaseZ - this.squad.z) / this.activeStageDef.trackLength)
    );
  }

  private computeRunDistanceMeters(): number {
    const baseMarch = Math.max(0, -this.squad.z);
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      return Math.round(
        baseMarch + this.computeSectorProgressRatio() * this.activeStageDef.trackLength
      );
    }
    return baseMarch;
  }

  private loadBestProgress(): void {
    try {
      const raw = window.localStorage.getItem(BEST_PROGRESS_STORAGE_KEY);
      if (!raw) {
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      const obj = parsed as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          this.bestProgressByKey.set(key, Math.max(0, Math.min(1, val)));
        }
      }
    } catch {
      // Ignore restricted or corrupted storage
    }
  }

  private persistBestProgress(): void {
    try {
      const out: Record<string, number> = {};
      this.bestProgressByKey.forEach((val, key) => {
        out[key] = Number(val.toFixed(4));
      });
      window.localStorage.setItem(BEST_PROGRESS_STORAGE_KEY, JSON.stringify(out));
    } catch {
      // Ignore storage quota issues in restricted environments
    }
  }

  private getBestProgressKey(summary: RunSummary): string {
    return `${summary.mode}:${summary.stageNumber}:${summary.difficulty}`;
  }

  private recordRunProgressAndGetPreviousBest(summary: RunSummary): number {
    const key = this.getBestProgressKey(summary);
    const prevBest = this.bestProgressByKey.get(key) ?? 0;
    const clampedProgress = Math.max(0, Math.min(1, summary.progressRatio));
    if (clampedProgress > prevBest) {
      this.bestProgressByKey.set(key, clampedProgress);
      this.persistBestProgress();
    }
    return prevBest;
  }

  private syncEnvironmentVisuals(skinThemeOverride?: SkinThemeId): void {
    const skinTheme = skinThemeOverride ?? this.saveManager.getData().settings.skinTheme;
    const stageNumber = this.activeStageDef.stageNumber;
    this.bridgeEnv.setVisualTheme(skinTheme, stageNumber);
    this.sceneManager.setBiomeStage(stageNumber);
  }

  private syncComboHud(streak: number, feverActive: boolean): void {
    if (
      streak === this.lastSyncedComboStreak &&
      feverActive === this.lastSyncedComboFever
    ) {
      return;
    }
    this.lastSyncedComboStreak = streak;
    this.lastSyncedComboFever = feverActive;
    this.hud.updateComboMeter(streak, feverActive);
  }

  private syncWildcardHud(): void {
    const sec = this.activeWildcard === 'NONE' || this.wildcardTimer <= 0
      ? 0
      : Math.ceil(this.wildcardTimer);
    if (
      this.activeWildcard === this.lastSyncedWildcard &&
      sec === this.lastSyncedWildcardSec
    ) {
      return;
    }
    this.lastSyncedWildcard = this.activeWildcard;
    this.lastSyncedWildcardSec = sec;
    this.hud.updateWildcardModifier(this.activeWildcard, this.wildcardTimer);
  }

  private isOverdriveActive(): boolean {
    return this.feverActiveTimer > 0;
  }

  private addOverdriveCharge(deltaPct: number): void {
    if (deltaPct <= 0 || this.feverActiveTimer > 0) {
      return;
    }
    this.feverCharge = Math.min(100, this.feverCharge + deltaPct);
    if (this.feverCharge >= 100) {
      this.feverActiveTimer = 6.5;
      if (!this.overdriveWasActive) {
        this.overdriveWasActive = true;
        this.sound.playOverdriveActivate();
        this.hud.flashScreenFeedback('powerup');
        this.sceneManager.addFovKick(2.8);
        this.vfx.spawnShockwave(this.squad.x, this.squad.z, 3.8, 0.38, 0x38f6ff);
        this.combatText.spawn(
          this.squad.x,
          2.25,
          this.squad.z,
          'OVERDRIVE! 6.5s',
          'cyan',
          1.1,
          1.25
        );
      }
    }
  }

  private triggerNextWildcard(worldX: number, worldZ: number): void {
    const order: readonly WildcardModifierId[] = ['SPREAD_FAN', 'BLAST_BOLTS', 'COIN_FRENZY'];
    const next = order[this.wildcardCycleCursor % order.length];
    this.wildcardCycleCursor += 1;
    this.activeWildcard = next;
    this.wildcardTimer = 7.0;
    this.syncWildcardHud();
    this.sound.playOverdriveActivate();

    const hex = next === 'SPREAD_FAN' ? 0x38f6ff : next === 'BLAST_BOLTS' ? 0xff7834 : 0xffd84a;
    const label =
      next === 'SPREAD_FAN'
        ? 'SPREAD FAN 7s!'
        : next === 'BLAST_BOLTS'
          ? 'BLAST BOLTS 7s!'
          : 'COIN FRENZY 7s!';
    this.vfx.spawnShockwave(this.squad.x, this.squad.z, 3.6, 0.36, hex);
    this.combatText.spawn(
      worldX,
      2.35,
      worldZ,
      label,
      next === 'COIN_FRENZY' ? 'gold' : 'cyan',
      1.08,
      1.25
    );
  }

  private spawnEnemyDeathRagdoll(x: number, z: number, power = 1.0): void {
    if (this.ragdollPool.activeCount < 72) {
      this.ragdollPool.spawnKnockback(x, z, true, power * 1.12);
    }
  }

  private resolveEnemyKillBatch(
    kills: ReadonlyArray<EliminatedEnemyEvent>,
    count: number,
    isBlast = false
  ): void {
    if (count <= 0) {
      return;
    }
    const n = Math.min(count, kills.length);
    const lead = kills[0];
    this.enemiesDefeatedThisRun += n;
    this.addKillStreak(n, lead.x, 1.12, lead.z);

    let anyGolden = false;
    for (let k = 0; k < n; k++) {
      if (kills[k].isGolden) {
        anyGolden = true;
        break;
      }
    }
    this.sound.playEnemyPop(this.killStreak, anyGolden);

    const maxFx = Math.min(n, isBlast ? 5 : 3);
    for (let k = 0; k < maxFx; k++) {
      const ev = kills[k];
      this.vfx.spawnDeathSmokePuff(ev.x, 0.96, ev.z, ev.isHeavy ? 1.05 : 0.78);
      this.spawnEnemyDeathRagdoll(ev.x, ev.z, ev.isHeavy || isBlast ? 1.32 : 1.04);
    }

    let totalBaseCoins = 0;
    let goldenCoins = 0;
    let goldenX = lead.x;
    let goldenZ = lead.z;
    let stoppedCharger = false;
    let anyHeavy = false;
    for (let k = 0; k < n; k++) {
      const ev = kills[k];
      if (ev.isGolden) {
        goldenCoins += ev.coinReward;
        goldenX = ev.x;
        goldenZ = ev.z;
      } else {
        totalBaseCoins += ev.coinReward;
      }
      if (ev.stoppedCharger) {
        stoppedCharger = true;
      }
      if (ev.isHeavy) {
        anyHeavy = true;
      }
    }

    if (totalBaseCoins > 0) {
      const showKillCoinText =
        !isBlast && !stoppedCharger && (anyHeavy || this.killCoinPopCooldown <= 0);
      if (showKillCoinText && !anyHeavy) {
        this.killCoinPopCooldown = 0.16;
      }
      this.awardLiveCoins(
        totalBaseCoins,
        lead.x,
        lead.z,
        showKillCoinText,
        anyHeavy || isBlast ? 4 : 2
      );
    }
    if (goldenCoins > 0) {
      const earnedGold = this.awardLiveCoins(goldenCoins, goldenX, goldenZ, false, 7);
      this.vfx.spawnShockwave(goldenX, goldenZ, 3.3, 0.34, 0xffdf4d);
      this.spawnGoldConfettiShower(goldenX, 1.35, goldenZ, 12);
      this.combatText.spawn(
        goldenX,
        2.15,
        goldenZ,
        `GOLDEN +${formatCoinAmount(earnedGold)}!`,
        'gold',
        1.05,
        1.25
      );
    }
    if (stoppedCharger) {
      this.vfx.spawnShockwave(lead.x, lead.z, 2.8, 0.30, 0xffd84d);
      this.combatText.spawn(lead.x, 2.05, lead.z, 'CHARGER STOPPED!', 'gold', 0.92, 1.25);
    }
  }

  private onSquadDamaged(): void {
    this.killStreak = 0;
    this.killStreakTimer = 0;
    this.overdriveWasActive = this.feverActiveTimer > 0;
    this.hud.flashScreenFeedback('damage');
  }

  private addKillStreak(
    amount: number,
    sparkX?: number,
    sparkY?: number,
    sparkZ?: number
  ): void {
    if (amount <= 0) {
      return;
    }
    const prevStreak = this.killStreak;
    this.killStreak += amount;
    this.killStreakTimer = 3.2;

    let chargeGain = amount * 0.45;
    if (
      (prevStreak < 25 && this.killStreak >= 25) ||
      (prevStreak < 50 && this.killStreak >= 50) ||
      (prevStreak < 100 && this.killStreak >= 100)
    ) {
      chargeGain += 8;
    }
    this.addOverdriveCharge(chargeGain);

    if (
      this.killStreak >= 15 &&
      sparkX !== undefined &&
      sparkY !== undefined &&
      sparkZ !== undefined &&
      this.particlePool.activeCount < this.particlePool.capacity - 8
    ) {
      const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
      const sparkHex = isUnicorn
        ? RAINBOW_SPARK_HEX[this.rainbowSparkCursor++ % RAINBOW_SPARK_HEX.length]
        : (this.killStreak & 1) === 0
          ? 0xffdf4d
          : 0x38f6ff;
      const ang = this.elapsedTime * 9.5 + this.killStreak * 1.1;
      this.particlePool.spawn(
        sparkX,
        sparkY,
        sparkZ,
        Math.cos(ang) * 3.8,
        5.4,
        Math.sin(ang) * 3.2,
        -13.5,
        0.42,
        0.18,
        sparkHex
      );
    }
  }

  private handleDismissFtue(nextStep: number): void {
    const clamped = Math.max(0, Math.min(3, Math.round(nextStep)));
    const updated = this.saveManager.update((draft) => {
      if (clamped > draft.ftueStep) {
        draft.ftueStep = clamped;
      }
    });
    this.hud.syncFtue(updated.ftueStep, this.stateMachine.state);
  }

  private syncHudSaveState(save = this.saveManager.getData()): void {
    this.hud.syncSaveState(
      save,
      this.activeStageDef.title,
      this.getActiveBossDisplayName(save.settings.skinTheme),
      this.endlessWave,
      this.activeBoardLayout,
      this.runGemBoostSoldiers
    );
  }

  private applyGraphicsQuality(quality: GraphicsQuality): void {
    const normalized: GraphicsQuality = quality === 'med' ? 'med' : 'hd';
    this.graphicsQuality = normalized;
    this.sceneManager.setGraphicsQuality(normalized);
    this.bridgeEnv.setGraphicsQuality(normalized);
    this.vfx.setGraphicsQuality(normalized);
    this.hud.setGraphicsQuality(normalized);
  }

  private prepareStagingArea(): void {
    const save = this.saveManager.getData();
    this.endlessWave = 1;
    this.sectorBaseZ = 0;
    this.liveCoinsThisRun = 0;
    this.liveCoinCarry = 0;
    this.liveCoinsUnscaledThisRun = 0;
    this.isRun1ThisAttempt = false;
    this.run1FreeOverdriveTriggered = false;
    this.run1GateHintActive = false;
    this.bruteSwingsThisRun = 0;
    this.hud.clearBossMessage();
    this.drumsBrokenThisRun = 0;
    this.enemiesDefeatedThisRun = 0;
    this.gatesFlippedThisRun = 0;
    this.gatesCollectedThisRun = 0;
    this.tiresBrokenThisRun = 0;
    this.weaponLocksThisRun = 0;
    this.bossHitsThisRun = 0;
    this.bossSegmentsBrokenThisRun = 0;
    this.endlessBossesDefeatedThisRun = 0;
    this.gemsCreditedThisRun = 0;
    this.endlessSplitClearedMeters = 0;
    this.bossSalvosDodgedThisRun = 0;
    this.enemyShotsDodgedThisRun = 0;
    this.killStreak = 0;
    this.killStreakTimer = 0;
    this.lastSyncedComboStreak = -1;
    this.lastSyncedComboFever = false;
    this.activeWildcard = 'NONE';
    this.wildcardTimer = 0;
    this.wildcardCycleCursor = 0;
    this.lastSyncedWildcard = 'NONE';
    this.lastSyncedWildcardSec = -1;
    this.overdriveWasActive = false;
    this.feverCharge = 0;
    this.feverActiveTimer = 0;
    this.squadShieldCharges = 0;
    this.reviveInvulnTimer = 0;
    this.secondChanceUsedThisRun = false;
    this.pendingSecondChanceEligible = false;
    this.pendingReviveTargetState = 'RUNNING';
    this.hud.updateWildcardModifier('NONE', 0);
    this.hud.updateCombatMeters(0, false, false, false);
    this.pendingSummary = null;
    this.pendingPrevBestProgress = 0;
    this.coinFountainTimer = 0;
    this.celebrateHopTimer = 0;
    this.squadGoldGlowTimer = 0;
    this.killCoinPopCooldown = 0;
    this.weaponEvolutionTimer = 0;
    this.weaponEvolutionGroup.visible = false;
    this.aimGuideOpacity = 0;
    this.aimGuideMesh.visible = false;
    this.batchRenderer.setSquadGoldGlow(0);
    this.commandoFacingYaw = 0;

    this.bulletPool.clear();
    this.particlePool.clear();
    this.ragdollPool.clear();
    this.vfx.clear();
    this.flyingWeapons.clear();
    this.enemyProjectiles.clear();
    this.wildcardOrbs.clear();
    this.combatText.clear();
    this.input.resetFrameDeltas();
    this.simulatedSteerDelta = 0;

    const baseStage =
      save.selectedMode === 'ENDLESS'
        ? generateEndlessWaveStage(1)
        : save.selectedMode === 'SPLIT_CAUSEWAY'
          ? generateSplitCausewayStage(save.splitCausewayStage)
          : getCampaignStage(save.selectedStage);
    this.activeStageDef = applyDifficultyToStage(
      baseStage,
      save.difficulty,
      this.runOrbRotationCounter
    );

    const startTroops =
      getStartingSquadCount(save.upgrades.startingSquad) + this.runGemBoostSoldiers;
    this.peakSquadThisRun = startTroops;
    this.squad.resetForRun(startTroops);
    const starterTier = getStarterWeaponTier(save.upgrades.bulletPower);
    this.squad.weaponTier = starterTier;
    this.squad.weaponOvercharge = 0;
    this.hubPreviewWeaponTier = starterTier;
    this.hud.setHubPreviewWeaponTier(starterTier);

    this.populateSectorEntities(this.activeStageDef, 0);
    this.applySkinTheme(save.settings.skinTheme);
    this.syncEnvironmentVisuals(save.settings.skinTheme);

    this.stateMachine.transitionTo('PRE_RUN');
    this.hud.hidePauseModal();
    this.hud.hideSummaryModal();
    this.syncComboHud(0, false);
    this.hud.setStagingVisible(true);
    this.syncHudSaveState(save);
    this.hud.syncFtue(save.ftueStep, 'PRE_RUN');
    this.hud.syncTopHudForState('PRE_RUN');
    this.hud.updateTrackProgress(
      0,
      save.selectedMode,
      0,
      this.endlessWave,
      save.splitCausewayStage
    );
  }

  private populateSectorEntities(stage: StageDefinition, zBase: number): void {
    this.wildcardOrbs.configureStage(stage.wildcardOrbs ?? [], zBase);
    const isSplit =
      stage.boardLayout === 'SPLIT_CAUSEWAY' && Boolean(stage.splitCauseway);

    if (isSplit && stage.splitCauseway) {
      for (let i = 0; i < MAX_SUPPLY_DRUMS; i++) {
        this.supplyDrums[i].hide();
      }
      for (let i = 0; i < MAX_GATE_PAIRS; i++) {
        this.gatePairs[i].hide();
      }
      for (let i = 0; i < MAX_TIRE_STACKS; i++) {
        this.tireStacks[i].hide();
      }
      for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
        this.enemyWaves[i].hide();
      }
      for (let i = 0; i < MAX_MID_BRUTES; i++) {
        this.midBrutes[i].hide();
      }

      this.nextDrumCursor = 0;
      this.nextGateCursor = 0;
      this.nextTireCursor = 0;
      this.nextWaveCursor = 0;
      this.nextBruteCursor = 0;

      this.splitCauseway.configure(stage.splitCauseway, zBase);
      this.bridgeEnv.configureBoardLayout(
        'SPLIT_CAUSEWAY',
        this.splitCauseway.dividerTipZ,
        this.splitCauseway.laneCount
      );
      this.bridgeEnv.configureBossPlatformZ(zBase - 420, false);

      // Load Boss telemetry/stats while keeping the Boss rig hidden until the 100% siege finale!
      this.boss.configure(stage.boss, -zBase + stage.trackLength);
      this.boss.hide();

      const scSpan = Math.max(1, stage.splitCauseway.siegeColumnSpan);
      const splitMilestones = stage.splitCauseway.goliathSpawns.map((g) =>
        Math.min(0.95, Math.max(0.12, Math.abs(g.z) / scSpan))
      );
      this.hud.setTrackMilestones(splitMilestones);

      // Center squad cleanly at x = 0 in the open foreground arena (matches comp Hub framing cleanly!)
      this.squad.x = 0;
      this.squad.z = zBase;
      this.squad.updateMovement(0, 0, false, false, true);
      return;
    }

    this.splitCauseway.hide();
    this.bridgeEnv.configureBoardLayout('STANDARD_BRIDGE');

    for (let i = 0; i < MAX_SUPPLY_DRUMS; i++) {
      const def = stage.supplyDrums[i];
      if (def) {
        this.supplyDrums[i].configure({
          ...def,
          z: zBase + def.z,
        });
      } else {
        this.supplyDrums[i].hide();
      }
    }
    this.nextDrumCursor = Math.min(MAX_SUPPLY_DRUMS, stage.supplyDrums.length);

    for (let i = 0; i < MAX_GATE_PAIRS; i++) {
      const def = stage.gatePairs[i];
      if (def) {
        this.gatePairs[i].configure({
          ...def,
          z: zBase + def.z,
        });
      } else {
        this.gatePairs[i].hide();
      }
    }
    this.nextGateCursor = Math.min(MAX_GATE_PAIRS, stage.gatePairs.length);

    for (let i = 0; i < MAX_TIRE_STACKS; i++) {
      const def = stage.tireStacks[i];
      if (def) {
        this.tireStacks[i].configure({
          ...def,
          z: zBase + def.z,
        });
      } else {
        this.tireStacks[i].hide();
      }
    }
    this.nextTireCursor = Math.min(MAX_TIRE_STACKS, stage.tireStacks.length);

    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      const def = stage.enemyWaves[i];
      if (def) {
        this.enemyWaves[i].configure({
          ...def,
          z: zBase + def.z,
        });
      } else {
        this.enemyWaves[i].hide();
      }
    }
    this.nextWaveCursor = Math.min(MAX_ENEMY_WAVES, stage.enemyWaves.length);

    const bruteDefs = this.getStageBruteDefs(stage);
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      const def = bruteDefs[i];
      if (def) {
        this.midBrutes[i].configure({
          ...def,
          z: zBase + def.z,
        });
      } else {
        this.midBrutes[i].hide();
      }
    }
    this.nextBruteCursor = Math.min(MAX_MID_BRUTES, bruteDefs.length);

    const trackLen = Math.max(1, stage.trackLength);
    const milestoneRatios: number[] = [];
    for (let i = 0; i < bruteDefs.length; i++) {
      const ratio = Math.min(0.95, Math.max(0.08, Math.abs(bruteDefs[i].z) / trackLen));
      if (
        milestoneRatios.length === 0 ||
        Math.abs(ratio - milestoneRatios[milestoneRatios.length - 1]) >= 0.02
      ) {
        milestoneRatios.push(ratio);
      }
    }
    this.hud.setTrackMilestones(milestoneRatios);

    const bossTrackEnd = -zBase + stage.trackLength;
    const isCampaign = this.saveManager.getData().selectedMode === 'CAMPAIGN';
    this.bridgeEnv.configureBossPlatformZ(zBase - stage.trackLength, isCampaign);
    this.boss.configure(stage.boss, bossTrackEnd);
  }

  private streamUpcomingEntities(): void {
    const stage = this.activeStageDef;
    const zBase = this.sectorBaseZ;

    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      const goliaths = stage.splitCauseway?.goliathSpawns ?? [];
      if (
        this.splitCauseway.retractedForBoss ||
        this.nextBruteCursor >= goliaths.length
      ) {
        return;
      }
      const nextDef = goliaths[this.nextBruteCursor];
      const triggerDist = Math.max(12, Math.abs(nextDef.z) - 38);
      const ready =
        this.splitCauseway.siegeDistance >= triggerDist ||
        this.splitCauseway.rightAliveCount <= 14;
      if (!ready) {
        return;
      }
      for (let i = 0; i < MAX_MID_BRUTES; i++) {
        const brute = this.midBrutes[i];
        if (!brute.active || brute.defeated) {
          const spawnZ =
            this.splitCauseway.rightAliveCount <= 14 ? zBase - 26 : zBase - 38;
          brute.configure({ ...nextDef, z: spawnZ }, this.splitCauseway.hordeCenterX);
          this.nextBruteCursor++;
          break;
        }
      }
      return;
    }

    for (
      let i = 0;
      i < MAX_SUPPLY_DRUMS && this.nextDrumCursor < stage.supplyDrums.length;
      i++
    ) {
      const drum = this.supplyDrums[i];
      if (!drum.active || drum.z > this.squad.z + 10) {
        const def = stage.supplyDrums[this.nextDrumCursor++];
        drum.configure({ ...def, z: zBase + def.z });
      }
    }

    for (
      let i = 0;
      i < MAX_GATE_PAIRS && this.nextGateCursor < stage.gatePairs.length;
      i++
    ) {
      const pair = this.gatePairs[i];
      if (!pair.active || pair.z > this.squad.z + 9) {
        const def = stage.gatePairs[this.nextGateCursor++];
        pair.configure({ ...def, z: zBase + def.z });
      }
    }

    for (
      let i = 0;
      i < MAX_TIRE_STACKS && this.nextTireCursor < stage.tireStacks.length;
      i++
    ) {
      const stack = this.tireStacks[i];
      if (!stack.active || stack.z > this.squad.z + 10) {
        const def = stage.tireStacks[this.nextTireCursor++];
        stack.configure({ ...def, z: zBase + def.z });
      }
    }

    for (
      let i = 0;
      i < MAX_ENEMY_WAVES && this.nextWaveCursor < stage.enemyWaves.length;
      i++
    ) {
      const wave = this.enemyWaves[i];
      if (!wave.active || wave.aliveCount <= 0 || wave.z > this.squad.z + 12) {
        const def = stage.enemyWaves[this.nextWaveCursor++];
        wave.configure({ ...def, z: zBase + def.z });
      }
    }

    const bruteDefs = this.getStageBruteDefs(stage);
    for (
      let i = 0;
      i < MAX_MID_BRUTES && this.nextBruteCursor < bruteDefs.length;
      i++
    ) {
      const brute = this.midBrutes[i];
      if (!brute.active || brute.defeated || brute.z > this.squad.z + 12) {
        const def = bruteDefs[this.nextBruteCursor++];
        brute.configure({ ...def, z: zBase + def.z });
      }
    }
  }

  public startRunIfStaging(): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    this.sound.unlockOnGesture();
    let save = this.saveManager.getData();
    const wasFreshRun1 =
      save.ftueStep === 0 &&
      save.selectedMode === 'CAMPAIGN' &&
      save.selectedStage === 1;
    if (save.ftueStep === 0) {
      save = this.saveManager.update((draft) => {
        if (draft.ftueStep === 0) {
          draft.ftueStep = 1;
        }
      });
    }
    this.isRun1ThisAttempt = wasFreshRun1;
    this.run1FreeOverdriveTriggered = false;
    this.run1GateHintActive = false;
    this.squad.weaponTier = getStarterWeaponTier(save.upgrades.bulletPower);
    this.squad.weaponOvercharge = 0;
    this.runGemBoostSoldiers = 0;
    this.weaponEvolutionTimer = 0;
    this.weaponEvolutionGroup.visible = false;
    this.hud.closeModePopover();
    this.hud.setArmoryFocusMode(false);
    this.hud.setStagingVisible(false);
    this.hud.syncFtue(save.ftueStep, 'RUNNING', false);
    this.stateMachine.transitionTo('RUNNING');
  }

  private awardLiveCoins(
    rawBaseCoins: number,
    worldX: number,
    worldZ: number,
    spawnWorldText: boolean,
    visualCoinCount = 2
  ): number {
    if (rawBaseCoins <= 0) {
      return 0;
    }
    const save = this.saveManager.getData();
    const diffMult = getDifficultyProfile(
      save.difficulty,
      this.activeStageDef.stageNumber
    ).coinMultiplier;
    const bonusBoost =
      1 +
      (this.isOverdriveActive() ? 0.15 : 0) +
      (this.activeWildcard === 'COIN_FRENZY' ? 0.75 : 0);
    const mult = getWarChestMultiplier(save.upgrades.warChest) * diffMult * bonusBoost;
    const unscaledEarned = Math.max(1, Math.round(rawBaseCoins * mult));
    this.liveCoinsUnscaledThisRun += unscaledEarned;

    // Scale campaign/split live win coins to ~35% with fractional carry (losses recover unscaled coins on defeat)
    const liveScale = save.selectedMode === 'ENDLESS' ? 0.35 : 0.35;
    const exactScaled = rawBaseCoins * mult * liveScale + this.liveCoinCarry;
    const earned = Math.floor(exactScaled);
    this.liveCoinCarry = exactScaled - earned;
    if (earned <= 0) {
      return 0;
    }
    this.liveCoinsThisRun += earned;

    const updated = this.saveManager.updateDeferred((draft) => {
      draft.coins += earned;
    });

    const state = this.stateMachine.state;
    if (visualCoinCount > 0 && (state === 'RUNNING' || state === 'BOSS_FIGHT')) {
      this.vfx.spawnMagnetizedCoins(worldX, 1.15, worldZ, visualCoinCount, earned);
    } else {
      this.hud.flashLiveCoinGain(earned, updated.coins);
      this.sound.playCoinPickup();
    }

    // Coins under 50 go to the counter only; small coin popups use 0.75 scale
    if (spawnWorldText && earned >= 50) {
      this.combatText.spawn(
        worldX,
        1.95,
        worldZ,
        `+${formatCoinAmount(earned)}`,
        'gold',
        0.82,
        earned < 200 ? 0.75 : 1.0
      );
    }
    return earned;
  }

  private applySquadCountWithOverflow(
    targetCount: number,
    worldX: number,
    worldZ: number
  ): void {
    const overflow = this.squad.setLogicalCount(targetCount);
    if (overflow > 0) {
      const cappedBase = Math.min(
        MAX_OVERFLOW_EVENT_BASE_COINS,
        overflow * OVERFLOW_SQUAD_COIN_BONUS
      );
      const earned = this.awardLiveCoins(cappedBase, worldX, worldZ, false, 3);
      this.combatText.spawn(
        worldX,
        2.2,
        worldZ,
        `MAX ${MAX_SQUAD_COUNT}! +${formatCoinAmount(earned)}`,
        'gold',
        0.95
      );
      if (overflow >= 4) {
        this.triggerNextWildcard(worldX, worldZ);
      }
    }
  }

  private handlePauseRequest(): void {
    if (!this.stateMachine.pause()) {
      return;
    }
    this.saveManager.flush();
    this.syncComboHud(0, false);
    this.hud.flushDisplayedCoins(this.saveManager.getData().coins, this.liveCoinsThisRun);
    const progress = this.computeSectorProgressRatio();
    this.hud.showPauseModal(
      this.squad.logicalCount,
      this.squad.weaponTier,
      progress,
      this.enemiesDefeatedThisRun,
      this.squad.weaponOvercharge
    );
  }

  private handleResumeRequest(): void {
    if (!this.stateMachine.resume()) {
      return;
    }
    this.hud.hidePauseModal();
  }

  private handleRestartSector(): void {
    this.saveManager.flush();
    this.combatText.clear();
    this.hud.hidePauseModal();
    this.runOrbRotationCounter += 1;
    this.prepareStagingArea();
    this.startRunIfStaging();
  }

  private handleRetreatToHub(): void {
    this.saveManager.flush();
    this.combatText.clear();
    this.hud.hidePauseModal();
    this.prepareStagingArea();
  }

  private handleBuyUpgrade(key: UpgradeKey): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    this.sound.unlockOnGesture();
    const save = this.saveManager.getData();
    const prevStarterTier = getStarterWeaponTier(save.upgrades.bulletPower);
    const res = attemptPurchaseUpgrade(save.coins, save.upgrades, key);
    if (!res.purchased) {
      this.sound.playTapDeny();
      this.hud.triggerUpgradeDeniedFeedback(key);
      return;
    }

    const updated = this.saveManager.update((draft) => {
      draft.coins = res.remainingCoins;
      draft.upgrades = res.nextUpgrades;
    });

    const newLevel = updated.upgrades[key];
    const nextStarterTier = getStarterWeaponTier(updated.upgrades.bulletPower);
    const evolvedStarterWeapon =
      key === 'bulletPower' && nextStarterTier > prevStarterTier;

    this.sound.playUpgradeBuy(newLevel);
    this.hud.flashUpgradePurchase(key);
    this.hud.showCoinSpendPop(res.cost);
    this.celebrateHopTimer = evolvedStarterWeapon ? 0.42 : 0.38;

    if (evolvedStarterWeapon) {
      this.hubPreviewWeaponTier = nextStarterTier;
      this.squad.weaponTier = nextStarterTier;
      this.squad.weaponOvercharge = 0;
      this.hud.setHubPreviewWeaponTier(nextStarterTier);
      this.triggerWeaponEvolutionShowcase(
        nextStarterTier,
        updated.settings.skinTheme
      );
    } else if (key === 'startingSquad') {
      const nextCount =
        getStartingSquadCount(updated.upgrades.startingSquad) + this.runGemBoostSoldiers;
      this.squad.setLogicalCount(nextCount);
      const isUnicorn = updated.settings.skinTheme === 'UNICORN';
      const recruitFx = isUnicorn ? 0xff5cb8 : 0x3bf088;
      const recruitSplash = isUnicorn ? 0xff9be0 : 0x56ff9d;
      this.vfx.spawnShockwave(this.squad.x, this.squad.z, 2.7, 0.38, recruitFx);
      this.vfx.spawnImpactSplash(this.squad.x, 1.1, this.squad.z, 1.45, recruitSplash);
      this.particlePool.spawnBurst(this.squad.x, 0.9, this.squad.z, 18, 5.2, recruitFx);
      this.combatText.spawn(
        this.squad.x,
        1.95,
        this.squad.z,
        isUnicorn ? '+1 PINK GIRL!' : '+1 SOLDIER!',
        'positive',
        0.85
      );
    } else {
      const fxHex = key === 'fireRate' ? 0x28f8dc : key === 'bulletPower' ? 0xff4d6d : 0xffc938;
      this.vfx.spawnShockwave(this.squad.x, this.squad.z, 2.5, 0.36, fxHex);
      this.vfx.spawnImpactSplash(this.squad.x, 1.1, this.squad.z, 1.35, fxHex);
      this.particlePool.spawnBurst(this.squad.x, 0.9, this.squad.z, 14, 4.6, fxHex);
      const preview = formatUpgradeStatPreview(key, newLevel - 1);
      const title = getUpgradeDisplayTitle(key, updated.settings.skinTheme).toUpperCase();
      const label = `${title} ${preview.nextLabel}!`;
      this.combatText.spawn(
        this.squad.x,
        1.95,
        this.squad.z,
        label,
        key === 'warChest' ? 'gold' : 'cyan',
        0.82
      );
    }

    this.syncHudSaveState(updated);
  }

  private handleBuyGemSoldier(): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    this.sound.unlockOnGesture();
    const save = this.saveManager.getData();
    if (this.runGemBoostSoldiers >= MAX_GEM_SOLDIER_BOOST) {
      this.sound.playTapDeny();
      this.hud.triggerGemSoldierDeniedFeedback();
      return;
    }
    const cost = getGemSoldierBoostCost(this.runGemBoostSoldiers);
    if (save.gems < cost) {
      this.sound.playTapDeny();
      this.hud.triggerGemSoldierDeniedFeedback();
      return;
    }

    const updated = this.saveManager.update((draft) => {
      draft.gems = Math.max(0, draft.gems - cost);
    });
    this.runGemBoostSoldiers += 1;

    const nextCount =
      getStartingSquadCount(updated.upgrades.startingSquad) + this.runGemBoostSoldiers;
    this.squad.setLogicalCount(nextCount);

    const isUnicorn = updated.settings.skinTheme === 'UNICORN';
    this.sound.playGemSpend(false);
    this.hud.showGemSpendPop(cost);
    this.hud.flashGemBoostPurchase();
    this.celebrateHopTimer = 0.38;
    this.vfx.spawnShockwave(this.squad.x, this.squad.z, 3.0, 0.40, 0x38f6ff);
    this.vfx.spawnImpactSplash(this.squad.x, 1.15, this.squad.z, 1.55, 0x8cf8ff);
    this.particlePool.spawnBurst(this.squad.x, 0.95, this.squad.z, 20, 5.8, 0x38f6ff);
    this.combatText.spawn(
      this.squad.x,
      1.98,
      this.squad.z,
      isUnicorn ? '+1 STAR GIRL!' : '+1 GEM SOLDIER!',
      'cyan',
      0.92
    );
    this.syncHudSaveState(updated);
  }

  private handleBuyGemEvolve(): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    this.sound.unlockOnGesture();
    const jump = attemptGemEvolutionJump(this.saveManager.getData());
    if (!jump.ok || !jump.offer) {
      this.sound.playTapDeny();
      this.hud.triggerGemEvolveDeniedFeedback();
      return;
    }

    this.saveManager.save(jump.save);
    const updated = this.saveManager.getData();
    const nextStarterTier = getStarterWeaponTier(updated.upgrades.bulletPower);
    this.hubPreviewWeaponTier = nextStarterTier;
    this.squad.weaponTier = nextStarterTier;
    this.squad.weaponOvercharge = 0;
    this.hud.setHubPreviewWeaponTier(nextStarterTier);

    this.sound.playGemSpend(true);
    this.hud.showGemSpendPop(jump.offer.gemCost);
    this.hud.flashUpgradePurchase('bulletPower');
    this.celebrateHopTimer = 0.42;
    this.triggerWeaponEvolutionShowcase(nextStarterTier, updated.settings.skinTheme);
    this.syncHudSaveState(updated);
  }

  private triggerWeaponEvolutionShowcase(
    tier: WeaponTierId,
    skinTheme: SkinThemeId
  ): void {
    let rig = this.weaponEvolutionRigs[skinTheme][tier];
    if (!rig) {
      rig = createShowcaseWeaponGroup(tier, skinTheme);
      rig.root.visible = false;
      this.weaponEvolutionRigs[skinTheme][tier] = rig;
      this.weaponEvolutionGroup.add(rig.root);
    }
    if (this.activeWeaponEvolutionRig && this.activeWeaponEvolutionRig !== rig) {
      this.activeWeaponEvolutionRig.root.visible = false;
    }
    rig.root.visible = true;
    this.activeWeaponEvolutionRig = rig;
    this.weaponEvolutionTimer = 1.55;
    this.weaponEvolutionGroup.visible = true;
    this.weaponEvolutionGroup.position.set(this.squad.x, 2.9, this.squad.z - 2.3);
    this.weaponEvolutionGroup.scale.setScalar(2.65);
    this.weaponEvolutionGroup.rotation.set(0.14, -0.7, 0.08);

    this.squadGoldGlowTimer = 1.25;
    this.batchRenderer.setSquadGoldGlow(1.0);
    this.vfx.spawnShockwave(this.squad.x, this.squad.z, 4.4, 0.52, 0xffd84d);
    this.vfx.spawnImpactSplash(this.squad.x, 1.55, this.squad.z, 2.2, 0xfff0a0);
    this.spawnGoldConfettiShower(this.squad.x, 1.85, this.squad.z - 0.8, 34);
    this.sound.playBossDefeat();
    this.hud.flashScreenFeedback('hype_surge');
    this.hud.showWeaponEvolutionBanner(tier, skinTheme);
  }

  private handleSelectMode(mode: GameMode): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    const save = this.saveManager.getData();
    if (mode === 'SPLIT_CAUSEWAY' && !isSplitModeUnlocked(save)) {
      this.sound.unlockOnGesture();
      this.sound.playTapDeny();
      this.hud.showToast('Clear Stage 1 to unlock Split Causeway!');
      return;
    }
    if (mode === 'ENDLESS' && !isEndlessModeUnlocked(save)) {
      this.sound.unlockOnGesture();
      this.sound.playTapDeny();
      this.hud.showToast('Clear Stage 1 to unlock Endless Survival!');
      return;
    }
    this.saveManager.update((draft) => {
      draft.selectedMode = mode;
    });
    this.prepareStagingArea();
  }

  private handleSelectDifficulty(tier: DifficultyTier): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    const save = this.saveManager.getData();
    if (!isDifficultyUnlocked(save, tier)) {
      this.sound.unlockOnGesture();
      this.sound.playTapDeny();
      this.hud.showToast(
        tier === 'NIGHTMARE'
          ? 'Clear Stage 2 to unlock Nightmare!'
          : 'Clear Stage 1 to unlock Hard!'
      );
      return;
    }
    if (save.difficulty === tier) {
      return;
    }
    this.sound.unlockOnGesture();
    this.saveManager.update((draft) => {
      draft.difficulty = tier;
    });
    this.sound.playGateTick(tier === 'NIGHTMARE' ? 16 : tier === 'HARD' ? 8 : 2);
    this.prepareStagingArea();
  }

  private handleSelectStageDirect(stageNumber: number): void {
    if (this.stateMachine.state !== 'PRE_RUN') {
      return;
    }
    this.saveManager.update((draft) => {
      draft.selectedMode = 'CAMPAIGN';
      draft.selectedStage = Math.max(1, Math.min(draft.unlockedStage, stageNumber));
    });
    this.prepareStagingArea();
  }

  private applySkinTheme(theme: SkinThemeId): void {
    this.squad.skinTheme = theme;
    this.batchRenderer.setSkinTheme(theme);
    this.sceneManager.setSkinTheme(theme);
    this.flyingWeapons.setSkinTheme(theme);
    this.enemyProjectiles.setSkinTheme(theme);
    this.splitCauseway.setSkinTheme(theme);
    this.boss.setSkinTheme(theme);
    for (let i = 0; i < MAX_SUPPLY_DRUMS; i++) {
      this.supplyDrums[i].setSkinTheme(theme);
    }
    for (let i = 0; i < MAX_TIRE_STACKS; i++) {
      this.tireStacks[i].setSkinTheme(theme);
    }
    for (let i = 0; i < MAX_MID_BRUTES; i++) {
      this.midBrutes[i].setSkinTheme(theme);
    }
    this.syncEnvironmentVisuals(theme);
  }

  private handleToggleSkin(): void {
    this.sound.unlockOnGesture();
    const currentSave = this.saveManager.getData();
    if (currentSave.settings.skinTheme !== 'UNICORN' && !isUnicornSkinUnlocked(currentSave)) {
      this.sound.playTapDeny();
      this.hud.showToast('Clear Stage 1 to unlock Unicorn Magic!');
      return;
    }
    const next = this.saveManager.update((draft) => {
      draft.settings.skinTheme =
        draft.settings.skinTheme === 'UNICORN' ? 'TACTICAL' : 'UNICORN';
    });
    const isUnicorn = next.settings.skinTheme === 'UNICORN';
    this.applySkinTheme(next.settings.skinTheme);
    this.syncEnvironmentVisuals(next.settings.skinTheme);
    this.sound.playGateFlipChime();
    this.celebrateHopTimer = 0.36;

    const burstHex = isUnicorn ? 0xff4fb8 : 0x28f8dc;
    const accentHex = isUnicorn ? 0xffe066 : 0x62f4ff;
    this.vfx.spawnShockwave(this.squad.x, this.squad.z, 3.1, 0.42, burstHex);
    this.vfx.spawnImpactSplash(this.squad.x, 1.15, this.squad.z, 1.6, accentHex);
    this.particlePool.spawnBurst(this.squad.x, 1.0, this.squad.z, 22, 5.8, burstHex, 0.16, 0.48);

    if (this.stateMachine.state !== 'PAUSED') {
      this.combatText.clear();
      this.combatText.spawn(
        this.squad.x,
        2.05,
        this.squad.z,
        isUnicorn ? 'UNICORN MAGIC ON!' : 'TACTICAL OPS ON!',
        isUnicorn ? 'gold' : 'cyan',
        0.92
      );
    }

    this.syncHudSaveState(next);

    if (this.stateMachine.state === 'PAUSED') {
      this.hud.showPauseModal(
        this.squad.logicalCount,
        this.squad.weaponTier,
        this.computeSectorProgressRatio(),
        this.enemiesDefeatedThisRun,
        this.squad.weaponOvercharge
      );
    }
  }

  private handleToggleMute(): void {
    const next = this.saveManager.update((draft) => {
      draft.settings.muted = !draft.settings.muted;
    });
    this.sound.updateSettings(next.settings);
    this.syncHudSaveState(next);
  }

  private handleToggleHaptics(): void {
    const next = this.saveManager.update((draft) => {
      draft.settings.haptics = !draft.settings.haptics;
    });
    this.sound.updateSettings(next.settings);
    this.syncHudSaveState(next);
  }

  private handleToggleQuality(): void {
    this.sound.unlockOnGesture();
    const next = this.saveManager.update((draft) => {
      draft.settings.quality = draft.settings.quality === 'med' ? 'hd' : 'med';
    });
    this.sound.updateSettings(next.settings);
    this.applyGraphicsQuality(next.settings.quality);
    this.syncHudSaveState(next);
  }

  private handleExportSave(): void {
    const json = this.saveManager.exportJson();
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'bridge-blitz-save.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // Ignore if download blocked in headless environments
    }
  }

  private handleResetSave(): void {
    const fresh = this.saveManager.reset();
    this.runGemBoostSoldiers = 0;
    this.bestProgressByKey.clear();
    try {
      window.localStorage.removeItem(BEST_PROGRESS_STORAGE_KEY);
    } catch {
      // Ignore storage access issues
    }
    this.sound.updateSettings(fresh.settings);
    this.applyGraphicsQuality(fresh.settings.quality);
    this.applySkinTheme(fresh.settings.skinTheme);
    this.prepareStagingArea();
  }

  private handleSummaryContinue(): void {
    this.runOrbRotationCounter += 1;
    this.prepareStagingArea();
  }

  private spawnVolleyMuzzleVfx(): void {
    const firedCount = this.squad.lastFiredCount;
    if (firedCount <= 0) {
      return;
    }
    const tier = this.squad.weaponTier;
    const skinTheme = this.saveManager.getData().settings.skinTheme;
    const flashColor =
      this.squad.weaponOvercharge > 0
        ? 0xffdf4d
        : getWeaponDisplaySpec(tier, skinTheme)?.colorHex ?? 0x62f4ff;
    const flashScale = tier >= 4 ? 1.42 : 1.08;
    const burstCount = Math.min(4, firedCount);
    const seed = Math.floor(this.elapsedTime * 60);
    const my = 0.548 * COMMANDO_MODEL_SCALE;

    for (let k = 0; k < burstCount; k++) {
      const sx = this.squad.lastFiredMuzzleX[k];
      const sz = this.squad.lastFiredMuzzleZ[k];
      this.vfx.spawnMuzzleFlash(sx, my, sz, flashScale, flashColor);

      if (k === 0 && skinTheme !== 'UNICORN') {
        this.particlePool.spawn(
          sx + 0.08,
          my,
          sz + 0.24,
          1.9 + (seed % 3) * 0.45,
          2.6,
          0.6,
          -14,
          0.34,
          0.075,
          0xf5b82e
        );
      }
    }
  }

  private computeCameraFramingMode(): CameraFramingMode {
    const state = this.stateMachine.state;
    if (state === 'PRE_RUN') {
      return this.activeMenuTab === 'ARMORY' ? 'ARMORY_INSPECT' : 'LIVE_BRIDGE';
    }
    const effectiveRunState =
      state === 'PAUSED' ? this.stateMachine.resumeTargetState : state;
    if (effectiveRunState === 'BOSS_FIGHT' || effectiveRunState === 'VICTORY') {
      return 'BOSS_TACTICAL';
    }
    return 'RUN_TACTICAL';
  }

  private findBlockingGateZ(entityZ: number): number | null {
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      return null;
    }
    let closestGateZ: number | null = null;
    for (let g = 0; g < MAX_GATE_PAIRS; g++) {
      const pair = this.gatePairs[g];
      if (!pair.active || pair.triggered) {
        continue;
      }
      if (pair.z >= entityZ - 1.5 && pair.z <= this.squad.z + 1.5) {
        if (closestGateZ === null || pair.z < closestGateZ) {
          closestGateZ = pair.z;
        }
      }
    }
    return closestGateZ;
  }

  /**
   * Returns the nearest intact Tire Barricade Wall Z blocking `laneX ± halfWidth`
   * between the squad and `targetZ` so adjacent lanes flow freely once breached.
   */
  private findBlockingWallZAtLane(
    targetZ: number,
    laneX: number,
    halfWidth = 1.65
  ): number | null {
    let closestWallZ: number | null = null;
    for (let i = 0; i < MAX_TIRE_STACKS; i++) {
      const st = this.tireStacks[i];
      if (!st.active || st.broken) {
        continue;
      }
      if (Math.abs(st.x - laneX) > 1.85 + halfWidth) {
        continue;
      }
      if (st.z >= targetZ + 0.5 && st.z <= this.squad.z + 1.5) {
        if (closestWallZ === null || st.z < closestWallZ) {
          closestWallZ = st.z;
        }
      }
    }
    return closestWallZ;
  }

  private tryAbsorbIncomingSquadHit(hitX: number, hitZ: number): boolean {
    if (this.reviveInvulnTimer > 0) {
      return true;
    }
    if (this.squadShieldCharges > 0) {
      this.squadShieldCharges -= 1;
      this.sound.playGateCollect(true);
      this.sceneManager.addShake(0.24);
      this.vfx.spawnShockwave(hitX, hitZ, 3.6, 0.36, 0x38f6ff);
      this.particlePool.spawnBurst(hitX, 1.1, hitZ, 18, 6.2, 0x38f6ff);
      this.combatText.spawn(this.squad.x, 1.95, this.squad.z, 'AEGIS BLOCK!', 'cyan', 0.94);
      return true;
    }
    return false;
  }

  private triggerAirStrike(originX: number, originZ: number): void {
    const save = this.saveManager.getData();
    const isUnicorn = save.settings.skinTheme === 'UNICORN';
    const powerScale = getBulletPowerMultiplier(save.upgrades.bulletPower);
    const strikeDamage = Math.max(120, Math.round(180 * powerScale));

    this.sound.playBarrelExplosion();
    this.sceneManager.addShake(0.58);
    this.sceneManager.addFovKick(3.6);
    this.hud.flashScreenFeedback('powerup');

    for (let s = 0; s < 5; s++) {
      const sx = ((s % 3) - 1) * 3.6;
      const sz = originZ - 8.5 - s * 5.2;
      this.vfx.spawnCartoonFireball(sx, 1.35, sz, 2.75);
      this.vfx.spawnShockwave(sx, sz, 5.2, 0.44, isUnicorn ? 0xff6ad5 : 0xffae38);
      this.particlePool.spawnBurst(sx, 1.4, sz, 18, 7.6, isUnicorn ? 0xff8ce0 : 0xff9f38, 0.2, 0.52);
    }

    for (let w = 0; w < MAX_ENEMY_WAVES; w++) {
      const wave = this.enemyWaves[w];
      if (!wave.active || wave.aliveCount <= 0) {
        continue;
      }
      if (wave.z <= originZ + 2 && wave.z >= originZ - 42) {
        const kills = wave.applySplashDamage(0, originZ - 20, 26, strikeDamage);
        if (kills > 0) {
          this.resolveEnemyKillBatch(wave.lastKills, wave.lastKillCount, true);
        }
      }
    }
    for (let b = 0; b < MAX_MID_BRUTES; b++) {
      const brute = this.midBrutes[b];
      if (brute.active && !brute.defeated && brute.z <= originZ + 2 && brute.z >= originZ - 42) {
        const res = brute.tryBulletHit(brute.x, brute.z, brute.z, strikeDamage, -999, originZ);
        if (res === 'DEFEATED') {
          this.handleMidBruteDefeated(brute);
        }
      }
    }

    this.combatText.spawn(originX, 2.35, originZ - 2, 'AIR STRIKE!', 'gold', 1.25, 1.25);
  }

  private handleWildcardOrbPickup(
    modifier: ActiveWildcardOrbKind,
    worldX: number,
    worldZ: number,
    colorHex: number
  ): void {
    if (modifier === 'SHIELD_AEGIS') {
      this.squadShieldCharges = Math.min(2, this.squadShieldCharges + 1);
      this.sound.playOverdriveActivate();
      this.hud.flashScreenFeedback('powerup');
      this.sceneManager.addFovKick(2.8);
      this.vfx.spawnShockwave(worldX, worldZ, 3.8, 0.38, colorHex);
      this.particlePool.spawnBurst(worldX, 1.1, worldZ, 22, 6.4, colorHex);
      this.combatText.spawn(worldX, 2.35, worldZ, 'AEGIS SHIELD!', 'cyan', 1.12, 1.25);
      return;
    }

    if (modifier === 'AIR_STRIKE') {
      this.triggerAirStrike(worldX, worldZ);
      return;
    }

    this.activeWildcard = modifier;
    this.wildcardTimer = 8.0;
    this.syncWildcardHud();
    this.sound.playOverdriveActivate();
    this.hud.flashScreenFeedback('powerup');
    this.sceneManager.addFovKick(2.8);
    const label =
      modifier === 'SPREAD_FAN'
        ? 'FAN SHOT 8s!'
        : modifier === 'BLAST_BOLTS'
          ? 'BLAST BOLTS 8s!'
          : 'COIN FRENZY 8s!';
    this.vfx.spawnShockwave(worldX, worldZ, 3.8, 0.38, colorHex);
    this.particlePool.spawnBurst(worldX, 1.1, worldZ, 20, 6.2, colorHex);
    this.combatText.spawn(
      worldX,
      2.35,
      worldZ,
      label,
      modifier === 'COIN_FRENZY' ? 'gold' : 'cyan',
      1.12,
      1.25
    );
  }

  private spawnBossEscortWave(escortCount: number): void {
    let slot: EnemyWaveSlot | null = null;
    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      if (!this.enemyWaves[i].active || this.enemyWaves[i].aliveCount <= 0) {
        slot = this.enemyWaves[i];
        break;
      }
    }
    if (!slot) {
      return;
    }
    const save = this.saveManager.getData();
    const diffProfile = getDifficultyProfile(save.difficulty, this.activeStageDef.stageNumber);
    const stageScale = Math.pow(1.20, Math.max(0, this.activeStageDef.stageNumber - 1));
    const baseUnitHp = Math.max(7, Math.round(19 * stageScale * diffProfile.enemyHpMult));
    const count = diffProfile.enableWaveHeavies
      ? Math.max(24, Math.min(48, Math.round(escortCount * 1.9)))
      : Math.max(28, Math.min(54, Math.round(escortCount * 2.1)));
    const heavyCount = diffProfile.enableWaveHeavies
      ? Math.max(2, Math.min(8, Math.round(count * 0.18)))
      : 0;
    const chargerCount =
      diffProfile.enableWaveChargers && heavyCount > 0
        ? Math.min(heavyCount, this.boss.isEnraged ? 3 : 2)
        : 0;

    slot.configure({
      z: this.boss.z + 2.4,
      lane: 'CENTER',
      formation: this.boss.isEnraged ? 'WEDGE_BLITZ' : 'SHIELD_PHALANX',
      count,
      hpPerEnemy: baseUnitHp,
      speed: Number((3.85 * diffProfile.enemySpeedMult).toFixed(2)),
      coinPerKill: Math.max(4, Math.round(4 + this.activeStageDef.stageNumber * 1.3)),
      heavyCount,
      shooterCount: 0,
      chargerCount,
      maxDepthMeters: 28,
    });
    const isUnicorn = save.settings.skinTheme === 'UNICORN';
    this.vfx.spawnShockwave(0, this.boss.z + 2.2, 4.8, 0.38, isUnicorn ? 0x1a88ff : 0xff3b5c);
    this.hud.showBossMessage('ESCORTS INCOMING!', 'negative', 1.6);
  }

  private spawnBruteAmbushWave(bruteZ: number): void {
    let slot: EnemyWaveSlot | null = null;
    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      if (!this.enemyWaves[i].active || this.enemyWaves[i].aliveCount <= 0) {
        slot = this.enemyWaves[i];
        break;
      }
    }
    if (!slot) {
      return;
    }
    const save = this.saveManager.getData();
    const diffProfile = getDifficultyProfile(save.difficulty, this.activeStageDef.stageNumber);
    const stageScale = Math.pow(1.20, Math.max(0, this.activeStageDef.stageNumber - 1));
    const count = Math.min(44, Math.round(24 * diffProfile.waveCountMult));
    const heavyCount = diffProfile.enableWaveHeavies
      ? Math.max(2, Math.min(6, Math.round(count * 0.18)))
      : 0;
    const chargerCount =
      diffProfile.enableWaveChargers && heavyCount > 0
        ? Math.min(heavyCount, 2)
        : 0;

    slot.configure({
      z: bruteZ - 2.2,
      lane: 'CENTER',
      formation: 'PINCER_FLANK',
      count,
      hpPerEnemy: Math.max(8, Math.round(16 * stageScale * diffProfile.enemyHpMult)),
      speed: Number((3.65 * diffProfile.enemySpeedMult).toFixed(2)),
      coinPerKill: Math.max(4, Math.round(4 + this.activeStageDef.stageNumber * 1.2)),
      heavyCount,
      shooterCount: 0,
      chargerCount,
      maxDepthMeters: 26,
    });
    const isUnicorn = save.settings.skinTheme === 'UNICORN';
    this.vfx.spawnShockwave(0, bruteZ - 1.5, 4.4, 0.36, isUnicorn ? 0x22e868 : 0xff3b5c);
    this.combatText.spawn(
      0,
      2.8,
      bruteZ - 1.2,
      'FLANK AMBUSH!',
      'negative',
      0.95
    );
  }

  private fixedUpdate(rawDt: number): void {
    const dt = rawDt * this.stateMachine.timeScale;
    const state = this.stateMachine.state;

    if (state === 'PAUSED') {
      this.input.resetFrameDeltas();
      this.simulatedSteerDelta = 0;
      return;
    }

    this.elapsedTime += dt;
    if (this.killCoinPopCooldown > 0) {
      this.killCoinPopCooldown = Math.max(0, this.killCoinPopCooldown - dt);
    }
    if (this.reviveInvulnTimer > 0) {
      this.reviveInvulnTimer = Math.max(0, this.reviveInvulnTimer - dt);
    }
    if (this.weaponEvolutionTimer > 0) {
      this.weaponEvolutionTimer = Math.max(0, this.weaponEvolutionTimer - rawDt);
      if (this.weaponEvolutionTimer <= 0 || state !== 'PRE_RUN') {
        this.weaponEvolutionTimer = 0;
        this.weaponEvolutionGroup.visible = false;
      }
    }
    if (this.celebrateHopTimer > 0) {
      this.celebrateHopTimer = Math.max(0, this.celebrateHopTimer - dt);
    }
    if (this.squadGoldGlowTimer > 0) {
      this.squadGoldGlowTimer = Math.max(0, this.squadGoldGlowTimer - dt);
      this.batchRenderer.setSquadGoldGlow(Math.min(1, this.squadGoldGlowTimer / 0.45));
    } else {
      this.batchRenderer.setSquadGoldGlow(0);
    }
    if (
      (state === 'RUNNING' || state === 'BOSS_FIGHT') &&
      this.squad.logicalCount > this.peakSquadThisRun
    ) {
      this.peakSquadThisRun = this.squad.logicalCount;
    }
    if (
      (state === 'RUNNING' || state === 'BOSS_FIGHT') &&
      this.feverActiveTimer > 0
    ) {
      this.feverActiveTimer = Math.max(0, this.feverActiveTimer - dt);
      this.feverCharge = Math.max(0, (this.feverActiveTimer / 6.5) * 100);
      if (this.feverActiveTimer <= 0) {
        this.feverCharge = 0;
        this.overdriveWasActive = false;
      }
    }
    if (
      (state === 'RUNNING' || state === 'BOSS_FIGHT') &&
      this.killStreakTimer > 0
    ) {
      this.killStreakTimer -= dt;
      if (this.killStreakTimer <= 0) {
        this.killStreakTimer = 0;
        this.killStreak = 0;
        if (this.feverActiveTimer <= 0) {
          this.overdriveWasActive = false;
        }
      }
    } else if (
      (state === 'RUNNING' || state === 'BOSS_FIGHT') &&
      this.feverActiveTimer <= 0 &&
      this.feverCharge > 0
    ) {
      this.feverCharge = Math.max(0, this.feverCharge - dt * 3.8);
    }
    if (
      (state === 'RUNNING' || state === 'BOSS_FIGHT') &&
      this.wildcardTimer > 0
    ) {
      this.wildcardTimer = Math.max(0, this.wildcardTimer - dt);
      if (this.wildcardTimer <= 0) {
        this.activeWildcard = 'NONE';
      }
      this.syncWildcardHud();
    }
    this.hud.tickBossMessage(dt);
    const save = this.saveManager.getData();
    const diffProfile = getDifficultyProfile(save.difficulty, this.activeStageDef.stageNumber);
    const isUnicorn = save.settings.skinTheme === 'UNICORN';
    const isSplit = this.activeBoardLayout === 'SPLIT_CAUSEWAY';
    const splitDividerActive = isSplit && !this.splitCauseway.retractedForBoss;
    const shotRange = isSplit ? 38 : 34;

    if (state === 'RUNNING') {
      this.streamUpcomingEntities();
    }

    const inputDelta =
      state === 'RUNNING' || state === 'BOSS_FIGHT'
        ? this.input.consumeHorizontalDelta(dt)
        : 0;
    const lateralDelta = inputDelta + this.simulatedSteerDelta;
    this.simulatedSteerDelta = 0;
    if (state !== 'RUNNING' && state !== 'BOSS_FIGHT') {
      this.input.resetFrameDeltas();
    }

    this.commandoFacingYaw = 0;
    this.enemyProjectiles.beginTelegraphs();

    const haltingBruteZ =
      state === 'RUNNING' && !isSplit ? this.getHaltingBruteZ(this.squad.z) : null;
    const haltedByBrute = haltingBruteZ !== null;

    if (state === 'PRE_RUN') {
      this.squad.updateMovement(dt, 0, false, false, splitDividerActive);
      if (isSplit) {
        this.splitCauseway.update(dt, this.squad.x, this.squad.z, false);
      }
    } else if (state === 'RUNNING') {
      if (save.ftueStep === 1 && (Math.abs(lateralDelta) > 0.04 || Math.abs(this.squad.x) > 0.35)) {
        this.handleDismissFtue(2);
      }
      if (this.isRun1ThisAttempt && !this.run1FreeOverdriveTriggered) {
        if (this.computeSectorProgressRatio() >= 0.20) {
          this.run1FreeOverdriveTriggered = true;
          this.addOverdriveCharge(100);
        }
      }
      if (this.isRun1ThisAttempt && !isSplit) {
        const g0 = this.gatePairs[0];
        const passedFirstGate =
          this.gatesCollectedThisRun >= 1 &&
          (!g0 || (g0.triggered && this.squad.z < g0.z - 1.0));
        const g1 = this.gatePairs[1];
        const g1Vals = g1 && g1.active && !g1.triggered ? g1.getDebugValues() : null;
        const g1Dist = g1Vals ? this.squad.z - g1Vals.z : Infinity;
        const g1StillRed =
          g1Vals !== null &&
          ((g1Vals.full !== null && g1Vals.full < 0) ||
            (g1Vals.left !== null && g1Vals.left < 0) ||
            (g1Vals.right !== null && g1Vals.right < 0));
        const nextGateHint = passedFirstGate && g1StillRed && g1Dist <= 44 && g1Dist >= -0.5;
        if (nextGateHint !== this.run1GateHintActive) {
          this.run1GateHintActive = nextGateHint;
          this.hud.syncFtue(this.saveManager.getData().ftueStep, 'RUNNING', nextGateHint);
        }
      }
      const marchingForward = !isSplit;
      const marchScale = haltedByBrute ? 0.32 : 1.0;
      this.squad.updateMovement(
        dt,
        lateralDelta,
        marchingForward,
        true,
        splitDividerActive,
        marchScale
      );
      if (isSplit) {
        this.squad.z = this.sectorBaseZ;
      }
      const overdriveActive = this.isOverdriveActive();
      const fired = this.squad.updateAutoFire(
        dt,
        getFireRateMultiplier(save.upgrades.fireRate) * (overdriveActive ? 1.28 : 1.0),
        getBulletPowerMultiplier(save.upgrades.bulletPower),
        this.bulletPool,
        shotRange,
        overdriveActive ? 1 : 0,
        this.activeWildcard
      );
      if (fired) {
        this.sound.playGunfire(this.squad.weaponTier, this.squad.logicalCount);
        this.spawnVolleyMuzzleVfx();
      }

      if (isSplit) {
        this.splitCauseway.update(
          dt,
          this.squad.x,
          this.squad.z,
          true,
          this.enemyProjectiles,
          diffProfile.threatCadenceMult,
          diffProfile.enemyBoltDamage
        );
        if (this.squad.logicalCount > 0) {
          this.splitCauseway.updateSlidePickups(
            dt,
            this.squad.x,
            this.squad.z,
            computeSquadOuterRadius(this.squad.logicalCount),
            this.handleSplitSlidePickupClaimed
          );
        }
        if (this.squad.logicalCount > 0) {
          const splitClash = this.splitCauseway.resolveSquadCollision(
            this.squad.x,
            this.squad.z,
            this.squad.logicalCount,
            diffProfile.chargerDamageBonus
          );
          if (splitClash && splitClash.playerLosses > 0) {
            if (!this.tryAbsorbIncomingSquadHit(splitClash.hitX, splitClash.hitZ)) {
              const lost = splitClash.playerLosses;
              this.squad.setLogicalCount(this.squad.logicalCount - lost);
              this.onSquadDamaged();
              const ragBursts = Math.min(4, lost);
              for (let r = 0; r < ragBursts; r++) {
                this.ragdollPool.spawnKnockback(
                  this.squad.x,
                  this.squad.z,
                  false,
                  splitClash.hitByCharger ? 1.2 : 0.95
                );
              }
              this.sceneManager.addShake(splitClash.hitByCharger ? 0.38 : 0.28);
              this.sound.playPlayerHit();
              if (splitClash.hitByCharger) {
                this.vfx.spawnShockwave(splitClash.hitX, splitClash.hitZ, 3.0, 0.32, 0xff2854);
              }
              this.particlePool.spawnBurst(
                splitClash.hitX,
                0.8,
                splitClash.hitZ,
                splitClash.hitByCharger ? 20 : 14,
                splitClash.hitByCharger ? 6.2 : 5.4,
                0xff4757
              );
              this.combatText.spawn(
                this.squad.x,
                1.68,
                this.squad.z,
                splitClash.hitByCharger ? `-${lost} CHARGED!` : `-${lost}`,
                'negative',
                splitClash.hitByCharger ? 0.88 : 0.68
              );
              if (this.squad.logicalCount <= 0) {
                this.triggerRunDefeat();
              }
            }
          }
        }

        const totalGoliaths =
          this.activeStageDef.splitCauseway?.goliathSpawns.length ?? 0;
        if (
          this.stateMachine.state === 'RUNNING' &&
          this.splitCauseway.isSiegeComplete() &&
          this.nextBruteCursor >= totalGoliaths &&
          !this.anyBruteAlive()
        ) {
          this.splitCauseway.retractQueueForBoss();
          this.bridgeEnv.setDividerRetracted(true);
          const bossStartZ = this.squad.z - 1.5;
          this.bridgeEnv.configureBossPlatformZ(
            bossStartZ,
            save.selectedMode !== 'ENDLESS'
          );
          this.boss.configure(this.activeStageDef.boss, -bossStartZ);
          this.wildcardOrbs.clear();
          this.stateMachine.transitionTo('BOSS_FIGHT');
          this.sceneManager.addShake(0.34);
          this.vfx.spawnShockwave(0, this.squad.z - 8.2, 4.2, 0.42, 0xffae42);
          this.hud.showBossMessage(`${this.boss.name.toUpperCase()}!`, 'negative', 1.8);
          if (!save.critLaneHintShown) {
            this.saveManager.update((draft) => {
              draft.critLaneHintShown = true;
            });
            this.combatText.spawn(
              this.boss.activeWeakPointLaneX,
              1.85,
              this.squad.z - 5.5,
              'CRIT LANE',
              'gold',
              1.15,
              1.25
            );
          }
        }
      } else {
        const sectorDist = this.sectorBaseZ - this.squad.z;
        if (sectorDist >= this.activeStageDef.trackLength) {
          this.squad.z = this.sectorBaseZ - this.activeStageDef.trackLength;
          this.wildcardOrbs.clear();
          this.stateMachine.transitionTo('BOSS_FIGHT');
          this.hud.showBossMessage(`${this.boss.name.toUpperCase()}!`, 'negative', 1.8);
          if (!save.critLaneHintShown) {
            this.saveManager.update((draft) => {
              draft.critLaneHintShown = true;
            });
            this.combatText.spawn(
              this.boss.activeWeakPointLaneX,
              1.85,
              this.squad.z - 5.5,
              'CRIT LANE',
              'gold',
              1.15,
              1.25
            );
          }
        }
      }
    } else if (state === 'BOSS_FIGHT') {
      this.squad.updateMovement(dt, lateralDelta, false, true, false);
      if (isSplit) {
        this.splitCauseway.update(dt, this.squad.x, this.squad.z, false);
      }
      const overdriveActive = this.isOverdriveActive();
      const fired = this.squad.updateAutoFire(
        dt,
        getFireRateMultiplier(save.upgrades.fireRate) * (overdriveActive ? 1.28 : 1.0),
        getBulletPowerMultiplier(save.upgrades.bulletPower),
        this.bulletPool,
        shotRange,
        overdriveActive ? 1 : 0,
        this.activeWildcard
      );
      if (fired) {
        this.sound.playGunfire(this.squad.weaponTier, this.squad.logicalCount);
        this.spawnVolleyMuzzleVfx();
      }
    }

    if (state === 'RUNNING' || state === 'BOSS_FIGHT') {
      this.flyingWeapons.update(
        dt,
        this.squad.x,
        this.squad.z,
        this.handleFlyingWeaponArrived,
        this.handleFlyingWeaponTrailSpark
      );
    }

    if (!isSplit) {
      // Update Lane-Aligned Rolling Barrels & Spiked Hazard Drums: lethal-capable casualties on crash;
      // dodged barrels roll harmlessly past your flank and never clip through standing tire barricades!
      for (let i = 0; i < MAX_SUPPLY_DRUMS; i++) {
        const drum = this.supplyDrums[i];
        const barrelBlockingGateZ = this.findBlockingGateZ(drum.z);
        let barrelBlockingWallZ: number | null = null;
        if (drum.active && !drum.broken) {
          for (let t = 0; t < MAX_TIRE_STACKS; t++) {
            const st = this.tireStacks[t];
            if (!st.active || st.broken) {
              continue;
            }
            if (
              st.z >= drum.z + 0.5 &&
              st.z <= this.squad.z + 1.5 &&
              Math.abs(st.x - drum.x) < 1.8
            ) {
              if (barrelBlockingWallZ === null || st.z < barrelBlockingWallZ) {
                barrelBlockingWallZ = st.z;
              }
            }
          }
        }
        const drumCanRoll =
          state === 'RUNNING' &&
          (!haltedByBrute || drum.z >= haltingBruteZ - 2.0);
        drum.update(dt, this.squad.z, barrelBlockingGateZ, drumCanRoll, barrelBlockingWallZ);
        if (state === 'RUNNING' && this.squad.logicalCount > 0) {
          const barrelHit = drum.resolveSquadCollision(
            this.squad.x,
            this.squad.z,
            this.squad.logicalCount
          );
          if (barrelHit && barrelHit.losses > 0) {
            if (!this.tryAbsorbIncomingSquadHit(barrelHit.x, barrelHit.z)) {
              const lost = Math.min(this.squad.logicalCount, barrelHit.losses);
              this.squad.setLogicalCount(this.squad.logicalCount - lost);
              this.onSquadDamaged();
              const ragBursts = Math.min(5, lost);
              for (let r = 0; r < ragBursts; r++) {
                this.ragdollPool.spawnKnockback(
                  this.squad.x + ((r % 3) - 1) * 0.35,
                  this.squad.z,
                  false,
                  barrelHit.isHazard ? 1.24 : 1.08
                );
              }
              this.sceneManager.addShake(barrelHit.isHazard ? 0.46 : 0.36);
              this.vfx.spawnShockwave(
                barrelHit.x,
                barrelHit.z,
                barrelHit.isHazard ? 3.4 : 2.9,
                0.36,
                barrelHit.isHazard ? 0xff2644 : 0xff5a36
              );
              this.vfx.spawnImpactSplash(
                barrelHit.x,
                1.05,
                barrelHit.z,
                barrelHit.isHazard ? 1.8 : 1.5,
                barrelHit.isHazard ? 0xff3b58 : 0xffaa44
              );
              this.particlePool.spawnBurst(
                barrelHit.x,
                0.9,
                barrelHit.z,
                barrelHit.isHazard ? 22 : 16,
                barrelHit.isHazard ? 6.4 : 5.6,
                barrelHit.isHazard ? 0xff3050 : 0x5c7c9e
              );
              this.sound.playPlayerHit();
              this.combatText.spawn(
                this.squad.x,
                1.85,
                this.squad.z,
                barrelHit.isHazard ? `-${lost} SPIKED!` : `-${lost} BARREL!`,
                'negative',
                barrelHit.isHazard ? 0.96 : 0.88
              );
              if (this.squad.logicalCount <= 0) {
                this.triggerRunDefeat();
              }
            }
          }
        }
      }

      // Update Collectible Lane Wildcard Orbs (Spread Fan / Blast Bolts / 2x Coins / Shield Aegis / Air Strike)
      if (state === 'RUNNING' && this.squad.logicalCount > 0) {
        this.wildcardOrbs.update(dt, this.squad.z);
        const orbHit = this.wildcardOrbs.trySquadCollect(
          this.squad.x,
          this.squad.z,
          computeSquadOuterRadius(this.squad.logicalCount)
        );
        if (orbHit) {
          this.handleWildcardOrbPickup(orbHit.modifier, orbHit.worldX, orbHit.worldZ, orbHit.colorHex);
        }
      }

      // Update Gate Visuals (including Passive Decay after difficulty grace pause) & Squad Gate Passes
      for (let i = 0; i < MAX_GATE_PAIRS; i++) {
        const pair = this.gatePairs[i];
        pair.updateVisuals(dt, this.squad.z, diffProfile.gateDecayGraceSec);
        if (pair.lastStepDecayTicks > 0 && state === 'RUNNING') {
          this.sound.playGateDecayTick(pair.lastStepDecayValue);
          if (pair.lastStepFlippedBackToRed) {
            this.vfx.spawnShockwave(pair.lastStepDecayX, pair.z, 2.7, 0.32, 0xff3b5c);
          }
        }
        if (state === 'RUNNING' && this.squad.logicalCount > 0) {
          const collect = pair.trySquadCollect(
            this.squad.x,
            this.squad.z,
            this.squad.logicalCount
          );
          if (collect) {
            const isFirstGateOfRun = this.gatesCollectedThisRun === 0;
            this.gatesCollectedThisRun += 1;
            const prevSquad = this.squad.logicalCount;
            const guardedRawCount =
              isFirstGateOfRun && collect.rawUnclampedCount < 1 && prevSquad >= 1
                ? 1
                : collect.rawUnclampedCount;
            const guardedPositive = guardedRawCount >= prevSquad;
            if (guardedRawCount < prevSquad) {
              this.onSquadDamaged();
              this.vfx.spawnSmokePuffCloud(this.squad.x, 0.95, this.squad.z, 9, 2.2);
              const ragCount = Math.min(6, prevSquad - Math.max(0, guardedRawCount));
              for (let r = 0; r < ragCount; r++) {
                this.ragdollPool.spawnKnockback(this.squad.x, this.squad.z, false, 0.95);
              }
            } else if (guardedPositive) {
              this.sceneManager.addFovKick(2.6);
            }
            this.applySquadCountWithOverflow(
              guardedRawCount,
              collect.worldX,
              collect.worldZ
            );
            const effectiveDelta = this.squad.logicalCount - prevSquad;
            this.sound.playGateCollect(guardedPositive);
            const fxColor = guardedPositive ? 0x38f6ff : 0xff4757;
            this.vfx.spawnShockwave(
              collect.worldX,
              collect.worldZ,
              2.9,
              0.34,
              fxColor
            );
            this.particlePool.spawnBurst(
              collect.worldX,
              1.2,
              collect.worldZ,
              18,
              5.8,
              fxColor
            );
            const sign = effectiveDelta >= 0 ? '+' : '';
            this.combatText.spawn(
              collect.worldX,
              1.9,
              collect.worldZ,
              `${collect.label} (${sign}${effectiveDelta})`,
              guardedPositive ? 'positive' : 'negative'
            );
            if (this.squad.logicalCount <= 0) {
              this.triggerRunDefeat();
            }
          }
        }
      }

      // Update 3-Lane Tire Wall Checkpoints: unbroken sibling stacks stay standing!
      for (let i = 0; i < MAX_TIRE_STACKS; i++) {
        const stack = this.tireStacks[i];
        stack.update(dt, this.squad.z);
        if (state === 'RUNNING' && this.squad.logicalCount > 0) {
          if (stack.checkCoreLaneCrash(this.squad.x, this.squad.z)) {
            if (this.tryAbsorbIncomingSquadHit(stack.x, stack.z)) {
              stack.smashThrough();
              this.sound.playTireBreak(false);
            } else {
              this.onSquadDamaged();
              if (!diffProfile.lethalBarricadeCrash) {
                const loss = computeBarricadeCrashAttrition(
                  this.squad.logicalCount,
                  stack.remainingBreakCount,
                  stack.initialBreakCount,
                  diffProfile.barricadeCrashSeverity
                );
                stack.smashThrough();
                this.squad.setLogicalCount(Math.max(0, this.squad.logicalCount - loss));
                const ragBursts = Math.min(8, loss);
                for (let r = 0; r < ragBursts; r++) {
                  this.ragdollPool.spawnKnockback(
                    this.squad.x + ((r % 3) - 1) * 0.45,
                    this.squad.z,
                    false,
                    1.18
                  );
                }
                this.sceneManager.addShake(0.45);
                this.vfx.spawnArmorDebris(stack.x, stack.z, 8, true);
                this.vfx.spawnShockwave(stack.x, stack.z, 3.2, 0.36, 0xff3b56);
                this.particlePool.spawnBurst(stack.x, 0.95, stack.z, 20, 5.8, 0x2d3540);
                this.sound.playPlayerHit();
                this.combatText.spawn(
                  stack.x,
                  1.85,
                  stack.z,
                  `-${loss} CRASH!`,
                  'negative',
                  0.96
                );
                if (this.squad.logicalCount <= 0) {
                  this.triggerRunDefeat();
                }
              } else {
                const ragBursts = Math.min(12, this.squad.logicalCount);
                for (let r = 0; r < ragBursts; r++) {
                  this.ragdollPool.spawnKnockback(
                    this.squad.x + ((r % 3) - 1) * 0.45,
                    this.squad.z,
                    false,
                    1.18
                  );
                }
                this.sceneManager.addShake(0.55);
                this.vfx.spawnShockwave(stack.x, stack.z, 3.2, 0.38, 0xff3b56);
                this.particlePool.spawnBurst(stack.x, 0.95, stack.z, 22, 5.8, 0x2d3540);
                this.sound.playPlayerHit();
                this.combatText.spawn(
                  stack.x,
                  1.85,
                  stack.z,
                  'BARRICADE!',
                  'negative',
                  1.0
                );
                this.triggerRunDefeat();
              }
            }
          } else if (stack.active && !stack.broken) {
            this.squad.funnelAroundStandingObstacle(stack.x, stack.z, 1.28, 1.14, dt);
          }
        }
      }
    }

    // Update Enemy Skirmish Waves (Standard Bridge RUNNING + Boss Enrage Escorts on ALL layouts!)
    if ((state === 'RUNNING' && !isSplit) || state === 'BOSS_FIGHT') {
      for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
        const wave = this.enemyWaves[i];
        if (haltedByBrute && wave.z < haltingBruteZ - 2.0) {
          continue;
        }
        const blockingGateZ = isSplit ? null : this.findBlockingGateZ(wave.z);
        const blockingWallZ = isSplit
          ? null
          : this.findBlockingWallZAtLane(wave.z, wave.x, 1.95);
        wave.update(
          dt,
          this.squad.x,
          this.squad.z,
          blockingGateZ,
          this.enemyProjectiles,
          diffProfile.threatCadenceMult,
          diffProfile.enemyBoltDamage,
          blockingWallZ
        );
        if (this.squad.logicalCount > 0) {
          const collision = wave.resolveSquadCollision(
            this.squad.x,
            this.squad.z,
            this.squad.logicalCount,
            diffProfile.chargerDamageBonus
          );
          if (collision && collision.playerLosses > 0) {
            if (!this.tryAbsorbIncomingSquadHit(collision.hitX, collision.hitZ)) {
              const lost = collision.playerLosses;
              this.squad.setLogicalCount(this.squad.logicalCount - lost);
              this.onSquadDamaged();
              const ragBursts = Math.min(4, lost);
              for (let r = 0; r < ragBursts; r++) {
                this.ragdollPool.spawnKnockback(
                  this.squad.x,
                  this.squad.z,
                  false,
                  collision.hitByCharger ? 1.2 : 0.95
                );
              }
              this.sceneManager.addShake(collision.hitByCharger ? 0.38 : 0.28);
              this.sound.playPlayerHit();
              if (collision.hitByCharger) {
                this.vfx.spawnShockwave(collision.hitX, collision.hitZ, 3.0, 0.32, 0xff2854);
              }
              this.particlePool.spawnBurst(
                collision.hitX,
                0.8,
                collision.hitZ,
                collision.hitByCharger ? 20 : 14,
                collision.hitByCharger ? 6.2 : 5.4,
                0xff4757
              );
              this.combatText.spawn(
                this.squad.x,
                1.68,
                this.squad.z,
                collision.hitByCharger ? `-${lost} CHARGED!` : `-${lost}`,
                'negative',
                collision.hitByCharger ? 0.88 : 0.65
              );
              if (this.squad.logicalCount <= 0) {
                this.triggerRunDefeat();
              }
            }
          }
        }
      }
    }

    // Finalize enemy telegraphs & update incoming lane-locked enemy bolts
    this.enemyProjectiles.finishTelegraphs();
    if (this.stateMachine.state === 'RUNNING' || this.stateMachine.state === 'BOSS_FIGHT') {
      this.enemyProjectiles.update(dt, this.squad.x, this.squad.z, this.squad.logicalCount);
      if (this.enemyProjectiles.lastStepDodgedCount > 0) {
        this.enemyShotsDodgedThisRun += this.enemyProjectiles.lastStepDodgedCount;
        this.addKillStreak(this.enemyProjectiles.lastStepDodgedCount);
      }
      if (this.enemyProjectiles.lastStepHitDamage > 0 && this.squad.logicalCount > 0) {
        if (!this.tryAbsorbIncomingSquadHit(this.enemyProjectiles.lastStepHitX, this.squad.z)) {
          const lost = Math.min(this.squad.logicalCount, this.enemyProjectiles.lastStepHitDamage);
          this.squad.setLogicalCount(this.squad.logicalCount - lost);
          this.onSquadDamaged();
          const ragLost = Math.min(3, lost);
          for (let r = 0; r < ragLost; r++) {
            this.ragdollPool.spawnKnockback(this.squad.x, this.squad.z, false, 1.06);
          }
          this.sound.playPlayerHit();
          this.sceneManager.addShake(0.30);
          this.vfx.spawnShockwave(
            this.enemyProjectiles.lastStepHitX,
            this.squad.z,
            2.4,
            0.26,
            isUnicorn ? 0x24d8ff : 0xff3b52
          );
          this.particlePool.spawnBurst(
            this.enemyProjectiles.lastStepHitX,
            0.95,
            this.squad.z,
            12,
            5.2,
            isUnicorn ? 0x24d8ff : 0xff4757
          );
          this.combatText.spawn(
            this.squad.x,
            1.76,
            this.squad.z,
            `-${lost} SHOT!`,
            'negative',
            0.78
          );
          if (this.squad.logicalCount <= 0) {
            this.triggerRunDefeat();
          }
        }
      }
    }

    // Update Mid-Bridge / Right-Corridor Riot Goliath Brutes (with Alternating Wide Shockwave Slam!)
    if (this.stateMachine.state === 'RUNNING') {
      const dividerZ = splitDividerActive
        ? this.splitCauseway.dividerTipZ
        : undefined;
      for (let bIdx = 0; bIdx < MAX_MID_BRUTES; bIdx++) {
        const brute = this.midBrutes[bIdx];
        if (!brute.active || brute.defeated) {
          continue;
        }
        // Fast-forward distant Split Causeway Goliaths when the corridor ahead is clear
        if (
          isSplit &&
          this.squad.z - brute.z > 24 &&
          !this.splitCauseway.getClosestRightTarget(24)
        ) {
          brute.z += brute.speed * 1.15 * dt;
        }
        const otherBrute = this.midBrutes[1 - bIdx];
        const siblingX =
          otherBrute &&
          otherBrute.active &&
          !otherBrute.defeated &&
          Math.abs(otherBrute.z - brute.z) < 8.0
            ? otherBrute.x
            : null;
        const bruteBlockingGateZ = isSplit ? null : this.findBlockingGateZ(brute.z);
        const bruteSmash = brute.update(
          dt,
          this.squad.x,
          this.squad.z,
          this.squad.logicalCount,
          dividerZ,
          bruteBlockingGateZ,
          diffProfile.bossTempoMult,
          siblingX,
          isSplit ? this.splitCauseway.bruteMinX : undefined,
          isSplit ? this.splitCauseway.bruteMaxX : undefined
        );
        if (
          brute.lastStepSummonReinforcements &&
          !isSplit &&
          diffProfile.enableBruteAmbush
        ) {
          this.spawnBruteAmbushWave(brute.z);
        }
        if (bruteSmash) {
          this.bruteSwingsThisRun += 1;
          this.sceneManager.addShake(bruteSmash.isWideSlam ? 0.56 : 0.48);
          this.vfx.spawnShockwave(
            bruteSmash.impactX,
            bruteSmash.impactZ,
            bruteSmash.isWideSlam ? 4.6 : 3.4,
            bruteSmash.isWideSlam ? 0.44 : 0.36,
            0xff384c
          );
          if (bruteSmash.isWideSlam) {
            this.vfx.spawnShockwave(
              bruteSmash.impactX,
              bruteSmash.impactZ,
              3.1,
              0.30,
              0xffc938
            );
          }
          this.particlePool.spawnBurst(
            bruteSmash.impactX,
            0.7,
            bruteSmash.impactZ,
            bruteSmash.isWideSlam ? 24 : 18,
            bruteSmash.isWideSlam ? 7.2 : 6.2,
            0xff4757
          );
          if (bruteSmash.playerLosses > 0 && this.squad.logicalCount > 0) {
            if (!this.tryAbsorbIncomingSquadHit(bruteSmash.impactX, bruteSmash.impactZ)) {
              const lost = Math.min(this.squad.logicalCount, bruteSmash.playerLosses);
              const ragLost = Math.min(5, lost);
              for (let r = 0; r < ragLost; r++) {
                this.ragdollPool.spawnKnockback(this.squad.x, this.squad.z, false, 1.25);
              }
              this.squad.setLogicalCount(this.squad.logicalCount - lost);
              this.onSquadDamaged();
              this.sound.playPlayerHit();
              this.combatText.spawn(
                this.squad.x,
                1.85,
                this.squad.z,
                bruteSmash.isWideSlam ? `-${lost} SHOCKWAVE!` : `-${lost} MAUL!`,
                'negative',
                bruteSmash.isWideSlam ? 1.02 : 0.95
              );
              if (this.squad.logicalCount <= 0) {
                this.triggerRunDefeat();
              }
            }
          } else if (this.squad.logicalCount > 0) {
            brute.triggerExposedWindow(1.1);
            this.addKillStreak(1);
            this.addOverdriveCharge(5.0);
            this.sound.playBossSalvoImpact(true);
            this.vfx.spawnShockwave(brute.x, brute.z, 3.0, 0.34, 0xffd238);
            this.combatText.spawn(
              this.squad.x,
              3.55,
              this.squad.z - 0.35,
              'DODGED! CRIT 1.5×!',
              'gold',
              0.92,
              1.25
            );
          }
        }
      }
    }

    // Update Boss War Machine, Alternating 2-Lane Salvos, 50% HP Enrage & Escort Summons
    if (this.stateMachine.state === 'RUNNING' || this.stateMachine.state === 'BOSS_FIGHT') {
      this.boss.update(
        dt,
        this.stateMachine.state === 'BOSS_FIGHT',
        this.squad.x,
        this.squad.z,
        this.squad.logicalCount,
        diffProfile.bossTempoMult
      );
      if (this.boss.lastStepEnrageTriggered) {
        this.sound.playBossEnrage();
        this.sceneManager.addShake(0.55);
        this.sceneManager.addFovKick(4.2);
        this.hud.flashScreenFeedback('boss_break');
        this.vfx.spawnShockwave(this.boss.x, this.boss.z + 0.5, 5.8, 0.52, 0xff2848);
        this.vfx.spawnShockwave(this.boss.x, this.boss.z + 0.5, 3.8, 0.36, 0xffd040);
        this.particlePool.spawnBurst(this.boss.x, 2.2, this.boss.z + 0.5, 30, 8.2, 0xff2e58, 0.22, 0.65);
        this.hud.showBossMessage(
          isUnicorn ? 'UNICORN RAGE!' : 'BOSS ENRAGED!',
          'negative',
          2.2
        );
      }
      if (this.boss.lastStepSummonEscorts && this.boss.lastStepEscortCount > 0) {
        this.spawnBossEscortWave(this.boss.lastStepEscortCount);
      }
      if (this.boss.lastStepSalvoWarning) {
        this.sound.playBossSalvoWarning();
        this.combatText.spawn(
          this.squad.x,
          2.25,
          this.squad.z - 1.2,
          'DODGE!',
          'negative',
          1.05,
          1.25
        );
      }
      if (this.boss.lastStepSalvoLaunched) {
        this.sceneManager.addShake(0.22);
        this.vfx.spawnShockwave(this.boss.x, this.boss.z + 1.4, 2.8, 0.26, 0xff5e2b);
      }
      if (this.boss.lastStepSalvoHitDamage > 0 && this.squad.logicalCount > 0) {
        if (!this.tryAbsorbIncomingSquadHit(this.boss.lastStepSalvoHitX, this.squad.z)) {
          const lost = Math.min(this.squad.logicalCount, this.boss.lastStepSalvoHitDamage);
          const ragLost = Math.min(3, lost);
          for (let r = 0; r < ragLost; r++) {
            this.ragdollPool.spawnKnockback(this.squad.x, this.squad.z, false, 1.3);
          }
          this.squad.setLogicalCount(this.squad.logicalCount - lost);
          this.onSquadDamaged();
          this.sound.playPlayerHit();
          this.sceneManager.addShake(0.46);
          this.vfx.spawnShockwave(this.boss.lastStepSalvoHitX, this.squad.z, 3.6, 0.36, 0xff2e4c);
          this.particlePool.spawnBurst(
            this.boss.lastStepSalvoHitX,
            0.9,
            this.squad.z,
            20,
            6.6,
            0xff384c
          );
          this.combatText.spawn(
            this.squad.x,
            1.8,
            this.squad.z,
            `-${lost} SALVO!`,
            'negative',
            0.95
          );
          if (this.squad.logicalCount <= 0) {
            this.triggerRunDefeat();
          }
        }
      } else if (this.boss.lastStepSalvoDodgedCount > 0 && this.squad.logicalCount > 0) {
        this.bossSalvosDodgedThisRun += this.boss.lastStepSalvoDodgedCount;
        this.addKillStreak(this.boss.lastStepSalvoDodgedCount);
        this.addOverdriveCharge(5.0 * this.boss.lastStepSalvoDodgedCount);
        this.sound.playBossSalvoImpact(true);
        this.vfx.spawnShockwave(
          this.boss.lastStepSalvoDodgeX,
          this.squad.z + 0.3,
          2.2,
          0.26,
          0xff9f43
        );
        this.particlePool.spawnBurst(
          this.boss.lastStepSalvoDodgeX,
          0.6,
          this.squad.z + 0.3,
          10,
          4.4,
          0xffae42
        );
        this.combatText.spawn(
          this.squad.x,
          4.25,
          this.squad.z - 0.35,
          'DODGED!',
          'cyan',
          0.75
        );
      }
      if (this.boss.lastStepTriggeredShake) {
        const isSlam = this.boss.lastStepSlamDamage > 0;
        this.sceneManager.addShake(isSlam ? 0.55 : 0.16);
        this.vfx.spawnShockwave(
          this.boss.x,
          this.boss.z + 0.4,
          isSlam ? 4.2 : 2.5,
          isSlam ? 0.38 : 0.28,
          0xff4757
        );
      }
      if (this.boss.lastStepSlamDamage > 0 && this.squad.logicalCount > 0) {
        if (!this.tryAbsorbIncomingSquadHit(this.squad.x, this.squad.z)) {
          const lost = Math.min(this.squad.logicalCount, this.boss.lastStepSlamDamage);
          const ragLost = Math.min(3, lost);
          for (let r = 0; r < ragLost; r++) {
            this.ragdollPool.spawnKnockback(this.squad.x, this.squad.z, false, 1.35);
          }
          this.squad.setLogicalCount(this.squad.logicalCount - lost);
          this.onSquadDamaged();
          this.sound.playPlayerHit();
          this.particlePool.spawnBurst(this.squad.x, 0.9, this.squad.z, 18, 6.8, 0xff3838);
          this.combatText.spawn(this.squad.x, 1.75, this.squad.z, `-${lost} SLAM!`, 'negative');
          if (this.squad.logicalCount <= 0) {
            this.triggerRunDefeat();
          }
        }
      }
    }

    // Update Active Bullets & Collisions
    this.updateBullets(dt);

    // Celebratory Victory Coin Fountain
    if (this.stateMachine.state === 'VICTORY') {
      this.coinFountainTimer -= dt;
      if (this.coinFountainTimer <= 0) {
        this.coinFountainTimer = 0.055;
        for (let c = 0; c < 3; c++) {
          const ang = (this.elapsedTime * 7 + c * 2.1) % (Math.PI * 2);
          this.particlePool.spawn(
            Math.cos(ang) * 0.8,
            0.9,
            this.squad.z - 5.5,
            Math.cos(ang) * 4.5,
            9.8 + (c % 3) * 1.4,
            Math.sin(ang) * 3.5,
            -18,
            1.1,
            0.22,
            0xffd166
          );
        }
      }
    }

    this.particlePool.update(dt);
    this.ragdollPool.update(dt);
  }

  private updateBullets(dt: number): void {
    const pool = this.bulletPool;
    const skinTheme = this.saveManager.getData().settings.skinTheme;
    const isUnicorn = skinTheme === 'UNICORN';
    const isSplit = this.activeBoardLayout === 'SPLIT_CAUSEWAY';
    const maxBulletRange = isSplit ? 46 : 42;
    this.bulletSparkTick = (this.bulletSparkTick + 1) & 15;
    const trailSparkMask = this.graphicsQuality === 'med' ? 7 : 3;
    const trailParticleCap = this.graphicsQuality === 'med' ? 520 : 1020;

    let i = 0;
    while (i < pool.activeCount) {
      const nextAge = pool.age[i] + dt;
      if (nextAge >= pool.maxAge[i]) {
        pool.deactivate(i);
        continue;
      }

      const prevX = pool.x[i];
      const prevZ = pool.z[i];
      const bx = prevX + pool.vx[i] * dt;
      const bz = prevZ + pool.vz[i] * dt;

      if (bz < this.squad.z - maxBulletRange) {
        pool.deactivate(i);
        continue;
      }

      pool.prevX[i] = prevX;
      pool.prevY[i] = pool.y[i];
      pool.prevZ[i] = prevZ;
      pool.age[i] = nextAge;
      pool.x[i] = bx;
      pool.z[i] = bz;

      const wTier = (pool.weaponTier[i] || this.squad.weaponTier) as WeaponTierId;
      const bSpec = WEAPON_SPECS[wTier] ?? WEAPON_SPECS[1];
      const kb = bSpec.knockbackStrength;
      const armorBonus = bSpec.armorBonus;
      const bBossArmorFactor = bSpec.bossArmorFactor;

      // v8.0 Tiered Projectile Trails: Lv2-Lv5 arrowheads emit trailing golden / prismatic spark particles!
      if (
        wTier >= 2 &&
        this.particlePool.activeCount < trailParticleCap &&
        ((i + this.bulletSparkTick) & trailSparkMask) === 0
      ) {
        const sparkHex = isUnicorn
          ? (i & 1) === 0
            ? RAINBOW_SPARK_HEX[(i + this.bulletSparkTick) % RAINBOW_SPARK_HEX.length]
            : 0xffe45e
          : (i & 1) === 0
            ? 0xffe066
            : 0xffb838;
        this.particlePool.spawn(
          bx,
          pool.y[i],
          bz + 0.42,
          ((i % 3) - 1) * 0.45,
          0.35,
          1.4,
          -1.5,
          0.14,
          wTier >= 4 ? 0.13 : 0.10,
          sparkHex
        );
      }

      // Asymmetric Divider Wall ballistic block on Split Causeway boards
      const hitWallX = isSplit
        ? this.splitCauseway.checkDividerWallBlock(bx, bz, prevX)
        : null;
      if (hitWallX !== null) {
        this.vfx.spawnImpactSplash(hitWallX, 1.05, bz, 0.55, 0xffe066);
        this.particlePool.spawnBurst(hitWallX, 1.05, bz, 2, 3.4, 0xffe066, 0.08, 0.18);
        pool.deactivate(i);
        continue;
      }

      const dmg = pool.damage[i];
      const lastHit = pool.lastHitEntityId[i];
      const weaponSplashHex = getWeaponDisplaySpec(wTier, skinTheme)?.colorHex ?? 0x62f4ff;
      let consumedHit = false;

      if (isSplit && !this.splitCauseway.retractedForBoss) {
        // 1A. Split Causeway Left Quick-Build Armory & Right Mega-Jackpot Vault Tire-Stack Queues
        let qRes = this.splitCauseway.tryLeftQueueBulletHit(
          bx,
          bz,
          prevZ,
          dmg,
          lastHit
        );
        if (qRes.type === 'NONE') {
          qRes = this.splitCauseway.tryRightQueueBulletHit(
            bx,
            bz,
            prevZ,
            dmg,
            lastHit
          );
        }
        if (qRes.type === 'BARREL_HIT') {
          pool.lastHitEntityId[i] = qRes.entityId;
          consumedHit = true;
          this.vfx.spawnImpactSplash(qRes.hitX, 1.08, qRes.hitZ, 0.94, weaponSplashHex);
          this.particlePool.spawnBurst(
            qRes.hitX,
            1.02,
            qRes.hitZ,
            2,
            4.0,
            weaponSplashHex,
            0.09,
            0.22
          );
        } else if (qRes.type === 'NODE_CLEARED') {
          pool.lastHitEntityId[i] = qRes.entityId;
          consumedHit = true;
          this.handleSplitNodeCleared(
            qRes.worldX,
            qRes.worldZ,
            qRes.reward,
            Boolean(qRes.isRightMegaVault)
          );
        }

        // 1B. Split Causeway Horde-Lane Siege Goliaths
        if (!consumedHit) {
          const blockedByDivider = this.splitCauseway.isBulletBlockedFromHorde(bx, bz);
          if (!blockedByDivider) {
            for (let bIdx = 0; bIdx < MAX_MID_BRUTES; bIdx++) {
              const brute = this.midBrutes[bIdx];
              if (!brute.active || brute.defeated) {
                continue;
              }
              const bruteExposed = brute.isExposed;
              const bruteRes = brute.tryBulletHit(
                bx,
                bz,
                prevZ,
                dmg * armorBonus,
                lastHit,
                this.squad.z,
                42
              );
              if (bruteRes === 'NONE') {
                continue;
              }
              pool.lastHitEntityId[i] = brute.entityId;
              consumedHit = true;
              if (bruteRes === 'HIT') {
                const hitTint = bruteExposed ? 0xffe066 : weaponSplashHex;
                this.vfx.spawnImpactSplash(
                  bx,
                  1.55,
                  brute.z + 0.85,
                  bruteExposed ? 1.2 : 1.06,
                  hitTint
                );
                this.particlePool.spawnBurst(
                  bx,
                  1.5,
                  brute.z + 0.6,
                  3,
                  4.4,
                  hitTint,
                  0.11,
                  0.24
                );
              } else if (bruteRes === 'DEFEATED') {
                this.handleMidBruteDefeated(brute);
              }
              break;
            }
          }
        }

        // 1B-2. Split Causeway Right-Corridor Explosive Barrels
        if (!consumedHit) {
          const bRes = this.splitCauseway.tryRightBarrelBulletHit(
            bx,
            bz,
            prevZ,
            dmg,
            lastHit
          );
          if (bRes.status !== 'MISS') {
            pool.lastHitEntityId[i] = bRes.entityId;
            consumedHit = true;
            if (bRes.status === 'DETONATED') {
              const ex = this.splitCauseway.lastDetonatedBarrelX;
              const ez = this.splitCauseway.lastDetonatedBarrelZ;
              this.sound.playBarrelExplosion();
              this.vfx.spawnCartoonFireball(ex, 1.15, ez, 2.5);
              this.vfx.spawnShockwave(ex, ez, 5.4, 0.42, 0xff7834);
              this.sceneManager.addShake(0.38);
              this.stateMachine.triggerHitStop(0.028);
              const blastKills = this.splitCauseway.lastKillCount;
              this.combatText.spawn(
                ex,
                2.35,
                ez,
                blastKills > 0 ? `BOOM! ${blastKills}×!` : 'BOOM!',
                'gold',
                1.05
              );
              this.resolveEnemyKillBatch(
                this.splitCauseway.lastKills,
                blastKills,
                true
              );
            } else {
              this.vfx.spawnImpactSplash(bx, 1.05, bz, 0.96, 0xffaa38);
            }
          }
        }

        // 1C. Split Causeway Right-Lane Echelon Horde (with knockback, hit-slow & Lv5 Plasma splash!)
        if (!consumedHit) {
          const armyRes = this.splitCauseway.tryRightArmyBulletHit(
            bx,
            bz,
            prevZ,
            dmg,
            lastHit,
            kb,
            armorBonus
          );
          if (armyRes.status !== 'MISS') {
            pool.lastHitEntityId[i] = armyRes.entityId;
            consumedHit = true;
            let plasmaSplashX = bx;
            let plasmaSplashZ = bz;
            let triggerPlasmaSplash = false;
            if (armyRes.status === 'KILL') {
              const src = this.splitCauseway.lastKill;
              plasmaSplashX = src.x;
              plasmaSplashZ = src.z;
              triggerPlasmaSplash = wTier === 5 && pool.isExplosive[i] === 0;
              const dst = this.splitCauseway.lastKills[0];
              dst.x = src.x;
              dst.z = src.z;
              dst.isHeavy = src.isHeavy;
              dst.stoppedCharger = src.stoppedCharger;
              dst.isGolden = src.isGolden;
              dst.coinReward = src.coinReward;
              this.resolveEnemyKillBatch(this.splitCauseway.lastKills, 1, false);
            } else {
              this.vfx.spawnImpactSplash(bx, 0.94, bz, 0.78, weaponSplashHex);
            }
            if (pool.isExplosive[i] === 1) {
              this.vfx.spawnCartoonFireball(bx, 0.95, bz, 1.35);
              this.vfx.spawnShockwave(bx, bz, 2.6, 0.28, 0xff7834);
              const splashKills = this.splitCauseway.applySplashDamage(
                bx,
                bz,
                2.65,
                dmg * 0.65
              );
              if (splashKills > 0) {
                this.resolveEnemyKillBatch(
                  this.splitCauseway.lastKills,
                  this.splitCauseway.lastKillCount,
                  true
                );
              }
            } else if (triggerPlasmaSplash) {
              this.vfx.spawnShockwave(plasmaSplashX, plasmaSplashZ, 1.45, 0.20, 0x38f6ff);
              const plasmaKills = this.splitCauseway.applySplashDamage(
                plasmaSplashX,
                plasmaSplashZ,
                PLASMA_KILL_SPLASH_RADIUS,
                dmg * PLASMA_KILL_SPLASH_RATIO
              );
              if (plasmaKills > 0) {
                this.resolveEnemyKillBatch(
                  this.splitCauseway.lastKills,
                  this.splitCauseway.lastKillCount,
                  true
                );
              }
            }
          }
        }
      } else {
        // Nearest-Z physical impact resolution along [prevZ, bz] (highest Z = closest to squad)
        // 0=none, 1=drum, 2=brute, 3=waveBarrel, 4=waveUnit, 5=tire, 6=gate, 7=boss
        let bestKind = 0;
        let bestIdx = -1;
        let bestZ = -Infinity;

        if (!isSplit) {
          for (let d = 0; d < MAX_SUPPLY_DRUMS; d++) {
            const z = this.supplyDrums[d].probeBulletHitZ(bx, bz, prevZ, lastHit);
            if (z > bestZ) {
              bestZ = z;
              bestKind = 1;
              bestIdx = d;
            }
          }
          for (let bIdx = 0; bIdx < MAX_MID_BRUTES; bIdx++) {
            const z = this.midBrutes[bIdx].probeBulletHitZ(bx, bz, prevZ, lastHit, this.squad.z);
            if (z > bestZ) {
              bestZ = z;
              bestKind = 2;
              bestIdx = bIdx;
            }
          }
        }

        if (!isSplit || this.stateMachine.state === 'BOSS_FIGHT') {
          for (let w = 0; w < MAX_ENEMY_WAVES; w++) {
            const wave = this.enemyWaves[w];
            const bzBarrel = wave.probeBarrelHitZ(bx, bz, prevZ, lastHit);
            if (bzBarrel > bestZ) {
              bestZ = bzBarrel;
              bestKind = 3;
              bestIdx = w;
            }
            const bzUnit = wave.probeBulletHitZ(bx, bz, prevZ, lastHit);
            if (bzUnit > bestZ) {
              bestZ = bzUnit;
              bestKind = 4;
              bestIdx = w;
            }
          }
        }

        if (!isSplit) {
          for (let t = 0; t < MAX_TIRE_STACKS; t++) {
            const z = this.tireStacks[t].probeBulletHitZ(bx, bz, prevZ, lastHit);
            if (z > bestZ) {
              bestZ = z;
              bestKind = 5;
              bestIdx = t;
            }
          }
          for (let g = 0; g < MAX_GATE_PAIRS; g++) {
            const z = this.gatePairs[g].probeBulletHitZ(bx, bz, prevZ, lastHit);
            if (z > bestZ) {
              bestZ = z;
              bestKind = 6;
              bestIdx = g;
            }
          }
        }

        const canHitBoss =
          this.boss.active &&
          !this.boss.defeated &&
          this.stateMachine.state === 'BOSS_FIGHT';
        if (canHitBoss) {
          const zBoss = this.boss.probeBulletHitZ(bx, bz, prevZ, lastHit);
          if (zBoss > bestZ) {
            bestZ = zBoss;
            bestKind = 7;
            bestIdx = 0;
          }
        }

        if (bestKind === 1) {
          const drum = this.supplyDrums[bestIdx];
          const res = drum.tryBulletHit(bx, bz, prevZ, dmg, lastHit);
          if (res !== 'NONE') {
            pool.lastHitEntityId[i] = drum.entityId;
            consumedHit = true;
            if (res === 'HIT') {
              this.vfx.spawnImpactSplash(bx, 1.04, drum.z + 0.95, 0.92, weaponSplashHex);
              this.particlePool.spawnBurst(bx, 1.0, drum.z, 2, 4.0, weaponSplashHex, 0.09, 0.22);
            } else if (res === 'SHATTERED') {
              this.handleSupplyDrumShattered(drum);
            }
          }
        } else if (bestKind === 2) {
          const brute = this.midBrutes[bestIdx];
          const bruteExposed = brute.isExposed;
          const bruteRes = brute.tryBulletHit(
            bx,
            bz,
            prevZ,
            dmg * armorBonus,
            lastHit,
            this.squad.z
          );
          if (bruteRes !== 'NONE') {
            pool.lastHitEntityId[i] = brute.entityId;
            consumedHit = true;
            if (bruteRes === 'HIT') {
              const hitTint = bruteExposed ? 0xffe066 : weaponSplashHex;
              this.vfx.spawnImpactSplash(
                bx,
                1.55,
                brute.z + 0.85,
                bruteExposed ? 1.2 : 1.06,
                hitTint
              );
              this.particlePool.spawnBurst(
                bx,
                1.5,
                brute.z + 0.6,
                3,
                4.4,
                hitTint,
                0.11,
                0.24
              );
            } else if (bruteRes === 'DEFEATED') {
              this.handleMidBruteDefeated(brute);
            }
          }
        } else if (bestKind === 3) {
          const wave = this.enemyWaves[bestIdx];
          const barrelHit = wave.tryBarrelBulletHit(bx, bz, prevZ, dmg, lastHit);
          if (barrelHit !== 'MISS') {
            pool.lastHitEntityId[i] = wave.lastHitUnitEntityId;
            consumedHit = true;
            if (barrelHit === 'DETONATED') {
              const ex = wave.lastDetonatedBarrelX;
              const ez = wave.lastDetonatedBarrelZ;
              this.sound.playBarrelExplosion();
              this.vfx.spawnCartoonFireball(ex, 1.15, ez, 2.5);
              this.vfx.spawnShockwave(ex, ez, 5.4, 0.42, 0xff7834);
              this.sceneManager.addShake(0.38);
              this.stateMachine.triggerHitStop(0.028);
              const blastKills = wave.lastKillCount;
              this.combatText.spawn(
                ex,
                2.35,
                ez,
                blastKills > 0 ? `BOOM! ${blastKills}×!` : 'BOOM!',
                'gold',
                1.05
              );
              this.resolveEnemyKillBatch(wave.lastKills, blastKills, true);
            } else {
              this.vfx.spawnImpactSplash(bx, 1.05, bz, 0.96, 0xffaa38);
            }
          }
        } else if (bestKind === 4) {
          const wave = this.enemyWaves[bestIdx];
          const kills = wave.tryBulletHit(bx, bz, prevZ, dmg, lastHit, kb, armorBonus);
          if (kills >= 0) {
            pool.lastHitEntityId[i] = wave.lastHitUnitEntityId;
            consumedHit = true;
            let plasmaSplashX = bx;
            let plasmaSplashZ = bz;
            let triggerPlasmaSplash = false;
            if (kills > 0 && wave.lastKillCount > 0) {
              plasmaSplashX = wave.lastKills[0].x;
              plasmaSplashZ = wave.lastKills[0].z;
              triggerPlasmaSplash = wTier === 5 && pool.isExplosive[i] === 0;
              this.resolveEnemyKillBatch(wave.lastKills, wave.lastKillCount, false);
            } else {
              this.vfx.spawnImpactSplash(bx, 0.94, bz, 0.78, weaponSplashHex);
            }
            if (pool.isExplosive[i] === 1) {
              this.vfx.spawnCartoonFireball(bx, 0.95, bz, 1.35);
              this.vfx.spawnShockwave(bx, bz, 2.6, 0.28, 0xff7834);
              const splashKills = wave.applySplashDamage(bx, bz, 2.65, dmg * 0.65);
              if (splashKills > 0) {
                this.resolveEnemyKillBatch(wave.lastKills, wave.lastKillCount, true);
              }
            } else if (triggerPlasmaSplash) {
              this.vfx.spawnShockwave(plasmaSplashX, plasmaSplashZ, 1.45, 0.20, 0x38f6ff);
              const plasmaKills = wave.applySplashDamage(
                plasmaSplashX,
                plasmaSplashZ,
                PLASMA_KILL_SPLASH_RADIUS,
                dmg * PLASMA_KILL_SPLASH_RATIO
              );
              if (plasmaKills > 0) {
                this.resolveEnemyKillBatch(wave.lastKills, wave.lastKillCount, true);
              }
            }
          }
        } else if (bestKind === 5) {
          const stack = this.tireStacks[bestIdx];
          const res = stack.tryBulletHit(bx, bz, prevZ, dmg * armorBonus, lastHit);
          if (res !== 'NONE') {
            pool.lastHitEntityId[i] = stack.entityId;
            consumedHit = true;
            if (res === 'HIT') {
              this.vfx.spawnImpactSplash(bx, 1.08, stack.z + 1.15, 0.94, weaponSplashHex);
              this.particlePool.spawnBurst(bx, 0.95, stack.z, 2, 4.0, weaponSplashHex, 0.1, 0.22);
            } else if (res === 'SHATTERED') {
              this.handleTireStackShattered(stack);
            }
          }
        } else if (bestKind === 6) {
          const hit = this.gatePairs[bestIdx].tryBulletHit(bx, bz, prevZ, dmg, lastHit);
          if (hit) {
            pool.lastHitEntityId[i] = hit.entityId;
            consumedHit = true;

            if (hit.ricochet) {
              this.sound.playRicochet();
              this.vfx.spawnImpactSplash(hit.hitX, 0.52, hit.hitZ, 0.55, 0xffe066);
              this.particlePool.spawnBurst(hit.hitX, 0.52, hit.hitZ, 3, 4.0, 0xffe066, 0.09, 0.22);
            } else {
              this.vfx.spawnImpactSplash(hit.hitX, 0.46, hit.hitZ, 0.56, weaponSplashHex);
              this.particlePool.spawnBurst(
                hit.hitX,
                0.48,
                hit.hitZ,
                2,
                3.2,
                weaponSplashHex,
                0.09,
                0.20
              );
              if (hit.flippedToPositive) {
                this.gatesFlippedThisRun++;
                this.sound.playGateFlipChime();
                this.sceneManager.addShake(0.2);
                this.sceneManager.addFovKick(2.6);
                this.hud.flashScreenFeedback('powerup');
                this.vfx.spawnShockwave(hit.hitX, hit.hitZ, 3.2, 0.38, 0x36f3ff);
                this.particlePool.spawnBurst(hit.hitX, 1.5, hit.hitZ, 20, 6.5, 0x36f3ff, 0.18, 0.55);
                this.combatText.spawn(
                  hit.hitX,
                  2.3,
                  hit.hitZ,
                  `${hit.formattedLabel}!`,
                  'cyan',
                  0.95
                );
              } else if (hit.deltaIncrements > 0 && !hit.justReachedCap) {
                this.sound.playGateTick(hit.newValue);
              }
              if (hit.justReachedCap) {
                this.sound.playGateFlipChime();
                this.vfx.spawnShockwave(hit.hitX, hit.hitZ, 3.1, 0.36, 0xffd238);
                this.particlePool.spawnBurst(hit.hitX, 1.5, hit.hitZ, 16, 6.0, 0xffd84d, 0.16, 0.5);
                this.combatText.spawn(
                  hit.hitX,
                  2.35,
                  hit.hitZ,
                  '★ MAXED!',
                  'gold',
                  0.98
                );
              }
            }
          }
        } else if (bestKind === 7) {
          const isBossCrit = this.boss.getWeakPointMultiplier(bx) > 1.0;
          const bossRes = this.boss.tryBulletHit(
            bx,
            bz,
            prevZ,
            dmg,
            bBossArmorFactor,
            lastHit
          );
          if (bossRes !== 'NONE') {
            this.bossHitsThisRun++;
            pool.lastHitEntityId[i] = this.boss.entityId;
            consumedHit = true;
            const bossSplashTint = isBossCrit ? 0xffe066 : weaponSplashHex;
            this.vfx.spawnImpactSplash(
              bx,
              1.45,
              this.boss.z + 0.95,
              isBossCrit ? 1.16 : 1.02,
              bossSplashTint
            );
            this.particlePool.spawnBurst(
              bx,
              1.4,
              this.boss.z + 0.6,
              3,
              4.6,
              bossSplashTint,
              0.12,
              0.26
            );
            if (this.boss.lastStepSegmentBroken) {
              this.bossSegmentsBrokenThisRun++;
              this.sound.playTireBreak(false);
              this.stateMachine.triggerHitStop(0.042);
              this.sceneManager.addShake(0.28);
              this.hud.flashScreenFeedback('boss_break');
              this.vfx.spawnShockwave(this.boss.x, this.boss.z + 0.5, 3.4, 0.34, 0xffb830);
              this.spawnGoldConfettiShower(this.boss.x, 2.2, this.boss.z + 0.6, 14);
              const segEarned = this.awardLiveCoins(15, this.boss.x, this.boss.z + 0.8, false, 5);
              this.hud.showBossMessage(
                segEarned > 0 ? `ARMOR BREAK! +${formatCoinAmount(segEarned)}` : 'ARMOR BREAK!',
                'gold',
                1.4
              );
            }
            if (bossRes === 'DEFEATED') {
              this.handleBossDefeated();
            }
          }
        }
      }

      if (consumedHit) {
        if (isUnicorn) {
          this.spawnRainbowSparkles(bx, 1.06, bz, 3, 4.4);
        }
        pool.pierceLeft[i] -= 1;
        if (pool.pierceLeft[i] <= 0) {
          pool.deactivate(i);
          continue;
        }
      }

      i++;
    }
  }

  private rainbowSparkCursor = 0;

  private spawnRainbowSparkles(
    x: number,
    y: number,
    z: number,
    count: number,
    speed = 4.6
  ): void {
    for (let c = 0; c < count; c++) {
      const idx = (this.rainbowSparkCursor + c) % RAINBOW_SPARK_HEX.length;
      const colorHex = RAINBOW_SPARK_HEX[idx];
      const ang = (c / Math.max(1, count)) * Math.PI * 2 + this.elapsedTime * 5.3 + idx * 0.65;
      const spd = speed * (0.65 + (c % 3) * 0.24);
      this.particlePool.spawn(
        x + Math.cos(ang) * 0.14,
        y,
        z + Math.sin(ang) * 0.14,
        Math.cos(ang) * spd,
        3.2 + (c % 4) * 1.15,
        Math.sin(ang) * spd * 0.85,
        -13.5,
        0.34,
        0.15,
        colorHex
      );
    }
    this.rainbowSparkCursor = (this.rainbowSparkCursor + count) % RAINBOW_SPARK_HEX.length;
  }

  private spawnGoldConfettiShower(x: number, y: number, z: number, count: number): void {
    for (let c = 0; c < count; c++) {
      const ang = (c / count) * Math.PI * 2 + this.elapsedTime * 3.1;
      const spd = 2.6 + (c % 3) * 1.35;
      this.particlePool.spawn(
        x + Math.cos(ang) * 0.25,
        y,
        z + Math.sin(ang) * 0.25,
        Math.cos(ang) * spd,
        5.8 + (c % 4) * 1.15,
        Math.sin(ang) * spd * 0.85,
        -16.5,
        0.72,
        0.19,
        c % 2 === 0 ? 0xffdf4d : 0xfff099
      );
    }
  }

  private handleSplitNodeCleared(
    worldX: number,
    worldZ: number,
    reward: SplitNodeReward,
    isRightMegaVault = false
  ): void {
    this.drumsBrokenThisRun++;
    this.addKillStreak(1, worldX, 1.2, worldZ);
    this.sound.playTireBreak(false);
    this.sceneManager.addShake(isRightMegaVault ? 0.34 : 0.22);
    const burstHex = isRightMegaVault ? 0xffd244 : 0x28f8dc;
    this.vfx.spawnTireDebris(worldX, worldZ, isRightMegaVault ? 6 : 4);
    this.vfx.spawnShockwave(worldX, worldZ, isRightMegaVault ? 4.0 : 2.6, 0.36, burstHex);
    this.vfx.spawnImpactSplash(
      worldX,
      1.25,
      worldZ + 0.5,
      isRightMegaVault ? 2.0 : 1.55,
      isRightMegaVault ? 0xffe46b : 0x70ffe8
    );
    this.particlePool.spawnBurst(
      worldX,
      1.0,
      worldZ,
      isRightMegaVault ? 24 : 18,
      isRightMegaVault ? 7.0 : 5.8,
      isRightMegaVault ? 0xffd244 : 0x6c86a4,
      0.18,
      0.48
    );

    // Physical slide-out reward glides down its lane for the squad to step into and claim
    this.splitCauseway.spawnSlideOutReward(
      worldX,
      worldZ,
      reward,
      isRightMegaVault
    );
  }

  private handleMidBruteDefeated(brute: MidBridgeBrute): void {
    this.enemiesDefeatedThisRun += 1;
    this.addKillStreak(1, brute.x, 1.9, brute.z);
    this.stateMachine.triggerHitStop(0.048);
    this.sound.playBossDefeat();
    this.sceneManager.addShake(0.56);
    const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
    const ringColor = isUnicorn ? 0x1d70ff : 0xff2e5c;
    this.vfx.spawnShockwave(brute.x, brute.z, 5.2, 0.5, ringColor);
    this.vfx.spawnImpactSplash(brute.x, 1.8, brute.z, 2.2, 0xffbe3b);
    this.particlePool.spawnBurst(
      brute.x,
      1.7,
      brute.z,
      34,
      8.4,
      ringColor,
      0.22,
      0.72
    );
    if (isUnicorn) {
      this.spawnRainbowSparkles(brute.x, 2.0, brute.z, 20, 7.6);
    }
    this.spawnGoldConfettiShower(brute.x, 1.8, brute.z, 18);
    const earned = this.awardLiveCoins(
      brute.coinReward,
      brute.x,
      brute.z,
      false,
      7
    );
    this.combatText.spawn(
      brute.x,
      2.7,
      brute.z,
      `${isUnicorn ? 'WAR-UNICORN DOWN!' : 'GOLIATH DOWN!'} +${formatCoinAmount(earned)}`,
      'gold',
      1.15
    );
    this.triggerNextWildcard(brute.x, brute.z);
  }

  private applyWeaponDrop(
    droppedTier: WeaponTierId,
    worldX: number,
    worldZ: number
  ): void {
    const skinTheme = this.saveManager.getData().settings.skinTheme;
    const isUnicorn = skinTheme === 'UNICORN';
    const pickup = resolveWeaponPickup(
      this.squad.weaponTier,
      droppedTier,
      skinTheme,
      this.squad.weaponOvercharge
    );

    if (pickup.upgraded) {
      this.squad.weaponTier = pickup.equippedTier;
      this.squad.weaponOvercharge = pickup.overchargeRank;

      if (pickup.overcharged) {
        const mkLabel = getWeaponOverchargeLabel(pickup.overchargeRank);
        const totalBonusPct = Math.round(
          (getWeaponOverchargeMultiplier(pickup.overchargeRank) - 1) * 100
        );
        const bannerText = isUnicorn
          ? `MAGIC OVERCHARGE ${mkLabel}! +${totalBonusPct}% DPS`
          : `OVERCHARGE ${mkLabel}! +${totalBonusPct}% DPS`;

        this.sound.playWeaponOvercharge(pickup.overchargeRank);
        this.squadGoldGlowTimer = 1.15;
        this.batchRenderer.setSquadGoldGlow(1.0);
        this.sceneManager.addFovKick(3.8);
        this.hud.flashScreenFeedback('hype_surge');
        this.vfx.spawnShockwave(this.squad.x, this.squad.z, 4.9, 0.48, 0xffe454);
        this.vfx.spawnShockwave(
          this.squad.x,
          this.squad.z,
          3.4,
          0.36,
          isUnicorn ? 0xff5ec4 : 0x38f6ff
        );
        if (isUnicorn) {
          this.spawnRainbowSparkles(
            this.squad.x,
            1.4,
            this.squad.z,
            pickup.overchargeRank >= 3 ? 28 : 20,
            7.4
          );
        } else {
          this.spawnGoldConfettiShower(
            this.squad.x,
            1.35,
            this.squad.z,
            pickup.overchargeRank >= 3 ? 26 : 18
          );
        }
        this.combatText.spawn(worldX, 2.25, worldZ, bannerText, 'gold', 1.25);
      } else {
        this.sound.playTireBreak(true);
        this.squadGoldGlowTimer = 0.95;
        this.batchRenderer.setSquadGoldGlow(1.0);
        this.sceneManager.addFovKick(3.4);
        this.hud.flashScreenFeedback('powerup');
        this.vfx.spawnShockwave(this.squad.x, this.squad.z, 4.5, 0.46, 0xffdf42);
        const colorHex = getWeaponDisplaySpec(pickup.equippedTier, skinTheme).colorHex;
        this.particlePool.spawnBurst(this.squad.x, 1.2, this.squad.z, 22, 6.2, 0xffe454, 0.18, 0.56);
        this.particlePool.spawnBurst(this.squad.x, 1.1, this.squad.z, 14, 5.4, colorHex, 0.16, 0.48);
        this.combatText.spawn(
          worldX,
          2.15,
          worldZ,
          pickup.bannerText,
          pickup.equippedTier === 5 ? 'cyan' : 'gold',
          1.1
        );
      }
    } else {
      this.sound.playTireBreak(false);
      this.squad.weaponTier = pickup.equippedTier;
      this.squad.weaponOvercharge = pickup.overchargeRank;
      this.weaponLocksThisRun++;
      this.hud.flashScreenFeedback('powerup');
      const earned = this.awardLiveCoins(pickup.bonusCoins, worldX, worldZ, false, 4);
      this.applySquadCountWithOverflow(
        this.squad.logicalCount + pickup.bonusSquad,
        worldX,
        worldZ
      );
      this.spawnGoldConfettiShower(worldX, 1.4, worldZ, 12);
      this.combatText.spawn(
        worldX,
        2.25,
        worldZ,
        `${isUnicorn ? 'MAX ALICORN MK-IV!' : 'MAX MK-IV!'} +${formatCoinAmount(earned)}`,
        'gold',
        1.1
      );
      this.triggerNextWildcard(worldX, worldZ);
    }
  }

  private handleSupplyDrumShattered(drum: SupplyDrumSlot): void {
    this.drumsBrokenThisRun++;
    this.addKillStreak(1, drum.x, 1.2, drum.z);
    this.addOverdriveCharge(2.05);
    if (drum.isHazard) {
      this.sceneManager.addShake(0.32);
      this.sound.playTireBreak(false);
      this.vfx.spawnCartoonFireball(drum.x, 1.15, drum.z, 2.05);
      this.vfx.spawnShockwave(drum.x, drum.z, 3.4, 0.36, 0xff2e52);
      this.vfx.spawnShockwave(drum.x, drum.z, 2.1, 0.24, 0xffaa30);
      this.particlePool.spawnBurst(drum.x, 1.05, drum.z, 22, 6.8, 0xff4258, 0.18, 0.52);
      this.awardLiveCoins(drum.rewardValue, drum.x, drum.z, false, 2);
      this.combatText.spawn(drum.x, 2.05, drum.z, 'HAZARD CLEARED!', 'gold', 0.90);
      return;
    }

    this.sceneManager.addShake(0.24);
    const isUnicorn = this.saveManager.getData().settings.skinTheme === 'UNICORN';
    this.vfx.spawnShockwave(drum.x, drum.z, 2.7, 0.34, isUnicorn ? 0xff5cb8 : 0x28f8dc);
    this.vfx.spawnImpactSplash(drum.x, 1.25, drum.z + 0.5, 1.6, isUnicorn ? 0xffaae8 : 0x70ffe8);
    this.particlePool.spawnBurst(
      drum.x,
      1.0,
      drum.z,
      20,
      6.2,
      isUnicorn ? 0xd98ce8 : 0x6c86a4,
      0.18,
      0.5
    );

    if (drum.rewardType === 'COINS') {
      this.sound.playTireBreak(false);
      this.spawnGoldConfettiShower(drum.x, 1.45, drum.z, 12);
      this.awardLiveCoins(drum.rewardValue, drum.x, drum.z, true, 4);
    } else if (drum.rewardType === 'RECRUIT') {
      this.sound.playGateCollect(true);
      this.particlePool.spawnBurst(
        drum.x,
        1.4,
        drum.z,
        18,
        5.5,
        isUnicorn ? 0xff66c4 : 0x38f6ff,
        0.18,
        0.55
      );
      this.applySquadCountWithOverflow(
        this.squad.logicalCount + drum.rewardValue,
        drum.x,
        drum.z
      );
      const unitLabel = isUnicorn ? 'PINK GIRL' : 'COMMANDO';
      this.combatText.spawn(
        drum.x,
        2.05,
        drum.z,
        `+${drum.rewardValue} ${unitLabel}${drum.rewardValue > 1 ? 'S' : ''}!`,
        'positive',
        1.0
      );
    } else {
      const rawTier = Math.max(1, Math.min(5, Math.round(drum.rewardValue))) as WeaponTierId;
      const effectiveTier = Math.min(
        5,
        Math.max(this.squad.weaponTier + 1, rawTier)
      ) as WeaponTierId;
      this.sound.playTireBreak(false);
      this.flyingWeapons.launch(effectiveTier, drum.x, 2.35, drum.z);
    }
  }

  private handleTireStackShattered(stack: TireWeaponStackSlot): void {
    this.tiresBrokenThisRun++;
    this.addKillStreak(1, stack.x, 1.2, stack.z);
    this.addOverdriveCharge(2.05);
    this.stateMachine.triggerHitStop(0.036);
    this.sceneManager.addShake(0.38);
    const skinTheme = this.saveManager.getData().settings.skinTheme;
    const ringHex = stack.weaponTier
      ? getWeaponDisplaySpec(stack.weaponTier, skinTheme).colorHex
      : 0xffd447;
    // v8.0 Stylized Cartoon Fireball + Double Ground Shockwave Ring + Gravity-Arcing Popping Tire Debris!
    this.vfx.spawnCartoonFireball(stack.x, 1.18, stack.z, 2.35);
    this.vfx.spawnShockwave(stack.x, stack.z, 3.9, 0.44, ringHex);
    this.vfx.spawnShockwave(stack.x, stack.z, 2.5, 0.28, 0xff7a22);
    this.vfx.spawnImpactSplash(stack.x, 1.35, stack.z + 0.8, 1.75, ringHex);
    this.vfx.spawnArmorDebris(stack.x, stack.z, 6, true);
    this.particlePool.spawnBurst(stack.x, 1.1, stack.z, 24, 6.8, 0xff8c24, 0.2, 0.55);

    if (stack.weaponTier !== null) {
      const effectiveTier = Math.min(
        5,
        Math.max(this.squad.weaponTier + 1, stack.weaponTier)
      ) as WeaponTierId;
      this.sound.playTireBreak(false);
      this.flyingWeapons.launch(effectiveTier, stack.x, 2.45, stack.z);
    } else {
      this.sound.playTireBreak(false);
      this.spawnGoldConfettiShower(stack.x, 1.5, stack.z, 14);
      this.awardLiveCoins(stack.coinReward, stack.x, stack.z, true, 5);
    }
  }

  private endlessSplitClearedMeters = 0;

  private handleBossDefeated(): void {
    const save = this.saveManager.getData();
    const isUnicorn = save.settings.skinTheme === 'UNICORN';
    this.combatText.clear();

    // Clear active enemy bolts and lingering Boss Escorts so victory celebrations are clean
    this.enemyProjectiles.clear();
    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      this.enemyWaves[i].hide();
    }

    if (isUnicorn) {
      this.sound.playUnicornVictoryFanfare();
    } else {
      this.sound.playBossDefeat();
    }
    this.stateMachine.triggerHitStop(0.065);
    this.sceneManager.addShake(0.68);
    this.sceneManager.addFovKick(4.2);
    this.vfx.spawnShockwave(
      this.boss.x,
      this.boss.z,
      6.5,
      0.62,
      isUnicorn ? 0xff4fa8 : 0xffae42
    );
    this.vfx.spawnShockwave(
      this.boss.x,
      this.boss.z,
      4.2,
      0.44,
      isUnicorn ? 0x249dff : 0xff384c
    );
    if (isUnicorn) {
      this.spawnRainbowSparkles(this.boss.x, 2.3, this.boss.z, 36, 9.2);
      this.spawnGoldConfettiShower(this.boss.x, 2.1, this.boss.z, 24);
    } else {
      this.particlePool.spawnBurst(this.boss.x, 2.0, this.boss.z, 46, 9.5, 0xffae42, 0.26, 0.85);
      this.particlePool.spawnBurst(this.boss.x, 2.2, this.boss.z, 32, 8.0, 0xff384c, 0.24, 0.75);
    }

    if (save.selectedMode === 'ENDLESS') {
      this.endlessBossesDefeatedThisRun += 1;
      if (this.endlessWave === 1) {
        this.endlessSplitClearedMeters = 0;
      }
      if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
        this.endlessSplitClearedMeters += this.activeStageDef.trackLength;
      }
      const earned = this.awardLiveCoins(this.boss.rewardCoins, 0, this.squad.z - 4, false, 8);
      this.saveManager.flush();
      this.hud.flushDisplayedCoins(this.saveManager.getData().coins, this.liveCoinsThisRun);
      const clearedWave = this.endlessWave;
      this.combatText.spawn(
        0,
        2.6,
        this.squad.z - 4,
        `WAVE ${clearedWave} CLEARED! +${formatCoinAmount(earned)}`,
        'gold',
        1.3
      );
      if (isUnicorn) {
        this.hud.triggerEndlessUnicornFlyby(clearedWave);
      }
      this.endlessWave += 1;
      this.sectorBaseZ = this.squad.z;
      this.activeStageDef = applyDifficultyToStage(
        generateEndlessWaveStage(this.endlessWave),
        save.difficulty,
        this.runOrbRotationCounter + this.endlessWave
      );
      this.populateSectorEntities(this.activeStageDef, this.sectorBaseZ);
      this.syncEnvironmentVisuals();
      this.stateMachine.transitionTo('RUNNING');
      return;
    }

    const prevUnicornUnlocked = isUnicornSkinUnlocked(save);
    const summary = this.finalizeRunRewards('VICTORY', true);
    const nextSave = this.saveManager.getData();
    const unicornJustUnlocked = !prevUnicornUnlocked && isUnicornSkinUnlocked(nextSave);
    const prevBest = this.recordRunProgressAndGetPreviousBest(summary);
    this.pendingSummary = summary;
    this.pendingPrevBestProgress = prevBest;
    this.pendingSecondChanceEligible = false;

    this.activeWildcard = 'NONE';
    this.wildcardTimer = 0;
    this.overdriveWasActive = false;
    this.feverActiveTimer = 0;
    this.squadShieldCharges = 0;
    this.reviveInvulnTimer = 0;
    this.squadGoldGlowTimer = 0;
    this.batchRenderer.setSquadGoldGlow(0);
    this.syncWildcardHud();
    this.syncComboHud(0, false);
    this.stateMachine.transitionTo('VICTORY');
    this.hud.triggerVictoryCelebration(
      summary,
      prevBest,
      save.settings.skinTheme,
      unicornJustUnlocked
    );
  }

  private triggerRunDefeat(): void {
    const prevState = this.stateMachine.state;
    if (prevState === 'DEFEAT' || prevState === 'VICTORY') {
      return;
    }
    this.combatText.clear();
    this.splitCauseway.clearSlidePickups();
    this.sound.playDefeat();
    this.killStreak = 0;
    this.killStreakTimer = 0;
    this.activeWildcard = 'NONE';
    this.wildcardTimer = 0;
    this.overdriveWasActive = false;
    this.feverActiveTimer = 0;
    this.squadShieldCharges = 0;
    this.reviveInvulnTimer = 0;
    this.squadGoldGlowTimer = 0;
    this.batchRenderer.setSquadGoldGlow(0);
    this.syncWildcardHud();
    this.syncComboHud(0, false);

    const progress = this.computeSectorProgressRatio();
    this.pendingReviveTargetState =
      prevState === 'BOSS_FIGHT' || (this.boss.active && !this.boss.defeated && this.squad.z - this.boss.z <= 28)
        ? 'BOSS_FIGHT'
        : 'RUNNING';
    this.pendingSecondChanceEligible =
      !this.secondChanceUsedThisRun &&
      (progress >= 0.45 || prevState === 'BOSS_FIGHT');

    this.squad.setLogicalCount(0);
    this.sceneManager.addShake(0.55);
    const summary = this.finalizeRunRewards('DEFEAT', false);
    const prevBest = this.recordRunProgressAndGetPreviousBest(summary);
    this.pendingSummary = summary;
    this.pendingPrevBestProgress = prevBest;
    this.stateMachine.transitionTo('DEFEAT');
  }

  private handleUseSecondChance(): void {
    if (this.stateMachine.state !== 'DEFEAT' || !this.pendingSecondChanceEligible) {
      return;
    }
    const save = this.saveManager.getData();
    this.secondChanceUsedThisRun = true;
    this.pendingSecondChanceEligible = false;
    this.pendingSummary = null;
    this.hud.hideSummaryModal();

    const startBase = getStartingSquadCount(save.upgrades.startingSquad);
    const reviveCount = Math.max(
      8,
      Math.min(
        24,
        Math.max(
          Math.round(startBase * 0.85),
          Math.round(this.peakSquadThisRun * 0.25)
        )
      )
    );
    this.squad.setLogicalCount(reviveCount);
    this.reviveInvulnTimer = 3.2;
    this.squadShieldCharges = 1;
    this.squadGoldGlowTimer = 1.25;
    this.batchRenderer.setSquadGoldGlow(1.0);
    this.enemyProjectiles.clear();

    // Clear close enemies directly colliding with squad revive zone (Standard + Split Causeway!)
    for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
      const wave = this.enemyWaves[i];
      if (wave.active && wave.aliveCount > 0) {
        wave.applySplashDamage(this.squad.x, this.squad.z, 9.5, 9999);
      }
    }
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      this.splitCauseway.applySplashDamage(this.squad.x, this.squad.z, 12.0, 9999);
    }
    for (let b = 0; b < MAX_MID_BRUTES; b++) {
      const brute = this.midBrutes[b];
      if (brute.active && !brute.defeated && Math.abs(brute.z - this.squad.z) <= 10.5) {
        brute.pushBackForRevive(6.5);
      }
    }

    this.sound.playOverdriveActivate();
    this.sceneManager.addShake(0.38);
    this.sceneManager.addFovKick(3.6);
    this.hud.flashScreenFeedback('powerup');
    this.vfx.spawnShockwave(this.squad.x, this.squad.z, 6.2, 0.45, 0x38f6ff);
    this.particlePool.spawnBurst(this.squad.x, 1.3, this.squad.z, 28, 8.0, 0x38f6ff, 0.2, 0.55);
    this.combatText.spawn(
      this.squad.x,
      2.2,
      this.squad.z,
      'EMERGENCY SHIELD ACTIVATED!',
      'cyan',
      1.15,
      1.25
    );
    this.stateMachine.transitionTo(this.pendingReviveTargetState);
  }

  private finalizeRunRewards(
    outcome: 'VICTORY' | 'DEFEAT',
    clearedStage: boolean
  ): RunSummary {
    const save = this.saveManager.getData();
    const diffProfile = getDifficultyProfile(save.difficulty, this.activeStageDef.stageNumber);
    const sectorProgress = clearedStage ? 1 : this.computeSectorProgressRatio();
    const rawRunDistance =
      this.computeRunDistanceMeters() +
      (save.selectedMode === 'ENDLESS' && this.endlessWave > 1
        ? this.endlessSplitClearedMeters
        : 0);

    const effectiveProgressForCoins =
      save.selectedMode === 'ENDLESS'
        ? rawRunDistance / 1160
        : clearedStage
          ? 1.0
          : sectorProgress;

    const stageNumberForSummary =
      save.selectedMode === 'ENDLESS'
        ? this.endlessWave
        : save.selectedMode === 'SPLIT_CAUSEWAY'
          ? save.splitCausewayStage
          : save.selectedStage;

    // End-of-run progress & clear bonus (on top of live coins already collected mid-bridge)
    const payout = computeRunCoinPayout({
      progressRatio: effectiveProgressForCoins,
      stageNumber: this.activeStageDef.stageNumber,
      enemiesDefeated: 0,
      bonusCoinsCollected: 0,
      bossRewardCoins: this.boss.rewardCoins,
      clearedStage,
      warChestLevel: save.upgrades.warChest,
      difficultyMultiplier: diffProfile.coinMultiplier,
    });

    const gemPayout = computeRunGemPayout({
      enemiesDefeated: this.enemiesDefeatedThisRun,
      tiresBroken: this.tiresBrokenThisRun,
      drumsAndNodesBroken: this.drumsBrokenThisRun,
      bossHits: this.bossHitsThisRun,
      bossSegmentsBroken: this.bossSegmentsBrokenThisRun,
      clearedStage,
      endlessBossesDefeated: this.endlessBossesDefeatedThisRun,
      progressRatio: sectorProgress,
    });
    const gemDelta = computeRunGemCreditDelta(
      gemPayout.totalGems,
      this.gemsCreditedThisRun
    );
    this.gemsCreditedThisRun += gemDelta;

    // Keep loss payouts helpful for upgrades, strictly capped at <= 80% of that stage's win payout
    const lossLiveRecovery =
      !clearedStage && save.selectedMode !== 'ENDLESS'
        ? Math.max(0, Math.round(this.liveCoinsUnscaledThisRun - this.liveCoinsThisRun))
        : 0;
    let totalRunCoins = this.liveCoinsThisRun + lossLiveRecovery + payout.totalCoinsEarned;
    let endCoinsDelta = payout.totalCoinsEarned + lossLiveRecovery;
    let effectiveLiveCoins = this.liveCoinsThisRun + lossLiveRecovery;

    if (!clearedStage && save.selectedMode !== 'ENDLESS') {
      const isSplitStage =
        this.activeStageDef.boardLayout === 'SPLIT_CAUSEWAY' &&
        Boolean(this.activeStageDef.splitCauseway);
      const rawEnemyCoins = isSplitStage
        ? this.activeStageDef.splitCauseway!.rightEchelons.reduce(
            (acc, e) => acc + e.rows * e.cols * e.coinPerKill,
            0
          )
        : this.activeStageDef.enemyWaves.reduce(
            (acc, w) => acc + w.count * (w.coinPerKill ?? 1),
            0
          );
      const rawBruteCoins = isSplitStage
        ? this.activeStageDef.splitCauseway!.goliathSpawns.reduce(
            (acc, b) => acc + b.coinReward,
            0
          )
        : (
            this.activeStageDef.midBrutes ??
            (this.activeStageDef.midBrute ? [this.activeStageDef.midBrute] : [])
          ).reduce((acc, b) => acc + b.coinReward, 0);
      const stageWinRef = estimateStageWinCoins({
        stageNumber: this.activeStageDef.stageNumber,
        rawEnemyCoins,
        rawBruteCoins,
        bossRewardCoins: this.activeStageDef.boss.rewardCoins,
        bossSegments: this.activeStageDef.boss.segments,
        warChestLevel: save.upgrades.warChest,
        difficultyMultiplier: diffProfile.coinMultiplier,
        liveCoinScale: 0.35,
      });
      const maxLossCoins = computeLossPayoutCap(stageWinRef);
      if (totalRunCoins > maxLossCoins) {
        totalRunCoins = maxLossCoins;
        endCoinsDelta = totalRunCoins - this.liveCoinsThisRun;
        effectiveLiveCoins = Math.max(0, totalRunCoins - payout.totalCoinsEarned);
      }
    }

    const summary: RunSummary = {
      outcome,
      mode: save.selectedMode,
      difficulty: save.difficulty,
      difficultyMultiplier: payout.difficultyMultiplier,
      stageNumber: stageNumberForSummary,
      distanceMeters:
        clearedStage && save.selectedMode !== 'ENDLESS'
          ? this.activeStageDef.trackLength
          : rawRunDistance,
      progressRatio: sectorProgress,
      enemiesDefeated: this.enemiesDefeatedThisRun,
      drumsBroken: this.drumsBrokenThisRun,
      gatesFlipped: this.gatesFlippedThisRun,
      peakSquad: this.squad.peakCount,
      liveCoinsEarned: effectiveLiveCoins,
      distanceCoins: payout.distanceCoins,
      killCoins: payout.killCoins,
      bonusCoins: payout.bonusCoins,
      warChestMultiplier: payout.warChestMultiplier,
      totalCoinsEarned: totalRunCoins,
      gemsEarned: gemPayout.totalGems,
      secondChanceUsed: this.secondChanceUsedThisRun,
    };

    const updated = this.saveManager.update((draft) => {
      draft.coins = Math.max(0, draft.coins + endCoinsDelta);
      draft.gems += gemDelta;
      draft.highScoreSquad = Math.max(draft.highScoreSquad, this.squad.peakCount);
      if (draft.selectedMode === 'ENDLESS') {
        draft.bestEndlessDistance = Math.max(
          draft.bestEndlessDistance,
          Math.round(rawRunDistance)
        );
      } else if (draft.selectedMode === 'SPLIT_CAUSEWAY') {
        if (clearedStage) {
          draft.bestSplitStage = Math.max(
            draft.bestSplitStage,
            draft.splitCausewayStage
          );
          draft.splitCausewayStage += 1;
        }
      } else if (clearedStage) {
        if (draft.selectedStage >= 1) {
          draft.unicornUnlocked = true;
        }
        if (draft.selectedStage >= draft.unlockedStage && draft.unlockedStage < 10) {
          draft.unlockedStage += 1;
        }
        if (draft.selectedStage < 10) {
          draft.selectedStage += 1;
        }
      }
    });

    this.hud.flushDisplayedCoins(updated.coins, this.liveCoinsThisRun);
    this.hud.updateGems(updated.gems);
    return summary;
  }

  private renderFrame(realDt: number, alpha = 1): void {
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    if (this.stateMachine.tickRealTime(realDt) && this.pendingSummary) {
      this.hud.showSummaryModal(
        this.pendingSummary,
        false,
        this.pendingPrevBestProgress,
        this.pendingSecondChanceEligible
      );
    }

    const state = this.stateMachine.state;
    const isMoving = state === 'RUNNING' || state === 'BOSS_FIGHT';
    const displayedWeaponTier =
      state === 'PRE_RUN' ? this.hubPreviewWeaponTier : this.squad.weaponTier;

    // 1. Sub-frame alpha interpolation for squad, camera, and bridge at native 90Hz/120Hz refresh
    this.squad.computeInterpolatedRenderState(safeAlpha);

    const renderTimeScale =
      state === 'PAUSED' ? 0 : this.stateMachine.isHitStopActive ? 1.0 : this.stateMachine.timeScale;
    const cameraDt = state === 'PAUSED' ? 0 : realDt * renderTimeScale;
    const envDt = state === 'PAUSED' ? 0 : realDt * this.stateMachine.timeScale;

    this.sceneManager.updateCamera(
      cameraDt,
      this.squad.renderX,
      this.squad.renderZ,
      this.computeCameraFramingMode(),
      this.squad.logicalCount
    );
    this.bridgeEnv.update(
      envDt,
      this.elapsedTime + safeAlpha * (1 / 60) * this.stateMachine.timeScale,
      this.squad.renderZ,
      this.sceneManager.camera.position
    );

    const celebrateHop =
      this.celebrateHopTimer > 0 ? 1 - this.celebrateHopTimer / 0.42 : 0;

    this.batchRenderer.syncPlayerSoldiers(
      this.squad.logicalCount,
      this.squad.renderSoldierWorldX,
      this.squad.renderSoldierWorldZ,
      this.squad.renderMarchPhase,
      isMoving,
      displayedWeaponTier,
      this.squad.steerBankAngle,
      this.squad.recoilImpulse,
      this.squad.renderBarrelSpinAngle,
      this.commandoFacingYaw,
      celebrateHop,
      this.squad.legStrafeYaw,
      this.squad.strafeSpeed
    );

    this.batchRenderer.beginEnemyFrame();
    if (this.activeBoardLayout === 'SPLIT_CAUSEWAY') {
      this.splitCauseway.pushInstances(this.batchRenderer, isMoving, safeAlpha);
      if (state === 'BOSS_FIGHT') {
        for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
          this.enemyWaves[i].pushInstances(this.batchRenderer, isMoving, safeAlpha);
        }
      }
    } else {
      for (let i = 0; i < MAX_ENEMY_WAVES; i++) {
        this.enemyWaves[i].pushInstances(this.batchRenderer, isMoving, safeAlpha);
      }
    }
    this.batchRenderer.finishEnemyFrame();

    this.batchRenderer.syncRagdolls(this.ragdollPool, safeAlpha);
    this.batchRenderer.syncBullets(
      this.bulletPool,
      this.squad.activeVisualEmitterCount,
      safeAlpha
    );
    this.batchRenderer.syncParticles(this.particlePool, safeAlpha);

    this.hud.getCoinPillNdc(this.coinTargetNdc);
    this.vfx.updateAndSync(
      realDt * this.stateMachine.timeScale,
      this.sceneManager.camera,
      this.coinTargetNdc.x,
      this.coinTargetNdc.y,
      this.handleMagnetCoinArrived
    );

    if (this.weaponEvolutionTimer > 0 && state === 'PRE_RUN') {
      const p = 1 - this.weaponEvolutionTimer / 1.55;
      const enter = Math.min(1, p / 0.16);
      const exit = Math.min(1, (1 - p) / 0.22);
      const easeScale =
        (2.85 + Math.sin(p * Math.PI) * 0.85) *
        (0.35 + 0.65 * Math.min(enter, exit));
      this.weaponEvolutionGroup.visible = true;
      this.weaponEvolutionGroup.position.set(
        this.squad.renderX + Math.sin(p * Math.PI * 2) * 0.22,
        2.75 + Math.sin(p * Math.PI) * 0.72,
        this.squad.renderZ - 2.3 + Math.sin(p * Math.PI) * 0.65
      );
      this.weaponEvolutionGroup.scale.setScalar(easeScale);
      this.weaponEvolutionGroup.rotation.set(
        0.14 + Math.sin(p * Math.PI * 2) * 0.1,
        -0.85 + p * 2.45,
        0.08 * Math.cos(p * Math.PI)
      );
      if (this.activeWeaponEvolutionRig?.spinCluster) {
        this.activeWeaponEvolutionRig.spinCluster.rotation.z += realDt * 18;
      }
    } else if (this.weaponEvolutionGroup.visible) {
      this.weaponEvolutionGroup.visible = false;
    }

    // Subtle World-Space Touch-Drag Lane-Aim Guide (smooth fade while actively steering)
    const targetAimOpacity =
      (state === 'RUNNING' || state === 'BOSS_FIGHT') && this.input.isActivelySteering
        ? 0.26
        : 0;
    const aimBlend = Math.min(1, Math.max(0, realDt) * 12);
    this.aimGuideOpacity += (targetAimOpacity - this.aimGuideOpacity) * aimBlend;
    if (this.aimGuideOpacity > 0.008) {
      this.aimGuideMesh.visible = true;
      this.aimGuideMesh.position.set(this.squad.renderX, 0.042, this.squad.renderZ - 8.6);
      this.aimGuideMat.opacity = this.aimGuideOpacity;
    } else {
      this.aimGuideOpacity = 0;
      this.aimGuideMesh.visible = false;
    }

    for (let i = 0; i < this.midBrutes.length; i++) {
      this.midBrutes[i].syncLabelTexture();
    }
    for (let i = 0; i < this.tireStacks.length; i++) {
      this.tireStacks[i].syncLabelTexture();
    }
    for (let i = 0; i < this.supplyDrums.length; i++) {
      this.supplyDrums[i].syncLabelTexture();
    }
    for (let i = 0; i < this.gatePairs.length; i++) {
      this.gatePairs[i].syncLabelTexture();
    }

    this.sceneManager.render();

    const save = this.saveManager.getData();
    const sectorRatio = this.computeSectorProgressRatio();
    this.hud.updateTrackProgress(
      sectorRatio,
      save.selectedMode,
      this.computeRunDistanceMeters(),
      this.endlessWave,
      save.splitCausewayStage
    );

    const effectiveState =
      state === 'PAUSED' ? this.stateMachine.resumeTargetState : state;
    const bossApproachEngaged =
      effectiveState === 'RUNNING' &&
      this.boss.active &&
      (this.boss.currentHp < this.boss.maxHp - 0.01 ||
        this.squad.z - this.boss.z <= 28);
    const bossHudActive =
      this.boss.active &&
      !this.boss.defeated &&
      (effectiveState === 'BOSS_FIGHT' || bossApproachEngaged);

    this.hud.updateWorldOverlays(
      this.sceneManager,
      state,
      this.squad.renderX,
      this.squad.renderZ,
      this.squad.logicalCount,
      this.squad.weaponTier,
      this.enemyWaves,
      bossHudActive,
      this.boss.name,
      this.boss.currentHp,
      this.boss.maxHp,
      this.boss.segments,
      this.splitCauseway,
      this.boss.isEnraged,
      this.squad.weaponOvercharge
    );

    const activeRun = state === 'RUNNING' || state === 'BOSS_FIGHT';
    this.hud.updateCombatMeters(
      activeRun ? this.feverCharge : 0,
      activeRun && this.isOverdriveActive(),
      activeRun && (this.squadShieldCharges > 0 || this.reviveInvulnTimer > 0),
      bossHudActive && this.boss.isAegisActive
    );

    if (activeRun) {
      this.syncComboHud(this.killStreak, this.isOverdriveActive());
    } else {
      this.syncComboHud(0, false);
    }

    if (state !== 'PAUSED') {
      this.combatText.update(realDt, this.sceneManager);
      this.hud.tickCelebrationOverlay(realDt);
    }
  }

  public advanceSimulation(
    seconds: number,
    targetX?: number,
    skipRender = false
  ): TelemetrySnapshot {
    const step = 1 / 60;
    const ticks = Math.max(1, Math.round(seconds / step));
    this.hud.getCoinPillNdc(this.coinTargetNdc);
    for (let i = 0; i < ticks; i++) {
      if (typeof targetX === 'number') {
        const dx = targetX - this.squad.x;
        this.simulatedSteerDelta = Math.sign(dx) * Math.min(Math.abs(dx), 15 * step);
      } else {
        this.simulatedSteerDelta = 0;
      }
      this.fixedUpdate(step);
      if (i < ticks - 1) {
        const simCameraDt =
          this.stateMachine.state === 'PAUSED'
            ? 0
            : step * (this.stateMachine.isHitStopActive ? 1.0 : this.stateMachine.timeScale);
        this.sceneManager.updateCamera(
          simCameraDt,
          this.squad.x,
          this.squad.z,
          this.computeCameraFramingMode(),
          this.squad.logicalCount
        );
        this.bridgeEnv.update(
          step * this.stateMachine.timeScale,
          this.elapsedTime,
          this.squad.z,
          this.sceneManager.camera.position
        );
        this.vfx.updateAndSync(
          step * this.stateMachine.timeScale,
          this.sceneManager.camera,
          this.coinTargetNdc.x,
          this.coinTargetNdc.y,
          this.handleMagnetCoinArrived
        );
        if (this.stateMachine.state !== 'PAUSED') {
          this.combatText.update(step, this.sceneManager);
          this.hud.tickCelebrationOverlay(step);
        }
        if (this.stateMachine.tickRealTime(step) && this.pendingSummary) {
          this.hud.showSummaryModal(
            this.pendingSummary,
            false,
            this.pendingPrevBestProgress,
            this.pendingSecondChanceEligible
          );
        }
      }
    }
    if (skipRender) {
      this.squad.computeInterpolatedRenderState(1);
      this.sceneManager.updateCamera(
        step * (this.stateMachine.isHitStopActive ? 1.0 : this.stateMachine.timeScale),
        this.squad.x,
        this.squad.z,
        this.computeCameraFramingMode(),
        this.squad.logicalCount
      );
      this.bridgeEnv.update(
        step * this.stateMachine.timeScale,
        this.elapsedTime,
        this.squad.z,
        this.sceneManager.camera.position
      );
      this.vfx.updateAndSync(
        step * this.stateMachine.timeScale,
        this.sceneManager.camera,
        this.coinTargetNdc.x,
        this.coinTargetNdc.y,
        this.handleMagnetCoinArrived
      );
      if (this.stateMachine.state !== 'PAUSED') {
        this.hud.tickCelebrationOverlay(step);
      }
      if (this.stateMachine.tickRealTime(step) && this.pendingSummary) {
        this.hud.showSummaryModal(
          this.pendingSummary,
          false,
          this.pendingPrevBestProgress,
          this.pendingSecondChanceEligible
        );
      }
    } else {
      this.renderFrame(step, 1);
    }
    return this.getTelemetrySnapshot();
  }

  public getTelemetrySnapshot(): TelemetrySnapshot {
    const save = this.saveManager.getData();
    const progress = this.computeSectorProgressRatio();
    const bruteTelemetry = this.getPrimaryBruteTelemetry();
    const stageNum =
      save.selectedMode === 'ENDLESS'
        ? this.endlessWave
        : save.selectedMode === 'SPLIT_CAUSEWAY'
          ? save.splitCausewayStage
          : save.selectedStage;

    let recommendedDodgeX: number | null = this.boss.getRecommendedSafeLaneX(
      this.squad.x
    );
    if (recommendedDodgeX === null && this.stateMachine.state === 'RUNNING') {
      for (let i = 0; i < MAX_MID_BRUTES; i++) {
        const dangerX = this.midBrutes[i].getActiveDangerSmashX();
        const distZ = this.squad.z - this.midBrutes[i].z;
        if (dangerX !== null && distZ <= 12.0 && distZ >= -2.6) {
          recommendedDodgeX = dangerX >= 0 ? -4.25 : 4.25;
          break;
        }
      }
    }
    if (
      recommendedDodgeX === null &&
      (this.stateMachine.state === 'RUNNING' || this.stateMachine.state === 'BOSS_FIGHT')
    ) {
      const boltThreatX = this.enemyProjectiles.getNearestThreatBoltX(
        this.squad.x,
        this.squad.z
      );
      if (boltThreatX !== null) {
        const candX = boltThreatX >= 0 ? -2.8 : 2.8;
        let blockedByTire = false;
        for (let i = 0; i < MAX_TIRE_STACKS; i++) {
          const st = this.tireStacks[i];
          if (
            st.active &&
            !st.broken &&
            this.squad.z - st.z > -1.0 &&
            this.squad.z - st.z < 12.5 &&
            Math.abs(st.x - candX) < 1.8
          ) {
            blockedByTire = true;
            break;
          }
        }
        if (!blockedByTire) {
          recommendedDodgeX = candX;
        }
      }
    }

    let splitClosestThreatZ: number | null = null;
    if (
      this.activeBoardLayout === 'SPLIT_CAUSEWAY' &&
      !this.splitCauseway.retractedForBoss
    ) {
      const cr = this.splitCauseway.getClosestRightTarget(64);
      if (cr) {
        splitClosestThreatZ = cr.z;
      }
      for (let i = 0; i < MAX_MID_BRUTES; i++) {
        const b = this.midBrutes[i];
        if (b.active && !b.defeated && b.z >= this.sectorBaseZ - 64) {
          if (splitClosestThreatZ === null || b.z > splitClosestThreatZ) {
            splitClosestThreatZ = b.z;
          }
        }
      }
    }

    return {
      state: this.stateMachine.state,
      mode: save.selectedMode,
      difficulty: save.difficulty,
      boardLayout: this.activeBoardLayout,
      skinTheme: save.settings.skinTheme,
      stage: stageNum,
      coins: save.coins,
      gems: save.gems,
      liveCoinsThisRun: this.liveCoinsThisRun,
      logicalSquad: this.squad.logicalCount,
      visualSquad: Math.min(this.squad.logicalCount, MAX_VISUAL_SOLDIERS),
      squadX: this.squad.x,
      squadZ: this.squad.z,
      progress,
      weaponTier: this.squad.weaponTier,
      weaponOvercharge: this.squad.weaponOvercharge,
      weaponBadge: formatWeaponBadge(
        this.squad.weaponTier,
        this.squad.weaponOvercharge,
        save.settings.skinTheme
      ),
      queuedBonusSoldiers: this.runGemBoostSoldiers,
      quality: save.settings.quality,
      splitLaneCount: this.splitCauseway.laneCount,
      activeSlideRewards:
        this.activeBoardLayout === 'SPLIT_CAUSEWAY'
          ? this.splitCauseway.activeSlidePickupCount
          : 0,
      bossHp: this.boss.currentHp,
      bossMaxHp: this.boss.maxHp,
      bossEnraged: this.boss.isEnraged,
      bruteHp: bruteTelemetry.hp,
      bruteMaxHp: bruteTelemetry.maxHp,
      marchHaltedByBrute:
        this.stateMachine.state === 'RUNNING' &&
        this.isAnyBruteHaltingMarch(this.squad.z),
      recommendedDodgeX,
      splitQueueRemaining:
        this.activeBoardLayout === 'SPLIT_CAUSEWAY'
          ? this.splitCauseway.getQueueRemaining()
          : 0,
      splitRightAlive:
        this.activeBoardLayout === 'SPLIT_CAUSEWAY'
          ? this.splitCauseway.rightAliveCount
          : 0,
      splitClosestThreatZ,
      drumsBrokenThisRun: this.drumsBrokenThisRun,
      gatesFlippedThisRun: this.gatesFlippedThisRun,
      tiresBrokenThisRun: this.tiresBrokenThisRun,
      weaponLocksTriggeredThisRun: this.weaponLocksThisRun,
      enemiesDefeatedThisRun: this.enemiesDefeatedThisRun,
      bossSalvosDodgedThisRun: this.bossSalvosDodgedThisRun,
      enemyShotsDodgedThisRun: this.enemyShotsDodgedThisRun,
      activeEnemyBolts: this.enemyProjectiles.activeBoltCount,
      activeBullets: this.bulletPool.activeCount,
      activeParticles: this.particlePool.activeCount,
      wildcard: this.activeWildcard,
      comboStreak: this.killStreak,
      overdriveActive: this.isOverdriveActive(),
      feverCharge: Math.round(this.feverCharge),
      feverActive: this.isOverdriveActive(),
      shieldActive: this.squadShieldCharges > 0 || this.reviveInvulnTimer > 0,
      secondChanceUsed: this.secondChanceUsedThisRun,
      upgrades: { ...save.upgrades },
    };
  }

  public getDebugProbe(): {
    difficulty: DifficultyTier;
    bossEnraged: boolean;
    activeEnemyBolts: number;
    activeEnemies: number;
    largestActiveWave: number;
    activeWaveFormation: string | null;
    activeSpikedDrums: number;
    commandoFacingYaw: number;
    legStrafeYaw: number;
    strafeSpeed: number;
    minSoldierX: number;
    maxSoldierX: number;
    squadWidth: number;
    meanBulletX: number | null;
    maxBulletAbsVx: number;
    maxBulletAbsX: number;
    cameraX: number;
    cameraY: number;
    cameraDeltaZ: number;
    cameraFov: number;
    cameraPitchDeg: number;
    leftGuardrailScreenX: number;
    rightGuardrailScreenX: number;
    horizonScreenY: number;
    squadFeetScreenY: number;
    squadHeadScreenY: number;
    soldierHeightPct: number;
    viewportWidth: number;
    viewportHeight: number;
    splitDividerX: number;
    splitLaneCount: SplitLaneCount;
    activeSlideRewards: number;
    splitFrontLeftBarrelHp: number;
    splitFrontRightBarrelHp: number;
    splitRightQueueRemaining: number;
    splitPostDividerChasers: number;
    nextUncollectedGateZ: number | null;
    minBehindGateWaveDist: number | null;
    nextGateDebug: ReturnType<GatePairSlot['getDebugValues']> | null;
    activeRollingBarrels: number;
    frontBarrelZ: number | null;
    frontBarrelRotX: number;
    activeFlyingWeapons: number;
    activeMagnetCoins: number;
    activeTireDebris: number;
    activeFireballs: number;
    haltedByBrute: boolean;
    bruteSwingsThisRun: number;
    activeBrutes: Array<{ x: number; z: number; hp: number; maxHp: number; exposedTimer: number }>;
    bossWeakPointLaneX: number;
    bossIsTelegraphing: boolean;
    aimGuideOpacity: number;
    squadGoldGlowTimer: number;
    starterWeaponTier: WeaponTierId;
    hubPreviewWeaponTier: WeaponTierId;
    weaponOvercharge: number;
    weaponEvolutionTimer: number;
    graphicsQuality: GraphicsQuality;
    appliedPixelRatio: number;
  } {
    const vis = Math.min(this.squad.logicalCount, MAX_VISUAL_SOLDIERS);
    let minSoldierX = this.squad.x;
    let maxSoldierX = this.squad.x;
    if (vis > 0) {
      minSoldierX = Infinity;
      maxSoldierX = -Infinity;
      for (let i = 0; i < vis; i++) {
        const sx = this.squad.soldierWorldX[i];
        if (sx < minSoldierX) minSoldierX = sx;
        if (sx > maxSoldierX) maxSoldierX = sx;
      }
    }
    let sumBx = 0;
    let maxBulletAbsVx = 0;
    let maxBulletAbsX = 0;
    const bc = this.bulletPool.activeCount;
    for (let i = 0; i < bc; i++) {
      const bx = this.bulletPool.x[i];
      const avx = Math.abs(this.bulletPool.vx[i]);
      const abx = Math.abs(bx);
      sumBx += bx;
      if (avx > maxBulletAbsVx) maxBulletAbsVx = avx;
      if (abx > maxBulletAbsX) maxBulletAbsX = abx;
    }

    let activeEnemies = this.activeBoardLayout === 'SPLIT_CAUSEWAY' ? this.splitCauseway.rightAliveCount : 0;
    let largestActiveWave = this.activeBoardLayout === 'SPLIT_CAUSEWAY' ? this.splitCauseway.rightAliveCount : 0;
    let activeWaveFormation: string | null = null;
    let nearestWaveZ = -999999;
    for (let w = 0; w < MAX_ENEMY_WAVES; w++) {
      const wave = this.enemyWaves[w];
      if (!wave.active || wave.aliveCount <= 0) {
        continue;
      }
      activeEnemies += wave.aliveCount;
      if (wave.aliveCount > largestActiveWave) {
        largestActiveWave = wave.aliveCount;
      }
      if (wave.z <= this.squad.z + 2 && wave.z > nearestWaveZ) {
        nearestWaveZ = wave.z;
        activeWaveFormation = wave.formation;
      }
    }

    let nextUncollectedGateZ: number | null = null;
    let minBehindGateWaveDist: number | null = null;
    let nextGatePair: GatePairSlot | null = null;
    if (this.activeBoardLayout !== 'SPLIT_CAUSEWAY') {
      for (let g = 0; g < MAX_GATE_PAIRS; g++) {
        const pair = this.gatePairs[g];
        if (!pair.active || pair.triggered || pair.z > this.squad.z + 1.5) {
          continue;
        }
        if (nextUncollectedGateZ === null || pair.z > nextUncollectedGateZ) {
          nextUncollectedGateZ = pair.z;
          nextGatePair = pair;
        }
        for (let w = 0; w < MAX_ENEMY_WAVES; w++) {
          const wave = this.enemyWaves[w];
          if (!wave.active || wave.aliveCount <= 0 || wave.z > pair.z + 2.0) {
            continue;
          }
          const dist = pair.z - wave.z;
          if (minBehindGateWaveDist === null || dist < minBehindGateWaveDist) {
            minBehindGateWaveDist = dist;
          }
        }
      }
    }

    let activeRollingBarrels = 0;
    let activeSpikedDrums = 0;
    let frontBarrelZ: number | null = null;
    let frontBarrelRotX = 0;
    if (this.activeBoardLayout !== 'SPLIT_CAUSEWAY') {
      for (let d = 0; d < MAX_SUPPLY_DRUMS; d++) {
        const drum = this.supplyDrums[d];
        if (!drum.active || drum.broken) {
          continue;
        }
        if (drum.isRolling) {
          activeRollingBarrels++;
        }
        if (drum.isHazard) {
          activeSpikedDrums++;
        }
        if (drum.z <= this.squad.z + 2 && (frontBarrelZ === null || drum.z > frontBarrelZ)) {
          frontBarrelZ = drum.z;
          frontBarrelRotX = drum.rollAngleX;
        }
      }
    }

    this.sceneManager.camera.updateMatrixWorld();
    const camElems = this.sceneManager.camera.matrixWorld.elements;
    const cameraPitchDeg =
      Math.asin(Math.max(-1, Math.min(1, camElems[9]))) * (180 / Math.PI);

    this.sceneManager.projectToScreen(-6.86, 0.55, this.squad.z, this.debugProjLeft);
    this.sceneManager.projectToScreen(6.86, 0.55, this.squad.z, this.debugProjRight);
    this.sceneManager.projectToScreen(
      this.sceneManager.camera.position.x,
      this.sceneManager.camera.position.y,
      this.sceneManager.camera.position.z - 500,
      this.debugProjHorizon
    );
    this.sceneManager.projectToScreen(this.squad.x, 0, this.squad.z, this.debugProjFeet);
    this.sceneManager.projectToScreen(
      this.squad.x,
      1.12 * COMMANDO_MODEL_SCALE,
      this.squad.z,
      this.debugProjHead
    );
    const vpH = Math.max(1, window.innerHeight);
    const soldierHeightPct =
      ((this.debugProjFeet.y - this.debugProjHead.y) / vpH) * 100;

    return {
      difficulty: this.saveManager.getData().difficulty,
      bossEnraged: this.boss.isEnraged,
      activeEnemyBolts: this.enemyProjectiles.activeBoltCount,
      activeEnemies,
      largestActiveWave,
      activeWaveFormation,
      activeSpikedDrums,
      commandoFacingYaw: this.commandoFacingYaw,
      legStrafeYaw: this.squad.legStrafeYaw,
      strafeSpeed: this.squad.strafeSpeed,
      minSoldierX,
      maxSoldierX,
      squadWidth: maxSoldierX - minSoldierX,
      meanBulletX: bc > 0 ? sumBx / bc : null,
      maxBulletAbsVx,
      maxBulletAbsX,
      cameraX: this.sceneManager.camera.position.x,
      cameraY: this.sceneManager.camera.position.y,
      cameraDeltaZ: this.sceneManager.camera.position.z - this.squad.z,
      cameraFov: this.sceneManager.camera.fov,
      cameraPitchDeg,
      leftGuardrailScreenX: this.debugProjLeft.x,
      rightGuardrailScreenX: this.debugProjRight.x,
      horizonScreenY: this.debugProjHorizon.y,
      squadFeetScreenY: this.debugProjFeet.y,
      squadHeadScreenY: this.debugProjHead.y,
      soldierHeightPct,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      splitDividerX: this.splitCauseway.leftDividerX,
      splitLaneCount: this.splitCauseway.laneCount,
      activeSlideRewards: this.splitCauseway.activeSlidePickupCount,
      splitFrontLeftBarrelHp: this.splitCauseway.getFrontLeftBarrelHp(),
      splitFrontRightBarrelHp: this.splitCauseway.getFrontRightBarrelHp(),
      splitRightQueueRemaining: this.splitCauseway.getRightQueueRemaining(),
      splitPostDividerChasers: this.splitCauseway.getPostDividerChaserCount(),
      nextUncollectedGateZ,
      minBehindGateWaveDist,
      nextGateDebug: nextGatePair ? nextGatePair.getDebugValues() : null,
      activeRollingBarrels,
      frontBarrelZ,
      frontBarrelRotX,
      activeFlyingWeapons: this.flyingWeapons.activeCount,
      activeMagnetCoins: this.vfx.activeMagnetCoinCount,
      activeTireDebris: this.vfx.activeTireDebrisCount,
      activeFireballs: this.vfx.activeFireballCount,
      haltedByBrute: this.isAnyBruteHaltingMarch(this.squad.z),
      bruteSwingsThisRun: this.bruteSwingsThisRun,
      activeBrutes: this.midBrutes
        .filter((b) => b.active && !b.defeated)
        .map((b) => ({
          x: Number(b.x.toFixed(2)),
          z: Number(b.z.toFixed(2)),
          hp: b.hp,
          maxHp: b.maxHp,
          exposedTimer: Number(b.exposedTimer.toFixed(2)),
        })),
      bossWeakPointLaneX: this.boss.activeWeakPointLaneX,
      bossIsTelegraphing: this.boss.isTelegraphingSalvo,
      aimGuideOpacity: Number(this.aimGuideOpacity.toFixed(3)),
      squadGoldGlowTimer: Number(this.squadGoldGlowTimer.toFixed(3)),
      starterWeaponTier: getStarterWeaponTier(this.saveManager.getData().upgrades.bulletPower),
      hubPreviewWeaponTier: this.hubPreviewWeaponTier,
      weaponOvercharge: this.squad.weaponOvercharge,
      weaponEvolutionTimer: Number(this.weaponEvolutionTimer.toFixed(3)),
      graphicsQuality: this.graphicsQuality,
      appliedPixelRatio: this.sceneManager.renderer.getPixelRatio(),
    };
  }
}
