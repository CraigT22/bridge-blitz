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
  SPLIT_DIVIDER_X,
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
import {
  SHARED_BARREL_GEOS,
  SHARED_DRUM_TEX,
  SHARED_GLOW_TEX,
  SHARED_HOOP_GEO,
} from './SupplyDrum';

// Asymmetric Split Causeway Columns around SPLIT_DIVIDER_X (-0.88):
// - Left Power-Up Column [-6.12, -0.88] = 5.24m wide (0.75x = 25% smaller than Right!) -> center -3.50
// - Right Enemy Column   [-0.88, +6.12] = 7.00m wide -> center +2.62
export const LEFT_LANE_CENTER_X = -3.50;
export const RIGHT_LANE_CENTER_X = 2.62;
const VISIBLE_QUEUE_SLOTS = SPLIT_QUEUE_VISIBLE_SLOTS;
const LEFT_BARREL_SCALE_X = 1.46;
const LEFT_BARREL_SCALE_YZ = 1.14;
const BARREL_HIT_HALF_WIDTH_X = 2.42;
const LEFT_GATE_PANEL_WIDTH = 4.44;
const LEFT_GATE_PANEL_HEIGHT = 1.78;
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
    };

const _missResult: SplitBarrelHitResult = { type: 'NONE' };

const GATE_OPACITY_CURVE = [1.0, 0.98, 0.94, 0.90, 0.84, 0.76, 0.64, 0.46, 0.24] as const;
const HP_OPACITY_CURVE = [1.0, 0.85, 0.58, 0.36, 0.22, 0.12, 0.06, 0.02, 0.0] as const;
const BADGE_OPACITY_CURVE = [1.0, 0.98, 0.95, 0.92, 0.86, 0.78, 0.66, 0.48, 0.22] as const;
const BADGE_SCALE_CURVE = [1.0, 1.06, 1.12, 1.16, 1.16, 1.14, 1.08, 0.98, 0.86] as const;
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

  // Recessed armored conveyor slats
  for (let y = 0; y < 256; y += 64) {
    ctx.fillStyle = '#1a2539';
    ctx.fillRect(16, y + 4, 224, 52);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(16, y + 4, 224, 3);
    ctx.fillStyle = 'rgba(5, 8, 16, 0.65)';
    ctx.fillRect(16, y + 54, 224, 4);
  }

  // Side guide ticks
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  for (let y = 12; y < 256; y += 32) {
    ctx.fillRect(6, y, 8, 14);
    ctx.fillRect(242, y, 8, 14);
  }

  // Crisp glowing forward (+Z toward squad) chevrons tinted by material color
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

  // Bright chamfered corner dock brackets + center forward chevron
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'square';
  const c = 48;
  // Top-left
  ctx.beginPath();
  ctx.moveTo(14, 14 + c);
  ctx.lineTo(14, 14);
  ctx.lineTo(14 + c, 14);
  ctx.stroke();
  // Top-right
  ctx.beginPath();
  ctx.moveTo(242 - c, 14);
  ctx.lineTo(242, 14);
  ctx.lineTo(242, 14 + c);
  ctx.stroke();
  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(14, 242 - c);
  ctx.lineTo(14, 242);
  ctx.lineTo(14 + c, 242);
  ctx.stroke();
  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(242 - c, 242);
  ctx.lineTo(242, 242);
  ctx.lineTo(242, 242 - c);
  ctx.stroke();

  ctx.lineWidth = 8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(86, 178);
  ctx.lineTo(128, 206);
  ctx.lineTo(170, 178);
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

interface LeftQueueVisualSlot {
  readonly entityId: number;
  readonly group: THREE.Group;
  readonly barrelPivot: THREE.Group;
  readonly barrelMat: THREE.MeshStandardMaterial;
  readonly hoopMat: THREE.MeshStandardMaterial;
  readonly hpTex: EditableArcadeHpTexture;
  readonly hpMat: THREE.MeshBasicMaterial;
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
  flashTimer: number;
  flashCooldown: number;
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

  public queueCursor = 0;
  public queueTotal = 0;
  public frontBarrelMaxHp = 15;
  public frontBarrelHp = 15;

  // Right-Lane Multi-Echelon Battalion SoA (zero per-frame allocations)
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

  // Periodic explosive barrels inside Right-Corridor enemy echelons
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
  private readonly pylonMat: THREE.MeshStandardMaterial;
  private readonly conveyorGroup = new THREE.Group();
  private readonly conveyorBeltTex: THREE.Texture;
  private readonly conveyorBeltMat: THREE.MeshBasicMaterial;
  private readonly conveyorTrimMat: THREE.MeshBasicMaterial;
  private queueDefs: ReadonlyArray<SplitBarrelNodeDefinition> = [];
  private readonly visualSlots: LeftQueueVisualSlot[] = [];
  private slideProgress = 0;
  private advanceLockTimer = 0;
  private spinClock = 0;
  private queueSinkY = 0;
  private shooterCooldown = 1.1;
  private chargerCooldown = 1.9;

  // Golden Squad Celebration Ring + Rising Starburst (triggered on barrel+gate break!)
  private readonly celebrationGroup = new THREE.Group();
  private readonly celebrationOuterRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationInnerRingMat: THREE.MeshBasicMaterial;
  private readonly celebrationGlowDiscMat: THREE.MeshBasicMaterial;
  private readonly celebrationSparks: THREE.Mesh[] = [];
  private readonly celebrationSparkMat: THREE.MeshBasicMaterial;
  private celebrationTimer = 0;

  constructor() {
    this.pylonMat = new THREE.MeshStandardMaterial({
      color: 0x18f2c8,
      emissive: 0x065448,
      roughness: 0.28,
      metalness: 0.34,
    });

    // Motorized Left-Lane Armory Conveyor spanning the full 108m split divider length
    this.conveyorBeltTex = getConveyorBeltTexture();
    this.conveyorBeltMat = new THREE.MeshBasicMaterial({
      map: this.conveyorBeltTex,
      color: 0x22e4cc,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.conveyorTrimMat = new THREE.MeshBasicMaterial({
      color: 0x20f4d8,
    });
    const conveyorBeltMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(4.06, 108),
      this.conveyorBeltMat
    );
    conveyorBeltMesh.rotation.x = -Math.PI / 2;
    conveyorBeltMesh.position.set(0, 0.018, 0);
    this.conveyorGroup.add(conveyorBeltMesh);

    const railBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1d2a3d,
      roughness: 0.42,
      metalness: 0.52,
    });
    const sideRailGeo = new THREE.BoxGeometry(0.14, 0.10, 108);
    const trimRailGeo = new THREE.BoxGeometry(0.055, 0.04, 108);
    for (const sign of [-1, 1] as const) {
      const rail = new THREE.Mesh(sideRailGeo, railBodyMat);
      rail.position.set(sign * 2.06, 0.05, 0);
      const trim = new THREE.Mesh(trimRailGeo, this.conveyorTrimMat);
      trim.position.set(sign * 1.96, 0.11, 0);
      this.conveyorGroup.add(rail, trim);
    }
    this.conveyorGroup.visible = false;
    this.root.add(this.conveyorGroup);

    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x070c14,
      side: THREE.BackSide,
    });
    const barrelOutlineMat = new THREE.MeshBasicMaterial({
      color: 0x070c14,
      side: THREE.BackSide,
    });

    const postGeo = new THREE.CylinderGeometry(0.135, 0.18, 3.22, 6);
    const postOutlineGeo = new THREE.CylinderGeometry(0.185, 0.23, 3.28, 6);
    const capGeo = new THREE.OctahedronGeometry(0.19, 0);
    const capOutlineGeo = new THREE.OctahedronGeometry(0.24, 0);
    const shadowGeo = new THREE.CircleGeometry(1.92, 10);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x05080d,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    const bayPadTex = getBayPadTexture();
    const bayPadGeo = new THREE.PlaneGeometry(3.96, 4.10);
    const beamTex = getMilestoneBeamTexture();
    const beamGeo = new THREE.CylinderGeometry(0.84, 1.32, 3.85, 12, 1, true);
    const badgeGeo = new THREE.PlaneGeometry(2.58, 0.74);
    const coinBadgeGeo = new THREE.PlaneGeometry(2.38, 0.68);

    for (let s = 0; s < VISIBLE_QUEUE_SLOTS; s++) {
      const group = new THREE.Group();
      group.position.set(LEFT_LANE_CENTER_X, 0, -evalSplitQueueOffsetZ(s));

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.set(0, 0.022, 0.06);
      group.add(shadow);

      // Glowing per-bay dock pad
      const bayPadMat = new THREE.MeshBasicMaterial({
        map: bayPadTex,
        color: 0x24f0d4,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const bayPadMesh = new THREE.Mesh(bayPadGeo, bayPadMat);
      bayPadMesh.rotation.x = -Math.PI / 2;
      bayPadMesh.position.set(0, 0.025, -0.35);
      group.add(bayPadMesh);

      // Vertical milestone spotlight cone for Weapons, Jackpots & Coin Vaults
      const milestoneBeamMat = new THREE.MeshBasicMaterial({
        map: beamTex,
        color: 0xffcf48,
        transparent: true,
        opacity: 0.20,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const milestoneBeamMesh = new THREE.Mesh(beamGeo, milestoneBeamMat);
      milestoneBeamMesh.position.set(0, 1.94, -1.65);
      milestoneBeamMesh.visible = false;
      group.add(milestoneBeamMesh);

      // Chunky Armored Ordnance Barrel filling ~68% of the Left Power-Up Column width (comp silhouette!)
      const barrelPivot = new THREE.Group();
      barrelPivot.scale.set(LEFT_BARREL_SCALE_X, LEFT_BARREL_SCALE_YZ, LEFT_BARREL_SCALE_YZ);

      const barrelMat = new THREE.MeshStandardMaterial({
        color: 0x7ceef2,
        map: SHARED_DRUM_TEX,
        roughness: 0.38,
        metalness: 0.36,
        emissive: 0x000000,
      });
      const hoopMat = new THREE.MeshStandardMaterial({
        color: 0x8cc8ff,
        roughness: 0.28,
        metalness: 0.48,
        emissive: 0x000000,
      });

      const barrelMesh = new THREE.Mesh(SHARED_BARREL_GEOS.bodyGeo, barrelMat);
      barrelMesh.position.y = 1.02;
      barrelPivot.add(barrelMesh);

      for (const hx of [-0.68, 0.68]) {
        const hoop = new THREE.Mesh(SHARED_HOOP_GEO, hoopMat);
        hoop.position.set(hx, 1.02, 0);
        barrelPivot.add(hoop);
      }

      const barrelOutline = new THREE.Mesh(SHARED_BARREL_GEOS.outlineGeo, barrelOutlineMat);
      barrelOutline.position.y = 1.02;
      barrelPivot.add(barrelOutline);
      group.add(barrelPivot);

      // Compact Dark-Glass Tactical HUD HP Plaque mounted low on barrel face (cleanly below raised gates!)
      const hpTex = new EditableArcadeHpTexture();
      const hpMat = new THREE.MeshBasicMaterial({
        map: hpTex.texture,
        transparent: true,
        depthWrite: false,
      });
      const hpMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.38, 1.18), hpMat);
      hpMesh.position.set(0, 0.94, 1.32);
      hpMesh.renderOrder = (VISIBLE_QUEUE_SLOTS - s) * 2 + 1;
      group.add(hpMesh);

      // Sleek Half-Bridge Hex-Grid Holo-Gate Arch tucked tightly behind pod (`z = -1.70`)
      const gateArchGroup = new THREE.Group();
      gateArchGroup.position.set(0, 0, -1.70);

      for (const px of [-LEFT_GATE_PANEL_WIDTH * 0.5 - 0.04, LEFT_GATE_PANEL_WIDTH * 0.5 + 0.04]) {
        const post = new THREE.Mesh(postGeo, this.pylonMat);
        post.position.set(px, 1.61, 0);
        const postOutline = new THREE.Mesh(postOutlineGeo, outlineMat);
        postOutline.position.set(px, 1.61, 0);
        const cap = new THREE.Mesh(capGeo, this.pylonMat);
        cap.position.set(px, 3.28, 0);
        const capOutline = new THREE.Mesh(capOutlineGeo, outlineMat);
        capOutline.position.set(px, 3.28, 0);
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
        new THREE.PlaneGeometry(LEFT_GATE_PANEL_WIDTH, LEFT_GATE_PANEL_HEIGHT),
        gateMat
      );
      gatePanel.position.set(0, 2.28, 0);
      gatePanel.renderOrder = (VISIBLE_QUEUE_SLOTS - s) * 2;
      gateArchGroup.add(gatePanel);
      group.add(gateArchGroup);

      // Paired 3D Weapon / Coin Pedestal behind barrel (`z = -1.55`)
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
      const glowHaloMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 2.35), glowHaloMat);
      glowHaloMesh.position.set(0, 0.06, -0.16);
      rewardPedestalGroup.add(glowHaloMesh);

      const coinGroup = createGoldCoinPickupGroup();
      coinGroup.scale.setScalar(1.22);
      rewardPedestalGroup.add(coinGroup);

      const coinBadgeMat = new THREE.MeshBasicMaterial({
        map: createStaticCoinBadgeTexture(80, this.skinTheme),
        transparent: true,
        depthWrite: false,
      });
      const coinBadgeMesh = new THREE.Mesh(coinBadgeGeo, coinBadgeMat);
      coinBadgeMesh.position.set(0, 0.96, 0.12);
      coinBadgeMesh.renderOrder = (VISIBLE_QUEUE_SLOTS - s) * 2;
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
        1: new THREE.Mesh(badgeGeo, mats[1]),
        2: new THREE.Mesh(badgeGeo, mats[2]),
        3: new THREE.Mesh(badgeGeo, mats[3]),
        4: new THREE.Mesh(badgeGeo, mats[4]),
        5: new THREE.Mesh(badgeGeo, mats[5]),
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
          badge.position.set(0, 1.02, 0.12);
          badge.renderOrder = (VISIBLE_QUEUE_SLOTS - s) * 2;
          badge.visible = false;
          rewardPedestalGroup.add(badge);
        }
      }

      group.add(rewardPedestalGroup);
      group.visible = false;
      this.root.add(group);

      this.visualSlots.push({
        entityId: 620 + s,
        group,
        barrelPivot,
        barrelMat,
        hoopMat,
        hpTex,
        hpMat,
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
        flashTimer: 0,
        flashCooldown: 0,
      });
    }

    // --- GOLDEN SQUAD CELEBRATION RING + RISING STARBURST ---
    this.celebrationGlowDiscMat = new THREE.MeshBasicMaterial({
      color: 0xffd24a,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowDisc = new THREE.Mesh(new THREE.CircleGeometry(2.35, 32), this.celebrationGlowDiscMat);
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

  private ensureSlotWeaponRig(
    slot: LeftQueueVisualSlot,
    theme: SkinThemeId,
    tier: WeaponTierId
  ): ShowcaseWeaponRig {
    const existing = slot.weaponRigsByTheme[theme][tier];
    if (existing) {
      return existing;
    }
    const rig = createShowcaseWeaponGroup(tier, theme);
    rig.root.scale.setScalar(1.82);
    rig.root.rotation.z = 0.14;
    rig.root.visible = false;
    slot.rewardPedestalGroup.add(rig.root);
    slot.weaponRigsByTheme[theme][tier] = rig;
    return rig;
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.skinTheme === theme) {
      return;
    }
    this.skinTheme = theme;
    if (theme === 'UNICORN') {
      this.pylonMat.color.setHex(0xff66cc);
      this.pylonMat.emissive.setHex(0x661248);
      this.conveyorBeltMat.color.setHex(0xd85cff);
      this.conveyorTrimMat.color.setHex(0xff70d4);
    } else {
      this.pylonMat.color.setHex(0x18f2c8);
      this.pylonMat.emissive.setHex(0x065448);
      this.conveyorBeltMat.color.setHex(0x22e4cc);
      this.conveyorTrimMat.color.setHex(0x20f4d8);
    }
    if (this.active) {
      this.bindLeftQueueSlots(false);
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
    this.queueSinkY = 0;
    this.celebrationTimer = 0;
    this.celebrationGroup.visible = false;
    this.conveyorGroup.position.set(
      LEFT_LANE_CENTER_X,
      0,
      sectorBaseZ - def.dividerStartZ - def.dividerLength * 0.5
    );
    this.conveyorGroup.scale.set(1, 1, Math.max(0.25, def.dividerLength / 108));
    this.conveyorGroup.visible = true;
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    this.shooterCooldown = 0.55;
    this.chargerCooldown = 1.05;

    this.queueDefs = def.leftQueue;
    this.queueTotal = def.leftQueue.length;
    this.queueCursor = 0;
    this.bindLeftQueueSlots(true);

    // Populate Right-Lane Multi-Echelon Army across the wider 7.00m Right Enemy Column [-0.88, +6.12]
    let idx = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_SPLIT_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }

    for (let e = 0; e < def.rightEchelons.length; e++) {
      const ech = def.rightEchelons[e];
      const cols = Math.max(2, ech.cols);
      const rows = Math.max(1, ech.rows);
      const minX = ech.rank === 2 ? -0.14 : -0.36;
      const maxX = ech.rank === 2 ? 5.30 : 5.54;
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
        this.barrelX[bIdx] = 2.6 + ((e % 8) === 0 ? -1.1 : 1.1);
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
          const rowStaggerX = (r % 2 === 0 ? -0.18 : 0.18) + hashX * (cols <= 4 ? 0.42 : 0.28);
          const frontCurve = Math.abs(u - 0.5) * (rowSpacingZ * 0.55);
          const jitterZ = hashZ * (rowSpacingZ * 0.28);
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
    this.conveyorGroup.visible = false;
    this.root.visible = false;
  }

  public retractQueueForBoss(): void {
    this.retractedForBoss = true;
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

    const isUnicorn = this.skinTheme === 'UNICORN';

    for (let s = 0; s < VISIBLE_QUEUE_SLOTS; s++) {
      const slot = this.visualSlots[s];
      const nodeIdx = this.queueCursor + s;
      if (nodeIdx >= this.queueTotal) {
        slot.boundNodeIndex = -1;
        slot.group.visible = false;
        continue;
      }

      const nodeDef = this.queueDefs[nodeIdx];
      slot.boundNodeIndex = nodeIdx;
      slot.group.visible = true;
      slot.flashTimer = 0;
      slot.flashCooldown = 0;
      slot.barrelMat.emissive.setRGB(0, 0, 0);
      slot.hoopMat.emissive.setRGB(0, 0, 0);
      slot.barrelPivot.scale.set(
        LEFT_BARREL_SCALE_X,
        LEFT_BARREL_SCALE_YZ,
        LEFT_BARREL_SCALE_YZ
      );

      const shownHp = s === 0 ? this.frontBarrelHp : nodeDef.barrelHp;
      slot.hpTex.redrawIfDirty(shownHp, 0);

      const reward = nodeDef.reward;
      if (reward.kind === 'GATE') {
        const isJackpot = reward.operator === 'MUL';
        slot.barrelMat.color.setHex(
          isJackpot
            ? isUnicorn
              ? 0x9c72ff
              : 0x38d2ff
            : isUnicorn
              ? 0xff92db
              : 0x6ceef0
        );
        slot.hoopMat.color.setHex(
          isJackpot ? 0xffd244 : isUnicorn ? 0xffe4fa : 0x8ec8ff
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
          LEFT_GATE_PANEL_WIDTH,
          0,
          isJackpot ? 'JACKPOT' : 'DEFAULT'
        );
      } else if (reward.kind === 'WEAPON') {
        const spec = getWeaponDisplaySpec(reward.weaponTier, this.skinTheme);
        slot.barrelMat.color.setHex(isUnicorn ? 0xff70c2 : 0xe2567c);
        slot.hoopMat.color.setHex(isUnicorn ? 0xffcf40 : 0xffbe3b);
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
        slot.barrelMat.color.setHex(isUnicorn ? 0xdca8ff : 0xa8c6e4);
        slot.hoopMat.color.setHex(0xffb830);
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
      this.applySlotQueueFocus(slot, s + this.slideProgress);
    }
  }

  /**
   * Smoothly modulates 9 visible conveyor bays (`effSlot = 0..8`) using progressive depth curves:
   * gates retain crisp legibility far down the 108m corridor with slightly boosted rear badges so
   * upcoming Weapons, Jackpots, and Coin Vaults pop effortlessly across perspective depth.
   */
  private applySlotQueueFocus(slot: LeftQueueVisualSlot, effSlot: number): void {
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
    for (let s = 0; s < VISIBLE_QUEUE_SLOTS; s++) {
      const slot = this.visualSlots[s];
      if (slot.boundNodeIndex < 0) {
        continue;
      }
      const effSlot = s + this.slideProgress;
      const worldZ = this.sectorBaseZ - evalSplitQueueOffsetZ(effSlot);
      slot.group.position.set(LEFT_LANE_CENTER_X, this.queueSinkY, worldZ);
      this.applySlotQueueFocus(slot, effSlot);
    }
  }

  public triggerSquadCelebration(squadX: number, squadZ: number): void {
    this.celebrationTimer = 0.72;
    this.celebrationGroup.position.set(squadX, 0, squadZ);
    this.celebrationGroup.visible = true;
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

    const beltSpeed = 0.48 + Math.min(2.2, this.slideProgress) * 3.8;
    this.conveyorBeltTex.offset.y = (this.conveyorBeltTex.offset.y + dt * beltSpeed) % 1;

    if (this.retractedForBoss) {
      this.queueSinkY = Math.max(-4.2, this.queueSinkY - dt * 14.0);
      this.conveyorGroup.position.y = this.queueSinkY * 0.25;
      if (this.queueSinkY <= -4.0) {
        this.conveyorGroup.visible = false;
        for (let s = 0; s < VISIBLE_QUEUE_SLOTS; s++) {
          this.visualSlots[s].group.visible = false;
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

    // Animate visible left-lane armored hex pods & weapon/bullion pedestals
    for (let s = 0; s < VISIBLE_QUEUE_SLOTS; s++) {
      const slot = this.visualSlots[s];
      if (slot.boundNodeIndex < 0 || !slot.group.visible) {
        continue;
      }

      if (slot.flashCooldown > 0) {
        slot.flashCooldown = Math.max(0, slot.flashCooldown - dt);
      }
      if (slot.flashTimer > 0) {
        slot.flashTimer = Math.max(0, slot.flashTimer - dt * 9.5);
        slot.barrelMat.emissive.setRGB(slot.flashTimer * 0.14, slot.flashTimer * 0.44, slot.flashTimer * 0.50);
        slot.hoopMat.emissive.setRGB(slot.flashTimer * 0.36, slot.flashTimer * 0.28, 0.06);
        const pop = 1 + slot.flashTimer * 0.055;
        slot.barrelPivot.scale.set(
          LEFT_BARREL_SCALE_X * pop,
          LEFT_BARREL_SCALE_YZ * (1 - slot.flashTimer * 0.03),
          LEFT_BARREL_SCALE_YZ * pop
        );
      } else {
        slot.barrelMat.emissive.setRGB(0, 0, 0);
        slot.hoopMat.emissive.setRGB(0, 0, 0);
        slot.barrelPivot.scale.set(
          LEFT_BARREL_SCALE_X,
          LEFT_BARREL_SCALE_YZ,
          LEFT_BARREL_SCALE_YZ
        );
      }

      if (s === 0) {
        slot.hpTex.redrawIfDirty(this.frontBarrelHp, slot.flashTimer);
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

    this.syncQueuePositions();

    // Animate Squad Celebration Ring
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

    // Punishing Tactical reinforcement sprint whenever gap > 16.5m so right lane never goes quiet!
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

      // Once a right-lane trooper clears the nose of the Divider Wall (`dividerTipZ`),
      // they peel left & chase into the open foreground Breach Arena toward `(squadX, squadZ)`
      // with natural per-unit lateral fan-out so front chasers stay readable instead of stacking!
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
          const weaveVel = Math.sin(this.marchPhase * 0.42 + i * 1.7) * 1.65;
          this.unitX[i] = Math.max(-0.32, Math.min(5.45, this.unitX[i] + weaveVel * dt));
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
        Math.abs(this.unitX[bestCharger1] - this.unitX[bestCharger0]) >= 1.4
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
    let bestX = RIGHT_LANE_CENTER_X;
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
   * Blocks bullets that hit or attempt to cross the solid ballistic Divider Wall (`x = SPLIT_DIVIDER_X`, `z <= dividerTipZ`).
   */
  public checkDividerWallBlock(bx: number, bz: number, prevBx: number): boolean {
    if (!this.active || this.retractedForBoss) {
      return false;
    }
    if (bz > this.dividerTipZ + 0.18) {
      return false;
    }
    if (Math.abs(bx - SPLIT_DIVIDER_X) < 0.28) {
      return true;
    }
    return (
      (prevBx < SPLIT_DIVIDER_X - 0.02 && bx >= SPLIT_DIVIDER_X - 0.02) ||
      (prevBx > SPLIT_DIVIDER_X + 0.02 && bx <= SPLIT_DIVIDER_X + 0.02)
    );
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
      bx > SPLIT_DIVIDER_X - 0.24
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

    // Absorb overkill volley bullets cleanly while the next barrel is sliding forward into the front slot!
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
      this.advanceLockTimer = 0.56;
      this.bindLeftQueueSlots(true);
      this.syncQueuePositions();

      return {
        type: 'NODE_CLEARED',
        entityId: clearedEntityId,
        worldX: LEFT_LANE_CENTER_X,
        worldZ: barrelZ,
        reward: clearedReward,
      };
    }

    frontSlot.hpTex.redrawIfDirty(this.frontBarrelHp, frontSlot.flashTimer);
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
    if (bz <= this.dividerTipZ && bx < SPLIT_DIVIDER_X + 0.22) {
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
    // Bullets inside the Left Corridor past the divider tip cannot hit Right-Corridor troopers
    if (bz <= this.dividerTipZ && bx < SPLIT_DIVIDER_X + 0.22) {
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
      // Also punish any enemy allowed to breach completely past the defense line (`uz > squadZ + 1.35`)!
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
