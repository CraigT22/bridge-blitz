import * as THREE from 'three';
import type {
  EnemyArchetypeId,
  SkinThemeId,
  SplitBarrelNodeDefinition,
  SplitCausewayDefinition,
  SplitNodeReward,
  WeaponTierId,
} from '../core/types';
import {
  computeSquadOuterRadius,
  evalSplitQueueOffsetZ,
  SOLDIER_SAFE_LIMIT_X,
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
import {
  ENEMY_BOLT_BASE_SPEED,
  type EnemyProjectileSystem,
} from './EnemyProjectileSystem';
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
const BARREL_HIT_HALF_WIDTH_X = 1.92;
const SIDE_GATE_PANEL_WIDTH = 3.24;
const SIDE_GATE_PANEL_HEIGHT = 1.72;
const MAX_CAUSEWAY_TROOPERS = 1600;
const MAX_SPLIT_BARRELS = 8;
const CELEBRATION_SPARK_COUNT = 14;
const SPLIT_SHOOTER_TELEGRAPH_BASE_SEC = 0.50;
const SPLIT_CHARGER_TELEGRAPH_BASE_SEC = 0.56;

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
const HP_OPACITY_CURVE = [1.0, 0.88, 0.64, 0.42, 0.26, 0.14, 0.06, 0.02, 0.0] as const;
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
  readonly weaponBadgesByTheme: Record<SkinThemeId, Record<WeaponTierId, THREE.Mesh>>;
  readonly weaponBadgeMatsByTheme: Record<
    SkinThemeId,
    Record<WeaponTierId, THREE.MeshBasicMaterial>
  >;
  boundNodeIndex: number;
  baseTireCount: number;
  flashTimer: number;
  flashCooldown: number;
}

interface SharedQueueMeshes {
  readonly tireTreadTex: THREE.Texture;
  readonly tireGeo: THREE.TorusGeometry;
  readonly tireOutlineGeo: THREE.TorusGeometry;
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
  public readonly unitSpeedMul = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitHp = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitMaxHp = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitHitFlash = new Float32Array(MAX_CAUSEWAY_TROOPERS);
  public readonly unitCoins = new Float32Array(MAX_CAUSEWAY_TROOPERS);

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

  private slideProgress = 0;
  private advanceLockTimer = 0;
  private rightSlideProgress = 0;
  private rightAdvanceLockTimer = 0;
  private spinClock = 0;
  private queueSinkY = 0;
  private shooterCooldown = 1.1;
  private chargerCooldown = 1.9;

  // Golden Squad Celebration Ring + Rising Starburst (triggered on tire stack + gate break!)
  private readonly celebrationGroup = new THREE.Group();
  private readonly celebrationOuterRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationInnerRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationGlowDiscMat: THREE.MeshBasicMaterial;
  private readonly celebrationSparks: THREE.Mesh[] = [];
  private readonly celebrationSparkMat: THREE.MeshBasicMaterial;
  private celebrationTimer = 0;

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
      tireGeo: new THREE.TorusGeometry(0.88, 0.24, 10, 18),
      tireOutlineGeo: new THREE.TorusGeometry(0.88, 0.285, 10, 18),
      hubGeo: new THREE.CylinderGeometry(0.56, 0.56, 0.32, 12),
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

    // 5-Layer Cel-Shaded Stacked Rubber Tire Pile (shrinks tier-by-tier as HP drops!)
    const tireStackPivot = new THREE.Group();
    const tireRubberMat = new THREE.MeshStandardMaterial({
      color: 0x353f4d,
      map: shared.tireTreadTex,
      roughness: 0.56,
      metalness: 0.16,
      emissive: 0x000000,
    });
    const tireRimMat = new THREE.MeshStandardMaterial({
      color: isRightMegaVault ? 0xffcb3e : 0x6ceef0,
      roughness: 0.28,
      metalness: 0.52,
      emissive: 0x000000,
    });

    const tireLayers: THREE.Group[] = [];
    for (let layer = 0; layer < MAX_TIRE_LAYERS; layer++) {
      const layerGroup = new THREE.Group();
      layerGroup.position.set(0, 0.25 + layer * 0.42, 0);
      layerGroup.rotation.y = layer * 0.48;

      const tireMesh = new THREE.Mesh(shared.tireGeo, tireRubberMat);
      tireMesh.rotation.x = Math.PI / 2;
      layerGroup.add(tireMesh);

      const tireOutline = new THREE.Mesh(shared.tireOutlineGeo, shared.outlineMat);
      tireOutline.rotation.x = Math.PI / 2;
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

    const buildBadgeMatSet = (
      theme: SkinThemeId
    ): Record<WeaponTierId, THREE.MeshBasicMaterial> => ({
      1: new THREE.MeshBasicMaterial({
        map: createStaticWeaponBadgeTexture(1, theme),
        transparent: true,
        depthWrite: false,
      }),
      2: new THREE.MeshBasicMaterial({
        map: createStaticWeaponBadgeTexture(2, theme),
        transparent: true,
        depthWrite: false,
      }),
      3: new THREE.MeshBasicMaterial({
        map: createStaticWeaponBadgeTexture(3, theme),
        transparent: true,
        depthWrite: false,
      }),
      4: new THREE.MeshBasicMaterial({
        map: createStaticWeaponBadgeTexture(4, theme),
        transparent: true,
        depthWrite: false,
      }),
      5: new THREE.MeshBasicMaterial({
        map: createStaticWeaponBadgeTexture(5, theme),
        transparent: true,
        depthWrite: false,
      }),
    });
    const buildBadgeMeshSet = (
      mats: Record<WeaponTierId, THREE.MeshBasicMaterial>
    ): Record<WeaponTierId, THREE.Mesh> => ({
      1: new THREE.Mesh(shared.badgeGeo, mats[1]),
      2: new THREE.Mesh(shared.badgeGeo, mats[2]),
      3: new THREE.Mesh(shared.badgeGeo, mats[3]),
      4: new THREE.Mesh(shared.badgeGeo, mats[4]),
      5: new THREE.Mesh(shared.badgeGeo, mats[5]),
    });

    const weaponRigsByTheme: Record<
      SkinThemeId,
      Partial<Record<WeaponTierId, ShowcaseWeaponRig>>
    > = {
      TACTICAL: {},
      UNICORN: {},
    };
    const weaponBadgeMatsByTheme: Record<
      SkinThemeId,
      Record<WeaponTierId, THREE.MeshBasicMaterial>
    > = {
      TACTICAL: buildBadgeMatSet('TACTICAL'),
      UNICORN: buildBadgeMatSet('UNICORN'),
    };
    const weaponBadgesByTheme: Record<SkinThemeId, Record<WeaponTierId, THREE.Mesh>> = {
      TACTICAL: buildBadgeMeshSet(weaponBadgeMatsByTheme.TACTICAL),
      UNICORN: buildBadgeMeshSet(weaponBadgeMatsByTheme.UNICORN),
    };

    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        const badge = weaponBadgesByTheme[theme][t];
        badge.position.set(0, 0.98, 0.12);
        badge.renderOrder = (totalSlots - s) * 2;
        badge.visible = false;
        rewardPedestalGroup.add(badge);
      }
    }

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
      weaponBadgesByTheme,
      weaponBadgeMatsByTheme,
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
    if (this.active) {
      this.bindLeftQueueSlots(false);
      this.bindRightQueueSlots(false);
    }
  }

  public configure(def: SplitCausewayDefinition, sectorBaseZ: number): void {
    this.active = true;
    this.retractedForBoss = false;
    this.sectorBaseZ = sectorBaseZ;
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

    const beltCenterZ = sectorBaseZ - def.dividerStartZ - def.dividerLength * 0.5;
    const beltScaleZ = Math.max(0.25, def.dividerLength / 108);
    this.leftConveyorGroup.position.set(LEFT_LANE_CENTER_X, 0, beltCenterZ);
    this.leftConveyorGroup.scale.set(1, 1, beltScaleZ);
    this.leftConveyorGroup.visible = true;

    this.rightConveyorGroup.position.set(RIGHT_VAULT_CENTER_X, 0, beltCenterZ);
    this.rightConveyorGroup.scale.set(1, 1, beltScaleZ);
    this.rightConveyorGroup.visible = Boolean(def.rightQueue && def.rightQueue.length > 0);

    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    this.shooterCooldown = 0.55;
    this.chargerCooldown = 1.05;

    this.queueDefs = def.leftQueue;
    this.queueTotal = def.leftQueue.length;
    this.queueCursor = 0;
    this.bindLeftQueueSlots(true);

    this.rightQueueDefs = def.rightQueue ?? [];
    this.rightQueueTotal = this.rightQueueDefs.length;
    this.rightQueueCursor = 0;
    this.bindRightQueueSlots(true);

    // Populate Center-Lane Walled Enemy River across [-1.52, +1.52] inside the dual ballistic divider channel!
    let idx = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_SPLIT_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }

    for (let e = 0; e < def.rightEchelons.length; e++) {
      const ech = def.rightEchelons[e];
      const cols = Math.max(2, ech.cols);
      const rows = Math.max(1, ech.rows);
      const minX = ech.rank === 2 ? -1.32 : -1.52;
      const maxX = ech.rank === 2 ? 1.32 : 1.52;
      const rowSpacingZ = ech.rowSpacingZ ?? (ech.rank === 2 ? 1.40 : 1.00);
      const shooterRatio = ech.shooterRatio ?? (ech.rank === 2 ? 0 : 0.28);
      const chargerRatio = ech.chargerRatio ?? (ech.rank === 2 ? 0.62 : 0);
      const echSize = rows * cols;
      const shooterBudget = Math.round(echSize * shooterRatio);
      const chargerBudget = Math.round(echSize * chargerRatio);
      let echShooters = 0;
      let echChargers = 0;

      if (e >= 4 && e % 4 === 0 && this.barrelCount < MAX_SPLIT_BARRELS) {
        const bIdx = this.barrelCount++;
        this.barrelAlive[bIdx] = 1;
        this.barrelX[bIdx] = (e % 8 === 0 ? -0.52 : 0.52);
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

          if (ech.rank !== 2 && echShooters < shooterBudget && r >= 1 && (c + r) % 2 === 0) {
            this.unitIsShooter[idx] = 1;
            echShooters++;
          } else {
            this.unitIsShooter[idx] = 0;
          }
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
          this.unitSpeedMul[idx] = Math.max(0.65, ech.speed / this.marchSpeed);
          const unitBaseHp = Math.max(4, ech.hpPerUnit);
          this.unitMaxHp[idx] = isGoldenHere ? Math.round(unitBaseHp * 2.4) : unitBaseHp;
          this.unitHp[idx] = this.unitMaxHp[idx];
          this.unitHitFlash[idx] = 0;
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

    this.root.visible = true;
    this.syncQueuePositions();
  }

  public hide(): void {
    this.active = false;
    this.retractedForBoss = false;
    this.totalTroopers = 0;
    this.rightAliveCount = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_SPLIT_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }
    this.celebrationTimer = 0;
    this.celebrationGroup.visible = false;
    this.leftConveyorGroup.visible = false;
    this.rightConveyorGroup.visible = false;
    this.root.visible = false;
  }

  public retractQueueForBoss(): void {
    this.retractedForBoss = true;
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
            slot.weaponBadgesByTheme[theme][t].visible = match;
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
            slot.weaponBadgesByTheme[theme][t].visible = false;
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

    const badges = slot.weaponBadgesByTheme[this.skinTheme];
    const badgeMats = slot.weaponBadgeMatsByTheme[this.skinTheme];
    for (const t of [1, 2, 3, 4, 5] as const) {
      const badge = badges[t];
      if (badge.visible) {
        badge.scale.set(badgeScale, badgeScale, 1);
        const mat = badgeMats[t];
        mat.opacity = badgeOpacity;
        mat.color.setRGB(brightness, brightness, brightness);
      }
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
      slot.group.position.set(LEFT_LANE_CENTER_X, this.queueSinkY, worldZ);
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
    boltDamage = 1
  ): void {
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    if (!this.active) {
      return;
    }

    this.spinClock += dt * 2.4;

    const beltSpeed =
      0.48 + Math.min(2.2, Math.max(this.slideProgress, this.rightSlideProgress)) * 3.8;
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
      this.slideProgress *= Math.exp(-7.4 * dt);
      if (this.slideProgress < 0.002) {
        this.slideProgress = 0;
      }
    }

    if (this.rightAdvanceLockTimer > 0) {
      this.rightAdvanceLockTimer = Math.max(0, this.rightAdvanceLockTimer - dt);
    }
    if (this.rightSlideProgress > 0.0005) {
      this.rightSlideProgress *= Math.exp(-7.4 * dt);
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

    // Keep the Center Walled Enemy River surging smoothly whenever gap > 16.5m
    let closestAliveZ = -999999;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] !== 0 && this.unitZ[i] > closestAliveZ) {
        closestAliveZ = this.unitZ[i];
      }
    }

    const gapAhead = squadZ - closestAliveZ;
    const speedBoost =
      this.siegeDistance > 20.0 && closestAliveZ > -900000 && gapAhead > 16.5 ? 1.58 : 1.0;
    const stepSpeed = this.marchSpeed * speedBoost;
    this.siegeDistance = Math.min(this.siegeColumnSpan, this.siegeDistance + stepSpeed * dt);
    this.marchPhase += dt * 13.2 * (speedBoost > 1 ? 1.28 : 1.0);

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

    const cadence = Math.max(0.6, threatCadenceMult);
    const shooterTelegraphDur = SPLIT_SHOOTER_TELEGRAPH_BASE_SEC / Math.sqrt(cadence);
    const chargerTelegraphDur = SPLIT_CHARGER_TELEGRAPH_BASE_SEC / Math.sqrt(cadence);
    const maxConcurrentShooters = cadence >= 1.7 ? 4 : cadence >= 1.3 ? 3 : 2;
    const maxConcurrentChargers = cadence >= 1.7 ? 4 : cadence >= 1.3 ? 3 : 2;

    this.shooterCooldown = Math.max(0, this.shooterCooldown - dt);
    this.chargerCooldown = Math.max(0, this.chargerCooldown - dt);

    let activeShooters = 0;
    let activeChargers = 0;
    let bestShooter0 = -1;
    let bestShooterScore0 = Infinity;
    let bestShooter1 = -1;
    let bestShooterScore1 = Infinity;
    let bestCharger0 = -1;
    let bestChargerZ0 = -999999;
    let bestCharger1 = -1;
    let bestChargerZ1 = -999999;

    let alive = 0;
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      if (this.unitHitFlash[i] > 0) {
        this.unitHitFlash[i] = Math.max(0, this.unitHitFlash[i] - dt * 26.0);
      }

      const uz = this.unitZ[i];
      const distZ = squadZ - uz;
      const cState = this.unitChargeState[i];
      let rushMul = 1.0;

      if (this.unitIsCharger[i] === 1 && cState > 0) {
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
      } else if (this.unitIsShooter[i] === 1 && cState === 1) {
        activeShooters++;
        rushMul = 0.32;
        this.unitChargeTimer[i] -= dt;
        const prog = 1 - Math.max(0, this.unitChargeTimer[i] / shooterTelegraphDur);
        this.unitHitFlash[i] = Math.max(this.unitHitFlash[i], 0.25 + prog * 0.36);
        if (projectileSystem) {
          projectileSystem.pushShooterTelegraph(this.unitX[i], uz, prog);
        }
        if (this.unitChargeTimer[i] <= 0) {
          this.unitChargeState[i] = 0;
          if (projectileSystem && distZ >= 5.5 && distZ <= 44) {
            const boltSpeed = ENEMY_BOLT_BASE_SPEED * (0.96 + cadence * 0.14);
            projectileSystem.spawnBolt(this.unitX[i], uz + 0.65, boltSpeed, boltDamage);
            this.lastStepFiredBolt = true;
          }
        }
      } else if (this.unitIsShooter[i] === 1 && distZ >= 8.5 && distZ <= 42) {
        const score = Math.abs(this.unitX[i] - squadX) + distZ * 0.14;
        if (score < bestShooterScore0) {
          bestShooter1 = bestShooter0;
          bestShooterScore1 = bestShooterScore0;
          bestShooter0 = i;
          bestShooterScore0 = score;
        } else if (score < bestShooterScore1) {
          bestShooter1 = i;
          bestShooterScore1 = score;
        }
      } else if (this.unitIsCharger[i] === 1 && distZ >= 8.0 && distZ <= 35) {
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

      // Once a center-channel trooper clears the dual divider nose (`dividerTipZ`),
      // they spill into the open foreground Breach Arena and fan toward `(squadX, squadZ)`!
      if (uz > this.dividerTipZ + 0.20) {
        const fanOffset = ((i % 5) - 2) * 0.44;
        const targetX = Math.max(
          -SOLDIER_SAFE_LIMIT_X,
          Math.min(SOLDIER_SAFE_LIMIT_X, squadX + fanOffset)
        );
        const dx = targetX - this.unitX[i];
        const dz = Math.max(0.35, squadZ + 0.25 - uz);
        const dist = Math.hypot(dx, dz);
        const breachMul = (this.unitRank[i] === 2 ? 1.16 : 1.32) * rushMul;
        const chargeStep = stepSpeed * this.unitSpeedMul[i] * breachMul * dt;
        const inv = 1 / Math.max(0.001, dist);
        this.unitX[i] = Math.max(
          -SOLDIER_SAFE_LIMIT_X,
          Math.min(SOLDIER_SAFE_LIMIT_X, this.unitX[i] + dx * inv * chargeStep)
        );
        this.unitZ[i] += Math.max(stepSpeed * 0.54 * rushMul * dt, dz * inv * chargeStep);
      } else {
        const advance = stepSpeed * this.unitSpeedMul[i] * rushMul * dt;
        this.unitZ[i] += advance;
        if (this.unitIsGolden[i] === 1) {
          const weaveVel = Math.sin(this.marchPhase * 0.42 + i * 1.7) * 1.45;
          this.unitX[i] = Math.max(-1.35, Math.min(1.35, this.unitX[i] + weaveVel * dt));
        }
      }

      alive++;
    }

    if (
      projectileSystem &&
      boltDamage > 0 &&
      this.shooterCooldown <= 0 &&
      activeShooters < maxConcurrentShooters &&
      bestShooter0 >= 0
    ) {
      const budget = Math.min(maxConcurrentShooters - activeShooters, 2);
      this.unitChargeState[bestShooter0] = 1;
      this.unitChargeTimer[bestShooter0] = shooterTelegraphDur;
      if (budget >= 2 && bestShooter1 >= 0) {
        this.unitChargeState[bestShooter1] = 1;
        this.unitChargeTimer[bestShooter1] = shooterTelegraphDur + 0.10;
      }
      this.shooterCooldown = 1.05 / cadence;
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
  }

  public getProgress(): number {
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
    return Math.max(0, this.queueTotal - this.queueCursor);
  }

  public getRightQueueRemaining(): number {
    return Math.max(0, this.rightQueueTotal - this.rightQueueCursor);
  }

  public getFrontBarrelPosition(): { x: number; z: number } | null {
    if (!this.active || this.retractedForBoss || this.queueCursor >= this.queueTotal) {
      return null;
    }
    return {
      x: LEFT_LANE_CENTER_X,
      z: this.sectorBaseZ - evalSplitQueueOffsetZ(this.slideProgress),
    };
  }

  public getClosestRightTarget(maxAheadMeters = 52): { x: number; z: number } | null {
    if (!this.active || this.rightAliveCount <= 0) {
      return null;
    }
    let bestZ = -999999;
    let bestX = CENTER_HORDE_X;
    const cutoffZ = this.sectorBaseZ - maxAheadMeters;

    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const uz = this.unitZ[i];
      if (uz >= cutoffZ && uz > bestZ) {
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
   * Blocks bullets that hit or attempt to cross EITHER solid ballistic Divider Wall
   * (`SPLIT_LEFT_DIVIDER_X = -2.04` or `SPLIT_RIGHT_DIVIDER_X = +2.04`, `z <= dividerTipZ`).
   */
  public checkDividerWallBlock(bx: number, bz: number, prevBx: number): boolean {
    if (!this.active || this.retractedForBoss) {
      return false;
    }
    if (bz > this.dividerTipZ + 0.18) {
      return false;
    }
    for (const wallX of [SPLIT_LEFT_DIVIDER_X, SPLIT_RIGHT_DIVIDER_X] as const) {
      if (Math.abs(bx - wallX) < 0.22) {
        return true;
      }
      if (
        (prevBx < wallX - 0.02 && bx >= wallX - 0.02) ||
        (prevBx > wallX + 0.02 && bx <= wallX + 0.02)
      ) {
        return true;
      }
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
      bx > SPLIT_LEFT_DIVIDER_X - 0.16
    ) {
      return _missResult;
    }

    const frontSlot = this.visualSlots[0];
    if (frontSlot.entityId === lastHitId || lastHitId === 699) {
      return _missResult;
    }

    const barrelZ = this.sectorBaseZ - evalSplitQueueOffsetZ(this.slideProgress);
    const minZ = Math.min(bz, prevBz) - 1.25;
    const maxZ = Math.max(bz, prevBz) + 1.25;
    if (barrelZ < minZ || barrelZ > maxZ) {
      return _missResult;
    }
    if (Math.abs(bx - LEFT_LANE_CENTER_X) > BARREL_HIT_HALF_WIDTH_X) {
      return _missResult;
    }

    if (this.advanceLockTimer > 0 || this.slideProgress > 0.16) {
      return {
        type: 'BARREL_HIT',
        entityId: 699,
        hitX: bx,
        hitZ: barrelZ + 0.85,
      };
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
      this.advanceLockTimer = 0.50;
      this.bindLeftQueueSlots(true);
      this.syncQueuePositions();

      return {
        type: 'NODE_CLEARED',
        entityId: clearedEntityId,
        worldX: LEFT_LANE_CENTER_X,
        worldZ: barrelZ,
        reward: clearedReward,
        isRightMegaVault: false,
      };
    }

    this.updateTireLayerVisibility(frontSlot, this.frontBarrelHp, this.frontBarrelMaxHp);
    frontSlot.hpTex.redrawIfDirty(this.frontBarrelHp, frontSlot.flashTimer);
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
      this.rightQueueCursor >= this.rightQueueTotal ||
      bx < SPLIT_RIGHT_DIVIDER_X + 0.16
    ) {
      return _missResult;
    }

    const frontSlot = this.rightVisualSlots[0];
    if (frontSlot.entityId === lastHitId || lastHitId === 698) {
      return _missResult;
    }

    const barrelZ = this.sectorBaseZ - evalSplitQueueOffsetZ(this.rightSlideProgress);
    const minZ = Math.min(bz, prevBz) - 1.25;
    const maxZ = Math.max(bz, prevBz) + 1.25;
    if (barrelZ < minZ || barrelZ > maxZ) {
      return _missResult;
    }
    if (Math.abs(bx - RIGHT_VAULT_CENTER_X) > BARREL_HIT_HALF_WIDTH_X) {
      return _missResult;
    }

    if (this.rightAdvanceLockTimer > 0 || this.rightSlideProgress > 0.16) {
      return {
        type: 'BARREL_HIT',
        entityId: 698,
        hitX: bx,
        hitZ: barrelZ + 0.85,
      };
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
      this.rightAdvanceLockTimer = 0.56;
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
    frontSlot.hpTex.redrawIfDirty(this.frontRightBarrelHp, frontSlot.flashTimer);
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
    if (!this.active || this.barrelCount <= 0) {
      return { status: 'MISS', entityId: -1 };
    }
    if (
      bz <= this.dividerTipZ &&
      (bx < SPLIT_LEFT_DIVIDER_X + 0.14 || bx > SPLIT_RIGHT_DIVIDER_X - 0.14)
    ) {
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
    if (!this.active || this.rightAliveCount <= 0) {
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
        if (this.lastKillCount < this.lastKills.length) {
          const slot = this.lastKills[this.lastKillCount++];
          slot.x = this.unitX[i];
          slot.z = this.unitZ[i];
          slot.isHeavy = this.unitRank[i] === 2;
          slot.stoppedCharger = wasCharging;
          slot.isGolden = this.unitIsGolden[i] === 1;
          slot.coinReward = wasCharging
            ? Math.round(this.unitCoins[i] * 1.5)
            : this.unitCoins[i];
        }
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
    lastHitId: number
  ): { status: 'MISS' | 'HIT' | 'KILL'; entityId: number } {
    if (!this.active || this.rightAliveCount <= 0) {
      return { status: 'MISS', entityId: -1 };
    }
    // Bullets outside the Center Channel past the dual divider tips cannot hit Center-Channel troopers
    if (
      bz <= this.dividerTipZ &&
      (bx < SPLIT_LEFT_DIVIDER_X + 0.14 || bx > SPLIT_RIGHT_DIVIDER_X - 0.14)
    ) {
      return { status: 'MISS', entityId: -1 };
    }

    let bestIdx = -1;
    let bestZ = -999999;
    const segMinZ = Math.min(bz, prevBz);
    const segMaxZ = Math.max(bz, prevBz);
    const maxReachZ = this.sectorBaseZ - 64;

    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const uz = this.unitZ[i];
      if (uz < maxReachZ) {
        continue;
      }
      const uEntityId = 20000 + i;
      if (uEntityId === lastHitId) {
        continue;
      }
      const hitRad = this.unitRank[i] === 2 ? 0.80 : 0.56;
      if (uz < segMinZ - hitRad || uz > segMaxZ + hitRad) {
        continue;
      }
      if (Math.abs(bx - this.unitX[i]) > hitRad) {
        continue;
      }
      if (uz > bestZ) {
        bestZ = uz;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) {
      return { status: 'MISS', entityId: -1 };
    }

    const hitEntityId = 20000 + bestIdx;
    this.unitHitFlash[bestIdx] = 1.0;
    this.unitHp[bestIdx] -= damage;

    if (this.unitHp[bestIdx] <= 0) {
      const wasCharging =
        this.unitIsCharger[bestIdx] === 1 && this.unitChargeState[bestIdx] === 2;
      this.unitAlive[bestIdx] = 0;
      this.unitChargeState[bestIdx] = 0;
      this.rightAliveCount = Math.max(0, this.rightAliveCount - 1);
      this.lastKill.x = this.unitX[bestIdx];
      this.lastKill.z = this.unitZ[bestIdx];
      this.lastKill.isHeavy = this.unitRank[bestIdx] === 2;
      this.lastKill.stoppedCharger = wasCharging;
      this.lastKill.isGolden = this.unitIsGolden[bestIdx] === 1;
      this.lastKill.coinReward = wasCharging
        ? Math.round(this.unitCoins[bestIdx] * 1.5)
        : this.unitCoins[bestIdx];
      return { status: 'KILL', entityId: hitEntityId };
    }

    return { status: 'HIT', entityId: hitEntityId };
  }

  public resolveSquadCollision(
    squadX: number,
    squadZ: number,
    playerLogicalSquad: number,
    chargerDamageBonus = 1
  ): { playerLosses: number; hitX: number; hitZ: number; hitByCharger: boolean } | null {
    if (!this.active || this.rightAliveCount <= 0 || playerLogicalSquad <= 0) {
      return null;
    }

    const squadHalfW = computeSquadOuterRadius(playerLogicalSquad);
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
      const breachedDefenseLine = uz > squadZ + 1.35;

      if (directClash || breachedDefenseLine) {
        const dmg = isRushingCharger
          ? 4 + Math.max(1, chargerDamageBonus)
          : isHeavy
            ? 4
            : 2;
        if (isRushingCharger) {
          hitByCharger = true;
        }
        totalLosses += dmg;
        impactX = directClash ? ux : squadX;
        impactZ = directClash ? uz : squadZ;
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

  public pushInstances(renderer: InstancedBatchRenderer, isCombatMoving: boolean): void {
    if (!this.active) {
      return;
    }
    const minRenderZ = this.sectorBaseZ - 118;
    const maxRenderZ = this.sectorBaseZ + 10;

    if (this.rightAliveCount > 0) {
      for (let i = 0; i < this.totalTroopers; i++) {
        if (this.unitAlive[i] === 0) {
          continue;
        }
        const uz = this.unitZ[i];
        if (uz < minRenderZ || uz > maxRenderZ) {
          continue;
        }
        const rank = this.unitRank[i];
        if (rank === 2) {
          renderer.pushHeavyEnemySoldier(
            this.unitX[i],
            uz,
            this.marchPhase + i * 0.55,
            this.unitHitFlash[i],
            isCombatMoving
          );
        } else {
          renderer.pushEnemySoldier(
            this.unitX[i],
            uz,
            this.marchPhase + i * 0.78,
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
    for (let i = 0; i < this.totalTroopers; i++) {
      if (this.unitAlive[i] !== 0 && this.unitZ[i] > this.dividerTipZ + 0.20) {
        count++;
      }
    }
    return count;
  }
}
