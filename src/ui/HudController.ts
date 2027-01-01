import type {
  ArmorySubTabId,
  BoardLayout,
  BossChassisId,
  DifficultyTier,
  GameMode,
  GameState,
  GraphicsQuality,
  MenuTabId,
  RunSummary,
  SaveDataV1,
  SkinThemeId,
  UpgradeKey,
  WeaponTierId,
  WildcardModifierId,
} from '../core/types';
import {
  applyDifficultyToStage,
  CAMPAIGN_STAGES,
  getBossVisualProfile,
} from '../core/StageData';
import type { EnemyWaveSlot } from '../entities/EnemyWave';
import type { SplitCausewayController } from '../entities/SplitCausewayController';
import {
  computeUpgradeCost,
  formatCoinAmount,
  formatObstacleHp,
  formatUpgradeStatPreview,
  getDifficultyProfile,
  getGemEvolutionJumpOffer,
  getGemSoldierBoostCost,
  getStartingSquadCount,
  getWeaponEvolutionProgress,
  isDifficultyUnlocked,
  isEndlessModeUnlocked,
  isSplitModeUnlocked,
  isUnicornSkinUnlocked,
  MAX_GEM_SOLDIER_BOOST,
  MAX_STARTING_SQUAD_LEVEL,
  UPGRADE_ORDER,
} from '../math/progressionMath';
import {
  formatWeaponBadge,
  getArmoryWeaponMetrics,
  getWeaponDisplaySpec,
  MAX_SQUAD_COUNT,
  OVERFLOW_SQUAD_COIN_BONUS,
  WEAPON_LOCK_BONUS_COINS,
  WEAPON_LOCK_BONUS_SQUAD,
  WEAPON_OVERCHARGE_DPS_STEP,
} from '../math/weaponMath';
import type { SceneManager, ScreenProjection } from '../rendering/SceneManager';
import { UnicornCelebrationOverlay } from './UnicornCelebrationOverlay';

export interface HudCallbacks {
  onStartMarch: () => void;
  onStartMarchPointerDown?: (pointerId: number, clientX: number) => void;
  onBuyUpgrade: (key: UpgradeKey) => void;
  onBuyGemSoldier: () => void;
  onBuyGemEvolve: () => void;
  onSelectMode: (mode: GameMode) => void;
  onSelectDifficulty: (tier: DifficultyTier) => void;
  onSelectStageDirect: (stageNumber: number) => void;
  onHubStateChange: (info: {
    tab: MenuTabId;
    armorySubTab: ArmorySubTabId;
    armoryWeaponTier: WeaponTierId;
    armoryBossStage: number;
    hubPreviewWeaponTier: WeaponTierId;
  }) => void;
  onPauseRequest: () => void;
  onResumeRequest: () => void;
  onRestartRequest: () => void;
  onRetreatToHubRequest: () => void;
  onToggleSkin: () => void;
  onToggleMute: () => void;
  onToggleHaptics: () => void;
  onToggleQuality: () => void;
  onExportSave: () => void;
  onResetSave: () => void;
  onSummaryContinue: () => void;
  onSummaryRetry?: () => void;
  onSummarySecondChance?: () => void;
  onDismissFtue?: (nextStep: number) => void;
  onFireworkLaunchSound?: (pitchStep: number) => void;
}

const MAX_HEAVY_HP_BARS = 28;

const CHASSIS_LABELS: Readonly<Record<BossChassisId, string>> = {
  WARDEN_MECH: 'BIPEDAL VULCAN MECH',
  SIEGE_TANK: 'TRACKED SIEGE JUGGERNAUT',
  KRAKEN_WALKER: 'QUAD-LEG ARACHNID WALKER',
  SOVEREIGN_TITAN: 'CROWNED SOVEREIGN TITAN',
};

const PATTERN_LABELS: Readonly<Record<string, string>> = {
  SINGLE: 'PARALLEL STREAM AUTO',
  BURST_2: '2-ROUND PARALLEL BURST',
  TWIN_CONVERGE: '6-BARREL PARALLEL STREAM',
  PIERCING: 'PLASMA PARALLEL PIERCE (×2)',
};

const UNICORN_PATTERN_LABELS: Readonly<Record<string, string>> = {
  SINGLE: 'PARALLEL RAINBOW STREAM',
  BURST_2: 'TWIN WING RAINBOW BURST',
  TWIN_CONVERGE: '6-HORN RAINBOW STREAM',
  PIERCING: 'ROYAL ALICORN PIERCE (×2)',
};

const _projScratch: ScreenProjection = { x: 0, y: 0, visible: false };

function mustEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required HUD element #${id}`);
  }
  return el as T;
}

export class HudController {
  private readonly callbacks: HudCallbacks;

  private readonly gameViewportEl = mustEl<HTMLElement>('game-viewport');
  private readonly worldOverlayLayerEl = mustEl<HTMLElement>('world-overlay-layer');
  private readonly hubLeftToolsEl = mustEl<HTMLElement>('hub-left-tools');
  private readonly hubStageBannerEl = mustEl<HTMLElement>('hub-stage-banner');
  private readonly hubSectorKickerEl = mustEl<HTMLElement>('hub-sector-kicker');
  private readonly hubSectorTitleEl = mustEl<HTMLElement>('hub-sector-title');
  private readonly hubBossPreviewEl = mustEl<HTMLElement>('hub-boss-preview');
  private readonly btnHubModeSummary = mustEl<HTMLButtonElement>('btn-hub-mode-summary');
  private readonly hubModeSummaryTextEl = mustEl<HTMLElement>('hub-mode-summary-text');
  private readonly hubControlsPopoverEl = mustEl<HTMLElement>('hub-controls-popover');
  private readonly btnHubSkinToggle = mustEl<HTMLButtonElement>('btn-hub-skin-toggle');
  private readonly hubSkinToggleIconEl = mustEl<HTMLElement>('hub-skin-toggle-icon');
  private readonly hubSkinToggleLabelEl = mustEl<HTMLElement>('hub-skin-toggle-label');

  private readonly screenFeedbackVignetteEl = mustEl<HTMLElement>('screen-feedback-vignette');
  private readonly comboBadgeEl = mustEl<HTMLElement>('combo-badge');
  private readonly comboCountEl = mustEl<HTMLElement>('combo-count');
  private readonly comboLabelEl = mustEl<HTMLElement>('combo-label');

  private readonly runProgressCard = mustEl<HTMLElement>('run-progress-card');
  private readonly topWeaponPill = mustEl<HTMLElement>('top-weapon-pill');
  private readonly topDifficultyPill = mustEl<HTMLElement>('top-difficulty-pill');
  private readonly topDifficultyLabel = mustEl<HTMLElement>('top-difficulty-label');
  private readonly feverMeterPillEl = mustEl<HTMLElement>('fever-meter-pill');
  private readonly feverMeterLabelEl = mustEl<HTMLElement>('fever-meter-label');
  private readonly feverMeterFillEl = mustEl<HTMLElement>('fever-meter-fill');
  private readonly shieldPillEl = mustEl<HTMLElement>('shield-pill');
  private readonly wildcardPillEl = mustEl<HTMLElement>('wildcard-pill');
  private readonly wildcardLabelEl = mustEl<HTMLElement>('wildcard-label');
  private readonly progressFillEl = mustEl<HTMLElement>('track-progress-fill');
  private readonly trackMilestonesEl = mustEl<HTMLElement>('track-milestones');
  private readonly progressFlagEl = mustEl<HTMLElement>('track-progress-flag');
  private readonly progressPctEl = mustEl<HTMLElement>('progress-pct-text');

  private readonly coinCountEl = mustEl<HTMLElement>('coin-count');
  private readonly coinPillEl: HTMLElement;
  private readonly gemPillEl = mustEl<HTMLElement>('gem-pill');
  private readonly gemCountEl = mustEl<HTMLElement>('gem-count');
  private readonly gemSpendPopEl = mustEl<HTMLElement>('gem-spend-pop');
  private readonly liveCoinTickerEl = mustEl<HTMLElement>('live-coin-ticker');
  private readonly btnSettings = mustEl<HTMLButtonElement>('btn-settings');
  private readonly btnPause = mustEl<HTMLButtonElement>('btn-pause');

  private readonly squadPillEl = mustEl<HTMLElement>('squad-pill');
  private readonly squadCountTextEl = mustEl<HTMLElement>('squad-count-text');
  private readonly squadWeaponEl = mustEl<HTMLElement>('squad-weapon-badge');
  private readonly heavyHpBars: HTMLDivElement[] = [];
  private readonly heavyHpFills: HTMLDivElement[] = [];

  private readonly bossHudEl = mustEl<HTMLElement>('boss-hud');
  private readonly bossNameEl = mustEl<HTMLElement>('boss-name-text');
  private readonly bossAegisBadgeEl = mustEl<HTMLElement>('boss-aegis-badge');
  private readonly bossHpEl = mustEl<HTMLElement>('boss-hp-text');
  private readonly bossFillEl = mustEl<HTMLElement>('boss-hp-fill');
  private readonly bossSegmentsEl = mustEl<HTMLElement>('boss-hp-segments');
  private readonly bossCalloutEl: HTMLElement | null =
    typeof document !== 'undefined' ? document.getElementById('boss-callout') : null;
  private bossCalloutTimer = 0;

  private readonly stagingOverlayEl = mustEl<HTMLElement>('pre-run-overlay');
  private readonly tabPanels: Record<'BATTLE' | 'ARMORY' | 'MAP', HTMLElement>;
  private readonly btnStartMarch = mustEl<HTMLButtonElement>('start-march-btn');
  private readonly sideRecruitRailEl = mustEl<HTMLElement>('side-recruit-rail');
  private readonly btnGemSoldier = mustEl<HTMLButtonElement>('btn-gem-soldier');
  private readonly gemSoldierQueuedEl = mustEl<HTMLElement>('gem-soldier-queued');
  private readonly gemSoldierTitleEl = mustEl<HTMLElement>('gem-soldier-title');
  private readonly gemSoldierCostEl = mustEl<HTMLElement>('gem-soldier-cost');
  private readonly btnAddSoldier = mustEl<HTMLButtonElement>('btn-add-soldier');
  private readonly recruitBtnTitleEl = mustEl<HTMLElement>('recruit-btn-title');
  private readonly damageUpgradeSlotEl = mustEl<HTMLElement>('damage-upgrade-slot');
  private readonly btnGemEvolve = mustEl<HTMLButtonElement>('btn-gem-evolve');
  private readonly gemEvolveLabelEl = mustEl<HTMLElement>('gem-evolve-label');
  private readonly gemEvolveCostEl = mustEl<HTMLElement>('gem-evolve-cost');
  private readonly upgradeTitleEls: Record<'fireRate' | 'bulletPower' | 'warChest', HTMLElement | null>;

  // Armory Overlay Elements
  private readonly btnArmoryWeapons = mustEl<HTMLButtonElement>('btn-armory-weapons');
  private readonly btnArmoryBosses = mustEl<HTMLButtonElement>('btn-armory-bosses');
  private readonly armorySelectorStrip = mustEl<HTMLElement>('armory-selector-strip');
  private readonly armoryItemKicker = mustEl<HTMLElement>('armory-item-kicker');
  private readonly armoryItemName = mustEl<HTMLElement>('armory-item-name');
  private readonly btnArmoryPreviewEquip = mustEl<HTMLButtonElement>('btn-armory-preview-equip');
  private readonly armoryStatBars = mustEl<HTMLElement>('armory-stat-bars');
  private readonly armoryItemNote = mustEl<HTMLElement>('armory-item-note');

  // Sector Map Elements
  private readonly mapProgressBadge = mustEl<HTMLElement>('map-progress-badge');
  private readonly sectorMapList = mustEl<HTMLElement>('sector-map-list');

  // Settings & Pause Modals
  private readonly settingsBackdropEl = mustEl<HTMLElement>('settings-backdrop');
  private readonly settingsDrawerEl = mustEl<HTMLElement>('settings-drawer');
  private readonly settingsDrawerTitleEl = mustEl<HTMLElement>('settings-drawer-title');
  private readonly btnToggleSkin = mustEl<HTMLButtonElement>('btn-toggle-skin');
  private readonly btnPauseSkin = mustEl<HTMLButtonElement>('btn-pause-skin');
  private readonly btnToggleQuality = mustEl<HTMLButtonElement>('btn-toggle-quality');
  private readonly btnPauseQuality = mustEl<HTMLButtonElement>('btn-pause-quality');
  private readonly btnResetSave = mustEl<HTMLButtonElement>('btn-reset-save');
  private readonly badgeSkinEl = mustEl<HTMLElement>('badge-skin');
  private readonly badgeMuteEl = mustEl<HTMLElement>('badge-mute');
  private readonly badgeHapticsEl = mustEl<HTMLElement>('badge-haptics');
  private readonly badgeQualityEl = mustEl<HTMLElement>('badge-quality');
  private readonly recordSquadEl = mustEl<HTMLElement>('record-squad');
  private readonly recordSplitEl = mustEl<HTMLElement>('record-split');
  private readonly recordEndlessEl = mustEl<HTMLElement>('record-endless');

  private readonly pauseModalEl = mustEl<HTMLElement>('pause-modal');
  private readonly pauseKickerEl = mustEl<HTMLElement>('pause-kicker');
  private readonly pauseSquadEl = mustEl<HTMLElement>('pause-squad');
  private readonly pauseWeaponEl = mustEl<HTMLElement>('pause-weapon');
  private readonly pauseProgressEl = mustEl<HTMLElement>('pause-progress');
  private readonly pauseKillsEl = mustEl<HTMLElement>('pause-kills');
  private readonly badgePauseSkinEl = mustEl<HTMLElement>('badge-pause-skin');
  private readonly badgePauseMuteEl = mustEl<HTMLElement>('badge-pause-mute');
  private readonly badgePauseHapticsEl = mustEl<HTMLElement>('badge-pause-haptics');
  private readonly badgePauseQualityEl = mustEl<HTMLElement>('badge-pause-quality');

  // Summary Payout Modal
  private readonly summaryModalEl = mustEl<HTMLElement>('run-summary-modal');
  private readonly summaryKickerEl = mustEl<HTMLElement>('summary-kicker');
  private readonly summaryTitleEl = mustEl<HTMLElement>('summary-title');
  private readonly summaryProgressWrapEl = mustEl<HTMLElement>('summary-progress-wrap');
  private readonly summaryProgressLabelEl = mustEl<HTMLElement>('summary-progress-label');
  private readonly summaryNewBestBadgeEl = mustEl<HTMLElement>('summary-new-best-badge');
  private readonly summaryBestLabelEl = mustEl<HTMLElement>('summary-best-label');
  private readonly summaryProgressFillEl = mustEl<HTMLElement>('summary-progress-fill');
  private readonly summaryBestMarkerEl = mustEl<HTMLElement>('summary-best-marker');
  private readonly sumDistanceEl = mustEl<HTMLElement>('sum-distance');
  private readonly sumDrumsEl = mustEl<HTMLElement>('sum-drums');
  private readonly sumEnemiesEl = mustEl<HTMLElement>('sum-enemies');
  private readonly sumLiveCoinsEl = mustEl<HTMLElement>('sum-live-coins');
  private readonly sumBonusRowEl = mustEl<HTMLElement>('sum-bonus-row');
  private readonly sumBonusCoinsEl = mustEl<HTMLElement>('sum-bonus-coins');
  private readonly sumMultEl = mustEl<HTMLElement>('sum-mult');
  private readonly sumTotalCoinsEl = mustEl<HTMLElement>('sum-total-coins');
  private readonly sumGemsEarnedEl = mustEl<HTMLElement>('sum-gems-earned');
  private readonly btnSummarySecondChance = mustEl<HTMLButtonElement>('btn-summary-second-chance');
  private readonly btnSummaryRetry = mustEl<HTMLButtonElement>('btn-summary-retry');
  private readonly btnSummaryContinue = mustEl<HTMLButtonElement>('btn-summary-continue');
  private readonly summaryContinueLabelEl = mustEl<HTMLElement>('summary-continue-label');
  private readonly summaryUpgradesBadgeEl = mustEl<HTMLElement>('summary-upgrades-badge');
  private readonly coinSpendPopEl = mustEl<HTMLElement>('coin-spend-pop');
  private readonly damageEvolveMeterEl = mustEl<HTMLElement>('damage-evolve-meter');
  private readonly damageEvolveLabelEl = mustEl<HTMLElement>('damage-evolve-label');
  private readonly weaponEvolveBannerEl = mustEl<HTMLElement>('weapon-evolve-banner');
  private readonly weaponEvolveKickerEl = mustEl<HTMLElement>('weapon-evolve-kicker');
  private readonly weaponEvolveTitleEl = mustEl<HTMLElement>('weapon-evolve-title');
  private readonly ftueTooltipEl = mustEl<HTMLElement>('ftue-tooltip');
  private readonly ftueKickerEl = mustEl<HTMLElement>('ftue-kicker');
  private readonly ftueTextEl = mustEl<HTMLElement>('ftue-text');
  private readonly btnFtueDismiss = mustEl<HTMLButtonElement>('btn-ftue-dismiss');
  private readonly hudToastEl = mustEl<HTMLElement>('hud-toast');
  private readonly irisWipeEl = mustEl<HTMLElement>('iris-wipe-overlay');

  private activeTab: MenuTabId = 'BATTLE';
  private armorySubTab: ArmorySubTabId = 'WEAPONS';
  private selectedArmoryWeapon: WeaponTierId = 1;
  private selectedArmoryBossStage = 1;
  private hubPreviewWeaponTier: WeaponTierId = 1;
  private latestSaveSnapshot: SaveDataV1 | null = null;
  private latestGameState: GameState = 'PRE_RUN';
  private isCombatState = false;
  private currentSkinTheme: SkinThemeId = 'TACTICAL';
  private currentGraphicsQuality: GraphicsQuality = 'hd';
  private readonly unicornCelebration: UnicornCelebrationOverlay;
  private holdUpgradeDelayId = 0;
  private holdUpgradeIntervalId = 0;
  private lastPointerBuyTs = 0;
  private lastStartMarchPointerDownTs = 0;
  private coinSpendPopTimerId = 0;
  private gemSpendPopTimerId = 0;
  private weaponEvolveBannerTimerId = 0;
  private toastTimerId = 0;
  private resetConfirmArmed = false;
  private resetConfirmTimerId = 0;
  private currentFtueStep = 3;
  private lastFeverPct = -1;
  private lastFeverActive = false;
  private lastShieldActive = false;
  private lastBossAegisActive = false;
  private irisWipeInProgress = false;

  private lastWeaponTier = -1;
  private lastWeaponOvercharge = -1;
  private lastLogicalSquad = -1;
  private squadAnimTimer = 0;
  private vignetteFlashTimer = 0;
  private lastComboStreak = -1;
  private lastComboFever = false;
  private lastBossNearFlag = false;
  private readonly milestoneRatios: number[] = [];
  private readonly milestoneEls: HTMLSpanElement[] = [];
  private lastBossSegments = -1;
  private coinRollupRaf = 0;

  private liveTickerAccum = 0;
  private displayedWalletCoins = 0;
  private lastCoinPopTs = 0;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;
    this.coinPillEl = this.coinCountEl.closest<HTMLElement>('.coin-pill') ?? this.coinCountEl;
    this.unicornCelebration = new UnicornCelebrationOverlay({
      onFireworkLaunchSound: (pitchStep) => {
        this.callbacks.onFireworkLaunchSound?.(pitchStep);
      },
    });

    this.tabPanels = {
      BATTLE: mustEl<HTMLElement>('tab-panel-battle'),
      ARMORY: mustEl<HTMLElement>('tab-panel-armory'),
      MAP: mustEl<HTMLElement>('tab-panel-map'),
    };

    this.upgradeTitleEls = {
      fireRate: document.querySelector<HTMLElement>('[data-upg-title="fireRate"]'),
      bulletPower: document.querySelector<HTMLElement>('[data-upg-title="bulletPower"]'),
      warChest: document.querySelector<HTMLElement>('[data-upg-title="warChest"]'),
    };

    // Pre-build 5-pip milestone bars inside the 3 bottom tactical upgrade cards
    for (const key of ['fireRate', 'bulletPower', 'warChest'] as const) {
      const pipContainer = document.querySelector<HTMLElement>(`[data-pips="${key}"]`);
      if (pipContainer) {
        pipContainer.innerHTML = '';
        for (let p = 0; p < 5; p++) {
          const seg = document.createElement('span');
          seg.className = 'mini-pips__seg';
          pipContainer.appendChild(seg);
        }
      }
    }

    // Pre-allocate pooled floating Damaged-Swarm mini HP bars
    for (let i = 0; i < MAX_HEAVY_HP_BARS; i++) {
      const bar = document.createElement('div');
      bar.className = 'heavy-hp-bar is-hidden';
      const fill = document.createElement('div');
      fill.className = 'heavy-hp-bar__fill';
      bar.appendChild(fill);
      this.worldOverlayLayerEl.appendChild(bar);
      this.heavyHpBars.push(bar);
      this.heavyHpFills.push(fill);
    }

    this.bindEvents();
    this.renderArmoryPanel();
  }

  public get currentTab(): MenuTabId {
    return this.activeTab;
  }

  public get isSettingsOpen(): boolean {
    return !this.settingsDrawerEl.classList.contains('is-hidden');
  }

  public get isModePopoverOpen(): boolean {
    return !this.hubControlsPopoverEl.classList.contains('is-hidden');
  }

  private openModePopover(): void {
    this.closeSettingsDrawer();
    this.hubControlsPopoverEl.classList.remove('is-hidden');
    this.btnHubModeSummary.classList.add('is-open');
    this.btnHubModeSummary.setAttribute('aria-expanded', 'true');
    this.gameViewportEl.classList.add('is-mode-popover-open');
    this.syncFtue(this.currentFtueStep, this.latestGameState);
  }

  public closeModePopover(): void {
    const wasOpen = this.isModePopoverOpen;
    this.hubControlsPopoverEl.classList.add('is-hidden');
    this.btnHubModeSummary.classList.remove('is-open');
    this.btnHubModeSummary.setAttribute('aria-expanded', 'false');
    this.gameViewportEl.classList.remove('is-mode-popover-open');
    if (wasOpen) {
      this.syncFtue(this.currentFtueStep, this.latestGameState);
    }
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    const normalized: GraphicsQuality = quality === 'med' ? 'med' : 'hd';
    this.currentGraphicsQuality = normalized;
    this.unicornCelebration.setGraphicsQuality(normalized);
    this.syncQualityBadges(normalized);
  }

  private syncQualityBadges(quality: GraphicsQuality): void {
    const isHd = quality !== 'med';
    const label = isHd ? 'HD' : 'MED';
    this.badgeQualityEl.textContent = label;
    this.badgeQualityEl.classList.toggle('is-hd', isHd);
    this.badgeQualityEl.classList.toggle('is-med', !isHd);
    this.badgePauseQualityEl.textContent = label;
    this.badgePauseQualityEl.classList.toggle('is-hd', isHd);
    this.badgePauseQualityEl.classList.toggle('is-med', !isHd);
    this.btnToggleQuality.setAttribute('aria-pressed', String(isHd));
    this.btnToggleQuality.setAttribute('aria-label', `Graphics Quality: ${label}`);
    this.btnPauseQuality.setAttribute('aria-pressed', String(isHd));
    this.btnPauseQuality.setAttribute('aria-label', `Graphics Quality: ${label}`);
  }

  private clearResetConfirm(): void {
    this.resetConfirmArmed = false;
    if (this.resetConfirmTimerId) {
      window.clearTimeout(this.resetConfirmTimerId);
      this.resetConfirmTimerId = 0;
    }
    this.btnResetSave.classList.remove('is-confirm-armed');
    const lbl = this.btnResetSave.querySelector<HTMLElement>('span:first-child');
    const badge = this.btnResetSave.querySelector<HTMLElement>('.settings-row__badge');
    if (lbl) lbl.textContent = 'Reset Campaign Data';
    if (badge) badge.textContent = 'WIPE';
  }

  public closeSettingsDrawer(): void {
    this.settingsDrawerEl.classList.add('is-hidden');
    this.settingsBackdropEl.classList.add('is-hidden');
    this.clearResetConfirm();
  }

  private bindEvents(): void {
    this.btnStartMarch.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') {
        return;
      }
      this.closeModePopover();
      this.lastStartMarchPointerDownTs = performance.now();
      if (this.callbacks.onStartMarchPointerDown) {
        this.callbacks.onStartMarchPointerDown(e.pointerId, e.clientX);
      }
    });
    this.btnStartMarch.addEventListener('click', () => {
      if (performance.now() - this.lastStartMarchPointerDownTs < 350) {
        return;
      }
      this.closeModePopover();
      this.callbacks.onStartMarch();
    });

    // Collapsed Mode / Difficulty Summary Pill & Popover (bubble-phase outside tap dismiss)
    this.btnHubModeSummary.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.btnHubModeSummary.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.isModePopoverOpen) {
        this.closeModePopover();
      } else {
        this.openModePopover();
      }
    });
    this.hubControlsPopoverEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.hubControlsPopoverEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.isModePopoverOpen) {
          return;
        }
        const target = e.target as Node | null;
        if (
          target &&
          (this.btnHubModeSummary.contains(target) || this.hubControlsPopoverEl.contains(target))
        ) {
          return;
        }
        this.closeModePopover();
      },
      false
    );
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isModePopoverOpen) {
        this.closeModePopover();
      }
    });

    // Right Thumb Zone Recruit Rail & Star Gems +1 SOLDIER Boost (strict input isolation)
    this.sideRecruitRailEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.closeModePopover();
    });
    this.sideRecruitRailEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    this.btnGemSoldier.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.closeModePopover();
    });
    this.btnGemSoldier.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeModePopover();
      this.callbacks.onBuyGemSoldier();
    });

    // Damage Card Slot & Optional Gem Evolution Jump Pill (zero nested buttons, bubble-phase shield)
    this.damageUpgradeSlotEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.closeModePopover();
    });
    this.damageUpgradeSlotEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    this.btnGemEvolve.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.closeModePopover();
    });
    this.btnGemEvolve.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeModePopover();
      this.callbacks.onBuyGemEvolve();
    });

    let holdStartX = 0;
    let holdStartY = 0;
    let holdCancelledByDrag = false;
    const stopHoldUpgrade = (): void => {
      holdCancelledByDrag = false;
      if (this.holdUpgradeDelayId) {
        window.clearTimeout(this.holdUpgradeDelayId);
        this.holdUpgradeDelayId = 0;
      }
      if (this.holdUpgradeIntervalId) {
        window.clearInterval(this.holdUpgradeIntervalId);
        this.holdUpgradeIntervalId = 0;
      }
    };

    const upgradeButtons = document.querySelectorAll<HTMLButtonElement>('[data-upgrade]');
    upgradeButtons.forEach((btn) => {
      const key = btn.dataset.upgrade as UpgradeKey;
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') {
          return;
        }
        e.stopPropagation();
        this.closeModePopover();
        stopHoldUpgrade();
        holdStartX = e.clientX;
        holdStartY = e.clientY;
        holdCancelledByDrag = false;
        this.lastPointerBuyTs = performance.now();
        this.callbacks.onBuyUpgrade(key);
        this.holdUpgradeDelayId = window.setTimeout(() => {
          if (holdCancelledByDrag) {
            return;
          }
          this.holdUpgradeIntervalId = window.setInterval(() => {
            if (holdCancelledByDrag || btn.disabled || !btn.classList.contains('is-affordable')) {
              stopHoldUpgrade();
              return;
            }
            this.callbacks.onBuyUpgrade(key);
          }, 115);
        }, 320);
      });
      btn.addEventListener('pointermove', (e) => {
        if (this.holdUpgradeDelayId || this.holdUpgradeIntervalId) {
          if (Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY) > 10) {
            holdCancelledByDrag = true;
            stopHoldUpgrade();
          }
        }
      });
      btn.addEventListener('pointerup', stopHoldUpgrade);
      btn.addEventListener('pointerleave', stopHoldUpgrade);
      btn.addEventListener('pointercancel', stopHoldUpgrade);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeModePopover();
        // Avoid double-firing right after pointerdown, while still supporting keyboard/programmatic clicks
        if (performance.now() - this.lastPointerBuyTs < 350) {
          return;
        }
        this.callbacks.onBuyUpgrade(key);
      });
    });
    window.addEventListener('pointerup', stopHoldUpgrade);
    window.addEventListener('blur', stopHoldUpgrade);

    const tabTriggers = document.querySelectorAll<HTMLButtonElement>('[data-hub-tab]');
    tabTriggers.forEach((btn) => {
      const targetTab = btn.dataset.hubTab as MenuTabId;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextTab =
          targetTab !== 'BATTLE' && this.activeTab === targetTab ? 'BATTLE' : targetTab;
        this.switchHubTab(nextTab);
      });
    });

    const modeButtons = document.querySelectorAll<HTMLButtonElement>('[data-select-mode]');
    modeButtons.forEach((btn) => {
      const mode = btn.dataset.selectMode as GameMode;
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSelectMode(mode);
      });
    });

    const diffButtons = document.querySelectorAll<HTMLButtonElement>('[data-select-difficulty]');
    diffButtons.forEach((btn) => {
      const tier = btn.dataset.selectDifficulty as DifficultyTier;
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSelectDifficulty(tier);
      });
    });

    // Skin Toggle Controls (Hub 1-Tap Pill, Settings Drawer, Mid-Run Pause Modal)
    this.btnHubSkinToggle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.btnHubSkinToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeModePopover();
      this.callbacks.onToggleSkin();
    });
    this.btnToggleSkin.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleSkin();
    });
    this.btnPauseSkin.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleSkin();
    });

    // Armory Sub-Tabs & Preview Button
    this.btnArmoryWeapons.addEventListener('click', () => {
      this.armorySubTab = 'WEAPONS';
      this.renderArmoryPanel();
      this.emitHubState();
    });
    this.btnArmoryBosses.addEventListener('click', () => {
      this.armorySubTab = 'BOSSES';
      this.renderArmoryPanel();
      this.emitHubState();
    });
    this.btnArmoryPreviewEquip.addEventListener('click', () => {
      if (this.armorySubTab !== 'WEAPONS') {
        return;
      }
      this.hubPreviewWeaponTier = this.selectedArmoryWeapon;
      this.renderArmoryPanel();
      this.emitHubState();
    });

    // Settings & Pause Controls
    this.settingsBackdropEl.addEventListener('click', () => {
      this.closeSettingsDrawer();
    });
    this.btnSettings.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.btnSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeModePopover();
      const willShow = this.settingsDrawerEl.classList.contains('is-hidden');
      if (willShow) {
        this.settingsBackdropEl.classList.remove('is-hidden');
        this.settingsDrawerEl.classList.remove('is-hidden');
      } else {
        this.closeSettingsDrawer();
      }
    });
    mustEl<HTMLButtonElement>('btn-close-settings').addEventListener('click', () => {
      this.closeSettingsDrawer();
    });

    this.btnPause.addEventListener('click', () => {
      this.callbacks.onPauseRequest();
    });
    mustEl<HTMLButtonElement>('btn-pause-resume').addEventListener('click', () => {
      this.callbacks.onResumeRequest();
    });
    mustEl<HTMLButtonElement>('btn-pause-restart').addEventListener('click', () => {
      this.playIrisWipe(() => this.callbacks.onRestartRequest());
    });
    mustEl<HTMLButtonElement>('btn-pause-retreat').addEventListener('click', () => {
      this.playIrisWipe(() => this.callbacks.onRetreatToHubRequest());
    });

    mustEl<HTMLButtonElement>('btn-toggle-mute').addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    mustEl<HTMLButtonElement>('btn-pause-mute').addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    mustEl<HTMLButtonElement>('btn-toggle-haptics').addEventListener('click', () => {
      this.callbacks.onToggleHaptics();
    });
    mustEl<HTMLButtonElement>('btn-pause-haptics').addEventListener('click', () => {
      this.callbacks.onToggleHaptics();
    });
    this.btnToggleQuality.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.btnToggleQuality.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleQuality();
    });
    this.btnPauseQuality.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.btnPauseQuality.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleQuality();
    });

    mustEl<HTMLButtonElement>('btn-export-save').addEventListener('click', () => {
      this.callbacks.onExportSave();
    });
    this.btnResetSave.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!this.resetConfirmArmed) {
        this.resetConfirmArmed = true;
        this.btnResetSave.classList.add('is-confirm-armed');
        const lbl = this.btnResetSave.querySelector<HTMLElement>('span:first-child');
        const badge = this.btnResetSave.querySelector<HTMLElement>('.settings-row__badge');
        if (lbl) lbl.textContent = 'Tap Again to Confirm Wipe!';
        if (badge) badge.textContent = 'CONFIRM?';
        this.resetConfirmTimerId = window.setTimeout(() => this.clearResetConfirm(), 3200);
        return;
      }
      this.clearResetConfirm();
      this.callbacks.onResetSave();
      this.closeSettingsDrawer();
    });

    this.btnSummarySecondChance.addEventListener('click', () => {
      this.callbacks.onSummarySecondChance?.();
    });

    this.btnFtueDismiss.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onDismissFtue?.(this.currentFtueStep + 1);
    });

    this.btnSummaryRetry.addEventListener('click', () => {
      if (this.callbacks.onSummaryRetry) {
        this.callbacks.onSummaryRetry();
      } else {
        this.callbacks.onSummaryContinue();
      }
    });

    this.btnSummaryContinue.addEventListener('click', () => {
      this.callbacks.onSummaryContinue();
    });
  }

  public switchHubTab(tab: MenuTabId): void {
    const normalized = tab === 'UPGRADES' ? 'BATTLE' : tab;
    const shouldClosePopover = normalized !== 'BATTLE' || this.activeTab !== normalized;
    this.activeTab = normalized;
    this.closeSettingsDrawer();
    if (shouldClosePopover) {
      this.closeModePopover();
    }

    this.tabPanels.BATTLE.classList.toggle('is-hidden', normalized !== 'BATTLE');
    this.tabPanels.ARMORY.classList.toggle('is-hidden', normalized !== 'ARMORY');
    this.tabPanels.MAP.classList.toggle('is-hidden', normalized !== 'MAP');
    this.hubStageBannerEl.classList.toggle('is-hidden', normalized !== 'BATTLE');
    this.hubLeftToolsEl.classList.toggle('is-hidden', normalized !== 'BATTLE');
    this.btnHubSkinToggle.classList.toggle('is-hidden', normalized !== 'BATTLE');
    this.worldOverlayLayerEl.classList.toggle('is-hidden', normalized !== 'BATTLE');

    if (normalized === 'ARMORY') {
      this.renderArmoryPanel();
    } else if (normalized === 'MAP' && this.latestSaveSnapshot) {
      this.renderSectorMap(this.latestSaveSnapshot);
    }

    this.syncFtue(this.currentFtueStep, this.latestGameState);
    this.emitHubState();
  }

  private emitHubState(): void {
    this.callbacks.onHubStateChange({
      tab: this.activeTab,
      armorySubTab: this.armorySubTab,
      armoryWeaponTier: this.selectedArmoryWeapon,
      armoryBossStage: this.selectedArmoryBossStage,
      hubPreviewWeaponTier: this.hubPreviewWeaponTier,
    });
  }

  public syncTopHudForState(state: GameState): void {
    this.latestGameState = state;
    const inHub = state === 'PRE_RUN';
    const inMission = state === 'RUNNING' || state === 'BOSS_FIGHT' || state === 'PAUSED';
    this.isCombatState = inMission;
    const showHubChrome = inHub && this.activeTab === 'BATTLE';

    this.hubLeftToolsEl.classList.toggle('is-hidden', !showHubChrome);
    this.hubStageBannerEl.classList.toggle('is-hidden', !showHubChrome);
    this.btnHubSkinToggle.classList.toggle('is-hidden', !showHubChrome);
    this.worldOverlayLayerEl.classList.toggle('is-hidden', inHub && this.activeTab !== 'BATTLE');
    this.runProgressCard.classList.toggle('is-hidden', !inMission);
    this.topWeaponPill.classList.toggle('is-hidden', !inMission);
    const activeDiff = this.latestSaveSnapshot?.difficulty ?? 'NORMAL';
    this.topDifficultyPill.classList.toggle('is-hidden', !inMission || activeDiff === 'NORMAL');
    this.btnPause.classList.toggle('is-hidden', !inMission);
    if (!inMission) {
      this.liveCoinTickerEl.classList.add('is-hidden');
      this.wildcardPillEl.classList.add('is-hidden');
      this.wildcardPillEl.classList.remove('is-spread', 'is-blast', 'is-coin');
      this.topWeaponPill.classList.remove('is-overcharged');
      this.lastWeaponOvercharge = -1;
      this.updateCombatMeters(0, false, false, false);
    }

    if (!inHub) {
      this.closeSettingsDrawer();
      this.closeModePopover();
    } else {
      this.resetLiveCoinTicker();
      this.lastLogicalSquad = -1;
      this.squadPillEl.classList.add('is-hidden');
      this.squadPillEl.classList.remove('is-gain', 'is-loss', 'is-maxed');
      this.lastBossNearFlag = false;
      this.progressFlagEl.classList.remove('is-boss-near');
    }

    if (inHub || state === 'VICTORY' || state === 'DEFEAT') {
      this.updateComboMeter(0, false);
      this.screenFeedbackVignetteEl.classList.remove('is-damage', 'is-powerup', 'is-boss-break');
    }

    this.syncFtue(this.currentFtueStep, state);
  }

  public setStagingVisible(visible: boolean): void {
    this.stagingOverlayEl.classList.toggle('is-hidden', !visible);
    if (visible) {
      this.switchHubTab('BATTLE');
    } else {
      this.closeSettingsDrawer();
      this.closeModePopover();
    }
  }

  public showPauseModal(
    squadCount: number,
    weaponTier: WeaponTierId,
    progressRatio: number,
    enemiesDefeated: number,
    weaponOvercharge = 0
  ): void {
    this.closeModePopover();
    const clampedOvercharge = Math.max(0, Math.floor(weaponOvercharge));
    this.pauseSquadEl.textContent = `${squadCount}`;
    this.pauseWeaponEl.textContent = formatWeaponBadge(
      weaponTier,
      clampedOvercharge,
      this.currentSkinTheme
    );
    this.pauseWeaponEl.classList.toggle('is-overcharged', clampedOvercharge > 0);
    this.pauseProgressEl.textContent = `${Math.round(progressRatio * 100)}%`;
    this.pauseKillsEl.textContent = `${enemiesDefeated}`;
    this.syncQualityBadges(
      this.latestSaveSnapshot?.settings.quality ?? this.currentGraphicsQuality
    );
    this.pauseModalEl.classList.remove('is-hidden');
  }

  public hidePauseModal(): void {
    this.pauseModalEl.classList.add('is-hidden');
  }

  private cachedCoinNdcX = 0.82;
  private cachedCoinNdcY = 0.89;
  private cachedNdcViewportW = 0;
  private cachedNdcViewportH = 0;
  private coinNdcDirty = true;

  /** Returns normalized device coordinates [-1, 1] of the top-right HUD coin counter (zero-GC). */
  public getCoinPillNdc(out: { x: number; y: number }): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (
      w > 0 &&
      h > 0 &&
      (this.coinNdcDirty || w !== this.cachedNdcViewportW || h !== this.cachedNdcViewportH)
    ) {
      const rect = this.coinPillEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.cachedCoinNdcX = ((rect.left + rect.width * 0.5) / w) * 2 - 1;
        this.cachedCoinNdcY = 1 - ((rect.top + rect.height * 0.5) / h) * 2;
        this.cachedNdcViewportW = w;
        this.cachedNdcViewportH = h;
        this.coinNdcDirty = false;
      }
    }
    out.x = this.cachedCoinNdcX;
    out.y = this.cachedCoinNdcY;
  }

  public recordMagnetizedCoinArrival(
    arrivedAmount: number,
    trueWalletCoins: number,
    trueRunCoins: number
  ): void {
    if (arrivedAmount <= 0) {
      return;
    }
    this.displayedWalletCoins = Math.min(
      trueWalletCoins,
      this.displayedWalletCoins + arrivedAmount
    );
    this.liveTickerAccum = Math.min(trueRunCoins, this.liveTickerAccum + arrivedAmount);
    this.coinCountEl.textContent = formatCoinAmount(this.displayedWalletCoins);
    this.coinNdcDirty = true;
    this.liveCoinTickerEl.textContent = `+${formatCoinAmount(this.liveTickerAccum)}`;
    this.liveCoinTickerEl.classList.remove('is-hidden');

    const now = performance.now();
    if (now - this.lastCoinPopTs >= 95) {
      this.lastCoinPopTs = now;
      this.pulseCompositorScale(this.coinPillEl, 1.08, 170);
      this.pulseCompositorScale(this.liveCoinTickerEl, 1.12, 160);
    }
  }

  private pulseCompositorScale(el: HTMLElement, peakScale = 1.08, durationMs = 190): void {
    if (typeof el.animate === 'function') {
      el.animate(
        [
          { transform: 'scale(1)' },
          { transform: `scale(${peakScale})`, offset: 0.35 },
          { transform: 'scale(1)' },
        ],
        { duration: durationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }
  }

  private pulseDeniedShake(el: HTMLElement): void {
    if (typeof el.animate === 'function') {
      el.animate(
        [
          { transform: 'translate3d(0, 0, 0)' },
          { transform: 'translate3d(-5px, 0, 0)' },
          { transform: 'translate3d(5px, 0, 0)' },
          { transform: 'translate3d(-3px, 0, 0)' },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 220, easing: 'ease-out' }
      );
    }
  }

  private restartClassWithoutReflow(el: HTMLElement, cls: string): void {
    el.classList.remove(cls);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        el.classList.add(cls);
      });
    } else {
      el.classList.add(cls);
    }
  }

  public flushDisplayedCoins(trueWalletCoins: number, trueRunCoins: number): void {
    this.displayedWalletCoins = trueWalletCoins;
    this.coinCountEl.textContent = formatCoinAmount(trueWalletCoins);
    this.coinNdcDirty = true;
    this.liveTickerAccum = trueRunCoins;
    if (trueRunCoins > 0) {
      this.liveCoinTickerEl.textContent = `+${formatCoinAmount(trueRunCoins)}`;
      this.liveCoinTickerEl.classList.remove('is-hidden');
    } else {
      this.liveCoinTickerEl.classList.add('is-hidden');
    }
  }

  public flashLiveCoinGain(addedAmount: number, totalWalletCoins: number): void {
    this.displayedWalletCoins = totalWalletCoins;
    this.coinCountEl.textContent = formatCoinAmount(totalWalletCoins);
    this.coinNdcDirty = true;
    if (addedAmount <= 0) {
      return;
    }
    this.liveTickerAccum += addedAmount;
    this.liveCoinTickerEl.textContent = `+${formatCoinAmount(this.liveTickerAccum)}`;
    this.liveCoinTickerEl.classList.remove('is-hidden');
    this.pulseCompositorScale(this.coinPillEl, 1.09, 180);
  }

  public showCoinSpendPop(cost: number): void {
    if (!Number.isFinite(cost) || cost <= 0) {
      return;
    }
    if (this.coinSpendPopTimerId) {
      window.clearTimeout(this.coinSpendPopTimerId);
      this.coinSpendPopTimerId = 0;
    }
    this.coinSpendPopEl.textContent = `-${formatCoinAmount(cost)}`;
    this.coinSpendPopEl.classList.remove('is-hidden');
    this.restartClassWithoutReflow(this.coinSpendPopEl, 'is-popping');
    this.pulseCompositorScale(this.coinPillEl, 1.07, 170);
    this.coinSpendPopTimerId = window.setTimeout(() => {
      this.coinSpendPopEl.classList.remove('is-popping');
      this.coinSpendPopEl.classList.add('is-hidden');
      this.coinSpendPopTimerId = 0;
    }, 880);
  }

  public updateGems(gems: number): void {
    const safeGems = Number.isFinite(gems) ? Math.max(0, Math.floor(gems)) : 0;
    this.gemCountEl.textContent = formatCoinAmount(safeGems);
  }

  public showGemSpendPop(cost: number): void {
    if (!Number.isFinite(cost) || cost <= 0) {
      return;
    }
    if (this.gemSpendPopTimerId) {
      window.clearTimeout(this.gemSpendPopTimerId);
      this.gemSpendPopTimerId = 0;
    }
    this.gemSpendPopEl.textContent = `-${formatCoinAmount(cost)} 💎`;
    this.gemSpendPopEl.classList.remove('is-hidden');
    this.restartClassWithoutReflow(this.gemSpendPopEl, 'is-popping');
    this.pulseCompositorScale(this.gemPillEl, 1.07, 170);
    this.gemSpendPopTimerId = window.setTimeout(() => {
      this.gemSpendPopEl.classList.remove('is-popping');
      this.gemSpendPopEl.classList.add('is-hidden');
      this.gemSpendPopTimerId = 0;
    }, 880);
  }

  public flashGemBoostPurchase(): void {
    this.restartClassWithoutReflow(this.btnGemSoldier, 'is-just-bought');
  }

  public triggerGemSoldierDeniedFeedback(): void {
    this.pulseDeniedShake(this.btnGemSoldier);
  }

  public triggerGemEvolveDeniedFeedback(): void {
    this.pulseDeniedShake(this.btnGemEvolve);
  }

  public setHubPreviewWeaponTier(tier: WeaponTierId): void {
    this.hubPreviewWeaponTier = tier;
    if (this.activeTab === 'ARMORY') {
      this.renderArmoryPanel();
    }
  }

  public showWeaponEvolutionBanner(tier: WeaponTierId, skinTheme: SkinThemeId): void {
    if (this.weaponEvolveBannerTimerId) {
      window.clearTimeout(this.weaponEvolveBannerTimerId);
      this.weaponEvolveBannerTimerId = 0;
    }
    const spec = getWeaponDisplaySpec(tier, skinTheme);
    this.weaponEvolveKickerEl.textContent =
      skinTheme === 'UNICORN'
        ? '★ STARTER WAND EVOLVED! ★'
        : '★ STARTER WEAPON EVOLVED! ★';
    this.weaponEvolveTitleEl.textContent = `${spec.shortBadge} — ${spec.name.toUpperCase()}`;
    this.weaponEvolveBannerEl.classList.remove('is-hidden');
    this.restartClassWithoutReflow(this.weaponEvolveBannerEl, 'is-active');
    this.weaponEvolveBannerTimerId = window.setTimeout(() => {
      this.weaponEvolveBannerEl.classList.remove('is-active');
      this.weaponEvolveBannerEl.classList.add('is-hidden');
      this.weaponEvolveBannerTimerId = 0;
    }, 1900);
  }

  public playIrisWipe(onMidpoint: () => void): void {
    if (this.irisWipeInProgress) {
      onMidpoint();
      return;
    }
    this.irisWipeInProgress = true;
    this.irisWipeEl.classList.remove('is-hidden', 'is-opening', 'is-closing');
    this.restartClassWithoutReflow(this.irisWipeEl, 'is-closing');

    window.setTimeout(() => {
      onMidpoint();
      this.irisWipeEl.classList.remove('is-closing');
      this.restartClassWithoutReflow(this.irisWipeEl, 'is-opening');
      window.setTimeout(() => {
        this.irisWipeEl.classList.remove('is-opening');
        this.irisWipeEl.classList.add('is-hidden');
        this.irisWipeInProgress = false;
      }, 170);
    }, 135);
  }

  public flashUpgradePurchase(key: UpgradeKey): void {
    const el =
      key === 'startingSquad'
        ? this.btnAddSoldier
        : document.querySelector<HTMLElement>(`.tactical-upg-card[data-upgrade="${key}"]`);
    if (!el) {
      return;
    }
    this.restartClassWithoutReflow(el, 'is-just-bought');
    this.pulseCompositorScale(el, 1.05, 180);
  }

  private resetLiveCoinTicker(): void {
    this.liveTickerAccum = 0;
    this.liveCoinTickerEl.classList.add('is-hidden');
  }

  public syncSaveState(
    save: SaveDataV1,
    stageTitle: string,
    bossName: string,
    endlessWave: number,
    boardLayout: BoardLayout = 'STANDARD_BRIDGE',
    runGemBoostSoldiers = 0
  ): void {
    this.latestSaveSnapshot = save;
    this.displayedWalletCoins = save.coins;
    this.coinCountEl.textContent = formatCoinAmount(save.coins);
    this.coinNdcDirty = true;
    this.updateGems(save.gems);

    const skinTheme: SkinThemeId =
      save.settings.skinTheme === 'UNICORN' ? 'UNICORN' : 'TACTICAL';
    const isUnicorn = skinTheme === 'UNICORN';
    const unicornUnlocked = isUnicornSkinUnlocked(save);
    const skinLocked = !unicornUnlocked && !isUnicorn;
    const skinChanged = skinTheme !== this.currentSkinTheme;
    this.currentSkinTheme = skinTheme;
    this.gameViewportEl.dataset.skin = skinTheme;

    this.btnHubSkinToggle.classList.toggle('is-unicorn', isUnicorn);
    this.btnHubSkinToggle.classList.toggle('is-locked', skinLocked);
    this.btnHubSkinToggle.setAttribute('aria-pressed', String(isUnicorn));
    this.hubSkinToggleIconEl.textContent = skinLocked ? '🔒' : isUnicorn ? '🦄' : '⚔';
    this.hubSkinToggleLabelEl.textContent = skinLocked
      ? 'MAGIC'
      : isUnicorn
        ? 'MAGIC'
        : 'OPS';

    const skinBadgeText = skinLocked ? '🔒 S1' : isUnicorn ? 'ON' : 'OFF';
    this.badgeSkinEl.textContent = skinBadgeText;
    this.badgeSkinEl.classList.toggle('is-on', isUnicorn);
    this.badgePauseSkinEl.textContent = skinBadgeText;
    this.badgePauseSkinEl.classList.toggle('is-on', isUnicorn);
    this.btnToggleSkin.classList.toggle('is-locked', skinLocked);
    this.btnPauseSkin.classList.toggle('is-locked', skinLocked);

    this.settingsDrawerTitleEl.textContent = isUnicorn ? 'Magic Settings' : 'Tactical Settings';
    this.pauseKickerEl.textContent = isUnicorn ? 'MAGIC HOLD' : 'TACTICAL HOLD';

    this.recruitBtnTitleEl.textContent = isUnicorn ? 'PINK GIRL' : 'VANGUARD';
    if (this.upgradeTitleEls.fireRate) {
      this.upgradeTitleEls.fireRate.textContent = isUnicorn ? 'STAR RATE' : 'FIRE RATE';
    }
    if (this.upgradeTitleEls.bulletPower) {
      this.upgradeTitleEls.bulletPower.textContent = isUnicorn ? 'MAGIC POWER' : 'ORDNANCE';
    }
    if (this.upgradeTitleEls.warChest) {
      this.upgradeTitleEls.warChest.textContent = isUnicorn ? 'TREASURE' : 'BOUNTY';
    }

    this.btnArmoryWeapons.textContent = isUnicorn ? 'Horns & Wands (5)' : 'Weapons (5)';
    this.btnArmoryBosses.textContent = isUnicorn ? 'Unicorns (10)' : 'Bosses (10)';

    if (skinChanged) {
      this.lastWeaponTier = -1;
      this.lastWeaponOvercharge = -1;
      if (this.activeTab === 'ARMORY') {
        this.renderArmoryPanel();
      }
    }

    const splitUnlocked = isSplitModeUnlocked(save);
    const endlessUnlocked = isEndlessModeUnlocked(save);
    const modePills = document.querySelectorAll<HTMLButtonElement>('[data-select-mode]');
    modePills.forEach((pill) => {
      const m = pill.dataset.selectMode as GameMode;
      const locked =
        (m === 'SPLIT_CAUSEWAY' && !splitUnlocked) ||
        (m === 'ENDLESS' && !endlessUnlocked);
      pill.classList.toggle('is-active', m === save.selectedMode);
      pill.classList.toggle('is-locked', locked);
    });

    const activeDiff = save.difficulty ?? 'NORMAL';
    const diffProfile = getDifficultyProfile(activeDiff);
    const diffPills = document.querySelectorAll<HTMLButtonElement>('[data-select-difficulty]');
    diffPills.forEach((pill) => {
      const tier = pill.dataset.selectDifficulty as DifficultyTier;
      pill.classList.toggle('is-active', tier === activeDiff);
      pill.classList.toggle('is-locked', !isDifficultyUnlocked(save, tier));
    });
    const modeShort =
      save.selectedMode === 'SPLIT_CAUSEWAY'
        ? 'SPLIT'
        : save.selectedMode === 'ENDLESS'
          ? 'ENDLESS'
          : 'CAMPAIGN';
    this.hubModeSummaryTextEl.textContent = `${modeShort} • ${diffProfile.shortBadge}`;
    this.btnHubModeSummary.classList.toggle('is-hard', activeDiff === 'HARD');
    this.btnHubModeSummary.classList.toggle('is-nightmare', activeDiff === 'NIGHTMARE');
    this.topDifficultyLabel.textContent = diffProfile.shortBadge;
    this.topDifficultyPill.classList.toggle('is-nightmare', activeDiff === 'NIGHTMARE');

    if (save.selectedMode === 'SPLIT_CAUSEWAY') {
      this.hubSectorKickerEl.textContent = `SPLIT CAUSEWAY • STAGE ${save.splitCausewayStage}`;
    } else if (save.selectedMode === 'ENDLESS') {
      this.hubSectorKickerEl.textContent =
        boardLayout === 'SPLIT_CAUSEWAY'
          ? `ENDLESS WAVE ${endlessWave} • SPLIT CAUSEWAY`
          : `ENDLESS WAVE ${endlessWave}`;
    } else {
      this.hubSectorKickerEl.textContent =
        boardLayout === 'SPLIT_CAUSEWAY'
          ? `SECTOR ${save.selectedStage} • SPLIT CAUSEWAY`
          : `SECTOR ${save.selectedStage}`;
    }
    this.hubSectorTitleEl.textContent = stageTitle.toUpperCase();
    this.hubBossPreviewEl.textContent = `BOSS: ${bossName.toUpperCase()}`;

    const launchTextEl = this.btnStartMarch.querySelector<HTMLElement>('.drag-launch-pill__text');
    if (launchTextEl) {
      if (boardLayout === 'SPLIT_CAUSEWAY') {
        launchTextEl.textContent = 'SWIPE TO DEFEND!';
      } else {
        launchTextEl.textContent = isUnicorn ? 'SWIPE TO PLAY!' : 'SWIPE TO DEPLOY!';
      }
    }

    const muteLabel = save.settings.muted ? 'OFF' : 'ON';
    const hapticsLabel = save.settings.haptics ? 'ON' : 'OFF';
    this.badgeMuteEl.textContent = muteLabel;
    this.badgePauseMuteEl.textContent = muteLabel;
    this.badgeHapticsEl.textContent = hapticsLabel;
    this.badgePauseHapticsEl.textContent = hapticsLabel;
    this.syncQualityBadges(save.settings.quality);

    this.recordSquadEl.textContent = `${save.highScoreSquad}`;
    this.recordSplitEl.textContent = `S${save.bestSplitStage}`;
    this.recordEndlessEl.textContent = `${Math.round(save.bestEndlessDistance)}m`;

    for (const key of UPGRADE_ORDER) {
      const lvl = save.upgrades[key];
      const cost = computeUpgradeCost(key, lvl);
      const preview = formatUpgradeStatPreview(key, lvl);

      if (key === 'startingSquad') {
        const maxed = lvl >= MAX_STARTING_SQUAD_LEVEL;
        const affordable = !maxed && save.coins >= cost;
        this.btnAddSoldier.classList.toggle('is-affordable', affordable);
        this.btnAddSoldier.classList.toggle('is-hidden', maxed);
        this.btnAddSoldier.disabled = maxed;
        const countNow = getStartingSquadCount(lvl);
        const sLvl = document.querySelector<HTMLElement>('[data-lvl="startingSquad"]');
        if (sLvl) sLvl.textContent = `${countNow}/${1 + MAX_STARTING_SQUAD_LEVEL}`;
        const sCost = document.querySelector<HTMLElement>('[data-cost="startingSquad"]');
        if (sCost) sCost.textContent = maxed ? 'MAX' : formatCoinAmount(cost);
        continue;
      }

      const affordable = save.coins >= cost;
      const card = document.querySelector<HTMLButtonElement>(
        `.tactical-upg-card[data-upgrade="${key}"]`
      );
      if (card) {
        card.classList.toggle('is-affordable', affordable);
      }

      const qLvl = document.querySelector<HTMLElement>(`[data-lvl="${key}"]`);
      if (qLvl) qLvl.textContent = `${lvl + 1}`;
      const qCost = document.querySelector<HTMLElement>(`[data-cost="${key}"]`);
      if (qCost) qCost.textContent = formatCoinAmount(cost);
      const qStat = document.querySelector<HTMLElement>(`[data-stat="${key}"]`);
      if (qStat) {
        qStat.textContent = `${preview.currentLabel} → ${preview.nextLabel}`;
      }

      if (key === 'bulletPower') {
        const evo = getWeaponEvolutionProgress(lvl);
        const ctaLabelEl = document.querySelector<HTMLElement>('[data-cta-label="bulletPower"]');
        if (evo.nextTier !== null) {
          const nextSpec = getWeaponDisplaySpec(evo.nextTier, skinTheme);
          const cleanName = nextSpec.shortBadge.replace(/^Lv\d+\s+/i, '');
          this.damageEvolveMeterEl.classList.remove('is-hidden');
          this.damageEvolveLabelEl.textContent = evo.oneTapAway
            ? `★ ${nextSpec.shortBadge}!`
            : `${evo.currentStep}/${evo.requiredSteps} → ${cleanName}`;
          const evolveReady = evo.oneTapAway && affordable;
          if (card) {
            card.classList.toggle('is-evolve-ready', evolveReady);
          }
          if (ctaLabelEl) {
            ctaLabelEl.textContent = evolveReady ? '★ EVOLVE!' : 'UPGRADE';
          }
        } else {
          const curSpec = getWeaponDisplaySpec(evo.currentTier, skinTheme);
          this.damageEvolveMeterEl.classList.remove('is-hidden');
          this.damageEvolveLabelEl.textContent = `★ ${curSpec.shortBadge} MAX`;
          if (card) {
            card.classList.remove('is-evolve-ready');
          }
          if (ctaLabelEl) {
            ctaLabelEl.textContent = 'UPGRADE';
          }
        }

        const gemOffer = getGemEvolutionJumpOffer(lvl);
        if (gemOffer && gemOffer.available) {
          const targetSpec = getWeaponDisplaySpec(gemOffer.targetTier, skinTheme);
          const canAffordSkip = save.gems >= gemOffer.gemCost;
          this.btnGemEvolve.classList.remove('is-hidden');
          this.btnGemEvolve.classList.toggle('is-affordable', canAffordSkip);
          this.btnGemEvolve.disabled = false;
          this.btnGemEvolve.setAttribute('aria-disabled', String(!canAffordSkip));
          this.gemEvolveLabelEl.textContent = `★ ${targetSpec.shortBadge}`;
          this.gemEvolveCostEl.textContent = `${gemOffer.gemCost}💎`;
        } else {
          this.btnGemEvolve.classList.add('is-hidden');
          this.btnGemEvolve.classList.remove('is-affordable');
          this.btnGemEvolve.disabled = true;
          this.btnGemEvolve.setAttribute('aria-disabled', 'true');
        }
      }

      const pipBar = document.querySelector<HTMLElement>(`[data-pips="${key}"]`);
      if (pipBar) {
        const filled = lvl > 0 && lvl % 5 === 0 ? 5 : lvl % 5;
        const isPrestige = lvl >= 5;
        const segs = pipBar.children;
        for (let s = 0; s < segs.length; s++) {
          segs[s].classList.toggle('is-filled', s < filled);
          segs[s].classList.toggle('is-prestige', isPrestige && s < filled);
        }
      }
    }

    // Sync Right-Thumb Star Gems +1 SOLDIER pill (takes over Vanguard slot at 9/9 MAX)
    const vanguardMaxed = save.upgrades.startingSquad >= MAX_STARTING_SQUAD_LEVEL;
    const stacked = Math.max(
      0,
      Math.min(MAX_GEM_SOLDIER_BOOST, Math.floor(runGemBoostSoldiers))
    );
    const gemMaxed = stacked >= MAX_GEM_SOLDIER_BOOST;
    const gemCost = getGemSoldierBoostCost(stacked);
    const canAffordGem = !gemMaxed && save.gems >= gemCost;

    this.btnGemSoldier.classList.toggle('is-primary-slot', vanguardMaxed);
    this.btnGemSoldier.classList.toggle('is-affordable', canAffordGem);
    this.btnGemSoldier.classList.toggle('is-maxed', gemMaxed);
    this.btnGemSoldier.classList.toggle('is-queued', stacked > 0);
    this.btnGemSoldier.disabled = false;
    this.btnGemSoldier.setAttribute('aria-disabled', String(gemMaxed || !canAffordGem));
    this.gemSoldierTitleEl.textContent = isUnicorn ? '+1 GIRL' : '+1 SOLDIER';
    this.gemSoldierCostEl.textContent = gemMaxed
      ? `MAX +${MAX_GEM_SOLDIER_BOOST}`
      : `${gemCost}💎`;
    this.gemSoldierQueuedEl.textContent = `+${stacked}`;
    this.gemSoldierQueuedEl.classList.toggle('is-hidden', stacked <= 0);

    this.mapProgressBadge.textContent = `${save.unlockedStage} / 10`;

    if (this.activeTab === 'MAP') {
      this.renderSectorMap(save);
    }
    this.syncFtue(save.ftueStep, this.latestGameState);
  }

  private renderArmoryPanel(): void {
    const isWeapons = this.armorySubTab === 'WEAPONS';
    const isUnicorn = this.currentSkinTheme === 'UNICORN';
    this.btnArmoryWeapons.classList.toggle('is-active', isWeapons);
    this.btnArmoryBosses.classList.toggle('is-active', !isWeapons);
    this.btnArmoryPreviewEquip.classList.toggle('is-hidden', !isWeapons);

    this.armorySelectorStrip.innerHTML = '';

    if (isWeapons) {
      for (const tier of [1, 2, 3, 4, 5] as const) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `armory-chip${tier === this.selectedArmoryWeapon ? ' is-active' : ''}`;
        chip.textContent = getWeaponDisplaySpec(tier, this.currentSkinTheme).shortBadge;
        chip.addEventListener('click', () => {
          this.selectedArmoryWeapon = tier;
          this.renderArmoryPanel();
          this.emitHubState();
        });
        this.armorySelectorStrip.appendChild(chip);
      }

      const spec = getWeaponDisplaySpec(this.selectedArmoryWeapon, this.currentSkinTheme);
      const patternTable = isUnicorn ? UNICORN_PATTERN_LABELS : PATTERN_LABELS;
      this.armoryItemKicker.textContent = `TIER ${spec.tier} // ${patternTable[spec.pattern]}`;
      this.armoryItemName.textContent = spec.name.toUpperCase();

      const isHeld = this.hubPreviewWeaponTier === spec.tier;
      this.btnArmoryPreviewEquip.classList.toggle('is-equipped', isHeld);
      this.btnArmoryPreviewEquip.textContent = isHeld ? 'PREVIEWING ✓' : 'PREVIEW MODEL';

      const metrics = getArmoryWeaponMetrics(spec);
      const ratePct = Math.min(100, Math.round((metrics.effectiveFireRate / 13.2) * 100));
      const perBoltPct = Math.min(100, Math.round((metrics.damagePerProjectileMult / 2.2) * 100));
      const dpsPct = Math.min(100, Math.round((metrics.sustainedDps / 160) * 100));
      const armorPct = Math.min(100, Math.round((spec.bossArmorFactor / 1.25) * 100));

      this.armoryStatBars.innerHTML = `
        <div class="stat-meter">
          <div class="stat-meter__top"><span>FIRE RATE</span><strong>${metrics.effectiveFireRate.toFixed(1)}/s</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${ratePct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>PER-BOLT DMG</span><strong>×${metrics.damagePerProjectileMult.toFixed(2)}</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${perBoltPct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>SUSTAINED DPS</span><strong>${metrics.sustainedDps.toFixed(0)}/s</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${dpsPct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>BOSS ARMOR</span><strong>${Math.round(spec.bossArmorFactor * 100)}%</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${armorPct}%"></div></div>
        </div>
      `;
      const unitWord = isUnicorn ? 'Pink Girl' : 'Commando';
      const overchargePct = Math.round(WEAPON_OVERCHARGE_DPS_STEP * 100);
      this.armoryItemNote.textContent =
        spec.tier === 1
          ? isUnicorn
            ? `Sparkle Star Wand equipped at launch. Every mid-run drop upgrades +1 tier up to Lv5 Alicorn, then stacks Magic Overcharge (MK-II → MK-IV, +${overchargePct}% DPS/rank)!`
            : `Standard sidearm equipped at launch. Every mid-run drop upgrades +1 tier up to Lv5 Plasma, then stacks Overcharge (MK-II → MK-IV, +${overchargePct}% DPS/rank)!`
          : `Always-Upgrade Overcharge: Mid-run drops advance +1 tier up to Lv5, then stack MK-II → MK-IV (+${overchargePct}% DPS/rank). At MK-IV MAX, extra drops award +${WEAPON_LOCK_BONUS_COINS} Coins & +${WEAPON_LOCK_BONUS_SQUAD} ${unitWord} (overflow >${MAX_SQUAD_COUNT} converts to +${OVERFLOW_SQUAD_COIN_BONUS} Coins).`;
    } else {
      for (const stage of CAMPAIGN_STAGES) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `armory-chip${stage.stageNumber === this.selectedArmoryBossStage ? ' is-active' : ''}`;
        chip.textContent = `S${String(stage.stageNumber).padStart(2, '0')}`;
        chip.addEventListener('click', () => {
          this.selectedArmoryBossStage = stage.stageNumber;
          this.renderArmoryPanel();
          this.emitHubState();
        });
        this.armorySelectorStrip.appendChild(chip);
      }

      const st = CAMPAIGN_STAGES[this.selectedArmoryBossStage - 1];
      const boss = st.boss;
      const bossProfile = getBossVisualProfile(boss, this.currentSkinTheme);
      this.armoryItemKicker.textContent = `SECTOR ${st.stageNumber} // ${isUnicorn ? bossProfile.archetypeLabel : CHASSIS_LABELS[boss.chassis]}`;
      this.armoryItemName.textContent = bossProfile.name.toUpperCase();

      const hpPct = Math.min(100, Math.max(12, Math.round((boss.maxHp / 92000) * 100)));
      const segPct = Math.round((boss.segments / 10) * 100);
      const spdPct = Math.min(100, Math.round((boss.advanceSpeed / 1.95) * 100));
      const rewPct = Math.min(100, Math.round((boss.rewardCoins / 2600) * 100));
      const layoutTag =
        st.boardLayout === 'SPLIT_CAUSEWAY' ? 'Split Causeway Siege' : `${st.trackLength}m Viaduct`;

      this.armoryStatBars.innerHTML = `
        <div class="stat-meter">
          <div class="stat-meter__top"><span>ARMOR HP</span><strong>${formatObstacleHp(boss.maxHp)}</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${hpPct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>ARMOR PHASES</span><strong>${boss.segments} SEGMENTS</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${segPct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>MARCH SPEED</span><strong>${boss.advanceSpeed.toFixed(2)}m/s</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${spdPct}%"></div></div>
        </div>
        <div class="stat-meter">
          <div class="stat-meter__top"><span>CLEAR BOUNTY</span><strong>+${formatCoinAmount(boss.rewardCoins)}</strong></div>
          <div class="stat-meter__track"><div class="stat-meter__fill" style="width:${rewPct}%"></div></div>
        </div>
      `;
      this.armoryItemNote.textContent = isUnicorn
        ? `Guarding ${st.title} (${layoutTag}). Charges down the viaduct with telegraphed melee slams and ENRAGES at 50% HP with long Escort waves!`
        : `Guarding ${st.title} (${layoutTag}). Advances relentlessly with telegraphed melee slams and ENRAGES at 50% HP with long Escort waves!`;
    }
  }

  private renderSectorMap(save: SaveDataV1): void {
    this.sectorMapList.innerHTML = '';

    const splitUnlocked = isSplitModeUnlocked(save);
    const splitBtn = document.createElement('button');
    splitBtn.type = 'button';
    const splitSelected = save.selectedMode === 'SPLIT_CAUSEWAY';
    splitBtn.className = [
      'sector-node',
      splitSelected ? 'is-selected' : '',
      !splitUnlocked ? 'is-locked' : '',
    ]
      .filter(Boolean)
      .join(' ');
    splitBtn.innerHTML = `
      <div class="sector-node__num">⇄</div>
      <div class="sector-node__info">
        <span class="sector-node__title">SPLIT CAUSEWAY SIEGE</span>
        <span class="sector-node__sub">${
          splitUnlocked
            ? `Left Armory • Center Horde • Right Mega-Vault • Stage ${save.splitCausewayStage}${
                save.bestSplitStage > save.splitCausewayStage
                  ? ` (Best: S${save.bestSplitStage})`
                  : ''
              }`
            : 'Clear Sector 1 to unlock Dual-Lane Causeway Siege'
        }</span>
      </div>
      <span class="sector-node__status">${!splitUnlocked ? '🔒 S1 CLEAR' : splitSelected ? 'ACTIVE' : 'DEPLOY'}</span>
    `;
    splitBtn.addEventListener('click', () => {
      this.callbacks.onSelectMode('SPLIT_CAUSEWAY');
      if (splitUnlocked) {
        this.switchHubTab('BATTLE');
      }
    });
    this.sectorMapList.appendChild(splitBtn);

    const endlessUnlocked = isEndlessModeUnlocked(save);
    const endlessBtn = document.createElement('button');
    endlessBtn.type = 'button';
    const endlessSelected = save.selectedMode === 'ENDLESS';
    endlessBtn.className = [
      'sector-node',
      endlessSelected ? 'is-selected' : '',
      !endlessUnlocked ? 'is-locked' : '',
    ]
      .filter(Boolean)
      .join(' ');
    endlessBtn.innerHTML = `
      <div class="sector-node__num">∞</div>
      <div class="sector-node__info">
        <span class="sector-node__title">ENDLESS BRIDGE GAUNTLET</span>
        <span class="sector-node__sub">${
          endlessUnlocked
            ? `Escalating Viaduct Waves &amp; Split Sieges • Best: ${Math.round(save.bestEndlessDistance)}m`
            : 'Clear Sector 1 to unlock Endless Survival'
        }</span>
      </div>
      <span class="sector-node__status">${!endlessUnlocked ? '🔒 S1 CLEAR' : endlessSelected ? 'ACTIVE' : 'DEPLOY'}</span>
    `;
    endlessBtn.addEventListener('click', () => {
      this.callbacks.onSelectMode('ENDLESS');
      if (endlessUnlocked) {
        this.switchHubTab('BATTLE');
      }
    });
    this.sectorMapList.appendChild(endlessBtn);

    for (const st of CAMPAIGN_STAGES) {
      const effectiveStage = applyDifficultyToStage(st, save.difficulty);
      const unlocked = st.stageNumber <= save.unlockedStage;
      const cleared = st.stageNumber < save.unlockedStage;
      const isSelected =
        save.selectedMode === 'CAMPAIGN' && save.selectedStage === st.stageNumber;
      const boardBadge =
        effectiveStage.boardLayout === 'SPLIT_CAUSEWAY'
          ? '[SPLIT CAUSEWAY]'
          : `[${effectiveStage.trackLength}m]`;
      const bossDisplayName = getBossVisualProfile(
        effectiveStage.boss,
        this.currentSkinTheme
      ).name;

      const row = document.createElement('button');
      row.type = 'button';
      row.disabled = !unlocked;
      row.className = [
        'sector-node',
        isSelected ? 'is-selected' : '',
        cleared && !isSelected ? 'is-cleared' : '',
        !unlocked ? 'is-locked' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const statusText = !unlocked
        ? 'LOCKED'
        : isSelected
          ? 'ACTIVE'
          : cleared
            ? 'CLEARED ✓'
            : 'READY';

      row.innerHTML = `
        <div class="sector-node__num">${String(st.stageNumber).padStart(2, '0')}</div>
        <div class="sector-node__info">
          <span class="sector-node__title">${st.title.toUpperCase()}</span>
          <span class="sector-node__sub">${boardBadge} ${bossDisplayName} • +${formatCoinAmount(effectiveStage.boss.rewardCoins)} Clear Coins</span>
        </div>
        <span class="sector-node__status">${statusText}</span>
      `;

      if (unlocked) {
        row.addEventListener('click', () => {
          this.callbacks.onSelectStageDirect(st.stageNumber);
          this.switchHubTab('BATTLE');
        });
      }
      this.sectorMapList.appendChild(row);
    }
  }

  public updateCoins(coins: number): void {
    this.displayedWalletCoins = coins;
    this.coinCountEl.textContent = formatCoinAmount(coins);
    this.coinNdcDirty = true;
  }

  public triggerUpgradeDeniedFeedback(key: UpgradeKey): void {
    const btn = document.querySelector<HTMLButtonElement>(`button[data-upgrade="${key}"]`);
    if (!btn) {
      return;
    }
    this.pulseDeniedShake(btn);
  }

  public setArmoryFocusMode(active: boolean): void {
    this.screenFeedbackVignetteEl.classList.toggle('is-armory', active);
  }

  public flashScreenFeedback(kind: 'damage' | 'powerup' | 'boss_break' | 'hype_surge'): void {
    if (this.vignetteFlashTimer) {
      window.clearTimeout(this.vignetteFlashTimer);
      this.vignetteFlashTimer = 0;
    }
    this.screenFeedbackVignetteEl.classList.remove(
      'is-damage',
      'is-powerup',
      'is-boss-break',
      'is-hype-surge'
    );
    const cls =
      kind === 'damage'
        ? 'is-damage'
        : kind === 'powerup'
          ? 'is-powerup'
          : kind === 'hype_surge'
            ? 'is-hype-surge'
            : 'is-boss-break';
    this.restartClassWithoutReflow(this.screenFeedbackVignetteEl, cls);
    this.vignetteFlashTimer = window.setTimeout(() => {
      this.screenFeedbackVignetteEl.classList.remove(cls);
      this.vignetteFlashTimer = 0;
    }, 560);
  }

  public updateComboMeter(streak: number, feverActive: boolean): void {
    const cleanStreak = Math.max(0, Math.floor(streak));
    const effectiveFever = Boolean(feverActive);
    if (cleanStreak === this.lastComboStreak && effectiveFever === this.lastComboFever) {
      return;
    }
    const prevStreak = this.lastComboStreak;
    const prevFever = this.lastComboFever;
    this.lastComboStreak = cleanStreak;
    this.lastComboFever = effectiveFever;

    this.screenFeedbackVignetteEl.classList.toggle('is-fever', effectiveFever);
    if (effectiveFever && !prevFever) {
      this.flashScreenFeedback('hype_surge');
    }

    if (cleanStreak < 10) {
      this.comboBadgeEl.classList.add('is-hidden');
      this.comboBadgeEl.classList.remove('is-fever', 'is-pop');
      return;
    }

    this.comboBadgeEl.classList.remove('is-hidden');
    this.comboCountEl.textContent = `${cleanStreak}×`;
    this.comboLabelEl.textContent = 'STREAK';
    this.comboBadgeEl.classList.toggle('is-fever', effectiveFever);

    if (cleanStreak > prevStreak) {
      this.pulseCompositorScale(this.comboBadgeEl, 1.12, 160);
    }
  }

  public updateWildcardModifier(id: WildcardModifierId, remainingSec: number): void {
    if (id === 'NONE' || remainingSec <= 0) {
      this.wildcardPillEl.classList.add('is-hidden');
      this.wildcardPillEl.classList.remove('is-spread', 'is-blast', 'is-coin');
      return;
    }
    const secText = Math.max(1, Math.ceil(remainingSec));
    this.wildcardPillEl.classList.remove('is-hidden', 'is-spread', 'is-blast', 'is-coin');
    if (id === 'SPREAD_FAN') {
      this.wildcardPillEl.classList.add('is-spread');
      this.wildcardLabelEl.textContent = `SPREAD FAN ${secText}s`;
    } else if (id === 'BLAST_BOLTS') {
      this.wildcardPillEl.classList.add('is-blast');
      this.wildcardLabelEl.textContent = `BLAST BOLTS ${secText}s`;
    } else {
      this.wildcardPillEl.classList.add('is-coin');
      this.wildcardLabelEl.textContent = `2× COINS ${secText}s`;
    }
  }

  public setTrackMilestones(ratios: ReadonlyArray<number>): void {
    this.trackMilestonesEl.innerHTML = '';
    this.milestoneRatios.length = 0;
    this.milestoneEls.length = 0;
    for (let i = 0; i < ratios.length; i++) {
      const clamped = Math.max(0.06, Math.min(0.94, ratios[i]));
      const tick = document.createElement('span');
      tick.className = 'run-progress-pill__milestone-tick';
      tick.style.left = `${(clamped * 100).toFixed(1)}%`;
      tick.setAttribute('aria-hidden', 'true');
      this.trackMilestonesEl.appendChild(tick);
      this.milestoneRatios.push(clamped);
      this.milestoneEls.push(tick);
    }
  }

  public updateTrackProgress(
    progressRatio: number,
    mode: GameMode,
    _distanceMeters: number,
    endlessWave: number,
    splitStage = 1
  ): void {
    const clampedRatio = Math.max(0, Math.min(1, progressRatio));
    const pct = clampedRatio * 100;
    this.progressFillEl.style.width = `${pct.toFixed(1)}%`;
    this.progressPctEl.textContent =
      mode === 'ENDLESS'
        ? `W${endlessWave} • ${Math.round(pct)}%`
        : mode === 'SPLIT_CAUSEWAY'
          ? `S${splitStage} • ${Math.round(pct)}%`
          : `${Math.round(pct)}%`;

    const bossNear = clampedRatio >= 0.85;
    if (bossNear !== this.lastBossNearFlag) {
      this.lastBossNearFlag = bossNear;
      this.progressFlagEl.classList.toggle('is-boss-near', bossNear);
    }

    for (let i = 0; i < this.milestoneRatios.length; i++) {
      this.milestoneEls[i].classList.toggle('is-passed', clampedRatio >= this.milestoneRatios[i]);
    }
  }

  public updateWorldOverlays(
    sceneManager: SceneManager,
    state: GameState,
    squadX: number,
    squadZ: number,
    logicalSquad: number,
    weaponTier: WeaponTierId,
    enemyWaves: ReadonlyArray<EnemyWaveSlot>,
    bossVisible: boolean,
    bossName: string,
    bossHp: number,
    bossMaxHp: number,
    bossSegments: number,
    splitCauseway?: SplitCausewayController,
    bossEnraged = false,
    weaponOvercharge = 0
  ): void {
    const inCombat = state === 'RUNNING' || state === 'BOSS_FIGHT';
    const clampedOvercharge = Math.max(0, Math.floor(weaponOvercharge));

    if (
      weaponTier !== this.lastWeaponTier ||
      clampedOvercharge !== this.lastWeaponOvercharge
    ) {
      this.lastWeaponTier = weaponTier;
      this.lastWeaponOvercharge = clampedOvercharge;
      this.squadWeaponEl.textContent = formatWeaponBadge(
        weaponTier,
        clampedOvercharge,
        this.currentSkinTheme
      );
      this.topWeaponPill.classList.toggle('is-overcharged', clampedOvercharge > 0);
    }

    // Live Squad Counter anchored dynamically above vanguard crown so squad meshes never occlude it (zero-GC hot path)
    if (inCombat && logicalSquad > 0) {
      sceneManager.projectToScreen(squadX, 2.08, squadZ - 0.15, _projScratch);
      if (_projScratch.visible) {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const clampedX = Math.max(36, Math.min(vw - 36, _projScratch.x));
        const clampedY = Math.max(124, Math.min(vh - 34, _projScratch.y));
        this.squadPillEl.classList.remove('is-hidden');
        this.squadPillEl.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%)`;

        if (logicalSquad !== this.lastLogicalSquad) {
          const prev = this.lastLogicalSquad;
          this.lastLogicalSquad = logicalSquad;
          const isMaxed = logicalSquad >= MAX_SQUAD_COUNT;
          this.squadCountTextEl.textContent = isMaxed ? `${logicalSquad} ★` : `${logicalSquad}`;
          this.squadPillEl.classList.toggle('is-maxed', isMaxed);

          if (prev > 0) {
            const animCls = logicalSquad > prev ? 'is-gain' : 'is-loss';
            this.squadPillEl.classList.remove('is-gain', 'is-loss');
            this.restartClassWithoutReflow(this.squadPillEl, animCls);
            if (this.squadAnimTimer) {
              window.clearTimeout(this.squadAnimTimer);
            }
            this.squadAnimTimer = window.setTimeout(() => {
              this.squadPillEl.classList.remove('is-gain', 'is-loss');
              this.squadAnimTimer = 0;
            }, 340);
          }
        }
      } else {
        this.squadPillEl.classList.add('is-hidden');
      }
    } else {
      this.squadPillEl.classList.add('is-hidden');
      if (!inCombat && this.lastLogicalSquad !== -1) {
        this.lastLogicalSquad = -1;
        this.squadPillEl.classList.remove('is-gain', 'is-loss', 'is-maxed');
      }
    }

    // Project compact micro-HP bars ONLY on wounded Heavy/Elite units (zero grunt bar clutter)
    let usedBars = 0;
    if (inCombat) {
      for (let w = 0; w < enemyWaves.length && usedBars < MAX_HEAVY_HP_BARS; w++) {
        const wave = enemyWaves[w];
        if (!wave || !wave.active || wave.aliveCount <= 0) {
          continue;
        }
        const totalUnits = wave.getConfiguredCount();
        for (let u = 0; u < totalUnits && usedBars < MAX_HEAVY_HP_BARS; u++) {
          if (
            wave.unitAlive[u] === 0 ||
            wave.unitIsHeavy[u] !== 1 ||
            wave.unitHp[u] >= wave.unitMaxHp[u] - 0.01
          ) {
            continue;
          }
          const uz = wave.unitZ[u];
          const distAhead = squadZ - uz;
          if (distAhead > 34 || distAhead < -3) {
            continue;
          }
          sceneManager.projectToScreen(wave.unitX[u], 1.98, uz, _projScratch);
          if (!_projScratch.visible) {
            continue;
          }

          const bar = this.heavyHpBars[usedBars];
          const fill = this.heavyHpFills[usedBars];
          const ratio = Math.max(0, Math.min(1, wave.unitHp[u] / Math.max(1, wave.unitMaxHp[u])));
          bar.classList.remove('is-hidden');
          bar.classList.add('heavy-hp-bar--elite');
          bar.style.transform = `translate3d(${_projScratch.x.toFixed(1)}px, ${_projScratch.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
          fill.style.width = `${(ratio * 100).toFixed(1)}%`;
          usedBars++;
        }
      }

      if (
        splitCauseway &&
        splitCauseway.active &&
        splitCauseway.rightAliveCount > 0 &&
        usedBars < MAX_HEAVY_HP_BARS
      ) {
        const totalTroopers = splitCauseway.totalTroopers;
        for (let u = 0; u < totalTroopers && usedBars < MAX_HEAVY_HP_BARS; u++) {
          if (
            splitCauseway.unitAlive[u] === 0 ||
            splitCauseway.unitRank[u] !== 2 ||
            splitCauseway.unitHp[u] >= splitCauseway.unitMaxHp[u] - 0.01
          ) {
            continue;
          }
          const uz = splitCauseway.unitZ[u];
          const distAhead = squadZ - uz;
          if (distAhead > 38 || distAhead < -3) {
            continue;
          }
          sceneManager.projectToScreen(splitCauseway.unitX[u], 1.98, uz, _projScratch);
          if (!_projScratch.visible) {
            continue;
          }

          const bar = this.heavyHpBars[usedBars];
          const fill = this.heavyHpFills[usedBars];
          const ratio = Math.max(
            0,
            Math.min(1, splitCauseway.unitHp[u] / Math.max(1, splitCauseway.unitMaxHp[u]))
          );
          bar.classList.remove('is-hidden');
          bar.classList.add('heavy-hp-bar--elite');
          bar.style.transform = `translate3d(${_projScratch.x.toFixed(1)}px, ${_projScratch.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
          fill.style.width = `${(ratio * 100).toFixed(1)}%`;
          usedBars++;
        }
      }
    }
    for (let i = usedBars; i < MAX_HEAVY_HP_BARS; i++) {
      this.heavyHpBars[i].classList.add('is-hidden');
    }

    // Boss Segmented Health Bar
    if (bossVisible && bossHp > 0) {
      this.bossHudEl.classList.remove('is-hidden');
      this.bossHudEl.classList.toggle('is-enraged', bossEnraged);
      this.bossNameEl.textContent = bossEnraged
        ? `${bossName.toUpperCase()} • ENRAGED!`
        : bossName.toUpperCase();
      const hpCeil = Math.max(0, Math.ceil(bossHp));
      this.bossHpEl.textContent = `${formatObstacleHp(hpCeil)} / ${formatObstacleHp(bossMaxHp)}`;
      const hpPct = Math.max(0, Math.min(100, (bossHp / Math.max(1, bossMaxHp)) * 100));
      this.bossFillEl.style.width = `${hpPct.toFixed(1)}%`;

      if (bossSegments !== this.lastBossSegments) {
        this.lastBossSegments = bossSegments;
        this.bossSegmentsEl.innerHTML = '';
        for (let s = 1; s < bossSegments; s++) {
          const tick = document.createElement('div');
          tick.className = 'boss-hud__seg-tick';
          this.bossSegmentsEl.appendChild(tick);
        }
      }
    } else {
      this.bossHudEl.classList.add('is-hidden');
      this.bossHudEl.classList.remove('is-enraged', 'is-aegis');
      this.bossAegisBadgeEl.classList.add('is-hidden');
      this.clearBossMessage();
    }
  }

  public showBossMessage(
    message: string,
    variant: 'negative' | 'gold' | 'cyan' = 'gold',
    duration = 1.6
  ): void {
    if (!this.bossCalloutEl || !message || message.trim().length === 0) {
      return;
    }
    this.bossCalloutEl.textContent = message;
    this.bossCalloutEl.className = `boss-hud__callout boss-hud__callout--${variant}`;
    this.bossCalloutTimer = Math.max(0.3, duration);
  }

  public clearBossMessage(): void {
    this.bossCalloutTimer = 0;
    if (this.bossCalloutEl) {
      this.bossCalloutEl.textContent = '';
      this.bossCalloutEl.className = 'boss-hud__callout is-hidden';
    }
  }

  public tickBossMessage(dt: number): void {
    if (this.bossCalloutTimer <= 0 || !Number.isFinite(dt) || dt <= 0) {
      return;
    }
    this.bossCalloutTimer = Math.max(0, this.bossCalloutTimer - dt);
    if (this.bossCalloutTimer <= 0) {
      this.clearBossMessage();
    }
  }

  public updateCombatMeters(
    feverCharge: number,
    feverActive: boolean,
    shieldActive: boolean,
    bossAegisActive: boolean
  ): void {
    const pct = Math.max(0, Math.min(100, Math.round(feverCharge)));
    const showFever = (this.isCombatState && pct > 0) || feverActive;
    this.feverMeterPillEl.classList.toggle('is-hidden', !showFever);
    if (showFever && (pct !== this.lastFeverPct || feverActive !== this.lastFeverActive)) {
      this.lastFeverPct = pct;
      this.lastFeverActive = feverActive;
      this.feverMeterPillEl.classList.toggle('is-fever', feverActive);
      this.feverMeterFillEl.style.width = `${pct}%`;
      this.feverMeterLabelEl.textContent = feverActive
        ? 'OVERDRIVE! +PIERCE'
        : `OVERDRIVE ${pct}%`;
    }

    if (shieldActive !== this.lastShieldActive) {
      this.lastShieldActive = shieldActive;
      this.shieldPillEl.classList.toggle('is-hidden', !shieldActive);
    }

    if (bossAegisActive !== this.lastBossAegisActive) {
      this.lastBossAegisActive = bossAegisActive;
      this.bossAegisBadgeEl.classList.toggle('is-hidden', !bossAegisActive);
      this.bossHudEl.classList.toggle('is-aegis', bossAegisActive);
    }
  }

  public showToast(message: string): void {
    if (this.toastTimerId) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = 0;
    }
    this.hudToastEl.textContent = message;
    this.hudToastEl.classList.remove('is-hidden');
    this.toastTimerId = window.setTimeout(() => {
      this.hudToastEl.classList.add('is-hidden');
      this.toastTimerId = 0;
    }, 2400);
  }

  public syncFtue(step: number, state: GameState, showGateHint = false): void {
    this.currentFtueStep = step;
    this.latestGameState = state;
    if (
      state === 'PAUSED' ||
      state === 'VICTORY' ||
      state === 'DEFEAT' ||
      this.isModePopoverOpen
    ) {
      this.ftueTooltipEl.classList.add('is-hidden');
      return;
    }
    if (showGateHint && state === 'RUNNING') {
      this.ftueKickerEl.textContent = '★ RED GATE';
      this.ftueTextEl.textContent = 'Shoot the red gate. It turns blue!';
      this.ftueTooltipEl.classList.remove('is-hidden');
      return;
    }
    if (step >= 3) {
      this.ftueTooltipEl.classList.add('is-hidden');
      return;
    }
    if (step === 1 && state === 'RUNNING') {
      this.ftueKickerEl.textContent = '⇄ SWIPE';
      this.ftueTextEl.textContent = 'Drag left or right to steer';
      this.ftueTooltipEl.classList.remove('is-hidden');
      return;
    }
    if (step === 2 && state === 'PRE_RUN' && this.activeTab === 'BATTLE') {
      this.ftueKickerEl.textContent = '★ UPGRADE';
      this.ftueTextEl.textContent = 'Tap cards below to boost firepower!';
      this.ftueTooltipEl.classList.remove('is-hidden');
      return;
    }
    this.ftueTooltipEl.classList.add('is-hidden');
  }

  public get isUnicornPreCardSplashActive(): boolean {
    return this.unicornCelebration.isPreCardSplashActive;
  }

  public revealUnicornVictoryCardEarly(): void {
    this.unicornCelebration.revealVictoryCardNow();
  }

  public tickCelebrationOverlay(dt: number): void {
    this.unicornCelebration.tick(dt);
  }

  public triggerVictoryCelebration(
    summary: RunSummary,
    previousBestProgress = 0,
    skinTheme: SkinThemeId = this.currentSkinTheme,
    unicornJustUnlocked = false
  ): void {
    const modeLabel =
      summary.mode === 'SPLIT_CAUSEWAY'
        ? `SPLIT CAUSEWAY ${summary.stageNumber}`
        : `SECTOR ${summary.stageNumber}`;
    const diffSuffix =
      summary.difficulty && summary.difficulty !== 'NORMAL'
        ? ` [${summary.difficulty}]`
        : '';

    const celebrateTheme: SkinThemeId = unicornJustUnlocked ? 'UNICORN' : skinTheme;
    const splashKicker = unicornJustUnlocked
      ? `${modeLabel}${diffSuffix} • REWARD UNLOCKED!`
      : `${modeLabel}${diffSuffix} CLEARED!`;
    const splashTitle = unicornJustUnlocked
      ? '🦄 UNICORN MAGIC UNLOCKED!'
      : celebrateTheme === 'UNICORN'
        ? 'UNICORN VICTORY!'
        : summary.mode === 'CAMPAIGN' && summary.stageNumber >= 10
          ? 'CAMPAIGN COMPLETE!'
          : 'MISSION VICTORY!';

    this.closeModePopover();
    this.ftueTooltipEl.classList.add('is-hidden');
    this.summaryModalEl.classList.add('is-hidden');
    this.unicornCelebration.startVictoryFinale(
      splashKicker,
      splashTitle,
      () => {
        this.showSummaryModal(
          summary,
          celebrateTheme === 'UNICORN',
          previousBestProgress,
          false,
          unicornJustUnlocked
        );
      },
      celebrateTheme
    );
  }

  public triggerUnicornVictoryCelebration(
    summary: RunSummary,
    previousBestProgress = 0
  ): void {
    this.triggerVictoryCelebration(summary, previousBestProgress, 'UNICORN', false);
  }

  public triggerEndlessUnicornFlyby(waveCleared: number): void {
    this.unicornCelebration.playEndlessWaveFlyby(waveCleared, this.currentSkinTheme);
  }

  public showSummaryModal(
    summary: RunSummary,
    unicornBackdropActive = false,
    previousBestProgress = 0,
    secondChanceEligible = false,
    unicornJustUnlocked = false
  ): void {
    this.closeModePopover();
    this.ftueTooltipEl.classList.add('is-hidden');
    this.liveCoinTickerEl.classList.add('is-hidden');
    const isVictory = summary.outcome === 'VICTORY';
    const isCampaignComplete =
      isVictory && summary.mode === 'CAMPAIGN' && summary.stageNumber >= 10;
    const progressClamped = Math.max(0, Math.min(1, isVictory ? 1 : summary.progressRatio));
    const progressPct = Math.round(progressClamped * 100);
    const prevBestClamped = Math.max(0, Math.min(1, previousBestProgress));
    const isNewBest = summary.progressRatio > prevBestClamped + 0.01;

    const modeLabel =
      summary.mode === 'ENDLESS'
        ? `ENDLESS WAVE ${summary.stageNumber}`
        : summary.mode === 'SPLIT_CAUSEWAY'
          ? `SPLIT CAUSEWAY ${summary.stageNumber}`
          : `SECTOR ${summary.stageNumber}`;
    const diffTag =
      summary.difficulty && summary.difficulty !== 'NORMAL'
        ? ` • ${summary.difficulty}`
        : '';

    this.summaryKickerEl.textContent = isCampaignComplete
      ? '★ ALL 10 SECTORS LIBERATED ★'
      : unicornJustUnlocked
        ? `${modeLabel}${diffTag} • 🦄 UNICORN UNLOCKED!`
        : isVictory
          ? `${modeLabel}${diffTag} CLEARED!`
          : `${modeLabel}${diffTag} — ${progressPct}% PROGRESS`;

    this.summaryTitleEl.textContent = isCampaignComplete
      ? 'CAMPAIGN COMPLETE!'
      : unicornJustUnlocked
        ? 'UNICORN MAGIC UNLOCKED!'
        : isVictory
          ? unicornBackdropActive
            ? 'UNICORN VICTORY!'
            : 'VICTORY!'
          : progressClamped >= 0.65
            ? `SO CLOSE! ${progressPct}%`
            : 'SQUAD FALLEN';
    this.summaryTitleEl.classList.toggle('summary-card__title--victory', isVictory);
    this.summaryTitleEl.classList.toggle('summary-card__title--defeat', !isVictory);
    this.summaryModalEl.classList.toggle('is-unicorn-victory', unicornBackdropActive);
    this.summaryModalEl.classList.toggle('is-compact-defeat', !isVictory);

    // Visual Bridge Progress Mini-Bar + Previous Best Flag + NEW BEST badge
    this.summaryProgressWrapEl.classList.toggle('is-victory', isVictory);
    this.summaryProgressWrapEl.classList.toggle('is-new-best', isNewBest);
    this.summaryProgressFillEl.style.width = `${Math.max(4, progressClamped * 100).toFixed(1)}%`;
    this.summaryProgressLabelEl.textContent = isVictory
      ? '100% CLEARED'
      : `${progressPct}% REACHED`;
    this.summaryNewBestBadgeEl.classList.toggle('is-hidden', !isNewBest);

    const showPrevBestFlag = prevBestClamped > 0.01 && prevBestClamped < 0.995;
    this.summaryBestMarkerEl.classList.toggle('is-hidden', !showPrevBestFlag);
    if (showPrevBestFlag) {
      this.summaryBestMarkerEl.style.left = `${(prevBestClamped * 100).toFixed(1)}%`;
    }
    const showBestLabel = !isNewBest && prevBestClamped > 0.01;
    this.summaryBestLabelEl.classList.toggle('is-hidden', !showBestLabel);
    if (showBestLabel) {
      this.summaryBestLabelEl.textContent = `BEST ${Math.round(prevBestClamped * 100)}%`;
    }

    this.sumDistanceEl.textContent = `${Math.round(summary.distanceMeters)}m`;
    this.sumDrumsEl.textContent = `${summary.drumsBroken}`;
    this.sumEnemiesEl.textContent = `${summary.enemiesDefeated}`;

    const endBonusEarned = Math.max(0, summary.totalCoinsEarned - summary.liveCoinsEarned);
    const combinedMult = summary.warChestMultiplier * (summary.difficultyMultiplier ?? 1);
    this.sumLiveCoinsEl.textContent = `+${formatCoinAmount(summary.liveCoinsEarned)}`;
    this.sumBonusCoinsEl.textContent = `+${formatCoinAmount(endBonusEarned)}`;
    this.sumBonusRowEl.classList.toggle('is-hidden', !isVictory && endBonusEarned < 15);
    this.sumMultEl.textContent = `Applied: ×${combinedMult.toFixed(2)}`;
    const rawGems = summary.gemsEarned;
    const gemsEarned =
      typeof rawGems === 'number' && Number.isFinite(rawGems)
        ? Math.max(0, Math.floor(rawGems))
        : 0;
    this.sumGemsEarnedEl.textContent = `+${gemsEarned}`;

    this.btnSummarySecondChance.classList.toggle(
      'is-hidden',
      isVictory || !secondChanceEligible
    );

    // High-Retention Action Stack:
    // Victory -> NEXT SECTOR; Defeat -> Emergency Shield (if eligible), INSTANT RETRY primary, UPGRADES secondary
    if (isVictory) {
      this.btnSummaryRetry.classList.add('is-hidden');
      this.btnSummaryContinue.classList.add('summary-continue-btn--next');
      this.btnSummaryContinue.classList.remove('summary-continue-btn--secondary', 'has-upgrades');
      this.summaryContinueLabelEl.textContent = isCampaignComplete
        ? 'RETURN TO HUB'
        : summary.mode === 'SPLIT_CAUSEWAY'
          ? 'NEXT STAGE'
          : 'NEXT SECTOR';
      this.summaryUpgradesBadgeEl.classList.add('is-hidden');
    } else {
      this.btnSummaryRetry.classList.remove('is-hidden');
      this.btnSummaryContinue.classList.remove('summary-continue-btn--next');
      this.btnSummaryContinue.classList.add('summary-continue-btn--secondary');
      this.summaryContinueLabelEl.textContent = 'OUTPOST UPGRADES';

      let readyCount = 0;
      if (this.latestSaveSnapshot) {
        const walletCoins = Math.max(
          this.displayedWalletCoins,
          this.latestSaveSnapshot.coins
        );
        for (const key of UPGRADE_ORDER) {
          const lvl = this.latestSaveSnapshot.upgrades[key];
          if (key === 'startingSquad' && lvl >= MAX_STARTING_SQUAD_LEVEL) {
            continue;
          }
          if (walletCoins >= computeUpgradeCost(key, lvl)) {
            readyCount++;
          }
        }
      }

      if (readyCount > 0) {
        this.summaryUpgradesBadgeEl.textContent = `${readyCount} UPGRADE${readyCount > 1 ? 'S' : ''}!`;
        this.summaryUpgradesBadgeEl.classList.remove('is-hidden');
        this.btnSummaryContinue.classList.add('has-upgrades');
      } else {
        this.summaryUpgradesBadgeEl.classList.add('is-hidden');
        this.btnSummaryContinue.classList.remove('has-upgrades');
      }
    }

    if (this.coinRollupRaf) {
      cancelAnimationFrame(this.coinRollupRaf);
      this.coinRollupRaf = 0;
    }
    const targetCoins = summary.totalCoinsEarned;
    const startTs = performance.now();
    const durationMs = 340;
    this.sumTotalCoinsEl.textContent = `+${formatCoinAmount(targetCoins)}`;

    if (targetCoins > 0) {
      const stepRollup = (now: number): void => {
        const t = Math.min(1, (now - startTs) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const shown = Math.round(targetCoins * eased);
        this.sumTotalCoinsEl.textContent = `+${formatCoinAmount(shown)}`;
        if (t < 1) {
          this.coinRollupRaf = requestAnimationFrame(stepRollup);
        } else {
          this.sumTotalCoinsEl.textContent = `+${formatCoinAmount(targetCoins)}`;
          this.coinRollupRaf = 0;
        }
      };
      this.coinRollupRaf = requestAnimationFrame(stepRollup);
    }

    this.summaryModalEl.classList.remove('is-hidden');
  }

  public hideSummaryModal(): void {
    if (this.coinRollupRaf) {
      cancelAnimationFrame(this.coinRollupRaf);
      this.coinRollupRaf = 0;
    }
    this.btnSummarySecondChance.classList.add('is-hidden');
    this.summaryModalEl.classList.remove('is-unicorn-victory', 'is-compact-defeat');
    this.summaryModalEl.classList.add('is-hidden');
    this.unicornCelebration.stop();
  }
}
