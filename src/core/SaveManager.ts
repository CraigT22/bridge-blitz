import type { GraphicsQuality, SaveDataV1 } from './types';

export const SAVE_STORAGE_KEY = 'bridge_blitz_save_v1';

export function createDefaultSaveData(): SaveDataV1 {
  return {
    version: 1,
    coins: 0,
    gems: 0,
    unlockedStage: 1,
    selectedStage: 1,
    selectedMode: 'CAMPAIGN',
    difficulty: 'NORMAL',
    splitCausewayStage: 1,
    bestSplitStage: 1,
    unicornUnlocked: false,
    ftueStep: 0,
    critLaneHintShown: false,
    upgrades: {
      fireRate: 0,
      bulletPower: 0,
      startingSquad: 0,
      warChest: 0,
    },
    highScoreSquad: 1,
    bestEndlessDistance: 0,
    settings: {
      muted: false,
      haptics: true,
      skinTheme: 'TACTICAL',
      skinDefaultV72Applied: true,
      quality: 'hd',
    },
  };
}

function clampNonNegativeInt(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return fallback;
  }
  return Math.max(0, Math.floor(val));
}

export function sanitizeSaveData(raw: unknown): SaveDataV1 {
  const defaults = createDefaultSaveData();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawUpgrades =
    obj.upgrades && typeof obj.upgrades === 'object'
      ? (obj.upgrades as Record<string, unknown>)
      : {};
  const rawSettings =
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Record<string, unknown>)
      : {};

  const unlockedStage = Math.min(10, Math.max(1, clampNonNegativeInt(obj.unlockedStage, 1)));
  const selectedStage = Math.min(
    unlockedStage,
    Math.max(1, clampNonNegativeInt(obj.selectedStage, unlockedStage))
  );
  const splitCausewayStage = Math.max(1, clampNonNegativeInt(obj.splitCausewayStage, 1));
  const bestSplitStage = Math.max(
    splitCausewayStage,
    clampNonNegativeInt(obj.bestSplitStage, 1)
  );
  const selectedMode =
    obj.selectedMode === 'ENDLESS'
      ? 'ENDLESS'
      : obj.selectedMode === 'SPLIT_CAUSEWAY'
        ? 'SPLIT_CAUSEWAY'
        : 'CAMPAIGN';

  const difficulty =
    obj.difficulty === 'NIGHTMARE'
      ? 'NIGHTMARE'
      : obj.difficulty === 'HARD'
        ? 'HARD'
        : 'NORMAL';

  const bestEndlessDistance = clampNonNegativeInt(obj.bestEndlessDistance, 0);
  const unicornUnlocked =
    typeof obj.unicornUnlocked === 'boolean'
      ? obj.unicornUnlocked || unlockedStage >= 2 || bestSplitStage > 1 || bestEndlessDistance > 0
      : unlockedStage >= 2 ||
        bestSplitStage > 1 ||
        bestEndlessDistance > 0 ||
        rawSettings.skinTheme === 'UNICORN';

  const sanitizedSkinTheme =
    rawSettings.skinTheme === 'UNICORN' && unicornUnlocked
      ? 'UNICORN'
      : rawSettings.skinTheme === 'TACTICAL'
        ? 'TACTICAL'
        : defaults.settings.skinTheme;

  const sanitizedQuality: GraphicsQuality =
    rawSettings.quality === 'med'
      ? 'med'
      : rawSettings.quality === 'hd'
        ? 'hd'
        : defaults.settings.quality;

  const ftueStep =
    typeof obj.ftueStep === 'number' && Number.isFinite(obj.ftueStep)
      ? Math.max(0, Math.min(3, Math.floor(obj.ftueStep)))
      : unlockedStage >= 2
        ? 3
        : 0;

  return {
    version: 1,
    coins: clampNonNegativeInt(obj.coins, defaults.coins),
    gems: clampNonNegativeInt(obj.gems, defaults.gems),
    unlockedStage,
    selectedStage,
    selectedMode,
    difficulty,
    splitCausewayStage,
    bestSplitStage,
    unicornUnlocked,
    ftueStep,
    critLaneHintShown: Boolean(obj.critLaneHintShown),
    upgrades: {
      fireRate: clampNonNegativeInt(rawUpgrades.fireRate, 0),
      bulletPower: clampNonNegativeInt(rawUpgrades.bulletPower, 0),
      startingSquad: clampNonNegativeInt(rawUpgrades.startingSquad, 0),
      warChest: clampNonNegativeInt(rawUpgrades.warChest, 0),
    },
    highScoreSquad: Math.max(1, clampNonNegativeInt(obj.highScoreSquad, 1)),
    bestEndlessDistance,
    settings: {
      muted: typeof rawSettings.muted === 'boolean' ? rawSettings.muted : defaults.settings.muted,
      haptics:
        typeof rawSettings.haptics === 'boolean' ? rawSettings.haptics : defaults.settings.haptics,
      skinTheme: sanitizedSkinTheme,
      skinDefaultV72Applied:
        typeof rawSettings.skinDefaultV72Applied === 'boolean'
          ? rawSettings.skinDefaultV72Applied
          : true,
      quality: sanitizedQuality,
    },
  };
}

export class SaveManager {
  private data: SaveDataV1;
  private dirty = false;

  constructor() {
    this.data = this.load();
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => this.flush());
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.flush();
        }
      });
    }
  }

  public getData(): SaveDataV1 {
    return this.data;
  }

  public load(): SaveDataV1 {
    try {
      const serialized = window.localStorage.getItem(SAVE_STORAGE_KEY);
      if (!serialized) {
        return createDefaultSaveData();
      }
      const parsed: unknown = JSON.parse(serialized);
      return sanitizeSaveData(parsed);
    } catch {
      return createDefaultSaveData();
    }
  }

  public save(nextData?: SaveDataV1): void {
    if (nextData) {
      this.data = sanitizeSaveData({
        ...nextData,
        settings: {
          ...nextData.settings,
          skinDefaultV72Applied: true,
        },
      });
    }
    this.dirty = false;
    try {
      window.localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore storage quota issues in restricted environments
    }
  }

  public flush(): void {
    if (this.dirty) {
      this.save();
    }
  }

  /**
   * Mutates in-memory save data cleanly without synchronous localStorage serialization on hot paths
   * (e.g., per-kill live coins). Caller flushes at wave end, pause, or run summary.
   */
  public updateDeferred(mutator: (draft: SaveDataV1) => void): SaveDataV1 {
    const clone: SaveDataV1 = {
      ...this.data,
      upgrades: { ...this.data.upgrades },
      settings: { ...this.data.settings, skinDefaultV72Applied: true },
    };
    mutator(clone);
    this.data = sanitizeSaveData(clone);
    this.dirty = true;
    return this.data;
  }

  public update(mutator: (draft: SaveDataV1) => void): SaveDataV1 {
    const clone: SaveDataV1 = {
      ...this.data,
      upgrades: { ...this.data.upgrades },
      settings: { ...this.data.settings, skinDefaultV72Applied: true },
    };
    mutator(clone);
    this.save(clone);
    return this.data;
  }

  public exportJson(): string {
    this.flush();
    return JSON.stringify(this.data, null, 2);
  }

  public reset(): SaveDataV1 {
    const fresh = createDefaultSaveData();
    this.save(fresh);
    return this.data;
  }
}
