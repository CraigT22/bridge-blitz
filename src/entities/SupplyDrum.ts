import * as THREE from 'three';
import type {
  DrumRewardType,
  ObstacleLane,
  SkinThemeId,
  SupplyDrumDefinition,
  WeaponTierId,
} from '../core/types';
import { getWeaponDisplaySpec } from '../math/weaponMath';
import { EditableArcadeHpTexture } from '../rendering/CanvasLabelCache';
import {
  createGoldCoinPickupGroup,
  createPinkGirlRecruitPickupGroup,
  createRecruitPickupGroup,
} from '../rendering/ProceduralGeometries';
import {
  createShowcaseWeaponGroup,
  type ShowcaseWeaponRig,
} from '../rendering/WeaponRigFactory';
import {
  createPeriodicNormalMapFromCanvas,
  getSharedRadialShadowTexture,
} from '../rendering/ProceduralTextures';
import { applyAnalyticSkyIbl } from '../rendering/AnalyticSkyIbl';

export const DRUM_HIT_RADIUS_X = 1.72;
export const ROLLING_BARREL_DEFAULT_SPEED = 3.2;
export const ROLLING_BARREL_WAKE_DIST_Z = 48.0;
export const ROLLING_BARREL_CRASH_HALF_X = 1.28;
const BARREL_VISUAL_SCALE = 1.24;
const BARREL_ROLL_RADIUS = 1.24;

export function obstacleLaneToX(lane: ObstacleLane): number {
  switch (lane) {
    case 'LEFT':
      return -3.85;
    case 'RIGHT':
      return 3.85;
    case 'LEFT_MID':
      return -1.92;
    case 'RIGHT_MID':
      return 1.92;
    case 'CENTER':
    default:
      return 0;
  }
}

/**
 * Pure v8.2 Rolling Barrel Attrition Formula:
 * - Unbroken normal rolling barrels inflict heavy squad attrition (`2..8`, lethal if squad is low!).
 * - Red-banded Spiked Hazard Drums (`isHazard = true`) inflict brutal casualties (`3..12`, lethal when low!).
 * - Dodged barrels roll harmlessly past your flank.
 */
export function computeRollingBarrelAttrition(
  logicalSquad: number,
  remainingHp: number,
  initialHp: number,
  isHazard = false
): number {
  if (logicalSquad <= 0) {
    return 0;
  }
  const hpRatio = Math.max(0.25, Math.min(1.0, remainingHp / Math.max(1, initialHp)));
  if (isHazard) {
    const rawHazard = Math.max(
      3,
      Math.min(12, Math.ceil(logicalSquad * 0.42 * (0.65 + 0.35 * hpRatio)))
    );
    return Math.min(logicalSquad, rawHazard);
  }
  const rawAttrition = Math.max(
    2,
    Math.min(8, Math.ceil(logicalSquad * 0.28 * (0.60 + 0.40 * hpRatio)))
  );
  return Math.min(logicalSquad, rawAttrition);
}

export interface BarrelSquadCollisionEvent {
  readonly losses: number;
  readonly x: number;
  readonly z: number;
  readonly isHazard: boolean;
}

function createFallbackTexture(): THREE.Texture {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ribbed Titanium-Armor Rolling Barrel Texture Set (Albedo + Sobel Normal + Roughness)
 * with high-contrast circumferential stripes & rivets so local X-axis rolling motion pops!
 */
interface RollingBarrelMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture | null;
  readonly roughness: THREE.Texture | null;
}

function createRollingBarrelMaps(): RollingBarrelMaps {
  if (typeof document === 'undefined') {
    return { albedo: createFallbackTexture(), normal: null, roughness: null };
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  const hCanvas = document.createElement('canvas');
  hCanvas.width = 256;
  hCanvas.height = 256;
  const hCtx = hCanvas.getContext('2d')!;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = 256;
  rCanvas.height = 256;
  const rCtx = rCanvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#2a3c54');
  grad.addColorStop(0.20, '#46607e');
  grad.addColorStop(0.50, '#6280a2');
  grad.addColorStop(0.80, '#46607e');
  grad.addColorStop(1, '#2a3c54');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  hCtx.fillStyle = '#909090';
  hCtx.fillRect(0, 0, 256, 256);
  rCtx.fillStyle = '#848484';
  rCtx.fillRect(0, 0, 256, 256);

  // 8 circumferential ribbed barrel staves + alternating high-contrast warning chevrons so spin pops!
  const panelCount = 8;
  const panelW = 256 / panelCount;
  for (let i = 0; i < panelCount; i++) {
    const x = i * panelW;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(215, 240, 255, 0.16)' : 'rgba(10, 18, 30, 0.22)';
    ctx.fillRect(x, 0, panelW, 256);

    // Dark axial stave groove in albedo, height, and matte roughness
    ctx.fillStyle = 'rgba(8, 14, 24, 0.82)';
    ctx.fillRect(x, 0, 4, 256);
    hCtx.fillStyle = '#222222';
    hCtx.fillRect(x, 0, 4, 256);
    rCtx.fillStyle = '#d4d4d4';
    rCtx.fillRect(x, 0, 4, 256);

    // Glowing cyan/gold rolling marker bands (glossy painted enamel)
    ctx.fillStyle = i % 2 === 0 ? 'rgba(64, 248, 224, 0.72)' : 'rgba(255, 206, 68, 0.68)';
    ctx.fillRect(x + 7, 118, panelW - 12, 20);
    hCtx.fillStyle = '#b0b0b0';
    hCtx.fillRect(x + 7, 118, panelW - 12, 20);
    rCtx.fillStyle = '#4c4c4c';
    rCtx.fillRect(x + 7, 118, panelW - 12, 20);

    // Corner rivets (raised metallic dots)
    ctx.fillStyle = 'rgba(220, 240, 255, 0.72)';
    hCtx.fillStyle = '#ececec';
    rCtx.fillStyle = '#383838';
    for (const [rx, ry] of [
      [x + 8, 36],
      [x + panelW - 12, 36],
      [x + 8, 214],
      [x + panelW - 12, 214],
    ]) {
      ctx.fillRect(rx, ry, 5, 5);
      hCtx.fillRect(rx, ry, 5, 5);
      rCtx.fillRect(rx, ry, 5, 5);
    }
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.colorSpace = THREE.SRGBColorSpace;

  const normal = createPeriodicNormalMapFromCanvas(hCanvas, 2.0, 1, 1);
  normal.wrapT = THREE.ClampToEdgeWrapping;

  const roughness = new THREE.CanvasTexture(rCanvas);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.ClampToEdgeWrapping;

  return { albedo, normal, roughness };
}

/**
 * 12-Sided Ribbed Rolling Barrel Geometries (exports preserved as SHARED_BARREL_GEOS
 * for drop-in SplitCausewayController compatibility).
 */
function createRollingBarrelGeometries(): {
  bodyGeo: THREE.BufferGeometry;
  outlineGeo: THREE.BufferGeometry;
} {
  const buildBarrel = (inflate: number): THREE.BufferGeometry => {
    const pts: THREE.Vector2[] = [
      new THREE.Vector2(0.0, -1.16 - inflate),
      new THREE.Vector2(0.76 + inflate, -1.16 - inflate),
      new THREE.Vector2(0.95 + inflate, -0.96 - inflate * 0.35),
      new THREE.Vector2(0.98 + inflate, -0.42),
      new THREE.Vector2(1.03 + inflate, 0.0),
      new THREE.Vector2(0.98 + inflate, 0.42),
      new THREE.Vector2(0.95 + inflate, 0.96 + inflate * 0.35),
      new THREE.Vector2(0.76 + inflate, 1.16 + inflate),
      new THREE.Vector2(0.0, 1.16 + inflate),
    ];
    const geo = new THREE.LatheGeometry(pts, 12);
    geo.rotateZ(Math.PI / 2);
    geo.computeVertexNormals();
    return geo;
  };

  return {
    bodyGeo: buildBarrel(0),
    outlineGeo: buildBarrel(0.056),
  };
}

function createPlasmaHaloTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createFallbackTexture();
  }
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Pure neutral-white radial bloom so per-reward color tints (pink/emerald/gold/crimson) pop at full chroma!
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.62)');
  grad.addColorStop(0.72, 'rgba(255, 255, 255, 0.22)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  ctx.save();
  ctx.translate(64, 64);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.66)';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2;
    const rx = Math.cos(ang) * 45;
    const ry = Math.sin(ang) * 45;
    if (i === 0) ctx.moveTo(rx, ry);
    else ctx.lineTo(rx, ry);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRecruitValueTexture(skinTheme: SkinThemeId, value: number): THREE.Texture {
  if (typeof document === 'undefined') {
    return createFallbackTexture();
  }
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 104;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 160, 104);

  const isUnicorn = skinTheme === 'UNICORN';
  const count = Math.max(1, Math.round(value));
  const label = `+${count}`;
  const x = 10;
  const y = 12;
  const w = 140;
  const h = 80;
  const cut = 18;

  // Chamfered pill plaque with crisp dark bevel
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();

  const fillGrad = ctx.createLinearGradient(0, y, 0, y + h);
  if (isUnicorn) {
    fillGrad.addColorStop(0, '#c81d78');
    fillGrad.addColorStop(1, '#580a3e');
  } else {
    fillGrad.addColorStop(0, '#1058b8');
    fillGrad.addColorStop(1, '#08224a');
  }
  ctx.fillStyle = fillGrad;
  ctx.fill();

  ctx.lineWidth = 8;
  ctx.strokeStyle = '#080c16';
  ctx.stroke();

  // Glowing saturated rim border (pink/gold for Unicorn, hero cobalt-cyan for Tactical)
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = isUnicorn ? '#ff5cd6' : '#38e8ff';
  ctx.stroke();

  // Inner top highlight accent bar
  ctx.fillStyle = isUnicorn ? '#ffe45e' : '#b8f4ff';
  ctx.fillRect(x + 24, y + 6, w - 48, 4);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fontSize = label.length >= 3 ? 48 : 58;
  ctx.font = `900 ${fontSize}px "Segoe UI", Roboto, system-ui, sans-serif`;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 10;
  ctx.strokeStyle = isUnicorn ? '#28041c' : '#040c18';
  ctx.strokeText(label, 80, 56);
  ctx.fillStyle = isUnicorn ? '#ffe96b' : '#ffffff';
  ctx.fillText(label, 80, 56);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHazardWarningTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createFallbackTexture();
  }
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Bold crimson-gold caution diamond/triangle with crisp black cel stroke
  ctx.beginPath();
  ctx.moveTo(64, 10);
  ctx.lineTo(118, 110);
  ctx.lineTo(10, 110);
  ctx.closePath();
  ctx.fillStyle = '#ff244c';
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#080e16';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(64, 24);
  ctx.lineTo(104, 100);
  ctx.lineTo(24, 100);
  ctx.closePath();
  ctx.strokeStyle = '#ffd240';
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = '#fff5cc';
  ctx.font = '900 58px "Segoe UI", Roboto, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', 64, 72);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const SHARED_DRUM_MAPS = createRollingBarrelMaps();
export const SHARED_DRUM_TEX = SHARED_DRUM_MAPS.albedo;
export const SHARED_BARREL_GEOS = createRollingBarrelGeometries();
export const SHARED_GLOW_TEX = createPlasmaHaloTexture();
export const SHARED_HAZARD_SIGN_TEX = createHazardWarningTexture();
const SHARED_RECRUIT_BADGE_GEO = new THREE.PlaneGeometry(1.18, 0.76);
const SHARED_RECRUIT_BADGE_CACHE = new Map<string, THREE.MeshBasicMaterial>();

function getSharedRecruitBadgeMaterial(
  skinTheme: SkinThemeId,
  value: number
): THREE.MeshBasicMaterial {
  const safeVal = Math.max(1, Math.min(99, Math.round(value)));
  const key = `${skinTheme}:${safeVal}`;
  let mat = SHARED_RECRUIT_BADGE_CACHE.get(key);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({
      map: createRecruitValueTexture(skinTheme, safeVal),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    SHARED_RECRUIT_BADGE_CACHE.set(key, mat);
  }
  return mat;
}
export const SHARED_SPIKE_GEO = new THREE.ConeGeometry(0.17, 0.44, 5);
export const SHARED_HOOP_GEO = (() => {
  const g = new THREE.CylinderGeometry(1.03, 1.03, 0.22, 12, 1, true);
  g.rotateZ(Math.PI / 2);
  return g;
})();

export class SupplyDrumSlot {
  public readonly entityId: number;
  public readonly root = new THREE.Group();
  public active = false;
  public broken = false;
  public x = 0;
  public z = 0;
  public rollSpeed = ROLLING_BARREL_DEFAULT_SPEED;
  public rollAngleX = 0;
  public isRolling = false;
  public isHazard = false;
  public initialHp = 25;
  public remainingHp = 25;
  public rewardType: DrumRewardType = 'COINS';
  public rewardValue = 20;

  private skinTheme: SkinThemeId = 'UNICORN';
  private readonly drumBodyGroup = new THREE.Group();
  private readonly spikeRingGroup = new THREE.Group();
  private readonly drumMat: THREE.MeshStandardMaterial;
  private readonly hoopMat: THREE.MeshStandardMaterial;
  private readonly hpLabelMesh: THREE.Mesh;
  private readonly hpLabelTex: EditableArcadeHpTexture;
  private readonly pickupPivot = new THREE.Group();
  private readonly glowHaloMesh: THREE.Mesh;
  private readonly hazardSignMesh: THREE.Mesh;
  private readonly recruitBadgeMesh: THREE.Mesh;
  private readonly coinGroup: THREE.Group;
  private readonly recruitGroups: Record<SkinThemeId, THREE.Group>;
  private readonly weaponRigsByTheme: Record<SkinThemeId, Record<WeaponTierId, ShowcaseWeaponRig>>;

  private flashTimer = 0;
  private flashCooldown = 0;
  private spinAngle = 0;
  private baseHaloOpacity = 0.42;

  constructor(slotIndex: number) {
    this.entityId = 300 + slotIndex;

    // Grounded feathered directional contact shadow beneath rolling barrel (offset slightly along evening sun)
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(3.65, 4.05),
      new THREE.MeshBasicMaterial({
        map: getSharedRadialShadowTexture(),
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0.22, 0.022, 0.34);
    this.root.add(shadow);

    this.drumMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: SHARED_DRUM_MAPS.albedo,
      normalMap: SHARED_DRUM_MAPS.normal,
      normalScale: new THREE.Vector2(0.52, 0.52),
      roughnessMap: SHARED_DRUM_MAPS.roughness,
      roughness: 0.88,
      metalness: 0.44,
      emissive: 0x000000,
    });
    applyAnalyticSkyIbl(this.drumMat, 'supply-drum-ibl-v1', { strength: 0.78 });

    this.hoopMat = new THREE.MeshStandardMaterial({
      color: 0x8aa4bf,
      roughness: 0.24,
      metalness: 0.62,
      emissive: 0x000000,
    });
    applyAnalyticSkyIbl(this.hoopMat, 'supply-drum-hoop-ibl-v1', { strength: 0.86 });

    // Center drumBodyGroup at y = 1.26 (1.24x scale) so local X-axis rotation rolls flush on the viaduct deck!
    this.drumBodyGroup.position.set(0, 1.26, 0);
    this.drumBodyGroup.scale.setScalar(BARREL_VISUAL_SCALE);

    const podMesh = new THREE.Mesh(SHARED_BARREL_GEOS.bodyGeo, this.drumMat);
    this.drumBodyGroup.add(podMesh);

    for (const hoopX of [-0.68, 0.68]) {
      const hoop = new THREE.Mesh(SHARED_HOOP_GEO, this.hoopMat);
      hoop.position.set(hoopX, 0, 0);
      this.drumBodyGroup.add(hoop);
    }

    // Protruding iron-crimson hazard spikes around both ends of Spiked Hazard Drums (spin with drumBodyGroup!)
    const spikeMat = new THREE.MeshStandardMaterial({
      color: 0xff3b58,
      emissive: 0x4a0814,
      roughness: 0.25,
      metalness: 0.52,
    });
    for (const sx of [-0.66, 0.66]) {
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + (sx > 0 ? Math.PI / 6 : 0);
        const spike = new THREE.Mesh(SHARED_SPIKE_GEO, spikeMat);
        spike.position.set(sx, Math.cos(ang) * 1.12, Math.sin(ang) * 1.12);
        spike.rotation.x = ang;
        this.spikeRingGroup.add(spike);
      }
    }
    this.spikeRingGroup.visible = false;
    this.drumBodyGroup.add(this.spikeRingGroup);

    const outlineMesh = new THREE.Mesh(
      SHARED_BARREL_GEOS.outlineGeo,
      new THREE.MeshBasicMaterial({ color: 0x070c14, side: THREE.BackSide })
    );
    outlineMesh.visible = false;
    this.drumBodyGroup.add(outlineMesh);

    this.root.add(this.drumBodyGroup);

    // Chamfered Dark-Glass Tactical HUD HP Plaque (stays upright on front face while barrel spins!)
    this.hpLabelTex = new EditableArcadeHpTexture();
    this.hpLabelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2.68, 1.56),
      new THREE.MeshBasicMaterial({
        map: this.hpLabelTex.texture,
        transparent: true,
        depthWrite: false,
      })
    );
    this.hpLabelMesh.position.set(0, 1.26, 1.40);
    this.root.add(this.hpLabelMesh);

    // Perched Top Reward Pivot (tightened to y = 2.92 to reduce sightline overlap with gates behind!)
    this.pickupPivot.position.set(0, 2.92, 0);
    this.root.add(this.pickupPivot);

    this.glowHaloMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2.02, 2.02),
      new THREE.MeshBasicMaterial({
        map: SHARED_GLOW_TEX,
        transparent: true,
        opacity: 0.42,
        blending: THREE.NormalBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.glowHaloMesh.position.set(0, 0.04, -0.18);
    this.pickupPivot.add(this.glowHaloMesh);

    this.hazardSignMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.48, 1.48),
      new THREE.MeshBasicMaterial({
        map: SHARED_HAZARD_SIGN_TEX,
        transparent: true,
        depthWrite: false,
      })
    );
    this.hazardSignMesh.position.set(0, 0.08, 0.04);
    this.hazardSignMesh.visible = false;
    this.pickupPivot.add(this.hazardSignMesh);

    this.coinGroup = createGoldCoinPickupGroup();
    this.pickupPivot.add(this.coinGroup);

    this.recruitGroups = {
      TACTICAL: createRecruitPickupGroup(),
      UNICORN: createPinkGirlRecruitPickupGroup(),
    };
    this.recruitGroups.TACTICAL.visible = false;
    this.recruitGroups.UNICORN.visible = false;
    this.pickupPivot.add(this.recruitGroups.TACTICAL, this.recruitGroups.UNICORN);

    // Floating dynamic +N Recruit badge nestled cleanly beside/above the perched recruit helmet
    this.recruitBadgeMesh = new THREE.Mesh(
      SHARED_RECRUIT_BADGE_GEO,
      getSharedRecruitBadgeMaterial('UNICORN', 1)
    );
    this.recruitBadgeMesh.position.set(0.66, 0.44, 0.16);
    this.recruitBadgeMesh.visible = false;
    this.pickupPivot.add(this.recruitBadgeMesh);

    const buildWeaponSet = (theme: SkinThemeId): Record<WeaponTierId, ShowcaseWeaponRig> => ({
      1: createShowcaseWeaponGroup(1, theme),
      2: createShowcaseWeaponGroup(2, theme),
      3: createShowcaseWeaponGroup(3, theme),
      4: createShowcaseWeaponGroup(4, theme),
      5: createShowcaseWeaponGroup(5, theme),
    });

    this.weaponRigsByTheme = {
      TACTICAL: buildWeaponSet('TACTICAL'),
      UNICORN: buildWeaponSet('UNICORN'),
    };

    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        const rig = this.weaponRigsByTheme[theme][t];
        rig.root.scale.setScalar(1.75);
        rig.root.rotation.z = 0.14;
        rig.root.visible = false;
        this.pickupPivot.add(rig.root);
      }
    }

    this.root.visible = false;
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.skinTheme === theme) {
      return;
    }
    this.skinTheme = theme;
    if (this.active && !this.broken) {
      this.syncSkinVisuals();
    }
  }

  private syncSkinVisuals(): void {
    const isHazard = this.isHazard;
    const isCoins = !isHazard && this.rewardType === 'COINS';
    const isRecruit = !isHazard && this.rewardType === 'RECRUIT';
    const isWeapon = !isHazard && this.rewardType === 'WEAPON';
    const isUnicorn = this.skinTheme === 'UNICORN';

    if (isHazard) {
      this.drumMat.color.setHex(0x8a1c2e);
      this.hoopMat.color.setHex(0xff2e4c);
    } else if (isWeapon) {
      this.drumMat.color.setHex(isUnicorn ? 0xff70c2 : 0xe2567c);
      this.hoopMat.color.setHex(isUnicorn ? 0xffcf40 : 0xffbe3b);
    } else if (isRecruit) {
      this.drumMat.color.setHex(isUnicorn ? 0xff92db : 0x4caeff);
      this.hoopMat.color.setHex(isUnicorn ? 0xffe4fa : 0x98dcff);
    } else {
      this.drumMat.color.setHex(isUnicorn ? 0xdca8ff : 0xa8c6e4);
      this.hoopMat.color.setHex(0xffb830);
    }

    this.spikeRingGroup.visible = isHazard;
    this.hazardSignMesh.visible = isHazard;
    this.coinGroup.visible = isCoins;
    this.recruitGroups.TACTICAL.visible = isRecruit && !isUnicorn;
    this.recruitGroups.UNICORN.visible = isRecruit && isUnicorn;
    this.recruitBadgeMesh.visible = isRecruit;
    this.recruitBadgeMesh.material = getSharedRecruitBadgeMaterial(
      this.skinTheme,
      this.rewardValue
    );
    this.glowHaloMesh.visible = true;

    const wTier = Math.max(1, Math.min(5, Math.round(this.rewardValue))) as WeaponTierId;
    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        const show = isWeapon && theme === this.skinTheme && t === wTier;
        this.weaponRigsByTheme[theme][t].root.visible = show;
      }
    }

    const haloMat = this.glowHaloMesh.material as THREE.MeshBasicMaterial;
    if (isHazard) {
      haloMat.color.setHex(0xff1e44);
      this.baseHaloOpacity = 0.44;
      this.glowHaloMesh.scale.setScalar(0.98);
    } else if (isWeapon) {
      haloMat.color.setHex(getWeaponDisplaySpec(wTier, this.skinTheme).colorHex);
      this.baseHaloOpacity = 0.42;
      this.glowHaloMesh.scale.setScalar(1.04);
    } else if (isRecruit) {
      haloMat.color.setHex(isUnicorn ? 0xff4ad6 : 0x26b4ff);
      this.baseHaloOpacity = 0.44;
      this.glowHaloMesh.scale.setScalar(1.08);
    } else {
      haloMat.color.setHex(0xffc928);
      this.baseHaloOpacity = 0.36;
      this.glowHaloMesh.scale.setScalar(0.88);
    }
    haloMat.opacity = this.baseHaloOpacity;
  }

  public configure(def: SupplyDrumDefinition): void {
    this.active = true;
    this.broken = false;
    this.z = def.z;
    this.x = obstacleLaneToX(def.lane);
    this.rollSpeed = def.rollSpeed ?? ROLLING_BARREL_DEFAULT_SPEED;
    this.rollAngleX = 0;
    this.isRolling = false;
    this.isHazard = Boolean(def.isHazard);
    this.initialHp = Math.max(1, def.hp);
    this.remainingHp = this.initialHp;
    this.rewardType = def.rewardType;
    this.rewardValue = def.rewardValue;
    this.flashTimer = 0;
    this.flashCooldown = 0;
    this.spinAngle = Math.abs(this.x * 0.45 + this.z * 0.08);

    this.root.position.set(this.x, 0, this.z);
    this.root.visible = true;
    this.drumBodyGroup.rotation.x = 0;
    this.drumBodyGroup.scale.setScalar(BARREL_VISUAL_SCALE);
    this.drumMat.emissive.setRGB(0, 0, 0);
    this.hoopMat.emissive.setRGB(0, 0, 0);

    this.syncSkinVisuals();
    this.hpLabelTex.redrawIfDirty(this.remainingHp, 0);
  }

  public hide(): void {
    this.active = false;
    this.broken = true;
    this.isRolling = false;
    this.isHazard = false;
    this.root.visible = false;
  }

  public update(
    dt: number,
    squadZ: number,
    blockingGateZ: number | null = null,
    combatActive = true,
    blockingWallZ: number | null = null
  ): void {
    if (!this.active || this.broken) {
      return;
    }
    if (squadZ - this.z > 128 && squadZ >= this.z) {
      this.root.visible = false;
      this.isRolling = false;
      return;
    }
    this.root.visible = true;

    // Dodged rolling barrel rolled harmlessly past the player's flank -> sink & recycle cleanly
    if (this.z > squadZ + 11.5) {
      this.root.position.y -= dt * 16.0;
      if (this.root.position.y <= -3.5 || this.z > squadZ + 14.5) {
        this.hide();
      }
      return;
    }

    // Roll down-lane (+Z) toward the squad while rotating around local X-axis
    // (respecting uncollected gates and any standing tire barricade directly ahead so barrels never clip through walls!)
    const blockedByGate = blockingGateZ !== null && this.z <= blockingGateZ + 1.5;
    const gateMaxZ = blockingGateZ !== null ? blockingGateZ - 14.0 : Infinity;
    const wallMaxZ = blockingWallZ !== null ? blockingWallZ - 14.0 : Infinity;
    const maxAllowedZ = Math.min(gateMaxZ, wallMaxZ);
    const blockedByWall = blockingWallZ !== null && this.z >= wallMaxZ - 0.05;
    const distAhead = squadZ - this.z;
    const shouldRoll =
      combatActive && !blockedByGate && !blockedByWall && distAhead <= ROLLING_BARREL_WAKE_DIST_Z;
    this.isRolling = shouldRoll;

    if (shouldRoll && dt > 0 && this.rollSpeed > 0) {
      const nextZ = Math.min(maxAllowedZ, this.z + this.rollSpeed * dt);
      const deltaZ = Math.max(0, nextZ - this.z);
      this.z = nextZ;
      this.root.position.z = this.z;
      // Exact no-slip rolling rotation around local X-axis (+X rotation rolls forward toward +Z!)
      this.rollAngleX += deltaZ / BARREL_ROLL_RADIUS;
      this.drumBodyGroup.rotation.x = this.rollAngleX;
    }

    // Smooth horizon distance fade (68m -> 50m ahead) so distant prop numbers don't pile up on the horizon
    const labelAlpha =
      distAhead <= 50 ? 1 : distAhead >= 68 ? 0 : (68 - distAhead) / 18;
    const hpMat = this.hpLabelMesh.material as THREE.MeshBasicMaterial;
    hpMat.opacity = labelAlpha;
    this.hpLabelMesh.visible = labelAlpha > 0.02;
    const haloMat = this.glowHaloMesh.material as THREE.MeshBasicMaterial;
    haloMat.opacity = this.baseHaloOpacity * labelAlpha;
    this.glowHaloMesh.visible = labelAlpha > 0.02;

    this.spinAngle += dt * 2.4;
    const bobY = Math.sin(this.spinAngle * 1.5) * 0.08;
    this.pickupPivot.position.y = 2.92 + bobY;
    this.glowHaloMesh.rotation.z = this.spinAngle * 0.45;

    const activeRecruitGroup = this.recruitGroups[this.skinTheme];
    if (this.isHazard) {
      this.hazardSignMesh.visible = labelAlpha > 0.12;
      const warnPulse = 1 + Math.sin(this.spinAngle * 4.2) * 0.12;
      this.hazardSignMesh.scale.set(warnPulse, warnPulse, 1);
    } else if (this.coinGroup.visible) {
      this.coinGroup.rotation.y = Math.sin(this.spinAngle * 1.15) * 0.52;
    } else if (activeRecruitGroup.visible) {
      activeRecruitGroup.rotation.y = Math.sin(this.spinAngle * 0.95) * 0.44;
      this.recruitBadgeMesh.visible = labelAlpha > 0.12;
      const badgePulse = (1 + Math.sin(this.spinAngle * 2.8) * 0.065) * Math.max(0.2, labelAlpha);
      this.recruitBadgeMesh.scale.set(badgePulse, badgePulse, 1);
    } else {
      const wTier = Math.max(1, Math.min(5, Math.round(this.rewardValue))) as WeaponTierId;
      const rig = this.weaponRigsByTheme[this.skinTheme][wTier];
      rig.root.rotation.y = Math.sin(this.spinAngle * 0.85) * 0.28;
      if (rig.spinCluster) {
        rig.spinCluster.rotation.x += dt * 12;
      }
    }

    if (this.flashCooldown > 0) {
      this.flashCooldown = Math.max(0, this.flashCooldown - dt);
    }

    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt * 14.0);
      this.drumMat.emissive.setRGB(this.flashTimer * 0.42, this.flashTimer * 0.42, this.flashTimer * 0.46);
      this.hoopMat.emissive.setRGB(this.flashTimer * 0.42, this.flashTimer * 0.36, this.flashTimer * 0.25);
      const pop = 1 + this.flashTimer * 0.05;
      this.drumBodyGroup.scale.set(
        BARREL_VISUAL_SCALE * pop,
        BARREL_VISUAL_SCALE * (1 - this.flashTimer * 0.03),
        BARREL_VISUAL_SCALE * pop
      );
    } else {
      this.drumMat.emissive.setRGB(0, 0, 0);
      this.hoopMat.emissive.setRGB(0, 0, 0);
      this.drumBodyGroup.scale.setScalar(BARREL_VISUAL_SCALE);
    }

    this.hpLabelTex.redrawIfDirty(this.remainingHp, this.flashTimer);
  }

  public probeBulletHitZ(
    bx: number,
    bz: number,
    prevBz: number,
    lastHitId: number
  ): number {
    if (!this.active || this.broken || lastHitId === this.entityId) {
      return -Infinity;
    }
    const minZ = Math.min(bz, prevBz) - 1.15;
    const maxZ = Math.max(bz, prevBz) + 1.15;
    if (this.z < minZ || this.z > maxZ) {
      return -Infinity;
    }
    if (Math.abs(bx - this.x) > DRUM_HIT_RADIUS_X) {
      return -Infinity;
    }
    return this.z;
  }

  public tryBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number
  ): 'NONE' | 'HIT' | 'SHATTERED' {
    if (!this.active || this.broken || lastHitId === this.entityId) {
      return 'NONE';
    }
    const minZ = Math.min(bz, prevBz) - 1.15;
    const maxZ = Math.max(bz, prevBz) + 1.15;
    if (this.z < minZ || this.z > maxZ) {
      return 'NONE';
    }
    if (Math.abs(bx - this.x) > DRUM_HIT_RADIUS_X) {
      return 'NONE';
    }

    this.remainingHp -= damage;
    if (this.flashCooldown <= 0) {
      this.flashTimer = 1.0;
      this.flashCooldown = 0.12;
    }

    if (this.remainingHp <= 0) {
      this.remainingHp = 0;
      this.broken = true;
      this.active = false;
      this.isRolling = false;
      this.root.visible = false;
      return 'SHATTERED';
    }

    return 'HIT';
  }

  public syncLabelTexture(): void {
    if (!this.active || this.broken || !this.root.visible) {
      return;
    }
    this.hpLabelTex.redrawIfDirty(this.remainingHp, this.flashTimer);
  }

  /**
   * Resolves squad collision against an unbroken rolling barrel:
   * - Direct lane hit deals squad attrition damage (lethal when low!) & bursts the barrel (no reward granted).
   * - Dodging laterally (`|squadX - x| >= ROLLING_BARREL_CRASH_HALF_X`) lets it roll harmlessly past your flank!
   */
  public resolveSquadCollision(
    squadX: number,
    squadZ: number,
    logicalSquad: number
  ): BarrelSquadCollisionEvent | null {
    if (!this.active || this.broken || logicalSquad <= 0) {
      return null;
    }
    const dz = squadZ - this.z;
    if (dz < -0.95 || dz > 1.05) {
      return null;
    }
    if (Math.abs(squadX - this.x) >= ROLLING_BARREL_CRASH_HALF_X) {
      return null;
    }

    const losses = computeRollingBarrelAttrition(
      logicalSquad,
      this.remainingHp,
      this.initialHp,
      this.isHazard
    );
    const hitX = this.x;
    const hitZ = this.z;
    const isHazard = this.isHazard;
    this.broken = true;
    this.active = false;
    this.isRolling = false;
    this.root.visible = false;
    return { losses, x: hitX, z: hitZ, isHazard };
  }
}
