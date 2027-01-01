import * as THREE from 'three';
import type {
  EnemyArchetypeId,
  SkinThemeId,
  SplitBarrelNodeDefinition,
  SplitCausewayDefinition,
  SplitLaneCount,
  SplitNodeReward,
  WeaponTierId,
} from '../core/types';
import {
  BRIDGE_PLAYABLE_HALF_WIDTH,
  computeSquadOuterRadius,
  evalSplitQueueOffsetZ,
  SOLDIER_SAFE_LIMIT_X,
  SPLIT_2LANE_DIVIDER_X,
  SPLIT_2LANE_HORDE_CENTER_X,
  SPLIT_2LANE_LEFT_CENTER_X,
  SPLIT_DIVIDER_BULLET_HALF_WIDTH,
  SPLIT_LEFT_DIVIDER_X,
  SPLIT_RIGHT_DIVIDER_X,
  SPLIT_QUEUE_VISIBLE_SLOTS,
} from '../math/formationMath';
import { getWeaponDisplaySpec } from '../math/weaponMath';
import {
  createStaticCoinBadgeTexture,
  createStaticWeaponBadgeTexture,
  EditableArcadeHpTexture,
  EditableGateTexture,
} from '../rendering/CanvasLabelCache';
import type { InstancedBatchRenderer } from '../rendering/InstancedBatchRenderer';
import { createGoldCoinPickupGroup } from '../rendering/ProceduralGeometries';
import {
  createShowcaseWeaponGroup,
  type ShowcaseWeaponRig,
} from '../rendering/WeaponRigFactory';
import type { EnemyProjectileSystem } from './EnemyProjectileSystem';
import type { EliminatedEnemyEvent } from './EnemyWave';
import { SHARED_GLOW_TEX } from './SupplyDrum';

// v8.8.0 3-Lane Center-Horde Split Causeway Layout around SPLIT_LEFT_DIVIDER_X (-2.04) & SPLIT_RIGHT_DIVIDER_X (+2.04):
// - Left Quick-Build Armory Lane:  [-6.12, -2.04] (4.08m wide) -> center -4.08
// - Center Walled Enemy River:     [-2.04, +2.04] (4.08m wide) -> center  0.00
// - Right Mega-Jackpot Vault Lane: [+2.04, +6.12] (4.08m wide) -> center +4.08
export const LEFT_LANE_CENTER_X = -4.08;
export const CENTER_HORDE_X = 0.0;
export const RIGHT_LANE_CENTER_X = CENTER_HORDE_X;
export const RIGHT_VAULT_CENTER_X = 4.08;

const VISIBLE_LEFT_SLOTS = SPLIT_QUEUE_VISIBLE_SLOTS;
const VISIBLE_RIGHT_SLOTS = 7;
const MAX_TIRE_LAYERS = 5;
const LEFT_2LANE_BARREL_HIT_HALF_WIDTH_X = 2.33;
const THREE_LANE_BARREL_HIT_HALF_WIDTH_X = 2.05;
const SIDE_GATE_PANEL_WIDTH = 3.24;
const SIDE_GATE_PANEL_HEIGHT = 1.72;
const MAX_CAUSEWAY_TROOPERS = 2600;
const MAX_SPLIT_BARRELS = 12;
const CELEBRATION_SPARK_COUNT = 14;
const SPLIT_CHARGER_TELEGRAPH_BASE_SEC = 0.56;
const SPLIT_QUEUE_ADVANCE_LOCK_SEC = 0.10;
const SPLIT_QUEUE_SLIDE_DECAY = 4.8;
const MAX_SPLIT_SLIDE_PICKUPS = 12;
const SLIDE_PICKUP_SPEED_Z = 5.6;
const SLIDE_PICKUP_LINGER_EXPIRE_SEC = 3.0;
const SLIDE_PICKUP_MAX_TOTAL_AGE_SEC = 8.0;
const SLIDE_PICKUP_CLAIM_PAD_X = 1.45;
const SLIDE_PICKUP_CLAIM_HALF_Z = 1.65;

export interface SplitSlidePickupClaim {
  readonly reward: SplitNodeReward;
  readonly x: number;
  readonly z: number;
  readonly isRightMegaVault: boolean;
}

export type SplitBarrelHitResult =
  | { readonly type: 'NONE' }
  | {
      readonly type: 'BARREL_HIT';
      readonly entityId: number;
      readonly hitX: number;
      readonly hitZ: number;
    }
  | {
      readonly type: 'NODE_CLEARED';
      readonly entityId: number;
      readonly worldX: number;
      readonly worldZ: number;
      readonly reward: SplitNodeReward;
      readonly isRightMegaVault?: boolean;
    };

const _missResult: SplitBarrelHitResult = { type: 'NONE' };

const GATE_OPACITY_CURVE = [1.0, 0.98, 0.94, 0.90, 0.84, 0.76, 0.64, 0.46, 0.24] as const;
const HP_OPACITY_CURVE = [1.0, 0.16, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] as const;
const BADGE_OPACITY_CURVE = [1.0, 0.98, 0.95, 0.92, 0.86, 0.78, 0.66, 0.48, 0.22] as const;
const BADGE_SCALE_CURVE = [1.0, 1.05, 1.10, 1.14, 1.14, 1.12, 1.06, 0.96, 0.86] as const;
const PEDESTAL_SCALE_CURVE = [1.0, 1.0, 1.02, 1.02, 1.0, 0.96, 0.90, 0.82, 0.74] as const;
const HALO_OPACITY_CURVE = [0.88, 0.78, 0.68, 0.58, 0.48, 0.38, 0.28, 0.18, 0.08] as const;
const BRIGHTNESS_CURVE = [1.0, 0.96, 0.92, 0.88, 0.84, 0.78, 0.72, 0.64, 0.56] as const;
const BAY_PAD_OPACITY_CURVE = [0.85, 0.62, 0.52, 0.44, 0.36, 0.28, 0.20, 0.14, 0.06] as const;
const BEACON_OPACITY_CURVE = [0.24, 0.22, 0.20, 0.18, 0.16, 0.13, 0.10, 0.07, 0.03] as const;

function evalQueueCurve(effSlot: number, values: readonly number[]): number {
  if (effSlot <= 0) return values[0];
  const maxIdx = values.length - 1;
  if (effSlot >= maxIdx) return values[maxIdx];
  const i0 = Math.floor(effSlot);
  const frac = effSlot - i0;
  return values[i0] + (values[i0 + 1] - values[i0]) * frac;
}

function createHeadlessTextureFallback(): THREE.Texture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

let _tireTreadTex: THREE.Texture | null = null;
function getTireTreadTexture(): THREE.Texture {
  if (_tireTreadTex) return _tireTreadTex;
  if (typeof document === 'undefined') {
    _tireTreadTex = createHeadlessTextureFallback();
    return _tireTreadTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#202630';
  ctx.fillRect(0, 0, 256, 128);

  // Chunky off-road rubber tire tread blocks for crisp cel readability
  for (let x = 0; x < 256; x += 32) {
    ctx.fillStyle = '#313a48';
    ctx.fillRect(x + 3, 10, 22, 42);
    ctx.fillRect(x + 11, 74, 22, 42);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(x + 3, 10, 22, 4);
    ctx.fillRect(x + 11, 74, 22, 4);
    ctx.fillStyle = '#0e1218';
    ctx.fillRect(x + 25, 0, 5, 128);
  }
  ctx.fillStyle = '#121720';
  ctx.fillRect(0, 56, 256, 14);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  _tireTreadTex = tex;
  return tex;
}

let _conveyorBeltTex: THREE.Texture | null = null;
function getConveyorBeltTexture(): THREE.Texture {
  if (_conveyorBeltTex) return _conveyorBeltTex;
  if (typeof document === 'undefined') {
    _conveyorBeltTex = createHeadlessTextureFallback();
    return _conveyorBeltTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#141c2c';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 64) {
    ctx.fillStyle = '#1a2539';
    ctx.fillRect(16, y + 4, 224, 52);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(16, y + 4, 224, 3);
    ctx.fillStyle = 'rgba(5, 8, 16, 0.65)';
    ctx.fillRect(16, y + 54, 224, 4);
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  for (let y = 12; y < 256; y += 32) {
    ctx.fillRect(6, y, 8, 14);
    ctx.fillRect(242, y, 8, 14);
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.44)';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const cy of [48, 176]) {
    ctx.beginPath();
    ctx.moveTo(74, cy - 18);
    ctx.lineTo(128, cy + 16);
    ctx.lineTo(182, cy - 18);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(92, cy - 34);
    ctx.lineTo(128, cy - 10);
    ctx.lineTo(164, cy - 34);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 22);
  tex.colorSpace = THREE.SRGBColorSpace;
  _conveyorBeltTex = tex;
  return tex;
}

let _bayPadTex: THREE.Texture | null = null;
function getBayPadTexture(): THREE.Texture {
  if (_bayPadTex) return _bayPadTex;
  if (typeof document === 'undefined') {
    _bayPadTex = createHeadlessTextureFallback();
    return _bayPadTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(14, 14, 228, 228);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'square';
  const c = 48;
  ctx.beginPath();
  ctx.moveTo(14, 14 + c);
  ctx.lineTo(14, 14);
  ctx.lineTo(14 + c, 14);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(242 - c, 14);
  ctx.lineTo(242, 14);
  ctx.lineTo(242, 14 + c);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(14, 242 - c);
  ctx.lineTo(14, 242);
  ctx.lineTo(14 + c, 242);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(242 - c, 242);
  ctx.lineTo(242, 242);
  ctx.lineTo(242, 242 - c);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(96, 108);
  ctx.lineTo(128, 136);
  ctx.lineTo(160, 108);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  _bayPadTex = tex;
  return tex;
}

let _milestoneBeamTex: THREE.Texture | null = null;
function getMilestoneBeamTexture(): THREE.Texture {
  if (_milestoneBeamTex) return _milestoneBeamTex;
  if (typeof document === 'undefined') {
    _milestoneBeamTex = createHeadlessTextureFallback();
    return _milestoneBeamTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
  grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.08)');
  grad.addColorStop(0.76, 'rgba(255, 255, 255, 0.26)');
  grad.addColorStop(0.95, 'rgba(255, 255, 255, 0.14)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  _milestoneBeamTex = tex;
  return tex;
}

interface SideQueueVisualSlot {
  readonly entityId: number;
  readonly isRightMegaVault: boolean;
  readonly group: THREE.Group;
  readonly tireStackPivot: THREE.Group;
  readonly tireLayers: THREE.Group[];
  readonly tireRubberMat: THREE.MeshStandardMaterial;
  readonly tireRimMat: THREE.MeshStandardMaterial;
  readonly hpTex: EditableArcadeHpTexture;
  readonly hpMat: THREE.MeshBasicMaterial;
  readonly hpMesh: THREE.Mesh;
  readonly gateArchGroup: THREE.Group;
  readonly gatePanel: THREE.Mesh;
  readonly gateMat: THREE.MeshBasicMaterial;
  readonly gateTex: EditableGateTexture;
  readonly bayPadMat: THREE.MeshBasicMaterial;
  readonly bayPadMesh: THREE.Mesh;
  readonly milestoneBeamMat: THREE.MeshBasicMaterial;
  readonly milestoneBeamMesh: THREE.Mesh;
  readonly rewardPedestalGroup: THREE.Group;
  readonly glowHaloMat: THREE.MeshBasicMaterial;
  readonly glowHaloMesh: THREE.Mesh;
  readonly coinGroup: THREE.Group;
  readonly coinBadgeMat: THREE.MeshBasicMaterial;
  readonly coinBadgeMesh: THREE.Mesh;
  readonly weaponRigsByTheme: Record<SkinThemeId, Partial<Record<WeaponTierId, ShowcaseWeaponRig>>>;
  boundNodeIndex: number;
  baseTireCount: number;
  flashTimer: number;
  flashCooldown: number;
}

interface SplitSlidePickupSlot {
  active: boolean;
  arrived: boolean;
  x: number;
  z: number;
  totalAge: number;
  lingerAge: number;
  spawnSeq: number;
  isRightMegaVault: boolean;
  reward: SplitNodeReward;
  readonly slotIndex: number;
  readonly group: THREE.Group;
  readonly bobPivot: THREE.Group;
  readonly groundRingMesh: THREE.Mesh;
  readonly groundRingMat: THREE.MeshBasicMaterial;
  readonly groundDiscMesh: THREE.Mesh;
  readonly groundDiscMat: THREE.MeshBasicMaterial;
  readonly beaconMesh: THREE.Mesh;
  readonly beaconMat: THREE.MeshBasicMaterial;
  readonly haloMesh: THREE.Mesh;
  readonly haloMat: THREE.MeshBasicMaterial;
  readonly gateCardMesh: THREE.Mesh;
  readonly gateCardMat: THREE.MeshBasicMaterial;
  readonly gateTex: EditableGateTexture;
  readonly coinGroup: THREE.Group;
  readonly badgeMesh: THREE.Mesh;
  readonly badgeMat: THREE.MeshBasicMaterial;
  readonly weaponRigsByTheme: Record<
    SkinThemeId,
    Partial<Record<WeaponTierId, ShowcaseWeaponRig>>
  >;
}

interface SharedPickupMeshes {
  readonly ringGeo: THREE.RingGeometry;
  readonly discGeo: THREE.CircleGeometry;
  readonly beaconGeo: THREE.CylinderGeometry;
  readonly haloGeo: THREE.PlaneGeometry;
  readonly gateCardGeo: THREE.PlaneGeometry;
  readonly badgeGeo: THREE.PlaneGeometry;
  readonly beamTex: THREE.Texture;
}

interface SharedQueueMeshes {
  readonly tireTreadTex: THREE.Texture;
  readonly tireGeo: THREE.CylinderGeometry;
  readonly tireOutlineGeo: THREE.CylinderGeometry;
  readonly hubGeo: THREE.CylinderGeometry;
  readonly outlineMat: THREE.MeshBasicMaterial;
  readonly postGeo: THREE.CylinderGeometry;
  readonly postOutlineGeo: THREE.CylinderGeometry;
  readonly capGeo: THREE.OctahedronGeometry;
  readonly capOutlineGeo: THREE.OctahedronGeometry;
  readonly shadowGeo: THREE.CircleGeometry;
  readonly shadowMat: THREE.MeshBasicMaterial;
  readonly bayPadTex: THREE.Texture;
  readonly bayPadGeo: THREE.PlaneGeometry;
  readonly beamTex: THREE.Texture;
  readonly beamGeo: THREE.CylinderGeometry;
  readonly badgeGeo: THREE.PlaneGeometry;
  readonly coinBadgeGeo: THREE.PlaneGeometry;
}

export class SplitCausewayController {
  public readonly root = new THREE.Group();
  public active = false;
  public retractedForBoss = false;
  public sectorBaseZ = 0;
  public dividerTipZ = -7.4;
  public siegeDistance = 0;
  public siegeColumnSpan = 340;
  public marchSpeed = 2.45;
  public marchPhase = 0;
  public lastStepFiredBolt = false;
  public lastStepStartedCharge = false;

  // Left Quick-Build Armory Queue state
  public queueCursor = 0;
  public queueTotal = 0;
  public frontBarrelMaxHp = 15;
  public frontBarrelHp = 15;

  // Right Mega-Jackpot Vault Queue state
  public rightQueueCursor = 0;
  public rightQueueTotal = 0;
  public frontRightBarrelMaxHp = 800;
  public frontRightBarrelHp = 800;

  // Center-Lane Walled Enemy River Battalion SoA (zero per-frame allocations)
  public readonly unitCountCap = MAX_CAUSEWAY_TROOPERS;
  public totalTroopers = 0;
  public rightAliveCount = 0;
  public readonly unitAlive = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitRank = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitIsShooter = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitIsCharger = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitArchetype = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitPalette = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitIsGolden = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitScale = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  /** 0 = idle, 1 = telegraphing shot/charge, 2 = rushing forward */
  public readonly unitChargeState = new Uint8Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitChargeTimer = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitX = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitZ = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitPrevX = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitPrevZ = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitSpeedMul = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitHp = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitMaxHp = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitHitFlash = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitHitSlowTimer = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitCoins = new Float32Array(MAX_CAUSEWAY_TROOPERS);

  // Zero-GC 2.0m Z-bucket spatial grid for O(local) bullet hit queries across 1,000+ troopers
  private readonly zBucketHead = new Int16Array(96);
  private readonly zBucketNext = new Int16Array(MAX_CAUSEWAY_TROOPERS);
  private zBucketMinZ = 0;
  private zBucketReady = false;
  private prevMarchPhase = 0;

  // Periodic explosive barrels inside Center-Corridor enemy echelons
  public barrelCount = 0;
  public readonly barrelAlive = new Uint8Array(MAX_SPLIT_BARRELS);
  public readonly barrelX = new Float32Array(MAX_SPLIT_BARRELS);
  public readonly barrelZ = new Float32Array(MAX_SPLIT_BARRELS);
  public readonly barrelHp = new Float32Array(MAX_SPLIT_BARRELS);
  public readonly barrelMaxHp = new Float32Array(MAX_SPLIT_BARRELS);
  public readonly barrelHitFlash = new Float32Array(MAX_SPLIT_BARRELS);
  public lastDetonatedBarrelX = 0;
  public lastDetonatedBarrelZ = 0;

  public lastKillCount = 0;
  public readonly lastKills: EliminatedEnemyEvent[] = Array.from({ length: 28 }, () => ({
    x: 0,
    z: 0,
    isHeavy: false,
    stoppedCharger: false,
    isGolden: false,
    coinReward: 0,
  }));
  public readonly lastKill = {
    x: 0,
    z: 0,
    isHeavy: false,
    stoppedCharger: false,
    isGolden: false,
    coinReward: 0,
  };

  private skinTheme: SkinThemeId = 'TACTICAL';
  private readonly leftPylonMat: THREE.MeshStandardMaterial;
  private readonly rightGoldPylonMat: THREE.MeshStandardMaterial;
  private readonly leftConveyorGroup = new THREE.Group();
  private readonly rightConveyorGroup = new THREE.Group();
  private readonly conveyorBeltTex: THREE.Texture;
  private readonly leftConveyorBeltMat: THREE.MeshBasicMaterial;
  private readonly leftConveyorTrimMat: THREE.MeshBasicMaterial;
  private readonly rightConveyorBeltMat: THREE.MeshBasicMaterial;
  private readonly rightConveyorTrimMat: THREE.MeshBasicMaterial;

  private queueDefs: ReadonlyArray<SplitBarrelNodeDefinition> = [];
  private rightQueueDefs: ReadonlyArray<SplitBarrelNodeDefinition> = [];
  private readonly visualSlots: SideQueueVisualSlot[] = [];
  private readonly rightVisualSlots: SideQueueVisualSlot[] = [];

  private _laneCount: SplitLaneCount = 3;
  private _leftDividerX = SPLIT_LEFT_DIVIDER_X;
  private _rightDividerX: number | null = SPLIT_RIGHT_DIVIDER_X;
  private _leftLaneCenterX = LEFT_LANE_CENTER_X;
  private _hordeCenterX = CENTER_HORDE_X;
  private _hordeMinX = SPLIT_LEFT_DIVIDER_X + 0.52;
  private _hordeMaxX = SPLIT_RIGHT_DIVIDER_X - 0.52;
  private _bruteMinX = -1.08;
  private _bruteMaxX = 1.08;
  private leftBarrelHitHalfWidthX = THREE_LANE_BARREL_HIT_HALF_WIDTH_X;
  private lastSquadZ = 0;

  private slideProgress = 0;
  private advanceLockTimer = 0;
  private rightSlideProgress = 0;
  private rightAdvanceLockTimer = 0;
  private spinClock = 0;
  private queueSinkY = 0;
  private chargerCooldown = 1.9;

  // Zero-GC pooled physical slide-out rewards
  private readonly slidePickupSlots: SplitSlidePickupSlot[] = [];
  private readonly slidePickupTickMask = new Uint8Array(MAX_SPLIT_SLIDE_PICKUPS);
  private slidePickupClock = 0;
  private slidePickupSpawnSeq = 0;

  // Golden Squad Celebration Ring + Rising Starburst (triggered on tire stack + gate break!)
  private readonly celebrationGroup = new THREE.Group();
  private readonly celebrationOuterRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationInnerRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationGlowDiscMat: THREE.MeshBasicMaterial;
  private readonly celebrationSparks: THREE.Mesh[] = [];
  private readonly celebrationSparkMat: THREE.MeshBasicMaterial;
  private celebrationTimer = 0;

  public get laneCount(): SplitLaneCount {
    return this._laneCount;
  }

  public get leftDividerX(): number {
    return this._leftDividerX;
  }

  public get rightDividerX(): number | null {
    return this._rightDividerX;
  }

  public get leftLaneCenterX(): number {
    return this._leftLaneCenterX;
  }

  public get hordeCenterX(): number {
    return this._hordeCenterX;
  }

  public get hordeMinX(): number {
    return this._hordeMinX;
  }

  public get hordeMaxX(): number {
    return this._hordeMaxX;
  }

  public get bruteMinX(): number {
    return this._bruteMinX;
  }

  public get bruteMaxX(): number {
    return this._bruteMaxX;
  }

  public get activeSlidePickupCount(): number {
    let count = 0;
    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      if (this.slidePickupSlots[i].active) {
        count++;
      }
    }
    return count;
  }

  constructor() {
    this.leftPylonMat = new THREE.MeshStandardMaterial({
      color: 0x18f2c8,
      emissive: 0x065448,
      roughness: 0.28,
      metalness: 0.34,
    });
    this.rightGoldPylonMat = new THREE.MeshStandardMaterial({
      color: 0xffd244,
      emissive: 0x6b4808,
      roughness: 0.24,
      metalness: 0.52,
    });

    // Dual Motorized Side Conveyors (Left Quick-Build Armory | Right Mega-Jackpot Gold Vault)
    this.conveyorBeltTex = getConveyorBeltTexture();
    this.leftConveyorBeltMat = new THREE.MeshBasicMaterial({
      map: this.conveyorBeltTex,
      color: 0x22e4cc,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.leftConveyorTrimMat = new THREE.MeshBasicMaterial({
      color: 0x20f4d8,
    });
    this.rightConveyorBeltMat = new THREE.MeshBasicMaterial({
      map: this.conveyorBeltTex,
      color: 0xffb830,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });
    this.rightConveyorTrimMat = new THREE.MeshBasicMaterial({
      color: 0xffd44d,
    });

    const railBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1d2a3d,
      roughness: 0.42,
      metalness: 0.52,
    });
    const conveyorBeltGeo = new THREE.PlaneGeometry(3.46, 108);
    const sideRailGeo = new THREE.BoxGeometry(0.12, 0.09, 108);
    const trimRailGeo = new THREE.BoxGeometry(0.05, 0.038, 108);

    const buildConveyorTrack = (
      targetGroup: THREE.Group,
      beltMat: THREE.MeshBasicMaterial,
      trimMat: THREE.MeshBasicMaterial
    ): void => {
      const beltMesh = new THREE.Mesh(conveyorBeltGeo, beltMat);
      beltMesh.rotation.x = -Math.PI / 2;
      beltMesh.position.set(0, 0.018, 0);
      targetGroup.add(beltMesh);

      for (const sign of [-1, 1] as const) {
        const rail = new THREE.Mesh(sideRailGeo, railBodyMat);
        rail.position.set(sign * 1.76, 0.045, 0);
        const trim = new THREE.Mesh(trimRailGeo, trimMat);
        trim.position.set(sign * 1.67, 0.10, 0);
        targetGroup.add(rail, trim);
      }
      targetGroup.visible = false;
      this.root.add(targetGroup);
    };

    buildConveyorTrack(this.leftConveyorGroup, this.leftConveyorBeltMat, this.leftConveyorTrimMat);
    buildConveyorTrack(
      this.rightConveyorGroup,
      this.rightConveyorBeltMat,
      this.rightConveyorTrimMat
    );

    const shared: SharedQueueMeshes = {
      tireTreadTex: getTireTreadTexture(),
      tireGeo: new THREE.CylinderGeometry(1.02, 1.08, 0.40, 6),
      tireOutlineGeo: new THREE.CylinderGeometry(1.07, 1.13, 0.44, 6),
      hubGeo: new THREE.CylinderGeometry(0.62, 0.62, 0.44, 6),
      outlineMat: new THREE.MeshBasicMaterial({
        color: 0x070c14,
        side: THREE.BackSide,
      }),
      postGeo: new THREE.CylinderGeometry(0.115, 0.155, 3.05, 6),
      postOutlineGeo: new THREE.CylinderGeometry(0.16, 0.20, 3.11, 6),
      capGeo: new THREE.OctahedronGeometry(0.16, 0),
      capOutlineGeo: new THREE.OctahedronGeometry(0.205, 0),
      shadowGeo: new THREE.CircleGeometry(1.48, 12),
      shadowMat: new THREE.MeshBasicMaterial({
        color: 0x05080d,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      }),
      bayPadTex: getBayPadTexture(),
      bayPadGeo: new THREE.PlaneGeometry(3.36, 3.80),
      beamTex: getMilestoneBeamTexture(),
      beamGeo: new THREE.CylinderGeometry(0.74, 1.18, 3.85, 12, 1, true),
      badgeGeo: new THREE.PlaneGeometry(2.38, 0.70),
      coinBadgeGeo: new THREE.PlaneGeometry(2.22, 0.64),
    };

    for (let s = 0; s < VISIBLE_LEFT_SLOTS; s++) {
      this.visualSlots.push(
        this.createQueueVisualSlot(s, LEFT_LANE_CENTER_X, 620 + s, false, shared)
      );
    }
    for (let s = 0; s < VISIBLE_RIGHT_SLOTS; s++) {
      this.rightVisualSlots.push(
        this.createQueueVisualSlot(s, RIGHT_VAULT_CENTER_X, 660 + s, true, shared)
      );
    }

    // --- GOLDEN SQUAD CELEBRATION RING + RISING STARBURST ---
    this.celebrationGlowDiscMat = new THREE.MeshBasicMaterial({
      color: 0xffd24a,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(2.35, 32),
      this.celebrationGlowDiscMat
    );
    glowDisc.rotation.x = -Math.PI / 2;
    glowDisc.position.y = 0.045;
    this.celebrationGroup.add(glowDisc);

    this.celebrationOuterRingMat = new THREE.MeshBasicMaterial({
      color: 0xffe678,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(2.05, 2.48, 36),
      this.celebrationOuterRingMat
    );
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.055;
    this.celebrationGroup.add(outerRing);

    this.celebrationInnerRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(1.42, 1.66, 32),
      this.celebrationInnerRingMat
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.062;
    this.celebrationGroup.add(innerRing);

    this.celebrationSparkMat = new THREE.MeshBasicMaterial({
      color: 0xfff099,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sparkGeo = new THREE.OctahedronGeometry(0.14, 0);
    for (let k = 0; k < CELEBRATION_SPARK_COUNT; k++) {
      const spark = new THREE.Mesh(sparkGeo, this.celebrationSparkMat);
      this.celebrationSparks.push(spark);
      this.celebrationGroup.add(spark);
    }

    // --- PRE-ALLOCATED ZERO-GC PHYSICAL SLIDE-OUT REWARD POOL (CAPACITY 12) ---
    const sharedPickup: SharedPickupMeshes = {
      ringGeo: new THREE.RingGeometry(1.05, 1.38, 24),
      discGeo: new THREE.CircleGeometry(1.12, 24),
      beaconGeo: new THREE.CylinderGeometry(0.46, 0.78, 2.25, 12, 1, true),
      haloGeo: new THREE.PlaneGeometry(2.15, 2.15),
      gateCardGeo: new THREE.PlaneGeometry(2.36, 1.18),
      badgeGeo: new THREE.PlaneGeometry(2.05, 0.58),
      beamTex: shared.beamTex,
    };
    for (let p = 0; p < MAX_SPLIT_SLIDE_PICKUPS; p++) {
      this.slidePickupSlots.push(this.createSlidePickupSlot(p, sharedPickup));
    }

    this.celebrationGroup.visible = false;
    this.root.add(this.celebrationGroup);
    this.root.visible = false;
  }

  private createQueueVisualSlot(
    s: number,
    laneX: number,
    entityId: number,
    isRightMegaVault: boolean,
    shared: SharedQueueMeshes
  ): SideQueueVisualSlot {
    const totalSlots = isRightMegaVault ? VISIBLE_RIGHT_SLOTS : VISIBLE_LEFT_SLOTS;
    const group = new THREE.Group();
    group.position.set(laneX, 0, -evalSplitQueueOffsetZ(s));

    const shadow = new THREE.Mesh(shared.shadowGeo, shared.shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, 0.022, 0.06);
    group.add(shadow);

    const bayPadMat = new THREE.MeshBasicMaterial({
      map: shared.bayPadTex,
      color: isRightMegaVault ? 0xffcf48 : 0x24f0d4,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const bayPadMesh = new THREE.Mesh(shared.bayPadGeo, bayPadMat);
    bayPadMesh.rotation.x = -Math.PI / 2;
    bayPadMesh.position.set(0, 0.025, -0.35);
    group.add(bayPadMesh);

    const milestoneBeamMat = new THREE.MeshBasicMaterial({
      map: shared.beamTex,
      color: 0xffcf48,
      transparent: true,
      opacity: 0.20,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const milestoneBeamMesh = new THREE.Mesh(shared.beamGeo, milestoneBeamMat);
    milestoneBeamMesh.position.set(0, 1.94, -1.65);
    milestoneBeamMesh.visible = false;
    group.add(milestoneBeamMesh);

    // 5-Layer Cel-Shaded Stacked Hex Blast-Armor Cassettes (shrinks tier-by-tier as HP drops!)
    const tireStackPivot = new THREE.Group();
    const tireRubberMat = new THREE.MeshStandardMaterial({
      color: 0x455264,
      map: shared.tireTreadTex,
      roughness: 0.42,
      metalness: 0.48,
      emissive: 0x000000,
    });
    const tireRimMat = new THREE.MeshStandardMaterial({
      color: isRightMegaVault ? 0xffcb3e : 0x6ceef0,
      roughness: 0.28,
      metalness: 0.56,
      emissive: 0x000000,
    });

    const tireLayers: THREE.Group[] = [];
    for (let layer = 0; layer < MAX_TIRE_LAYERS; layer++) {
      const layerGroup = new THREE.Group();
      layerGroup.position.set(0, 0.24 + layer * 0.42, 0);
      layerGroup.rotation.y = layer * (Math.PI / 6);

      const tireMesh = new THREE.Mesh(shared.tireGeo, tireRubberMat);
      layerGroup.add(tireMesh);

      const tireOutline = new THREE.Mesh(shared.tireOutlineGeo, shared.outlineMat);
      layerGroup.add(tireOutline);

      const hubMesh = new THREE.Mesh(shared.hubGeo, tireRimMat);
      layerGroup.add(hubMesh);

      tireStackPivot.add(layerGroup);
      tireLayers.push(layerGroup);
    }
    group.add(tireStackPivot);

    // Compact Dark-Glass Arcade HP Plaque on the tire stack front face
    const hpTex = new EditableArcadeHpTexture();
    const hpMat = new THREE.MeshBasicMaterial({
      map: hpTex.texture,
      transparent: true,
      depthWrite: false,
    });
    const hpMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.14, 1.06), hpMat);
    hpMesh.position.set(0, 0.92, 1.24);
    hpMesh.renderOrder = (totalSlots - s) * 2 + 1;
    group.add(hpMesh);

    // Sleek Side-Lane Holo-Gate Arch tucked tightly behind the tire stack (`z = -1.68`)
    const gateArchGroup = new THREE.Group();
    gateArchGroup.position.set(0, 0, -1.68);
    const activePylonMat = isRightMegaVault ? this.rightGoldPylonMat : this.leftPylonMat;

    for (const px of [-SIDE_GATE_PANEL_WIDTH * 0.5 - 0.04, SIDE_GATE_PANEL_WIDTH * 0.5 + 0.04]) {
      const post = new THREE.Mesh(shared.postGeo, activePylonMat);
      post.position.set(px, 1.52, 0);
      const postOutline = new THREE.Mesh(shared.postOutlineGeo, shared.outlineMat);
      postOutline.position.set(px, 1.52, 0);
      const cap = new THREE.Mesh(shared.capGeo, activePylonMat);
      cap.position.set(px, 3.10, 0);
      const capOutline = new THREE.Mesh(shared.capOutlineGeo, shared.outlineMat);
      capOutline.position.set(px, 3.10, 0);
      gateArchGroup.add(post, postOutline, cap, capOutline);
    }

    const gateTex = new EditableGateTexture(false);
    const gateMat = new THREE.MeshBasicMaterial({
      map: gateTex.texture,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const gatePanel = new THREE.Mesh(
      new THREE.PlaneGeometry(SIDE_GATE_PANEL_WIDTH, SIDE_GATE_PANEL_HEIGHT),
      gateMat
    );
    gatePanel.position.set(0, 2.24, 0);
    gatePanel.renderOrder = (totalSlots - s) * 2;
    gateArchGroup.add(gatePanel);
    group.add(gateArchGroup);

    // Paired 3D Weapon / Coin Pedestal behind tire stack (`z = -1.55`)
    const rewardPedestalGroup = new THREE.Group();
    rewardPedestalGroup.position.set(0, 2.66, -1.55);

    const glowHaloMat = new THREE.MeshBasicMaterial({
      map: SHARED_GLOW_TEX,
      color: 0xffdf66,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const glowHaloMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.15, 2.15), glowHaloMat);
    glowHaloMesh.position.set(0, 0.06, -0.16);
    rewardPedestalGroup.add(glowHaloMesh);

    const coinGroup = createGoldCoinPickupGroup();
    coinGroup.scale.setScalar(1.18);
    rewardPedestalGroup.add(coinGroup);

    const coinBadgeMat = new THREE.MeshBasicMaterial({
      map: createStaticCoinBadgeTexture(80, this.skinTheme),
      transparent: true,
      depthWrite: false,
    });
    const coinBadgeMesh = new THREE.Mesh(shared.coinBadgeGeo, coinBadgeMat);
    coinBadgeMesh.position.set(0, 0.94, 0.12);
    coinBadgeMesh.renderOrder = (totalSlots - s) * 2;
    coinBadgeMesh.visible = false;
    rewardPedestalGroup.add(coinBadgeMesh);

    const weaponRigsByTheme: Record<
      SkinThemeId,
      Partial<Record<WeaponTierId, ShowcaseWeaponRig>>
    > = {
      TACTICAL: {},
      UNICORN: {},
    };

    group.add(rewardPedestalGroup);
    group.visible = false;
    this.root.add(group);

    return {
      entityId,
      isRightMegaVault,
      group,
      tireStackPivot,
      tireLayers,
      tireRubberMat,
      tireRimMat,
      hpTex,
      hpMat,
      hpMesh,
      gateArchGroup,
      gatePanel,
      gateMat,
      gateTex,
      bayPadMat,
      bayPadMesh,
      milestoneBeamMat,
      milestoneBeamMesh,
      rewardPedestalGroup,
      glowHaloMat,
      glowHaloMesh,
      coinGroup,
      coinBadgeMat,
      coinBadgeMesh,
      weaponRigsByTheme,
      boundNodeIndex: -1,
      baseTireCount: isRightMegaVault ? 5 : 3,
      flashTimer: 0,
      flashCooldown: 0,
    };
  }

  private ensureSlotWeaponRig(
    slot: SideQueueVisualSlot,
    theme: SkinThemeId,
    tier: WeaponTierId
  ): ShowcaseWeaponRig {
    const existing = slot.weaponRigsByTheme[theme][tier];
    if (existing) {
      return existing;
    }
    const rig = createShowcaseWeaponGroup(tier, theme);
    rig.root.scale.setScalar(1.66);
    rig.root.rotation.z = 0.14;
    rig.root.visible = false;
    slot.rewardPedestalGroup.add(rig.root);
    slot.weaponRigsByTheme[theme][tier] = rig;
    return rig;
  }

  private updateTireLayerVisibility(slot: SideQueueVisualSlot, hp: number, maxHp: number): void {
    const ratio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
    const visibleTires =
      hp <= 0 ? 0 : Math.max(1, Math.min(slot.baseTireCount, Math.ceil(ratio * slot.baseTireCount)));
    for (let i = 0; i < MAX_TIRE_LAYERS; i++) {
      slot.tireLayers[i].visible = i < visibleTires;
    }
    slot.hpMesh.position.y = 0.56 + Math.max(0, visibleTires - 1) * 0.24;
  }

  private createSlidePickupSlot(
    slotIndex: number,
    shared: SharedPickupMeshes
  ): SplitSlidePickupSlot {
    const group = new THREE.Group();

    const groundDiscMat = new THREE.MeshBasicMaterial({
      color: 0x18f2c8,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const groundDiscMesh = new THREE.Mesh(shared.discGeo, groundDiscMat);
    groundDiscMesh.rotation.x = -Math.PI / 2;
    groundDiscMesh.position.y = 0.042;
    group.add(groundDiscMesh);

    const groundRingMat = new THREE.MeshBasicMaterial({
      color: 0xffd244,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const groundRingMesh = new THREE.Mesh(shared.ringGeo, groundRingMat);
    groundRingMesh.rotation.x = -Math.PI / 2;
    groundRingMesh.position.y = 0.058;
    group.add(groundRingMesh);

    const beaconMat = new THREE.MeshBasicMaterial({
      map: shared.beamTex,
      color: 0xffd244,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beaconMesh = new THREE.Mesh(shared.beaconGeo, beaconMat);
    beaconMesh.position.y = 1.12;
    group.add(beaconMesh);

    const bobPivot = new THREE.Group();
    bobPivot.position.y = 1.24;
    group.add(bobPivot);

    const haloMat = new THREE.MeshBasicMaterial({
      map: SHARED_GLOW_TEX,
      color: 0xffdf66,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const haloMesh = new THREE.Mesh(shared.haloGeo, haloMat);
    haloMesh.position.set(0, 0, -0.14);
    bobPivot.add(haloMesh);

    const gateTex = new EditableGateTexture(false);
    const gateCardMat = new THREE.MeshBasicMaterial({
      map: gateTex.texture,
      transparent: true,
      opacity: 1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const gateCardMesh = new THREE.Mesh(shared.gateCardGeo, gateCardMat);
    gateCardMesh.renderOrder = 22 + slotIndex;
    gateCardMesh.visible = false;
    bobPivot.add(gateCardMesh);

    const coinGroup = createGoldCoinPickupGroup();
    coinGroup.scale.setScalar(1.06);
    coinGroup.visible = false;
    bobPivot.add(coinGroup);

    const badgeMat = new THREE.MeshBasicMaterial({
      map: createStaticCoinBadgeTexture(50, this.skinTheme),
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const badgeMesh = new THREE.Mesh(shared.badgeGeo, badgeMat);
    badgeMesh.position.set(0, 0.88, 0.14);
    badgeMesh.renderOrder = 23 + slotIndex;
    badgeMesh.visible = false;
    bobPivot.add(badgeMesh);

    const weaponRigsByTheme: Record<
      SkinThemeId,
      Partial<Record<WeaponTierId, ShowcaseWeaponRig>>
    > = {
      TACTICAL: {},
      UNICORN: {},
    };

    group.visible = false;
    this.root.add(group);

    return {
      active: false,
      arrived: false,
      x: 0,
      z: 0,
      totalAge: 0,
      lingerAge: 0,
      spawnSeq: 0,
      isRightMegaVault: false,
      reward: { kind: 'COINS', coins: 50 },
      slotIndex,
      group,
      bobPivot,
      groundRingMesh,
      groundRingMat,
      groundDiscMesh,
      groundDiscMat,
      beaconMesh,
      beaconMat,
      haloMesh,
      haloMat,
      gateCardMesh,
      gateCardMat,
      gateTex,
      coinGroup,
      badgeMesh,
      badgeMat,
      weaponRigsByTheme,
    };
  }

  private ensurePickupWeaponRig(
    slot: SplitSlidePickupSlot,
    theme: SkinThemeId,
    tier: WeaponTierId
  ): ShowcaseWeaponRig {
    const existing = slot.weaponRigsByTheme[theme][tier];
    if (existing) {
      return existing;
    }
    const rig = createShowcaseWeaponGroup(tier, theme);
    rig.root.scale.setScalar(1.45);
    rig.root.rotation.z = 0.14;
    rig.root.visible = false;
    slot.bobPivot.add(rig.root);
    slot.weaponRigsByTheme[theme][tier] = rig;
    return rig;
  }

  private syncSlidePickupVisual(slot: SplitSlidePickupSlot): void {
    const isUnicorn = this.skinTheme === 'UNICORN';
    const reward = slot.reward;

    slot.group.scale.setScalar(1);
    slot.groundDiscMat.opacity = 0.28;
    slot.groundRingMat.opacity = 0.90;
    slot.beaconMat.opacity = 0.34;
    slot.haloMat.opacity = 0.85;
    slot.gateCardMat.opacity = 1.0;
    slot.badgeMat.opacity = 1.0;

    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        const rig = slot.weaponRigsByTheme[theme][t];
        if (rig) {
          rig.root.visible = false;
        }
      }
    }

    if (reward.kind === 'GATE') {
      const isJackpot = slot.isRightMegaVault || reward.operator === 'MUL';
      const accentHex = isJackpot ? 0xffd244 : isUnicorn ? 0xff66cc : 0x18f2c8;
      slot.groundDiscMat.color.setHex(accentHex);
      slot.groundRingMat.color.setHex(accentHex);
      slot.beaconMat.color.setHex(accentHex);
      slot.haloMat.color.setHex(accentHex);
      slot.gateCardMesh.visible = true;
      slot.coinGroup.visible = false;
      slot.badgeMesh.visible = false;
      slot.gateTex.redrawIfDirty(
        reward.operator,
        reward.value,
        true,
        0,
        0,
        2.36,
        0,
        isJackpot ? 'JACKPOT' : 'DEFAULT'
      );
    } else if (reward.kind === 'WEAPON') {
      const spec = getWeaponDisplaySpec(reward.weaponTier, this.skinTheme);
      const accentHex = slot.isRightMegaVault ? 0xffd244 : spec.colorHex;
      slot.groundDiscMat.color.setHex(accentHex);
      slot.groundRingMat.color.setHex(accentHex);
      slot.beaconMat.color.setHex(spec.colorHex);
      slot.haloMat.color.setHex(spec.colorHex);
      slot.gateCardMesh.visible = false;
      slot.coinGroup.visible = false;
      slot.badgeMesh.visible = true;
      slot.badgeMat.map = createStaticWeaponBadgeTexture(reward.weaponTier, this.skinTheme);
      slot.badgeMat.needsUpdate = true;
      const rig = this.ensurePickupWeaponRig(slot, this.skinTheme, reward.weaponTier);
      rig.root.visible = true;
    } else {
      slot.groundDiscMat.color.setHex(0xffd244);
      slot.groundRingMat.color.setHex(0xffdf66);
      slot.beaconMat.color.setHex(0xffcf48);
      slot.haloMat.color.setHex(0xffdf66);
      slot.gateCardMesh.visible = false;
      slot.coinGroup.visible = true;
      slot.badgeMesh.visible = true;
      slot.badgeMat.map = createStaticCoinBadgeTexture(reward.coins, this.skinTheme);
      slot.badgeMat.needsUpdate = true;
    }
  }

  public spawnSlideOutReward(
    laneX: number,
    startZ: number,
    reward: SplitNodeReward,
    isRightMegaVault: boolean
  ): void {
    if (!Number.isFinite(laneX) || !Number.isFinite(startZ)) {
      return;
    }
    let chosen: SplitSlidePickupSlot | null = null;
    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      if (!this.slidePickupSlots[i].active) {
        chosen = this.slidePickupSlots[i];
        break;
      }
    }
    if (!chosen) {
      let oldestIdx = 0;
      for (let i = 1; i < this.slidePickupSlots.length; i++) {
        const cur = this.slidePickupSlots[i];
        const best = this.slidePickupSlots[oldestIdx];
        if (
          cur.totalAge > best.totalAge ||
          (cur.totalAge === best.totalAge &&
            (cur.lingerAge > best.lingerAge ||
              (cur.lingerAge === best.lingerAge && cur.spawnSeq < best.spawnSeq)))
        ) {
          oldestIdx = i;
        }
      }
      chosen = this.slidePickupSlots[oldestIdx];
    }

    chosen.active = true;
    chosen.arrived = false;
    chosen.x = laneX;
    chosen.z = startZ;
    chosen.totalAge = 0;
    chosen.lingerAge = 0;
    chosen.spawnSeq = ++this.slidePickupSpawnSeq;
    chosen.isRightMegaVault = isRightMegaVault;
    chosen.reward = reward;
    this.slidePickupTickMask[chosen.slotIndex] = 0;
    this.syncSlidePickupVisual(chosen);
    chosen.group.position.set(chosen.x, 0, chosen.z + chosen.slotIndex * 0.004);
    chosen.group.visible = true;
  }

  public updateSlidePickups(
    dt: number,
    squadX: number,
    squadZ: number,
    squadHalfW: number,
    onClaim: (claim: SplitSlidePickupClaim) => void
  ): void {
    if (!Number.isFinite(dt) || dt < 0 || !Number.isFinite(squadX) || !Number.isFinite(squadZ)) {
      return;
    }
    this.slidePickupClock += dt * 3.0;
    const safeHalfW = Number.isFinite(squadHalfW) ? Math.max(0, squadHalfW) : 0;

    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      this.slidePickupTickMask[i] = this.slidePickupSlots[i].active ? 1 : 0;
    }

    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      const slot = this.slidePickupSlots[i];
      if (this.slidePickupTickMask[i] === 0 || !slot.active) {
        continue;
      }

      slot.totalAge += dt;
      if (!slot.arrived) {
        const dz = squadZ - slot.z;
        const step = SLIDE_PICKUP_SPEED_Z * dt;
        if (Math.abs(dz) <= step + 0.02) {
          slot.z = squadZ;
          slot.arrived = true;
        } else {
          slot.z += Math.sign(dz) * step;
        }
      } else {
        slot.z = squadZ;
        slot.lingerAge += dt;
      }

      const inClaimZone =
        Math.abs(squadX - slot.x) <= safeHalfW + SLIDE_PICKUP_CLAIM_PAD_X &&
        Math.abs(slot.z - squadZ) <= SLIDE_PICKUP_CLAIM_HALF_Z;

      if (inClaimZone) {
        const claim: SplitSlidePickupClaim = {
          reward: slot.reward,
          x: slot.x,
          z: slot.z,
          isRightMegaVault: slot.isRightMegaVault,
        };
        slot.active = false;
        slot.group.visible = false;
        this.triggerSquadCelebration(squadX, squadZ);
        onClaim(claim);
        continue;
      }

      if (
        slot.lingerAge >= SLIDE_PICKUP_LINGER_EXPIRE_SEC ||
        slot.totalAge >= SLIDE_PICKUP_MAX_TOTAL_AGE_SEC
      ) {
        slot.active = false;
        slot.group.visible = false;
        continue;
      }

      slot.group.position.set(slot.x, 0, slot.z + slot.slotIndex * 0.004);
      const phase = this.slidePickupClock + slot.slotIndex * 0.85;
      slot.bobPivot.position.y = 1.24 + Math.sin(phase * 1.4) * 0.14;
      slot.groundRingMesh.rotation.z = phase * 0.55;
      slot.haloMesh.rotation.z = -phase * 0.45;
      if (slot.coinGroup.visible) {
        slot.coinGroup.rotation.y = phase * 1.15;
      } else if (slot.reward.kind === 'WEAPON') {
        const rig = slot.weaponRigsByTheme[this.skinTheme][slot.reward.weaponTier];
        if (rig && rig.root.visible) {
          rig.root.rotation.y = Math.sin(phase * 0.9) * 0.34;
          if (rig.spinCluster) {
            rig.spinCluster.rotation.x += dt * 12;
          }
        }
      }

      if (slot.arrived && slot.lingerAge > 2.15) {
        const blink = 0.42 + 0.58 * Math.abs(Math.sin(slot.lingerAge * 16));
        slot.group.scale.setScalar(0.92 + 0.08 * blink);
        slot.groundRingMat.opacity = 0.90 * blink;
        slot.groundDiscMat.opacity = 0.28 * blink;
        slot.beaconMat.opacity = 0.34 * blink;
        slot.haloMat.opacity = 0.85 * blink;
        slot.gateCardMat.opacity = blink;
        slot.badgeMat.opacity = blink;
      } else {
        slot.group.scale.setScalar(1);
        slot.groundRingMat.opacity = 0.90;
        slot.groundDiscMat.opacity = 0.28;
        slot.beaconMat.opacity = 0.34;
        slot.haloMat.opacity = 0.85;
        slot.gateCardMat.opacity = 1.0;
        slot.badgeMat.opacity = 1.0;
      }
    }
  }

  public clearSlidePickups(): void {
    this.slidePickupTickMask.fill(0);
    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      const slot = this.slidePickupSlots[i];
      slot.active = false;
      slot.arrived = false;
      slot.totalAge = 0;
      slot.lingerAge = 0;
      slot.spawnSeq = 0;
      slot.group.visible = false;
    }
  }

  public reset(): void {
    this.hide();
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.skinTheme === theme) {
      return;
    }
    this.skinTheme = theme;
    if (theme === 'UNICORN') {
      this.leftPylonMat.color.setHex(0xff66cc);
      this.leftPylonMat.emissive.setHex(0x661248);
      this.leftConveyorBeltMat.color.setHex(0xd85cff);
      this.leftConveyorTrimMat.color.setHex(0xff70d4);
    } else {
      this.leftPylonMat.color.setHex(0x18f2c8);
      this.leftPylonMat.emissive.setHex(0x065448);
      this.leftConveyorBeltMat.color.setHex(0x22e4cc);
      this.leftConveyorTrimMat.color.setHex(0x20f4d8);
    }
    if (this.active && !this.retractedForBoss) {
      this.bindLeftQueueSlots(false);
      this.bindRightQueueSlots(false);
    }
    for (let i = 0; i < this.slidePickupSlots.length; i++) {
      if (this.slidePickupSlots[i].active) {
        this.syncSlidePickupVisual(this.slidePickupSlots[i]);
      }
    }
  }

  public configure(def: SplitCausewayDefinition, sectorBaseZ: number): void {
    this.active = true;
    this.retractedForBoss = false;
    this.sectorBaseZ = sectorBaseZ;
    this.lastSquadZ = sectorBaseZ;
    this.dividerTipZ = sectorBaseZ - def.dividerStartZ;
    this.siegeDistance = 0;
    this.siegeColumnSpan = Math.max(60, def.siegeColumnSpan);
    this.marchSpeed = Math.max(1.2, def.marchSpeed);
    this.marchPhase = 0;
    this.slideProgress = 0;
    this.advanceLockTimer = 0;
    this.rightSlideProgress = 0;
    this.rightAdvanceLockTimer = 0;
    this.queueSinkY = 0;
    this.celebrationTimer = 0;
    this.celebrationGroup.visible = false;
    this.clearSlidePickups();

    this._laneCount = def.laneCount === 2 ? 2 : 3;
    if (this._laneCount === 2) {
      this._leftDividerX = SPLIT_2LANE_DIVIDER_X;
      this._rightDividerX = null;
      this._leftLaneCenterX = SPLIT_2LANE_LEFT_CENTER_X;
      this._hordeCenterX = SPLIT_2LANE_HORDE_CENTER_X;
      this._hordeMinX = SPLIT_2LANE_DIVIDER_X + 0.52;
      this._hordeMaxX = BRIDGE_PLAYABLE_HALF_WIDTH - 0.52;
      this._bruteMinX = -0.65;
      this._bruteMaxX = 5.15;
      this.leftBarrelHitHalfWidthX = LEFT_2LANE_BARREL_HIT_HALF_WIDTH_X;
    } else {
      this._leftDividerX = SPLIT_LEFT_DIVIDER_X;
      this._rightDividerX = SPLIT_RIGHT_DIVIDER_X;
      this._leftLaneCenterX = LEFT_LANE_CENTER_X;
      this._hordeCenterX = CENTER_HORDE_X;
      this._hordeMinX = SPLIT_LEFT_DIVIDER_X + 0.52;
      this._hordeMaxX = SPLIT_RIGHT_DIVIDER_X - 0.52;
      this._bruteMinX = -1.08;
      this._bruteMaxX = 1.08;
      this.leftBarrelHitHalfWidthX = THREE_LANE_BARREL_HIT_HALF_WIDTH_X;
    }

    const beltCenterZ = sectorBaseZ - def.dividerStartZ - def.dividerLength * 0.5;
    const beltScaleZ = Math.max(0.25, def.dividerLength / 108);
    this.leftConveyorGroup.position.set(this._leftLaneCenterX, 0, beltCenterZ);
    this.leftConveyorGroup.scale.set(1, 1, beltScaleZ);
    this.leftConveyorGroup.visible = true;

    this.rightQueueDefs = this._laneCount === 3 ? (def.rightQueue ?? []) : [];
    this.rightQueueTotal = this.rightQueueDefs.length;
    this.rightQueueCursor = 0;

    this.rightConveyorGroup.position.set(RIGHT_VAULT_CENTER_X, 0, beltCenterZ);
    this.rightConveyorGroup.scale.set(1, 1, beltScaleZ);
    this.rightConveyorGroup.visible = this._laneCount === 3 && this.rightQueueTotal > 0;

    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    this.chargerCooldown = 1.05;

    this.queueDefs = def.leftQueue;
    this.queueTotal = def.leftQueue.length;
    this.queueCursor = 0;
    this.bindLeftQueueSlots(true);
    this.bindRightQueueSlots(true);

    // Populate Walled Enemy Horde across active 2-lane or 3-lane horde arena!
    let idx = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_SPLIT_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }

    const barrelSpread = this._laneCount === 2 ? 1.45 : 0.52;
    for (let e = 0; e < def.rightEchelons.length; e++) {
      const ech = def.rightEchelons[e];
      const cols = Math.max(2, ech.cols);
      const rows = Math.max(1, ech.rows);
      const minX = this._hordeMinX + (ech.rank === 2 ? 0.20 : 0);
      const maxX = this._hordeMaxX - (ech.rank === 2 ? 0.20 : 0);
      const rowSpacingZ = ech.rowSpacingZ ?? (ech.rank === 2 ? 1.40 : 1.00);
      const chargerRatio = ech.chargerRatio ?? (ech.rank === 2 ? 0.62 : 0);
      const echSize = rows * cols;
      const chargerBudget = Math.round(echSize * chargerRatio);
      let echChargers = 0;

      if (e >= 3 && e % 3 === 0 && this.barrelCount < MAX_SPLIT_BARRELS) {
        const bIdx = this.barrelCount++;
        this.barrelAlive[bIdx] = 1;
        this.barrelX[bIdx] = this._hordeCenterX + (e % 6 === 0 ? -barrelSpread : barrelSpread);
        this.barrelZ[bIdx] = sectorBaseZ - (ech.startZ + rows * rowSpacingZ * 0.42);
        const bHp = Math.max(20, Math.round(ech.hpPerUnit * 1.65));
        this.barrelMaxHp[bIdx] = bHp;
        this.barrelHp[bIdx] = bHp;
        this.barrelHitFlash[bIdx] = 0;
      }

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (idx >= MAX_CAUSEWAY_TROOPERS) {
            break;
          }
          const u = cols > 1 ? c / (cols - 1) : 0.5;
          const hashX = (((idx * 37 + r * 19 + 3) % 17) - 8) / 8;
          const hashZ = (((idx * 29 + r * 13 + 5) % 15) - 7) / 7;
          const rowStaggerX = (r % 2 === 0 ? -0.10 : 0.10) + hashX * (cols <= 4 ? 0.22 : 0.14);
          const frontCurve = Math.abs(u - 0.5) * (rowSpacingZ * 0.45);
          const jitterZ = hashZ * (rowSpacingZ * 0.26);
          const wx = Math.max(minX, Math.min(maxX, minX + u * (maxX - minX) + rowStaggerX));
          const wz = sectorBaseZ - (ech.startZ + r * rowSpacingZ + frontCurve + jitterZ);

          this.unitAlive[idx] = 1;
          this.unitRank[idx] = ech.rank;
          const isGoldenHere =
            ech.rank !== 2 && e >= 3 && e % 4 === 3 && r === 0 && c === Math.floor(cols / 2);
          this.unitIsGolden[idx] = isGoldenHere ? 1 : 0;

          if (isGoldenHere) {
            this.unitArchetype[idx] = 0;
            this.unitPalette[idx] = 4;
            this.unitScale[idx] = 1.16;
          } else if (ech.rank === 2) {
            this.unitArchetype[idx] = 2;
            this.unitPalette[idx] = 0;
            this.unitScale[idx] = 1.0;
          } else {
            const mix = (idx * 7 + r * 3) % 10;
            const arch: EnemyArchetypeId =
              ech.rank === 0 ? ((c + r) % 3 === 0 ? 1 : 0) : mix < 3 ? 0 : mix < 8 ? 1 : 2;
            this.unitArchetype[idx] = arch;
            this.unitPalette[idx] = (e + r) % 4;
            this.unitScale[idx] = 1 + ((((idx * 19 + r * 11) % 15) - 7) / 100);
          }

          // Ranged enemy shooters are disabled across all difficulties and modes
          this.unitIsShooter[idx] = 0;
          if (ech.rank === 2 && echChargers < chargerBudget && ((c + r) % 2 === 0 || r === 0)) {
            this.unitIsCharger[idx] = 1;
            echChargers++;
          } else {
            this.unitIsCharger[idx] = 0;
          }
          this.unitChargeState[idx] = 0;
          this.unitChargeTimer[idx] = 0;
          this.unitX[idx] = wx;
          this.unitZ[idx] = wz;
          this.unitPrevX[idx] = wx;
          this.unitPrevZ[idx] = wz;
          this.unitSpeedMul[idx] = Math.max(0.65, ech.speed / this.marchSpeed);
          const unitBaseHp = Math.max(4, ech.hpPerUnit);
          this.unitMaxHp[idx] = isGoldenHere ? Math.round(unitBaseHp * 2.4) : unitBaseHp;
          this.unitHp[idx] = this.unitMaxHp[idx];
          this.unitHitFlash[idx] = 0;
          this.unitHitSlowTimer[idx] = 0;
          this.unitCoins[idx] = isGoldenHere ? ech.coinPerKill * 8 : ech.coinPerKill;
          idx++;
        }
      }
    }

    this.totalTroopers = idx;
    this.rightAliveCount = idx;
    for (let rest = idx; rest < MAX_CAUSEWAY_TROOPERS; rest++) {
      this.unitAlive[rest] = 0;
      this.unitIsShooter[rest] = 0;
      this.unitIsCharger[rest] = 0;
      this.unitIsGolden[rest] = 0;
      this.unitChargeState[rest] = 0;
    }

    this.prevMarchPhase = this.marchPhase;
    this.zBucketReady = false;
    this.root.visible = true;
    this.syncQueuePositions();
  }

  public hide(): void {
    this.active = false;
    this.retractedForBoss = false;
    this.siegeDistance = 0;
    this.lastSquadZ = 0;
    this.queueDefs = [];
    this.rightQueueDefs = [];
    this.queueCursor = 0;
    this.queueTotal = 0;
    this.frontBarrelHp = 0;
    this.rightQueueCursor = 0;
    this.rightQueueTotal = 0;
    this.frontRightBarrelHp = 0;
    this.slideProgress = 0;
    this.advanceLockTimer = 0;
    this.rightSlideProgress = 0;
    this.rightAdvanceLockTimer = 0;
    this.queueSinkY = 0;
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    this.totalTroopers = 0;
    this.rightAliveCount = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_SPLIT_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }
    for (let i = 0; i < this.visualSlots.length; i++) {
      this.visualSlots[i].group.visible = false;
      this.visualSlots[i].boundNodeIndex = -1;
    }
    for (let i = 0; i < this.rightVisualSlots.length; i++) {
      this.rightVisualSlots[i].group.visible = false;
      this.rightVisualSlots[i].boundNodeIndex = -1;
    }
    this.celebrationTimer = 0;
    this.celebrationGroup.visible = false;
    this.clearSlidePickups();
    this.leftConveyorGroup.visible = false;
    this.rightConveyorGroup.visible = false;
    this.root.visible = false;
  }

  public retractQueueForBoss(): void {
    this.retractedForBoss = true;
    this.clearSlidePickups();
    this.barrelAlive.fill(0);
    this.barrelHitFlash.fill(0);
  }

  public syncFrontHpTextures(): void {
    if (!this.active) {
      return;
    }
    const leftFront = this.visualSlots[0];
    if (leftFront && leftFront.boundNodeIndex >= 0 && leftFront.group.visible) {
      leftFront.hpTex.redrawIfDirty(this.frontBarrelHp, leftFront.flashTimer);
    }
    const rightFront = this.rightVisualSlots[0];
    if (rightFront && rightFront.boundNodeIndex >= 0 && rightFront.group.visible) {
      rightFront.hpTex.redrawIfDirty(this.frontRightBarrelHp, rightFront.flashTimer);
    }
  }

  private bindQueueSlotList(
    slots: ReadonlyArray<SideQueueVisualSlot>,
    defs: ReadonlyArray<SplitBarrelNodeDefinition>,
    cursor: number,
    total: number,
    frontHp: number,
    frontMaxHp: number,
    slideProgress: number,
    isRightMegaVault: boolean
  ): void {
    const isUnicorn = this.skinTheme === 'UNICORN';

    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      const nodeIdx = cursor + s;
      if (nodeIdx >= total) {
        slot.boundNodeIndex = -1;
        slot.group.visible = false;
        continue;
      }

      const nodeDef = defs[nodeIdx];
      slot.boundNodeIndex = nodeIdx;
      slot.group.visible = true;
      slot.flashTimer = 0;
      slot.flashCooldown = 0;
      slot.tireRubberMat.emissive.setRGB(0, 0, 0);
      slot.tireRimMat.emissive.setRGB(0, 0, 0);
      slot.tireStackPivot.scale.set(1, 1, 1);

      // Left quick-build stacks scale 2..4 tires; Right Mega-Jackpot stacks tower 4..5 tires tall!
      slot.baseTireCount = isRightMegaVault
        ? nodeDef.barrelHp >= 2500
          ? 5
          : 4
        : nodeDef.barrelHp < 80
          ? 2
          : nodeDef.barrelHp < 320
            ? 3
            : 4;

      const shownHp = s === 0 ? frontHp : nodeDef.barrelHp;
      const shownMaxHp = s === 0 ? frontMaxHp : nodeDef.barrelHp;
      this.updateTireLayerVisibility(slot, shownHp, shownMaxHp);
      slot.hpTex.redrawIfDirty(shownHp, 0);

      const reward = nodeDef.reward;
      if (reward.kind === 'GATE') {
        const isJackpot = isRightMegaVault || reward.operator === 'MUL';
        slot.tireRimMat.color.setHex(
          isJackpot ? 0xffd244 : isUnicorn ? 0xff82d8 : 0x42f0e4
        );
        slot.gateArchGroup.visible = true;
        slot.rewardPedestalGroup.visible = false;
        slot.coinBadgeMesh.visible = false;
        slot.bayPadMat.color.setHex(
          isJackpot ? 0xffd244 : isUnicorn ? 0xff7ad9 : 0x24f0d4
        );
        slot.milestoneBeamMesh.visible = isJackpot;
        if (isJackpot) {
          slot.milestoneBeamMat.color.setHex(0xffcf48);
        }
        slot.gateTex.redrawIfDirty(
          reward.operator,
          reward.value,
          true,
          0,
          0,
          SIDE_GATE_PANEL_WIDTH,
          0,
          isJackpot ? 'JACKPOT' : 'DEFAULT'
        );
      } else if (reward.kind === 'WEAPON') {
        const spec = getWeaponDisplaySpec(reward.weaponTier, this.skinTheme);
        slot.tireRimMat.color.setHex(isRightMegaVault ? 0xffcb3e : spec.colorHex);
        slot.gateArchGroup.visible = false;
        slot.rewardPedestalGroup.visible = true;
        slot.coinGroup.visible = false;
        slot.coinBadgeMesh.visible = false;
        slot.glowHaloMat.color.setHex(spec.colorHex);
        slot.bayPadMat.color.setHex(spec.colorHex);
        slot.milestoneBeamMesh.visible = true;
        slot.milestoneBeamMat.color.setHex(spec.colorHex);
        this.ensureSlotWeaponRig(slot, this.skinTheme, reward.weaponTier);
        for (const theme of ['TACTICAL', 'UNICORN'] as const) {
          for (const t of [1, 2, 3, 4, 5] as const) {
            const match = theme === this.skinTheme && t === reward.weaponTier;
            const rig = slot.weaponRigsByTheme[theme][t];
            if (rig) {
              rig.root.visible = match;
            }
          }
        }
      } else {
        slot.tireRimMat.color.setHex(0xffc938);
        slot.gateArchGroup.visible = false;
        slot.rewardPedestalGroup.visible = true;
        slot.coinGroup.visible = true;
        slot.coinBadgeMesh.visible = true;
        slot.coinBadgeMat.map = createStaticCoinBadgeTexture(reward.coins, this.skinTheme);
        slot.coinBadgeMat.needsUpdate = true;
        slot.glowHaloMat.color.setHex(0xffcf48);
        slot.bayPadMat.color.setHex(0xffcf48);
        slot.milestoneBeamMesh.visible = true;
        slot.milestoneBeamMat.color.setHex(0xffcf48);
        for (const theme of ['TACTICAL', 'UNICORN'] as const) {
          for (const t of [1, 2, 3, 4, 5] as const) {
            const rig = slot.weaponRigsByTheme[theme][t];
            if (rig) {
              rig.root.visible = false;
            }
          }
        }
      }
      this.applySlotQueueFocus(slot, s + slideProgress);
    }
  }

  private bindLeftQueueSlots(resetFrontHp: boolean): void {
    if (resetFrontHp) {
      if (this.queueCursor < this.queueTotal) {
        this.frontBarrelMaxHp = Math.max(1, this.queueDefs[this.queueCursor].barrelHp);
        this.frontBarrelHp = this.frontBarrelMaxHp;
      } else {
        this.frontBarrelMaxHp = 1;
        this.frontBarrelHp = 0;
      }
    }
    this.bindQueueSlotList(
      this.visualSlots,
      this.queueDefs,
      this.queueCursor,
      this.queueTotal,
      this.frontBarrelHp,
      this.frontBarrelMaxHp,
      this.slideProgress,
      false
    );
  }

  private bindRightQueueSlots(resetFrontHp: boolean): void {
    if (resetFrontHp) {
      if (this.rightQueueCursor < this.rightQueueTotal) {
        this.frontRightBarrelMaxHp = Math.max(
          1,
          this.rightQueueDefs[this.rightQueueCursor].barrelHp
        );
        this.frontRightBarrelHp = this.frontRightBarrelMaxHp;
      } else {
        this.frontRightBarrelMaxHp = 1;
        this.frontRightBarrelHp = 0;
      }
    }
    this.bindQueueSlotList(
      this.rightVisualSlots,
      this.rightQueueDefs,
      this.rightQueueCursor,
      this.rightQueueTotal,
      this.frontRightBarrelHp,
      this.frontRightBarrelMaxHp,
      this.rightSlideProgress,
      true
    );
  }

  private applySlotQueueFocus(slot: SideQueueVisualSlot, effSlot: number): void {
    const gateOpacity = evalQueueCurve(effSlot, GATE_OPACITY_CURVE);
    const badgeOpacity = evalQueueCurve(effSlot, BADGE_OPACITY_CURVE);
    const badgeScale = evalQueueCurve(effSlot, BADGE_SCALE_CURVE);
    const pedestalScale = evalQueueCurve(effSlot, PEDESTAL_SCALE_CURVE);
    const haloOpacity = evalQueueCurve(effSlot, HALO_OPACITY_CURVE);
    const hpOpacity = evalQueueCurve(effSlot, HP_OPACITY_CURVE);
    const brightness = evalQueueCurve(effSlot, BRIGHTNESS_CURVE);
    const bayPadOpacity = evalQueueCurve(effSlot, BAY_PAD_OPACITY_CURVE);
    const beaconOpacity = evalQueueCurve(effSlot, BEACON_OPACITY_CURVE);

    slot.gateMat.opacity = gateOpacity;
    slot.gateMat.color.setRGB(brightness, brightness, brightness);
    slot.gateArchGroup.scale.set(1, 1, 1);

    slot.hpMat.opacity = hpOpacity;
    slot.hpMat.color.setRGB(brightness, brightness, brightness);

    slot.bayPadMat.opacity = bayPadOpacity;
    slot.milestoneBeamMat.opacity = beaconOpacity;

    slot.rewardPedestalGroup.scale.setScalar(pedestalScale);
    slot.glowHaloMat.opacity = haloOpacity;

    if (slot.coinBadgeMesh.visible) {
      slot.coinBadgeMesh.scale.set(badgeScale, badgeScale, 1);
      slot.coinBadgeMat.opacity = badgeOpacity;
      slot.coinBadgeMat.color.setRGB(brightness, brightness, brightness);
    }
  }

  private syncQueuePositions(): void {
    for (let s = 0; s < this.visualSlots.length; s++) {
      const slot = this.visualSlots[s];
      if (slot.boundNodeIndex < 0) {
        continue;
      }
      const effSlot = s + this.slideProgress;
      const worldZ = this.sectorBaseZ - evalSplitQueueOffsetZ(effSlot);
      slot.group.position.set(this._leftLaneCenterX, this.queueSinkY, worldZ);
      this.applySlotQueueFocus(slot, effSlot);
    }
    for (let s = 0; s < this.rightVisualSlots.length; s++) {
      const slot = this.rightVisualSlots[s];
      if (slot.boundNodeIndex < 0) {
        continue;
      }
      const effSlot = s + this.rightSlideProgress;
      const worldZ = this.sectorBaseZ - evalSplitQueueOffsetZ(effSlot);
      slot.group.position.set(RIGHT_VAULT_CENTER_X, this.queueSinkY, worldZ);
      this.applySlotQueueFocus(slot, effSlot);
    }
  }

  public triggerSquadCelebration(squadX: number, squadZ: number): void {
    this.celebrationTimer = 0.72;
    this.celebrationGroup.position.set(squadX, 0, squadZ);
    this.celebrationGroup.visible = true;
  }

  private animateQueueSlotList(
    slots: ReadonlyArray<SideQueueVisualSlot>,
    frontHp: number,
    dt: number
  ): void {
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      if (slot.boundNodeIndex < 0 || !slot.group.visible) {
        continue;
      }
      if (slot.flashCooldown > 0) {
        slot.flashCooldown = Math.max(0, slot.flashCooldown - dt);
      }
      if (slot.flashTimer > 0) {
        slot.flashTimer = Math.max(0, slot.flashTimer - dt * 9.5);
        // Fiery warm orange-amber impact flash on rubber tires
        slot.tireRubberMat.emissive.setRGB(
          slot.flashTimer * 0.62,
          slot.flashTimer * 0.30,
          slot.flashTimer * 0.06
        );
        slot.tireRimMat.emissive.setRGB(
          slot.flashTimer * 0.45,
          slot.flashTimer * 0.38,
          slot.flashTimer * 0.14
        );
        const pop = 1 + slot.flashTimer * 0.06;
        slot.tireStackPivot.scale.set(pop, 1 - slot.flashTimer * 0.04, pop);
      } else {
        slot.tireRubberMat.emissive.setRGB(0, 0, 0);
        slot.tireRimMat.emissive.setRGB(0, 0, 0);
        slot.tireStackPivot.scale.set(1, 1, 1);
      }

      if (s === 0) {
        slot.hpTex.redrawIfDirty(frontHp, slot.flashTimer);
      }

      if (slot.rewardPedestalGroup.visible) {
        const phase = this.spinClock + s * 0.65;
        slot.rewardPedestalGroup.position.y = 2.66 + Math.sin(phase * 1.5) * 0.08;
        slot.glowHaloMesh.rotation.z = phase * 0.45;
        if (slot.coinGroup.visible) {
          slot.coinGroup.rotation.y = Math.sin(phase * 1.2) * 0.55;
        } else {
          const activeRigs = slot.weaponRigsByTheme[this.skinTheme];
          for (const t of [1, 2, 3, 4, 5] as const) {
            const rig = activeRigs[t];
            if (rig && rig.root.visible) {
              rig.root.rotation.y = Math.sin(phase * 0.85) * 0.28;
              if (rig.spinCluster) {
                rig.spinCluster.rotation.x += dt * 12;
              }
            }
          }
        }
      }
    }
  }

  public update(
    dt: number,
    squadX: number,
    squadZ: number,
    combatActive: boolean,
    projectileSystem?: EnemyProjectileSystem,
    threatCadenceMult = 1.0,
    _boltDamage = 0
  ): void {
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    if (
      !this.active ||
      !Number.isFinite(dt) ||
      dt < 0 ||
      !Number.isFinite(squadX) ||
      !Number.isFinite(squadZ)
    ) {
      return;
    }

    this.lastSquadZ = squadZ;
    this.spinClock += dt * 2.4;

    const beltSpeed =
      0.28 + Math.min(1.2, Math.max(this.slideProgress, this.rightSlideProgress)) * 0.65;
    this.conveyorBeltTex.offset.y = (this.conveyorBeltTex.offset.y + dt * beltSpeed) % 1;

    if (this.retractedForBoss) {
      this.queueSinkY = Math.max(-4.2, this.queueSinkY - dt * 14.0);
      this.leftConveyorGroup.position.y = this.queueSinkY * 0.25;
      this.rightConveyorGroup.position.y = this.queueSinkY * 0.25;
      if (this.queueSinkY <= -4.0) {
        this.leftConveyorGroup.visible = false;
        this.rightConveyorGroup.visible = false;
        for (let s = 0; s < this.visualSlots.length; s++) {
          this.visualSlots[s].group.visible = false;
        }
        for (let s = 0; s < this.rightVisualSlots.length; s++) {
          this.rightVisualSlots[s].group.visible = false;
        }
      }
    }

    if (this.advanceLockTimer > 0) {
      this.advanceLockTimer = Math.max(0, this.advanceLockTimer - dt);
    }
    if (this.slideProgress > 0.0005) {
      this.slideProgress *= Math.exp(-SPLIT_QUEUE_SLIDE_DECAY * dt);
      if (this.slideProgress < 0.002) {
        this.slideProgress = 0;
      }
    }

    if (this.rightAdvanceLockTimer > 0) {
      this.rightAdvanceLockTimer = Math.max(0, this.rightAdvanceLockTimer - dt);
    }
    if (this.rightSlideProgress > 0.0005) {
      this.rightSlideProgress *= Math.exp(-SPLIT_QUEUE_SLIDE_DECAY * dt);
      if (this.rightSlideProgress < 0.002) {
        this.rightSlideProgress = 0;
      }
    }

    this.animateQueueSlotList(this.visualSlots, this.frontBarrelHp, dt);
    this.animateQueueSlotList(this.rightVisualSlots, this.frontRightBarrelHp, dt);
    this.syncQueuePositions();

    // Animate Golden Squad Celebration Ring
    if (this.celebrationTimer > 0) {
      this.celebrationTimer = Math.max(0, this.celebrationTimer - dt);
      const t = 1 - this.celebrationTimer / 0.72;
      this.celebrationGroup.position.set(squadX, 0, squadZ);
      const ringScale = 0.55 + t * 0.92;
      this.celebrationGroup.scale.set(ringScale, 1, ringScale);
      const fade = Math.max(0, Math.sin(Math.min(1, t * 1.1) * Math.PI));
      this.celebrationOuterRingMat.opacity = fade * 0.96;
      this.celebrationInnerRingMat.opacity = fade * 0.82;
      this.celebrationGlowDiscMat.opacity = fade * 0.36;
      this.celebrationSparkMat.opacity = fade * 0.95;

      for (let k = 0; k < CELEBRATION_SPARK_COUNT; k++) {
        const ang = (k / CELEBRATION_SPARK_COUNT) * Math.PI * 2 + t * 2.4;
        const rad = (1.55 + (k % 3) * 0.34) / Math.max(0.4, ringScale);
        const y = 0.25 + t * (1.85 + (k % 4) * 0.32);
        const spark = this.celebrationSparks[k];
        spark.position.set(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
        spark.rotation.y = ang * 2;
        spark.rotation.x = t * 5;
        const sScale = Math.max(0.15, 1.15 - t * 0.85);
        spark.scale.setScalar(sScale);
      }

      if (this.celebrationTimer <= 0) {
        this.celebrationGroup.visible = false;
      }
    }

    if (!combatActive || this.retractedForBoss) {
      return;
    }

    // Keep the Walled Enemy River flowing steadily whenever gap ahead of squad > 18m
    let closestAliveZ = -999999;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (
        this.unitAlive[i] !== 0 &&
        this.unitZ[i] < squadZ + 0.35 &&
        this.unitZ[i] > closestAliveZ
      ) {
        closestAliveZ = this.unitZ[i];
      }
    }

    const gapAhead = squadZ - closestAliveZ;
    const speedBoost =
      this.siegeDistance > 16.0 && closestAliveZ > -900000 && gapAhead > 18.0 ? 1.22 : 1.0;
    const stepSpeed = this.marchSpeed * speedBoost;
    this.siegeDistance = Math.min(this.siegeColumnSpan, this.siegeDistance + stepSpeed * dt);
    this.marchPhase += dt * 10.6 * (speedBoost > 1 ? 1.14 : 1.0);

    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 0) {
        continue;
      }
      if (this.barrelHitFlash[b] > 0) {
        this.barrelHitFlash[b] = Math.max(0, this.barrelHitFlash[b] - dt * 24.0);
      }
      this.barrelZ[b] += stepSpeed * 0.92 * dt;
      if (this.barrelZ[b] > squadZ + 11) {
        this.barrelAlive[b] = 0;
      }
    }

    const cadence = Number.isFinite(threatCadenceMult) ? Math.max(0.6, threatCadenceMult) : 1.0;
    const chargerTelegraphDur = SPLIT_CHARGER_TELEGRAPH_BASE_SEC / Math.sqrt(cadence);
    const maxConcurrentChargers = cadence >= 1.7 ? 4 : cadence >= 1.3 ? 3 : 2;

    this.chargerCooldown = Math.max(0, this.chargerCooldown - dt);

    let activeChargers = 0;
    let bestCharger0 = -1;
    let bestChargerZ0 = -999999;
    let bestCharger1 = -1;
    let bestChargerZ1 = -999999;

    this.prevMarchPhase = this.marchPhase;
    let alive = 0;
    let minActiveZ = 999999;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      this.unitPrevX[i] = this.unitX[i];
      this.unitPrevZ[i] = this.unitZ[i];
      if (this.unitHitFlash[i] > 0) {
        this.unitHitFlash[i] = Math.max(0, this.unitHitFlash[i] - dt * 26.0);
      }
      if (this.unitHitSlowTimer[i] > 0) {
        this.unitHitSlowTimer[i] = Math.max(0, this.unitHitSlowTimer[i] - dt);
      }
      const hitSlowMul =
        this.unitHitSlowTimer[i] > 0 ? (this.unitRank[i] === 2 ? 0.74 : 0.48) : 1.0;

      const uz = this.unitZ[i];
      const distZ = squadZ - uz;
      const bypassedSquad = uz >= squadZ + 0.35;
      const cState = this.unitChargeState[i];
      let rushMul = 1.0;

      if (bypassedSquad && cState > 0) {
        this.unitChargeState[i] = 0;
        this.unitChargeTimer[i] = 0;
      }

      if (!bypassedSquad && this.unitIsCharger[i] === 1 && cState > 0) {
        activeChargers++;
        if (cState === 1) {
          rushMul = 0.28;
          this.unitChargeTimer[i] -= dt;
          const prog = 1 - Math.max(0, this.unitChargeTimer[i] / chargerTelegraphDur);
          this.unitHitFlash[i] = Math.max(this.unitHitFlash[i], 0.35 + prog * 0.45);
          if (projectileSystem) {
            projectileSystem.pushChargerLane(
              this.unitX[i],
              uz,
              Math.max(uz + 2.0, squadZ + 0.5),
              prog,
              false
            );
          }
          if (this.unitChargeTimer[i] <= 0) {
            this.unitChargeState[i] = 2;
            this.lastStepStartedCharge = true;
          }
        } else {
          rushMul = 2.35;
          this.unitHitFlash[i] = Math.max(this.unitHitFlash[i], 0.42);
          if (projectileSystem) {
            projectileSystem.pushChargerLane(
              this.unitX[i],
              uz,
              Math.max(uz + 2.2, squadZ + 0.5),
              1.0,
              true
            );
          }
        }
      } else if (!bypassedSquad && this.unitIsCharger[i] === 1 && distZ >= 8.0 && distZ <= 35) {
        if (uz > bestChargerZ0) {
          bestCharger1 = bestCharger0;
          bestChargerZ1 = bestChargerZ0;
          bestCharger0 = i;
          bestChargerZ0 = uz;
        } else if (uz > bestChargerZ1) {
          bestCharger1 = i;
          bestChargerZ1 = uz;
        }
      }

      // 3-regime trooper motion:
      // 1) Cleanly dodged past squad (uz >= squadZ + 0.35): march straight +Z behind camera (zero crab-walk!)
      // 2) Past divider tip (dividerTipZ + 0.20 < uz < squadZ + 0.35): fan toward squad
      // 3) Behind divider: march straight forward (+Z), with golden runners weaving inside active horde arena
      if (bypassedSquad) {
        const exitMul = this.unitRank[i] === 2 ? 1.05 : 1.15;
        this.unitZ[i] += stepSpeed * this.unitSpeedMul[i] * exitMul * dt;
      } else if (uz > this.dividerTipZ + 0.20) {
        const fanOffset = ((i % 5) - 2) * 0.44;
        const targetX = Math.max(
          -SOLDIER_SAFE_LIMIT_X,
          Math.min(SOLDIER_SAFE_LIMIT_X, squadX + fanOffset)
        );
        const dx = targetX - this.unitX[i];
        const dz = Math.max(0.35, squadZ + 0.25 - uz);
        const dist = Math.hypot(dx, dz);
        const breachMul = (this.unitRank[i] === 2 ? 1.0 : 1.06) * rushMul * hitSlowMul;
        const chargeStep = stepSpeed * this.unitSpeedMul[i] * breachMul * dt;
        const inv = 1 / Math.max(0.001, dist);
        this.unitX[i] = Math.max(
          -SOLDIER_SAFE_LIMIT_X,
          Math.min(SOLDIER_SAFE_LIMIT_X, this.unitX[i] + dx * inv * chargeStep)
        );
        this.unitZ[i] += Math.max(stepSpeed * 0.54 * rushMul * hitSlowMul * dt, dz * inv * chargeStep);
      } else {
        const advance = stepSpeed * this.unitSpeedMul[i] * rushMul * hitSlowMul * dt;
        this.unitZ[i] += advance;
        if (this.unitIsGolden[i] === 1) {
          const weaveVel = Math.sin(this.marchPhase * 0.42 + i * 1.7) * 1.45;
          this.unitX[i] = Math.max(
            this._hordeMinX + 0.17,
            Math.min(this._hordeMaxX - 0.17, this.unitX[i] + weaveVel * dt)
          );
        }
      }

      // Despawn cleanly dodged troopers behind camera so isSiegeComplete() never deadlocks
      if (this.unitZ[i] > squadZ + 12) {
        this.unitAlive[i] = 0;
        this.unitChargeState[i] = 0;
        this.unitHitFlash[i] = 0;
        continue;
      }

      if (this.unitZ[i] < minActiveZ) {
        minActiveZ = this.unitZ[i];
      }
      alive++;
    }

    if (
      this.chargerCooldown <= 0 &&
      activeChargers < maxConcurrentChargers &&
      bestCharger0 >= 0
    ) {
      const budget = Math.min(maxConcurrentChargers - activeChargers, cadence >= 1.3 ? 2 : 1);
      this.unitChargeState[bestCharger0] = 1;
      this.unitChargeTimer[bestCharger0] = chargerTelegraphDur;
      if (
        budget >= 2 &&
        bestCharger1 >= 0 &&
        Math.abs(this.unitX[bestCharger1] - this.unitX[bestCharger0]) >= 1.1
      ) {
        this.unitChargeState[bestCharger1] = 1;
        this.unitChargeTimer[bestCharger1] = chargerTelegraphDur + 0.12;
      }
      this.chargerCooldown = 2.15 / cadence;
    }

    this.rightAliveCount = alive;
    if (alive > 0) {
      this.rebuildZBuckets(Math.max(this.sectorBaseZ - 68, minActiveZ));
    } else {
      this.zBucketReady = false;
    }
  }

  private rebuildZBuckets(originZ?: number): void {
    this.zBucketHead.fill(-1);
    const origin = originZ ?? this.sectorBaseZ - 68;
    this.zBucketMinZ = origin;
    const maxReachZ = this.sectorBaseZ - 66;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const uz = this.unitZ[i];
      if (uz < maxReachZ) {
        continue;
      }
      let b = Math.floor((uz - origin) * 0.5);
      if (b < 0) {
        b = 0;
      } else if (b > 95) {
        b = 95;
      }
      this.zBucketNext[i] = this.zBucketHead[b];
      this.zBucketHead[b] = i;
    }
    this.zBucketReady = true;
  }

  public getProgress(): number {
    if (!this.active) {
      return 0;
    }
    if (this.retractedForBoss) {
      return 1;
    }
    if (this.totalTroopers > 0 && this.rightAliveCount <= 0) {
      return 1;
    }
    const distRatio = Math.min(1, this.siegeDistance / Math.max(1, this.siegeColumnSpan));
    const killRatio =
      this.totalTroopers > 0
        ? (this.totalTroopers - this.rightAliveCount) / this.totalTroopers
        : 0;
    return Math.min(0.99, Math.max(distRatio * 0.92, killRatio * 0.98));
  }

  public isSiegeComplete(): boolean {
    if (!this.active || this.retractedForBoss) {
      return false;
    }
    if (this.rightAliveCount <= 0) {
      return true;
    }
    return this.siegeDistance >= this.siegeColumnSpan && this.rightAliveCount <= 0;
  }

  public getQueueRemaining(): number {
    if (!this.active) {
      return 0;
    }
    return Math.max(0, this.queueTotal - this.queueCursor);
  }

  public getRightQueueRemaining(): number {
    if (!this.active) {
      return 0;
    }
    return Math.max(0, this.rightQueueTotal - this.rightQueueCursor);
  }

  public getFrontBarrelPosition(): { x: number; z: number } | null {
    if (!this.active || this.retractedForBoss || this.queueCursor >= this.queueTotal) {
      return null;
    }
    return {
      x: this._leftLaneCenterX,
      z: this.sectorBaseZ - evalSplitQueueOffsetZ(this.slideProgress),
    };
  }

  public getClosestRightTarget(maxAheadMeters = 52): { x: number; z: number } | null {
    if (!this.active || this.rightAliveCount <= 0) {
      return null;
    }
    let bestZ = -999999;
    let bestX = this._hordeCenterX;
    const cutoffZ = this.sectorBaseZ - maxAheadMeters;
    const upperZ = this.lastSquadZ + 0.35;

    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const uz = this.unitZ[i];
      if (uz >= cutoffZ && uz < upperZ && uz > bestZ) {
        bestZ = uz;
        bestX = this.unitX[i];
      }
    }

    if (bestZ < -900000) {
      return null;
    }
    return { x: bestX, z: bestZ };
  }

  /**
   * Blocks bullets that hit or attempt to cross an active ballistic Divider Wall
   * (2-lane: `-1.47m`; 3-lane: `-2.04m` & `+2.04m`) using narrowed `0.09m` straddle dead-zone.
   */
  public checkDividerWallBlock(bx: number, bz: number, prevBx: number): number | null {
    if (
      !this.active ||
      this.retractedForBoss ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBx)
    ) {
      return null;
    }
    if (bz > this.dividerTipZ + 0.18) {
      return null;
    }
    const minBx = Math.min(prevBx, bx);
    const maxBx = Math.max(prevBx, bx);
    if (
      minBx < this._leftDividerX + SPLIT_DIVIDER_BULLET_HALF_WIDTH &&
      maxBx > this._leftDividerX - SPLIT_DIVIDER_BULLET_HALF_WIDTH
    ) {
      return this._leftDividerX;
    }
    if (
      this._rightDividerX !== null &&
      minBx < this._rightDividerX + SPLIT_DIVIDER_BULLET_HALF_WIDTH &&
      maxBx > this._rightDividerX - SPLIT_DIVIDER_BULLET_HALF_WIDTH
    ) {
      return this._rightDividerX;
    }
    return null;
  }

  public isBulletBlockedFromHorde(bx: number, bz: number): boolean {
    if (!this.active || this.retractedForBoss) {
      return false;
    }
    if (!Number.isFinite(bx) || !Number.isFinite(bz)) {
      return true;
    }
    if (bz > this.dividerTipZ) {
      return false;
    }
    if (bx < this._leftDividerX + SPLIT_DIVIDER_BULLET_HALF_WIDTH) {
      return true;
    }
    if (
      this._rightDividerX !== null &&
      bx > this._rightDividerX - SPLIT_DIVIDER_BULLET_HALF_WIDTH
    ) {
      return true;
    }
    return false;
  }

  public tryLeftQueueBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number
  ): SplitBarrelHitResult {
    if (
      !this.active ||
      this.retractedForBoss ||
      this.queueCursor >= this.queueTotal ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(damage) ||
      damage <= 0 ||
      bx > this._leftDividerX - SPLIT_DIVIDER_BULLET_HALF_WIDTH
    ) {
      return _missResult;
    }

    const frontSlot = this.visualSlots[0];
    if (frontSlot.entityId === lastHitId || lastHitId === 699) {
      return _missResult;
    }

    const frontBayZ = this.sectorBaseZ - evalSplitQueueOffsetZ(0);
    const barrelZ = this.sectorBaseZ - evalSplitQueueOffsetZ(this.slideProgress);
    const minZ = Math.min(bz, prevBz) - 1.25;
    const maxZ = Math.max(bz, prevBz) + 1.25;
    if (frontBayZ < minZ || barrelZ > maxZ) {
      return _missResult;
    }
    if (Math.abs(bx - this._leftLaneCenterX) > this.leftBarrelHitHalfWidthX) {
      return _missResult;
    }

    if (this.advanceLockTimer > 0) {
      return _missResult;
    }

    this.frontBarrelHp -= damage;
    if (frontSlot.flashCooldown <= 0) {
      frontSlot.flashTimer = 1.0;
      frontSlot.flashCooldown = 0.14;
    }

    if (this.frontBarrelHp <= 0) {
      const clearedReward = this.queueDefs[this.queueCursor].reward;
      const clearedEntityId = frontSlot.entityId;
      this.queueCursor++;
      this.slideProgress = Math.min(2.2, this.slideProgress + 1.0);
      this.advanceLockTimer = SPLIT_QUEUE_ADVANCE_LOCK_SEC;
      this.bindLeftQueueSlots(true);
      this.syncQueuePositions();

      return {
        type: 'NODE_CLEARED',
        entityId: clearedEntityId,
        worldX: this._leftLaneCenterX,
        worldZ: barrelZ,
        reward: clearedReward,
        isRightMegaVault: false,
      };
    }

    this.updateTireLayerVisibility(frontSlot, this.frontBarrelHp, this.frontBarrelMaxHp);
    return {
      type: 'BARREL_HIT',
      entityId: frontSlot.entityId,
      hitX: bx,
      hitZ: barrelZ + 0.85,
    };
  }

  public tryRightQueueBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number
  ): SplitBarrelHitResult {
    if (
      !this.active ||
      this.retractedForBoss ||
      this._laneCount !== 3 ||
      this._rightDividerX === null ||
      this.rightQueueCursor >= this.rightQueueTotal ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(damage) ||
      damage <= 0 ||
      bx < this._rightDividerX + SPLIT_DIVIDER_BULLET_HALF_WIDTH
    ) {
      return _missResult;
    }

    const frontSlot = this.rightVisualSlots[0];
    if (frontSlot.entityId === lastHitId || lastHitId === 698) {
      return _missResult;
    }

    const frontBayZ = this.sectorBaseZ - evalSplitQueueOffsetZ(0);
    const barrelZ = this.sectorBaseZ - evalSplitQueueOffsetZ(this.rightSlideProgress);
    const minZ = Math.min(bz, prevBz) - 1.25;
    const maxZ = Math.max(bz, prevBz) + 1.25;
    if (frontBayZ < minZ || barrelZ > maxZ) {
      return _missResult;
    }
    if (Math.abs(bx - RIGHT_VAULT_CENTER_X) > THREE_LANE_BARREL_HIT_HALF_WIDTH_X) {
      return _missResult;
    }

    if (this.rightAdvanceLockTimer > 0) {
      return _missResult;
    }

    this.frontRightBarrelHp -= damage;
    if (frontSlot.flashCooldown <= 0) {
      frontSlot.flashTimer = 1.0;
      frontSlot.flashCooldown = 0.14;
    }

    if (this.frontRightBarrelHp <= 0) {
      const clearedReward = this.rightQueueDefs[this.rightQueueCursor].reward;
      const clearedEntityId = frontSlot.entityId;
      this.rightQueueCursor++;
      this.rightSlideProgress = Math.min(2.2, this.rightSlideProgress + 1.0);
      this.rightAdvanceLockTimer = SPLIT_QUEUE_ADVANCE_LOCK_SEC;
      this.bindRightQueueSlots(true);
      this.syncQueuePositions();

      return {
        type: 'NODE_CLEARED',
        entityId: clearedEntityId,
        worldX: RIGHT_VAULT_CENTER_X,
        worldZ: barrelZ,
        reward: clearedReward,
        isRightMegaVault: true,
      };
    }

    this.updateTireLayerVisibility(frontSlot, this.frontRightBarrelHp, this.frontRightBarrelMaxHp);
    return {
      type: 'BARREL_HIT',
      entityId: frontSlot.entityId,
      hitX: bx,
      hitZ: barrelZ + 0.85,
    };
  }

  public tryRightBarrelBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number
  ): { status: 'MISS' | 'HIT' | 'DETONATED'; entityId: number } {
    if (
      !this.active ||
      this.retractedForBoss ||
      this.barrelCount <= 0 ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(damage) ||
      damage <= 0
    ) {
      return { status: 'MISS', entityId: -1 };
    }
    if (this.isBulletBlockedFromHorde(bx, bz)) {
      return { status: 'MISS', entityId: -1 };
    }
    const segMinZ = Math.min(bz, prevBz) - 0.85;
    const segMaxZ = Math.max(bz, prevBz) + 0.85;
    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 0) {
        continue;
      }
      const bEntityId = 29000 + b;
      if (bEntityId === lastHitId) {
        continue;
      }
      const bZ = this.barrelZ[b];
      if (bZ < segMinZ || bZ > segMaxZ) {
        continue;
      }
      if (Math.abs(bx - this.barrelX[b]) > 0.78) {
        continue;
      }
      this.barrelHitFlash[b] = 1.0;
      this.barrelHp[b] -= damage;
      if (this.barrelHp[b] <= 0) {
        this.detonateRightBarrel(b);
        return { status: 'DETONATED', entityId: bEntityId };
      }
      return { status: 'HIT', entityId: bEntityId };
    }
    return { status: 'MISS', entityId: -1 };
  }

  private detonateRightBarrel(b: number): void {
    const cx = this.barrelX[b];
    const cz = this.barrelZ[b];
    this.barrelAlive[b] = 0;
    this.lastDetonatedBarrelX = cx;
    this.lastDetonatedBarrelZ = cz;
    const refHp = Math.max(12, this.barrelMaxHp[b] * 2.8);
    this.applySplashDamage(cx, cz, 5.4, refHp);
  }

  public applySplashDamage(cx: number, cz: number, radius: number, damage: number): number {
    if (
      !this.active ||
      this.rightAliveCount <= 0 ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cz) ||
      !Number.isFinite(radius) ||
      radius < 0 ||
      !Number.isFinite(damage) ||
      damage <= 0
    ) {
      this.lastKillCount = 0;
      return 0;
    }
    const r2 = radius * radius;
    let kills = 0;
    this.lastKillCount = 0;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const dx = this.unitX[i] - cx;
      const dz = this.unitZ[i] - cz;
      if (dx * dx + dz * dz > r2) {
        continue;
      }
      this.unitHitFlash[i] = 1.0;
      this.unitHp[i] -= damage;
      if (this.unitHp[i] <= 0) {
        const wasCharging =
          this.unitIsCharger[i] === 1 && this.unitChargeState[i] === 2;
        this.unitAlive[i] = 0;
        this.unitChargeState[i] = 0;
        this.rightAliveCount = Math.max(0, this.rightAliveCount - 1);
        if (this.lastKillCount >= this.lastKills.length) {
          this.lastKills.push({
            x: 0,
            z: 0,
            isHeavy: false,
            stoppedCharger: false,
            isGolden: false,
            coinReward: 0,
          });
        }
        const slot = this.lastKills[this.lastKillCount++];
        slot.x = this.unitX[i];
        slot.z = this.unitZ[i];
        slot.isHeavy = this.unitRank[i] === 2;
        slot.stoppedCharger = wasCharging;
        slot.isGolden = this.unitIsGolden[i] === 1;
        slot.coinReward = wasCharging
          ? Math.round(this.unitCoins[i] * 1.5)
          : this.unitCoins[i];
        kills++;
      }
    }
    return kills;
  }

  public tryRightArmyBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number,
    knockbackMeters = 0,
    armorBonus = 1.0
  ): { status: 'MISS' | 'HIT' | 'KILL'; entityId: number } {
    if (
      !this.active ||
      this.rightAliveCount <= 0 ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(damage) ||
      damage <= 0
    ) {
      return { status: 'MISS', entityId: -1 };
    }
    // Bullets outside the active Horde Arena behind the divider tip(s) cannot hit horde troopers
    if (this.isBulletBlockedFromHorde(bx, bz)) {
      return { status: 'MISS', entityId: -1 };
    }

    if (!this.zBucketReady) {
      this.rebuildZBuckets();
    }

    const segMinZ = Math.min(bz, prevBz);
    const segMaxZ = Math.max(bz, prevBz);
    const maxReachZ = this.sectorBaseZ - 64;

    let bStart = Math.floor((segMinZ - 0.85 - this.zBucketMinZ) * 0.5);
    let bEnd = Math.floor((segMaxZ + 0.85 - this.zBucketMinZ) * 0.5);
    if (bStart < 0) {
      bStart = 0;
    } else if (bStart > 95) {
      bStart = 95;
    }
    if (bEnd < 0) {
      bEnd = 0;
    } else if (bEnd > 95) {
      bEnd = 95;
    }

    let bestIdx = -1;
    let bestZ = -999999;

    for (let b = bEnd; b >= bStart; b--) {
      let i = this.zBucketHead[b];
      while (i !== -1) {
        if (this.unitAlive[i] !== 0) {
          const uz = this.unitZ[i];
          if (uz >= maxReachZ) {
            const uEntityId = 20000 + i;
            if (uEntityId !== lastHitId) {
              const hitRad = this.unitRank[i] === 2 ? 0.80 : 0.56;
              if (
                uz >= segMinZ - hitRad &&
                uz <= segMaxZ + hitRad &&
                Math.abs(bx - this.unitX[i]) <= hitRad &&
                uz > bestZ
              ) {
                bestZ = uz;
                bestIdx = i;
              }
            }
          }
        }
        i = this.zBucketNext[i];
      }
    }

    if (bestIdx < 0) {
      return { status: 'MISS', entityId: -1 };
    }

    const hitEntityId = 20000 + bestIdx;
    const isHeavy = this.unitRank[bestIdx] === 2;
    const effDamage = isHeavy && armorBonus > 1.0 ? damage * armorBonus : damage;
    this.unitHitFlash[bestIdx] = 1.0;
    this.unitHp[bestIdx] -= effDamage;

    if (this.unitHp[bestIdx] <= 0) {
      const wasCharging =
        this.unitIsCharger[bestIdx] === 1 && this.unitChargeState[bestIdx] === 2;
      this.unitAlive[bestIdx] = 0;
      this.unitChargeState[bestIdx] = 0;
      this.unitHitSlowTimer[bestIdx] = 0;
      this.rightAliveCount = Math.max(0, this.rightAliveCount - 1);
      this.lastKill.x = this.unitX[bestIdx];
      this.lastKill.z = this.unitZ[bestIdx];
      this.lastKill.isHeavy = isHeavy;
      this.lastKill.stoppedCharger = wasCharging;
      this.lastKill.isGolden = this.unitIsGolden[bestIdx] === 1;
      this.lastKill.coinReward = wasCharging
        ? Math.round(this.unitCoins[bestIdx] * 1.5)
        : this.unitCoins[bestIdx];
      return { status: 'KILL', entityId: hitEntityId };
    }

    // Tactile micro-knockback & hit-slow on surviving troopers (heavies/chargers resist pushback!)
    const isCharging = this.unitIsCharger[bestIdx] === 1 && this.unitChargeState[bestIdx] === 2;
    this.unitHitSlowTimer[bestIdx] = isHeavy ? 0.10 : 0.14;
    if (knockbackMeters > 0) {
      const kbScale = isCharging ? 0.15 : isHeavy ? 0.35 : 1.0;
      this.unitZ[bestIdx] -= knockbackMeters * kbScale;
    }

    return { status: 'HIT', entityId: hitEntityId };
  }

  public resolveSquadCollision(
    squadX: number,
    squadZ: number,
    playerLogicalSquad: number,
    chargerDamageBonus = 1
  ): { playerLosses: number; hitX: number; hitZ: number; hitByCharger: boolean } | null {
    if (
      !this.active ||
      this.rightAliveCount <= 0 ||
      !Number.isFinite(playerLogicalSquad) ||
      playerLogicalSquad <= 0 ||
      !Number.isFinite(squadX) ||
      !Number.isFinite(squadZ)
    ) {
      return null;
    }

    const squadHalfW = computeSquadOuterRadius(playerLogicalSquad);
    const safeChargerBonus = Number.isFinite(chargerDamageBonus)
      ? Math.max(1, chargerDamageBonus)
      : 1;
    let totalLosses = 0;
    let impactX = squadX;
    let impactZ = squadZ;
    let hitByCharger = false;

    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const uz = this.unitZ[i];
      const ux = this.unitX[i];
      const isHeavy = this.unitRank[i] === 2;
      const isRushingCharger = this.unitIsCharger[i] === 1 && this.unitChargeState[i] === 2;
      const unitRad = isHeavy ? 0.58 : 0.42;

      const directClash =
        Math.abs(uz - squadZ) <= (isRushingCharger ? 0.98 : 0.85) + unitRad * 0.4 &&
        Math.abs(ux - squadX) <= squadHalfW + unitRad;

      if (directClash) {
        const dmg = isRushingCharger ? 4 + safeChargerBonus : isHeavy ? 2 : 1;
        if (isRushingCharger) {
          hitByCharger = true;
        }
        totalLosses += dmg;
        impactX = ux;
        impactZ = uz;
        this.unitAlive[i] = 0;
        this.unitChargeState[i] = 0;
        this.rightAliveCount = Math.max(0, this.rightAliveCount - 1);

        if (totalLosses >= playerLogicalSquad) {
          break;
        }
      }
    }

    if (totalLosses <= 0) {
      return null;
    }

    return {
      playerLosses: Math.min(playerLogicalSquad, totalLosses),
      hitX: impactX,
      hitZ: impactZ,
      hitByCharger,
    };
  }

  public pushInstances(
    renderer: InstancedBatchRenderer,
    isCombatMoving: boolean,
    alpha = 1
  ): void {
    if (!this.active) {
      return;
    }
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    const renderPhase = this.prevMarchPhase + (this.marchPhase - this.prevMarchPhase) * a;
    this.syncFrontHpTextures();
    const minRenderZ = this.sectorBaseZ - 118;
    const maxRenderZ = this.sectorBaseZ + 10;

    if (this.rightAliveCount > 0) {
      for (let i = 0; i < this.totalTroopers; i++) {
        if (this.unitAlive[i] === 0) {
          continue;
        }
        const uz = this.unitPrevZ[i] + (this.unitZ[i] - this.unitPrevZ[i]) * a;
        if (uz < minRenderZ || uz > maxRenderZ) {
          continue;
        }
        const ux = this.unitPrevX[i] + (this.unitX[i] - this.unitPrevX[i]) * a;
        const rank = this.unitRank[i];
        if (rank === 2) {
          renderer.pushHeavyEnemySoldier(
            ux,
            uz,
            renderPhase + i * 0.55,
            this.unitHitFlash[i],
            isCombatMoving
          );
        } else {
          renderer.pushEnemySoldier(
            ux,
            uz,
            renderPhase + i * 0.78,
            this.unitHitFlash[i],
            isCombatMoving,
            rank === 0,
            this.unitArchetype[i] as EnemyArchetypeId,
            this.unitPalette[i],
            this.unitScale[i]
          );
        }
      }
    }

    if (!this.retractedForBoss) {
      for (let b = 0; b < this.barrelCount; b++) {
        if (this.barrelAlive[b] === 0) {
          continue;
        }
        const bz = this.barrelZ[b];
        if (bz < minRenderZ || bz > maxRenderZ) {
          continue;
        }
        renderer.pushWaveBarrel(
          this.barrelX[b],
          bz,
          this.marchPhase + b * 2.1,
          this.barrelHitFlash[b],
          Math.max(0, this.barrelHp[b] / Math.max(1, this.barrelMaxHp[b]))
        );
      }
    }
  }

  public getFrontLeftBarrelHp(): number {
    return this.active && this.queueCursor < this.queueTotal ? this.frontBarrelHp : 0;
  }

  public getFrontRightBarrelHp(): number {
    return this.active && this.rightQueueCursor < this.rightQueueTotal
      ? this.frontRightBarrelHp
      : 0;
  }

  public getPostDividerChaserCount(): number {
    if (!this.active || this.rightAliveCount <= 0) {
      return 0;
    }
    let count = 0;
    const upperZ = this.lastSquadZ + 0.35;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (
        this.unitAlive[i] !== 0 &&
        this.unitZ[i] > this.dividerTipZ + 0.20 &&
        this.unitZ[i] < upperZ
      ) {
        count++;
      }
    }
    return count;
  }
}
