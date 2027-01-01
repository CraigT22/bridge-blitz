import * as THREE from 'three';
import type { MidBridgeBruteDefinition, SkinThemeId } from '../core/types';
import { computeSquadOuterRadius } from '../math/formationMath';
import { formatObstacleHp } from '../math/progressionMath';
import { attachWeldedOutlineNormals } from '../rendering/ProceduralGeometries';

const BRUTE_ENTITY_ID = 777;
const DUEL_HALT_DIST_Z = 3.0;
const ENGAGE_WAKE_DIST_Z = 44.0;
const LATERAL_CHASE_SPEED = 2.2;
const CLUB_SMASH_OFFSET_Z = 2.35;
const CLUB_SMASH_Z_PAD = 0.35;
const CLUB_WINDUP_DURATION = 0.74;
const WIDE_SLAM_WINDUP_DURATION = 0.90;
const CLUB_RECOVER_DURATION = 0.28;
const CLUB_COOLDOWN_DURATION = 0.58;
const CLUB_SMASH_RADIUS_X = 1.90;
const WIDE_SLAM_RADIUS_X = 2.85;

export interface BruteClubSmashEvent {
  readonly impactX: number;
  readonly impactZ: number;
  readonly playerLosses: number;
  readonly isWideSlam: boolean;
}

function traceChamferRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut: number
): void {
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
}

function createBruteOutlineMaterial(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x070b12,
    side: THREE.BackSide,
  });
  mat.customProgramCacheKey = () => 'brute-goliath-outline-v70';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aOutlineNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 safeNorm = aOutlineNormal / max(0.0001, length(aOutlineNormal));
          transformed += safeNorm * 0.032;
        }`
      );
  };
  return mat;
}

const _sharedBruteOutlineMat = createBruteOutlineMaterial();

function attachBruteCelOutlines(root: THREE.Group): void {
  const targets: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      obj.material instanceof THREE.MeshStandardMaterial &&
      !obj.userData.isBruteOutline
    ) {
      targets.push(obj);
    }
  });

  for (let i = 0; i < targets.length; i++) {
    const mesh = targets[i];
    const geo = mesh.geometry as THREE.BufferGeometry;
    if (!geo.attributes.aOutlineNormal) {
      if (!geo.attributes.normal) {
        geo.computeVertexNormals();
      }
      attachWeldedOutlineNormals(geo);
    }
    const outline = new THREE.Mesh(geo, _sharedBruteOutlineMat);
    outline.userData.isBruteOutline = true;
    outline.visible = false;
    mesh.add(outline);
  }
}

class EditableBruteChestBarTexture {
  public readonly canvas: HTMLCanvasElement | null;
  public readonly ctx: CanvasRenderingContext2D | null;
  public readonly texture: THREE.CanvasTexture;
  private lastSig = '';
  private lastUploadTs = -1000;
  private consecutiveRapidUploads = 0;

  constructor() {
    if (typeof document === 'undefined') {
      this.canvas = null;
      this.ctx = null;
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      tex.needsUpdate = true;
      this.texture = tex as unknown as THREE.CanvasTexture;
      return;
    }
    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 144;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
  }

  public redrawIfDirty(
    hp: number,
    maxHp: number,
    hitFlash: number,
    approachShield = false
  ): void {
    if (!this.ctx || !this.canvas) {
      return;
    }
    const shown = Math.max(0, Math.ceil(hp));
    const ratioBucket = Math.max(0, Math.min(50, Math.round((shown / Math.max(1, maxHp)) * 50)));
    const flashFlag = hitFlash > 0.28 ? 1 : 0;
    const shieldFlag = approachShield ? 1 : 0;
    const sig = `${shown}:${ratioBucket}:${flashFlag}:${shieldFlag}`;
    if (sig === this.lastSig) {
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const isCritical = this.lastSig === '' || shown === 0 || shown >= Math.ceil(maxHp);
    if (now - this.lastUploadTs >= 70) {
      this.consecutiveRapidUploads = 0;
    } else if (!isCritical && this.consecutiveRapidUploads >= 1) {
      return;
    } else if (!isCritical) {
      this.consecutiveRapidUploads++;
    }
    this.lastSig = sig;
    this.lastUploadTs = now;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const barX = 28;
    const barY = 36;
    const barW = w - 56;
    const barH = 72;

    // Chamfered Obsidian-Glass Tactical HP Frame (zero cartoon roundRect pill!)
    traceChamferRect(ctx, barX - 6, barY - 6, barW + 12, barH + 12, 18);
    ctx.fillStyle = '#060b14';
    ctx.fill();

    traceChamferRect(ctx, barX, barY, barW, barH, 14);
    ctx.fillStyle = 'rgba(14, 22, 36, 0.95)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = flashFlag ? '#ffd86b' : approachShield ? '#48e8ff' : '#ff3366';
    ctx.stroke();

    const fillW = Math.max(0, Math.round((barW - 10) * (ratioBucket / 50)));
    if (fillW > 6) {
      ctx.save();
      traceChamferRect(ctx, barX + 5, barY + 5, barW - 10, barH - 10, 10);
      ctx.clip();

      const grad = ctx.createLinearGradient(0, barY, 0, barY + barH);
      grad.addColorStop(0, flashFlag ? '#ffe082' : approachShield ? '#5ce1ff' : '#ff5277');
      grad.addColorStop(0.55, flashFlag ? '#ff9f2e' : approachShield ? '#1f88d9' : '#e01e50');
      grad.addColorStop(1, approachShield ? '#104982' : '#9c0f38');
      ctx.fillStyle = grad;
      ctx.fillRect(barX + 5, barY + 5, fillW, barH - 10);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.fillRect(barX + 8, barY + 7, Math.max(0, fillW - 8), 12);
      ctx.restore();
    }

    if (approachShield) {
      // Crisp armored shield emblem indicating 75% ranged damage reduction until duel range
      const sx = barX + 44;
      const sy = barY + barH / 2;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx, sy - 24);
      ctx.lineTo(sx + 21, sy - 15);
      ctx.lineTo(sx + 18, sy + 7);
      ctx.lineTo(sx, sy + 24);
      ctx.lineTo(sx - 18, sy + 7);
      ctx.lineTo(sx - 21, sy - 15);
      ctx.closePath();
      ctx.fillStyle = '#38f6ff';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#061224';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sx, sy - 16);
      ctx.lineTo(sx + 11, sy - 10);
      ctx.lineTo(sx + 9, sy + 4);
      ctx.lineTo(sx, sy + 14);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      ctx.fill();
      ctx.restore();
    }

    const label = formatObstacleHp(shown);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 68px "Segoe UI", Roboto, system-ui, sans-serif';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3;
    ctx.lineWidth = 16;
    ctx.strokeStyle = '#050912';
    const textCenterX = approachShield ? w / 2 + 24 : w / 2;
    ctx.strokeText(label, textCenterX, barY + barH / 2 + 2);
    ctx.fillStyle = '#f6fcff';
    ctx.fillText(label, textCenterX, barY + barH / 2 + 2);

    this.texture.needsUpdate = true;
  }
}

/**
 * Towering Syndicate Siege Goliath Mecha (`~3.55m` tall):
 * - Hulking obsidian-violet & royal-crimson heavy mecha chassis (zero olive-green, zero bare skin!)
 * - Faceted 6-sided horned siege battle-helm + molten-amber chest reactor core
 * - Twin-Bladed Plasma Breaching Greataxe with faster Punishing Tactical windup (`0.80s`) & wake (`34m`)!
 */
export class MidBridgeBrute {
  public readonly entityId: number;
  public readonly root = new THREE.Group();
  public active = false;
  public defeated = false;
  public x = 0;
  public z = 0;
  public maxHp = 6500;
  public hp = 6500;
  public speed = 2.05;
  public clubDamage = 9;
  public coinReward = 450;
  public name = 'SIEGE GOLIATH';
  public lastStepSummonReinforcements = false;
  public exposedTimer = 0;

  private skinTheme: SkinThemeId = 'TACTICAL';
  private readonly bodyRig = new THREE.Group();
  private readonly tacticalParts: THREE.Object3D[] = [];
  private readonly unicornParts: THREE.Object3D[] = [];
  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly clubArmPivot = new THREE.Group();
  private readonly leftArmPivot = new THREE.Group();
  private readonly uniMountPivot = new THREE.Group();
  private readonly uniFrontLeftLeg = new THREE.Group();
  private readonly uniFrontRightLeg = new THREE.Group();
  private readonly uniRearLeftLeg = new THREE.Group();
  private readonly uniRearRightLeg = new THREE.Group();
  private readonly uniNeckHeadPivot = new THREE.Group();
  private readonly dangerZoneGroup = new THREE.Group();
  private readonly dangerFillMat: THREE.MeshBasicMaterial;
  private readonly dangerTimingDisc: THREE.Mesh;
  private readonly dangerTimingMat: THREE.MeshBasicMaterial;
  private readonly dangerRingMat: THREE.MeshBasicMaterial;
  private readonly chestBarMesh: THREE.Mesh;
  private readonly chestBarTex = new EditableBruteChestBarTexture();
  private readonly flashMaterials: THREE.MeshStandardMaterial[] = [];

  private stridePhase = 0;
  private hitFlash = 0;
  private hitFlashCooldown = 0;
  private attackState: 'COOLDOWN' | 'WINDUP' | 'RECOVER' = 'COOLDOWN';
  private stateTimer = 0.7;
  private lockedSmashX = 0;
  private attackCycle = 0;
  private activeWideSlam = false;
  private activeWindupDur = CLUB_WINDUP_DURATION;
  private halfHpSummoned = false;
  private hasReachedDuelRange = false;
  private completedFullSwings = 0;

  constructor(slotIndex = 0) {
    this.entityId = BRUTE_ENTITY_ID + slotIndex;
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(1.82, 8),
      new THREE.MeshBasicMaterial({
        color: 0x05080d,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, 0.024, 0.05);
    this.root.add(shadow);

    const crimsonMechaMat = new THREE.MeshStandardMaterial({
      color: 0xe6203e,
      roughness: 0.30,
      metalness: 0.28,
      emissive: 0x26050c,
    });
    const obsidianVioletMat = new THREE.MeshStandardMaterial({
      color: 0x2b2430,
      roughness: 0.38,
      metalness: 0.42,
    });
    const titaniumArmorMat = new THREE.MeshStandardMaterial({
      color: 0x70202e,
      roughness: 0.34,
      metalness: 0.40,
    });
    const voltGoldMat = new THREE.MeshStandardMaterial({
      color: 0xffb82c,
      roughness: 0.26,
      metalness: 0.44,
    });
    const darkIronMat = new THREE.MeshStandardMaterial({
      color: 0x1c1e26,
      roughness: 0.36,
      metalness: 0.48,
    });
    const plasmaBladeMat = new THREE.MeshStandardMaterial({
      color: 0xff3b58,
      emissive: 0xd91638,
      emissiveIntensity: 1.45,
      roughness: 0.20,
      metalness: 0.30,
    });
    const visorGlowMat = new THREE.MeshBasicMaterial({ color: 0xffc636 });

    // Giant Armored War-Unicorn materials (Pearl equine coat + Royal-Blue & Kelly-Green Boy-Team barding + Gold horn)
    const uniCoatMat = new THREE.MeshStandardMaterial({
      color: 0xf2f7ff,
      roughness: 0.34,
      metalness: 0.10,
    });
    const boyBlueMat = new THREE.MeshStandardMaterial({
      color: 0x1a66ff,
      roughness: 0.30,
      metalness: 0.24,
    });
    const boyGreenMat = new THREE.MeshStandardMaterial({
      color: 0x1ecb52,
      roughness: 0.30,
      metalness: 0.24,
    });
    const uniGoldMat = new THREE.MeshStandardMaterial({
      color: 0xffd238,
      emissive: 0x4a3000,
      roughness: 0.22,
      metalness: 0.44,
    });
    const uniHornGlowMat = new THREE.MeshStandardMaterial({
      color: 0xfff6b8,
      emissive: 0xffc838,
      emissiveIntensity: 0.65,
      roughness: 0.18,
      metalness: 0.32,
    });
    const uniEyeGlowMat = new THREE.MeshBasicMaterial({ color: 0x28ff9a });

    this.flashMaterials.push(
      obsidianVioletMat,
      titaniumArmorMat,
      voltGoldMat,
      uniCoatMat,
      boyBlueMat,
      boyGreenMat,
      uniGoldMat
    );

    // --- HEAVY ARMORED MECHA LEGS (TACTICAL ONLY) ---
    for (const [sideSign, legPivot] of [
      [-1, this.leftLegPivot],
      [1, this.rightLegPivot],
    ] as const) {
      legPivot.position.set(sideSign * 0.48, 1.18, 0);

      const tacLeg = new THREE.Group();
      const thigh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.24, 0.68, 10),
        obsidianVioletMat
      );
      thigh.position.set(0, -0.34, 0);

      const kneeSpike = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 10, 8),
        crimsonMechaMat
      );
      kneeSpike.scale.set(1.0, 0.9, 1.25);
      kneeSpike.position.set(0, -0.58, 0.18);

      const shin = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.24, 0.58, 10),
        crimsonMechaMat
      );
      shin.position.set(0, -0.86, 0);

      const boot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.26, 0.34, 0.30, 8),
        darkIronMat
      );
      boot.scale.set(1.05, 1.0, 1.38);
      boot.position.set(0, -1.05, 0.12);
      tacLeg.add(thigh, kneeSpike, shin, boot);
      this.tacticalParts.push(tacLeg);

      legPivot.add(tacLeg);
      this.bodyRig.add(legPivot);
    }

    // --- SCULPTED HEAVY CRIMSON JUGGERNAUT TORSO, DOME PAULDRONS & ARMORED HELM (TACTICAL) ---
    const tacticalTorsoGroup = new THREE.Group();
    const pelvis = new THREE.Mesh(
      new THREE.CylinderGeometry(0.70, 0.60, 0.44, 10),
      darkIronMat
    );
    pelvis.scale.set(1.18, 1, 0.90);
    pelvis.position.set(0, 1.28, 0);
    tacticalTorsoGroup.add(pelvis);

    const beltCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.16, 8),
      voltGoldMat
    );
    beltCore.rotation.x = Math.PI / 2;
    beltCore.position.set(0, 1.32, 0.58);
    tacticalTorsoGroup.add(beltCore);

    const torso = new THREE.Mesh(
      new THREE.CylinderGeometry(1.02, 0.68, 1.26, 12),
      obsidianVioletMat
    );
    torso.scale.set(1.20, 1, 0.88);
    torso.position.set(0, 2.02, 0);
    tacticalTorsoGroup.add(torso);

    // Sculpted rounded crimson cuirass breastplate
    const siegeChestPlate = new THREE.Mesh(
      new THREE.SphereGeometry(0.92, 12, 10),
      crimsonMechaMat
    );
    siegeChestPlate.scale.set(1.14, 0.72, 0.78);
    siegeChestPlate.position.set(0, 2.12, 0.20);
    tacticalTorsoGroup.add(siegeChestPlate);

    const chestReactor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.14, 10),
      visorGlowMat
    );
    chestReactor.rotation.x = Math.PI / 2;
    chestReactor.position.set(0, 2.38, 0.78);
    tacticalTorsoGroup.add(chestReactor);

    // Curved armored shoulder domes with crimson crest ribs
    for (const sideSign of [-1, 1]) {
      const pauldron = new THREE.Mesh(
        new THREE.SphereGeometry(0.56, 12, 8),
        crimsonMechaMat
      );
      pauldron.scale.set(1.05, 0.88, 1.06);
      pauldron.rotation.z = -sideSign * 0.24;
      pauldron.position.set(sideSign * 1.18, 2.48, 0.04);
      tacticalTorsoGroup.add(pauldron);

      const pauldronTrim = new THREE.Mesh(
        new THREE.TorusGeometry(0.46, 0.085, 6, 12),
        obsidianVioletMat
      );
      pauldronTrim.rotation.x = Math.PI / 2;
      pauldronTrim.rotation.y = sideSign * 0.24;
      pauldronTrim.position.set(sideSign * 1.18, 2.34, 0.04);
      tacticalTorsoGroup.add(pauldronTrim);

      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(0.14, 0.48, 6),
        voltGoldMat
      );
      spike.rotation.z = -sideSign * 0.46;
      spike.position.set(sideSign * 1.44, 2.94, 0.04);
      tacticalTorsoGroup.add(spike);
    }

    const blastCollar = new THREE.Mesh(
      new THREE.TorusGeometry(0.56, 0.14, 6, 12),
      darkIronMat
    );
    blastCollar.rotation.x = Math.PI / 2;
    blastCollar.position.set(0, 2.66, 0.06);
    tacticalTorsoGroup.add(blastCollar);

    // Rounded armored juggernaut dome helmet
    const helmShell = new THREE.Mesh(
      new THREE.SphereGeometry(0.54, 14, 10),
      crimsonMechaMat
    );
    helmShell.scale.set(1.06, 1.02, 1.12);
    helmShell.position.set(0, 3.04, 0.06);
    tacticalTorsoGroup.add(helmShell);

    const helmCrest = new THREE.Mesh(
      new THREE.CylinderGeometry(0.10, 0.14, 0.78, 8),
      obsidianVioletMat
    );
    helmCrest.rotation.x = Math.PI / 2;
    helmCrest.position.set(0, 3.44, 0.04);
    tacticalTorsoGroup.add(helmCrest);

    for (const sideSign of [-1, 1]) {
      const horn = new THREE.Mesh(
        new THREE.ConeGeometry(0.13, 0.68, 6),
        voltGoldMat
      );
      horn.rotation.z = -sideSign * 0.56;
      horn.rotation.x = -0.18;
      horn.position.set(sideSign * 0.58, 3.44, -0.02);
      tacticalTorsoGroup.add(horn);
    }

    const visorSlit = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.50, 0.16, 10, 1, false, -0.68, 1.36),
      visorGlowMat
    );
    visorSlit.position.set(0, 3.00, 0.16);
    tacticalTorsoGroup.add(visorSlit);

    this.tacticalParts.push(tacticalTorsoGroup);
    this.bodyRig.add(tacticalTorsoGroup);

    // --- LEFT & RIGHT ARMS FOR TACTICAL SIEGE GOLIATH ---
    this.leftArmPivot.position.set(-1.28, 2.38, 0.06);
    const tacLeftArm = new THREE.Group();
    const lUpper = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.66, 0.42),
      titaniumArmorMat
    );
    lUpper.position.set(-0.12, -0.34, 0.12);
    lUpper.rotation.x = -0.38;
    const lGauntlet = new THREE.Mesh(
      new THREE.BoxGeometry(0.50, 0.58, 0.52),
      obsidianVioletMat
    );
    lGauntlet.position.set(-0.16, -0.78, 0.38);
    lGauntlet.rotation.x = -0.55;
    tacLeftArm.add(lUpper, lGauntlet);
    this.tacticalParts.push(tacLeftArm);
    this.leftArmPivot.add(tacLeftArm);
    this.bodyRig.add(this.leftArmPivot);

    this.clubArmPivot.position.set(1.28, 2.42, 0.08);
    const tacClubArm = new THREE.Group();
    const rUpper = new THREE.Mesh(
      new THREE.BoxGeometry(0.44, 0.68, 0.44),
      titaniumArmorMat
    );
    rUpper.position.set(0.14, -0.32, 0.16);
    rUpper.rotation.x = -0.45;

    const rGauntlet = new THREE.Mesh(
      new THREE.BoxGeometry(0.50, 0.54, 0.50),
      crimsonMechaMat
    );
    rGauntlet.position.set(0.18, -0.74, 0.46);
    rGauntlet.rotation.x = -0.65;

    const axeGroup = new THREE.Group();
    axeGroup.position.set(0.18, -0.82, 0.64);
    axeGroup.rotation.x = 0.88;

    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.085, 2.55, 6),
      darkIronMat
    );
    shaft.position.set(0, 1.02, 0);
    axeGroup.add(shaft);

    const gripWrap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.115, 0.115, 0.58, 6),
      voltGoldMat
    );
    gripWrap.position.set(0, 0.15, 0);
    axeGroup.add(gripWrap);

    const axeHub = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.68, 0.42),
      obsidianVioletMat
    );
    axeHub.position.set(0, 1.88, 0);
    axeGroup.add(axeHub);

    for (const zSign of [-1, 1]) {
      const bladeBack = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.88, 0.58),
        titaniumArmorMat
      );
      bladeBack.position.set(0, 1.88, zSign * 0.42);
      axeGroup.add(bladeBack);

      const plasmaEdge = new THREE.Mesh(
        new THREE.ConeGeometry(0.56, 0.52, 4),
        plasmaBladeMat
      );
      plasmaEdge.scale.set(0.18, 1.0, 1.25);
      plasmaEdge.rotation.x = zSign * (Math.PI / 2);
      plasmaEdge.position.set(0, 1.88, zSign * 0.78);
      axeGroup.add(plasmaEdge);
    }

    const topSpike = new THREE.Mesh(
      new THREE.ConeGeometry(0.14, 0.46, 5),
      voltGoldMat
    );
    topSpike.position.set(0, 2.46, 0);
    axeGroup.add(topSpike);

    tacClubArm.add(rUpper, rGauntlet, axeGroup);
    this.tacticalParts.push(tacClubArm);
    this.clubArmPivot.add(tacClubArm);
    this.bodyRig.add(this.clubArmPivot);

    // --- GIANT ARMORED WAR-UNICORN MID-BOSS (~3.95m TALL, ROYAL-BLUE & KELLY-GREEN BOY-TEAM BARDING) ---
    // Slight 3/4 heroic equine body stance (`0.22 rad`) with counter-turned horned head so all 4 legs,
    // barrel body, saddle barding, sweeping tail, arched neck, horse snout & spiral horn read unmistakably!
    this.uniMountPivot.position.set(0, 0, -0.25);
    this.uniMountPivot.rotation.y = 0.22;

    const buildEquineLeg = (isLeft: boolean, isFront: boolean): THREE.Group => {
      const leg = new THREE.Group();
      const upperMat = isFront ? uniCoatMat : uniCoatMat;
      const thighCyl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.26, 0.21, 0.68, 8),
        upperMat
      );
      thighCyl.position.set(0, -0.32, 0);

      const kneeGuard = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        isLeft ? boyBlueMat : boyGreenMat
      );
      kneeGuard.scale.set(1.0, 0.9, 1.1);
      kneeGuard.position.set(0, -0.66, 0.08);

      const cannonCyl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.15, 0.56, 8),
        uniCoatMat
      );
      cannonCyl.position.set(0, -0.96, 0.02);

      const fetlockBand = new THREE.Mesh(
        new THREE.CylinderGeometry(0.19, 0.21, 0.14, 8),
        isLeft ? boyGreenMat : boyBlueMat
      );
      fetlockBand.position.set(0, -1.20, 0.03);

      const hoof = new THREE.Mesh(
        new THREE.CylinderGeometry(0.21, 0.26, 0.22, 8),
        uniGoldMat
      );
      hoof.position.set(0, -1.35, 0.06);

      leg.add(thighCyl, kneeGuard, cannonCyl, fetlockBand, hoof);
      return leg;
    };

    const legConfigs: readonly [THREE.Group, number, number, boolean, boolean][] = [
      [this.uniFrontLeftLeg, -0.46, 0.72, true, true],
      [this.uniFrontRightLeg, 0.46, 0.72, false, true],
      [this.uniRearLeftLeg, -0.48, -0.68, true, false],
      [this.uniRearRightLeg, 0.48, -0.68, false, false],
    ];
    for (const [pivot, lx, lz, isL, isF] of legConfigs) {
      pivot.position.set(lx, 1.46, lz);
      pivot.add(buildEquineLeg(isL, isF));
      this.uniMountPivot.add(pivot);
    }

    // Muscular Pearl-Alabaster Equine Barrel Body + Chest + Hindquarters
    const horseBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.72, 0.68, 1.65, 10),
      uniCoatMat
    );
    horseBarrel.rotation.x = Math.PI / 2;
    horseBarrel.scale.set(1.06, 1.0, 0.96);
    horseBarrel.position.set(0, 1.64, 0.02);
    this.uniMountPivot.add(horseBarrel);

    const horseChest = new THREE.Mesh(
      new THREE.SphereGeometry(0.76, 10, 8),
      uniCoatMat
    );
    horseChest.scale.set(1.06, 1.04, 0.92);
    horseChest.position.set(0, 1.72, 0.68);
    this.uniMountPivot.add(horseChest);

    const horseCroup = new THREE.Mesh(
      new THREE.SphereGeometry(0.70, 10, 8),
      uniCoatMat
    );
    horseCroup.scale.set(1.04, 0.98, 0.95);
    horseCroup.position.set(0, 1.68, -0.68);
    this.uniMountPivot.add(horseCroup);

    // Royal-Blue & Kelly-Green Armored Saddle Blanket, Breastplate & Gold Trim
    const saddleBlanket = new THREE.Mesh(
      new THREE.BoxGeometry(1.58, 0.66, 1.18),
      boyBlueMat
    );
    saddleBlanket.position.set(0, 1.84, -0.02);
    this.uniMountPivot.add(saddleBlanket);

    const saddleTrim = new THREE.Mesh(
      new THREE.BoxGeometry(1.64, 0.14, 1.24),
      uniGoldMat
    );
    saddleTrim.position.set(0, 1.54, -0.02);
    this.uniMountPivot.add(saddleTrim);

    const saddleSeat = new THREE.Mesh(
      new THREE.BoxGeometry(1.04, 0.26, 0.78),
      boyGreenMat
    );
    saddleSeat.position.set(0, 2.22, -0.04);
    this.uniMountPivot.add(saddleSeat);

    const breastBarding = new THREE.Mesh(
      new THREE.CylinderGeometry(0.80, 0.76, 0.56, 8, 1, false, -Math.PI * 0.45, Math.PI * 0.9),
      boyGreenMat
    );
    breastBarding.position.set(0, 1.74, 0.70);
    this.uniMountPivot.add(breastBarding);

    const chestGem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.24, 0),
      uniGoldMat
    );
    chestGem.position.set(0, 1.78, 1.48);
    this.uniMountPivot.add(chestGem);

    for (const sideSign of [-1, 1]) {
      const flankShield = new THREE.Mesh(
        new THREE.CylinderGeometry(0.46, 0.36, 0.16, 6),
        sideSign < 0 ? boyGreenMat : boyBlueMat
      );
      flankShield.rotation.z = Math.PI / 2;
      flankShield.position.set(sideSign * 0.80, 1.72, 0.52);
      this.uniMountPivot.add(flankShield);
    }

    // Sweeping Multi-Plume Royal-Blue & Kelly-Green Tail (flared slightly outward so visible from front!)
    const tailGroup = new THREE.Group();
    tailGroup.position.set(-0.18, 1.78, -1.28);
    tailGroup.rotation.set(-0.42, -0.35, 0.18);
    const tailMats = [boyBlueMat, boyGreenMat, uniGoldMat];
    for (let t = 0; t < 3; t++) {
      const plume = new THREE.Mesh(
        new THREE.ConeGeometry(0.28 - t * 0.04, 1.15, 7),
        tailMats[t]
      );
      plume.rotation.x = Math.PI * 0.72 + t * 0.12;
      plume.position.set(-t * 0.10, -0.26 - t * 0.18, -0.32 - t * 0.16);
      tailGroup.add(plume);
    }
    this.uniMountPivot.add(tailGroup);

    // Towering Arched Equine Neck + Horse Head + Flowing Mane + Giant Spiral War-Horn!
    this.uniNeckHeadPivot.position.set(0, 2.02, 0.78);
    this.uniNeckHeadPivot.rotation.y = -0.20;

    const neckColumn = new THREE.Mesh(
      new THREE.CylinderGeometry(0.38, 0.54, 1.12, 8),
      uniCoatMat
    );
    neckColumn.rotation.x = 0.28;
    neckColumn.position.set(0, 0.48, 0.12);
    this.uniNeckHeadPivot.add(neckColumn);

    const neckArmorCollar = new THREE.Mesh(
      new THREE.TorusGeometry(0.48, 0.11, 6, 12),
      boyBlueMat
    );
    neckArmorCollar.rotation.x = Math.PI / 2 + 0.28;
    neckArmorCollar.position.set(0, 0.16, 0.05);
    this.uniNeckHeadPivot.add(neckArmorCollar);

    // Flowing 5-Tuft Blue/Green/Gold War-Mane along the arched crest
    const maneMats = [boyBlueMat, boyGreenMat, uniGoldMat, boyBlueMat, boyGreenMat];
    for (let m = 0; m < 5; m++) {
      const tuft = new THREE.Mesh(
        new THREE.ConeGeometry(0.18, 0.52, 5),
        maneMats[m]
      );
      tuft.rotation.x = -0.78;
      tuft.rotation.z = (m % 2 === 0 ? 1 : -1) * 0.16;
      tuft.position.set(0, 0.22 + m * 0.22, -0.22 + m * 0.05);
      this.uniNeckHeadPivot.add(tuft);
    }

    // Sculpted Horse Cranium + Elongated Equine Snout/Muzzle + Jaw + Chamfron Faceplate
    const headSkull = new THREE.Mesh(
      new THREE.SphereGeometry(0.46, 10, 8),
      uniCoatMat
    );
    headSkull.scale.set(0.92, 0.96, 1.12);
    headSkull.position.set(0, 1.06, 0.30);
    this.uniNeckHeadPivot.add(headSkull);

    const horseMuzzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.35, 0.72, 8),
      uniCoatMat
    );
    horseMuzzle.rotation.x = Math.PI / 2 + 0.34;
    horseMuzzle.position.set(0, 0.90, 0.78);
    this.uniNeckHeadPivot.add(horseMuzzle);

    const noseTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 8, 8),
      uniCoatMat
    );
    noseTip.scale.set(1.02, 0.85, 0.90);
    noseTip.position.set(0, 0.78, 1.08);
    this.uniNeckHeadPivot.add(noseTip);

    // Royal-Blue & Gold Armored Forehead Chamfron
    const chamfron = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.16, 0.68),
      boyBlueMat
    );
    chamfron.rotation.x = 0.34;
    chamfron.position.set(0, 1.16, 0.62);
    this.uniNeckHeadPivot.add(chamfron);

    // Twin Pointed Equine Ears + Glowing Emerald Eyes
    for (const sideSign of [-1, 1]) {
      const ear = new THREE.Mesh(
        new THREE.ConeGeometry(0.13, 0.44, 5),
        uniCoatMat
      );
      ear.rotation.z = -sideSign * 0.28;
      ear.rotation.x = -0.14;
      ear.position.set(sideSign * 0.28, 1.48, 0.18);
      this.uniNeckHeadPivot.add(ear);

      const earInner = new THREE.Mesh(
        new THREE.ConeGeometry(0.07, 0.30, 4),
        sideSign < 0 ? boyBlueMat : boyGreenMat
      );
      earInner.rotation.z = -sideSign * 0.28;
      earInner.rotation.x = -0.14;
      earInner.position.set(sideSign * 0.28, 1.46, 0.22);
      this.uniNeckHeadPivot.add(earInner);

      const eye = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 0.12, 0.16),
        uniEyeGlowMat
      );
      eye.position.set(sideSign * 0.38, 1.12, 0.48);
      this.uniNeckHeadPivot.add(eye);
    }

    // Colossal 1.50m Spiraling Golden-Prismatic Unicorn War-Horn!
    const hornBaseCrown = new THREE.Mesh(
      new THREE.TorusGeometry(0.18, 0.06, 6, 10),
      boyGreenMat
    );
    hornBaseCrown.rotation.x = Math.PI / 2 - 0.62;
    hornBaseCrown.position.set(0, 1.34, 0.56);
    this.uniNeckHeadPivot.add(hornBaseCrown);

    const warHorn = new THREE.Mesh(
      new THREE.ConeGeometry(0.18, 1.52, 8),
      uniHornGlowMat
    );
    warHorn.rotation.x = 0.68;
    warHorn.position.set(0, 1.88, 0.98);
    this.uniNeckHeadPivot.add(warHorn);

    for (let r = 0; r < 4; r++) {
      const t = r / 4;
      const spiralBand = new THREE.Mesh(
        new THREE.TorusGeometry(0.16 * (1 - t * 0.68), 0.034, 6, 10),
        r % 2 === 0 ? boyBlueMat : boyGreenMat
      );
      spiralBand.rotation.x = Math.PI / 2 - 0.68;
      spiralBand.position.set(0, 1.44 + r * 0.26, 0.64 + r * 0.21);
      this.uniNeckHeadPivot.add(spiralBand);
    }

    this.uniMountPivot.add(this.uniNeckHeadPivot);
    this.unicornParts.push(this.uniMountPivot);
    this.bodyRig.add(this.uniMountPivot);

    attachBruteCelOutlines(this.bodyRig);
    this.syncSkinRigVisibility();
    this.root.add(this.bodyRig);

    // --- WORLD-SPACE CHAMFERED TACTICAL CHEST HP BAR ---
    this.chestBarMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2.75, 0.78),
      new THREE.MeshBasicMaterial({
        map: this.chestBarTex.texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.chestBarMesh.renderOrder = 12;
    this.chestBarMesh.position.set(0, 1.92, 0.96);
    this.root.add(this.chestBarMesh);

    // --- TELEGRAPHED HEXAGONAL PLASMA AXE / UNICORN HOOF-SLAM ZONE ---
    this.dangerFillMat = new THREE.MeshBasicMaterial({
      color: 0xff245c,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const dangerDisc = new THREE.Mesh(
      new THREE.CircleGeometry(CLUB_SMASH_RADIUS_X, 6),
      this.dangerFillMat
    );
    dangerDisc.rotation.x = -Math.PI / 2;
    dangerDisc.position.y = 0.034;

    this.dangerTimingMat = new THREE.MeshBasicMaterial({
      color: 0xff6238,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.dangerTimingDisc = new THREE.Mesh(
      new THREE.CircleGeometry(CLUB_SMASH_RADIUS_X - 0.12, 6),
      this.dangerTimingMat
    );
    dangerTimingDiscSetPos(this.dangerTimingDisc);

    this.dangerRingMat = new THREE.MeshBasicMaterial({
      color: 0xffb830,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const dangerRing = new THREE.Mesh(
      new THREE.RingGeometry(CLUB_SMASH_RADIUS_X - 0.16, CLUB_SMASH_RADIUS_X, 6),
      this.dangerRingMat
    );
    dangerRing.rotation.x = -Math.PI / 2;
    dangerRing.position.y = 0.039;

    this.dangerZoneGroup.add(dangerDisc, this.dangerTimingDisc, dangerRing);
    this.dangerZoneGroup.visible = false;
    this.root.add(this.dangerZoneGroup);

    this.root.visible = false;
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.skinTheme === theme) {
      return;
    }
    this.skinTheme = theme;
    this.syncSkinRigVisibility();
  }

  private syncSkinRigVisibility(): void {
    const isUnicorn = this.skinTheme === 'UNICORN';
    for (let i = 0; i < this.tacticalParts.length; i++) {
      this.tacticalParts[i].visible = !isUnicorn;
    }
    for (let i = 0; i < this.unicornParts.length; i++) {
      this.unicornParts[i].visible = isUnicorn;
    }
    if (this.dangerFillMat) {
      this.dangerFillMat.color.setHex(isUnicorn ? 0x1a6eff : 0xff245c);
      this.dangerTimingMat.color.setHex(isUnicorn ? 0x1ecb52 : 0xff6238);
      this.dangerRingMat.color.setHex(isUnicorn ? 0xffe048 : 0xffb830);
    }
  }

  public configure(def: MidBridgeBruteDefinition | undefined, initialXOverride?: number): void {
    if (!def) {
      this.hide();
      return;
    }
    const fallbackX =
      def.initialX !== undefined && Number.isFinite(def.initialX) ? def.initialX : 0;
    const startX =
      initialXOverride !== undefined && Number.isFinite(initialXOverride)
        ? initialXOverride
        : fallbackX;
    this.active = true;
    this.defeated = false;
    this.name = def.name;
    this.x = startX;
    this.z = Number.isFinite(def.z) ? def.z : 0;
    this.maxHp = Number.isFinite(def.maxHp) ? Math.max(100, def.maxHp) : 100;
    this.hp = this.maxHp;
    this.speed = Number.isFinite(def.speed) ? Math.max(0, def.speed) : 0;
    this.clubDamage = Number.isFinite(def.clubDamage) ? Math.max(2, def.clubDamage) : 2;
    this.coinReward = Number.isFinite(def.coinReward) ? Math.max(0, def.coinReward) : 0;
    this.stridePhase = 0;
    this.hitFlash = 0;
    this.hitFlashCooldown = 0;
    this.attackState = 'COOLDOWN';
    this.stateTimer =
      def.startAttackDelay !== undefined && Number.isFinite(def.startAttackDelay)
        ? Math.max(0, def.startAttackDelay)
        : 0.35;
    this.lockedSmashX = startX;
    this.attackCycle = 0;
    this.activeWideSlam = false;
    this.activeWindupDur = CLUB_WINDUP_DURATION;
    this.halfHpSummoned = false;
    this.hasReachedDuelRange = false;
    this.completedFullSwings = 0;
    this.lastStepSummonReinforcements = false;
    this.exposedTimer = 0;

    this.root.position.set(this.x, 0, this.z);
    this.root.visible = true;
    this.dangerZoneGroup.visible = false;
    this.dangerZoneGroup.scale.set(1, 1, 1);
    this.bodyRig.rotation.set(0, 0, 0);
    this.clubArmPivot.rotation.set(0, 0, 0);
    this.uniMountPivot.position.set(0, 0, -0.25);
    this.uniMountPivot.rotation.set(0, 0.22, 0);
    this.chestBarTex.redrawIfDirty(this.hp, this.maxHp, 0, true);
  }

  public hide(): void {
    this.active = false;
    this.hp = 0;
    this.exposedTimer = 0;
    this.halfHpSummoned = false;
    this.hasReachedDuelRange = false;
    this.completedFullSwings = 0;
    this.lastStepSummonReinforcements = false;
    this.root.visible = false;
    this.dangerZoneGroup.visible = false;
  }

  public get isApproachShieldActive(): boolean {
    return this.active && !this.defeated && this.hp > 0 && !this.hasReachedDuelRange;
  }

  public get hasCompletedFullSwing(): boolean {
    return this.completedFullSwings >= 1;
  }

  public get isExposed(): boolean {
    return this.active && !this.defeated && this.hp > 0 && this.exposedTimer > 0;
  }

  public triggerExposedWindow(duration = 1.1): void {
    if (!this.active || this.defeated || this.hp <= 0) {
      return;
    }
    this.exposedTimer = Math.max(this.exposedTimer, Math.max(0.2, duration));
  }

  public pushBackForRevive(meters = 6.5): void {
    if (!this.active || this.defeated || this.hp <= 0) {
      return;
    }
    this.z -= Math.max(0, meters);
    this.attackState = 'COOLDOWN';
    this.stateTimer = Math.max(this.stateTimer, 1.15);
    this.dangerZoneGroup.visible = false;
    this.root.position.set(this.x, 0, this.z);
  }

  public isHaltingMarch(squadZ: number): boolean {
    if (!this.active || this.defeated || this.hp <= 0 || !Number.isFinite(squadZ)) {
      return false;
    }
    const distZ = squadZ - this.z;
    return distZ <= DUEL_HALT_DIST_Z && distZ > -2.5;
  }

  public update(
    dt: number,
    squadX: number,
    squadZ: number,
    playerLogicalSquad: number,
    dividerTipZ?: number,
    blockingGateZ: number | null = null,
    tempoMult = 1.0,
    siblingBruteX: number | null = null,
    hordeMinX?: number,
    hordeMaxX?: number
  ): BruteClubSmashEvent | null {
    this.lastStepSummonReinforcements = false;
    if (
      !this.active ||
      this.defeated ||
      this.hp <= 0 ||
      !Number.isFinite(dt) ||
      dt < 0 ||
      !Number.isFinite(squadX) ||
      !Number.isFinite(squadZ)
    ) {
      return null;
    }

    const distZ = squadZ - this.z;
    if (distZ > 115) {
      this.root.visible = false;
      return null;
    }
    this.root.visible = true;
    const barAlpha = distZ <= 50 ? 1 : distZ >= 68 ? 0 : (68 - distZ) / 18;
    const barMat = this.chestBarMesh.material as THREE.MeshBasicMaterial;
    barMat.opacity = barAlpha;
    this.chestBarMesh.visible = barAlpha > 0.02;

    const safeTempo = Number.isFinite(tempoMult) ? Math.max(0.8, tempoMult) : 1.0;
    const safeDividerTipZ =
      dividerTipZ !== undefined && Number.isFinite(dividerTipZ) ? dividerTipZ : undefined;
    const safeBlockingGateZ =
      blockingGateZ !== null && Number.isFinite(blockingGateZ) ? blockingGateZ : null;
    const safePlayerSquad = Number.isFinite(playerLogicalSquad)
      ? Math.max(0, Math.floor(playerLogicalSquad))
      : 0;
    const safeSiblingBruteX =
      siblingBruteX !== null && Number.isFinite(siblingBruteX) ? siblingBruteX : null;

    if (this.hitFlashCooldown > 0) {
      this.hitFlashCooldown = Math.max(0, this.hitFlashCooldown - dt);
    }
    if (this.exposedTimer > 0) {
      this.exposedTimer = Math.max(0, this.exposedTimer - dt);
    }

    if (this.hitFlash > 0) {
      this.hitFlash = Math.max(0, this.hitFlash - dt * 24.0);
      const em = this.hitFlash > 0.15 ? 0.92 : this.hitFlash * 2.5;
      for (let i = 0; i < this.flashMaterials.length; i++) {
        this.flashMaterials[i].emissive.setRGB(em, em, em);
      }
    } else if (this.exposedTimer > 0) {
      const pulse = 0.52 + 0.28 * Math.sin(this.exposedTimer * 18.0);
      for (let i = 0; i < this.flashMaterials.length; i++) {
        this.flashMaterials[i].emissive.setRGB(pulse * 0.95, pulse * 0.62, pulse * 0.06);
      }
    } else {
      for (let i = 0; i < this.flashMaterials.length; i++) {
        this.flashMaterials[i].emissive.setRGB(0, 0, 0);
      }
    }

    const channelMinX =
      hordeMinX !== undefined && Number.isFinite(hordeMinX)
        ? Math.max(-5.15, Math.min(5.15, hordeMinX))
        : -1.08;
    const rawChannelMaxX =
      hordeMaxX !== undefined && Number.isFinite(hordeMaxX) ? hordeMaxX : 1.08;
    const channelMaxX = Math.max(channelMinX, Math.min(5.15, rawChannelMaxX));
    const openMinX = Math.min(-4.25, channelMinX);
    const openMaxX = Math.max(4.25, channelMaxX);
    const insideCenterChannel = safeDividerTipZ !== undefined && this.z <= safeDividerTipZ + 0.55;
    const minAllowedX = insideCenterChannel ? channelMinX : openMinX;
    const maxAllowedX = insideCenterChannel ? channelMaxX : openMaxX;
    const effectiveDuelDist = DUEL_HALT_DIST_Z;
    const lateralPursueSpeed = LATERAL_CHASE_SPEED * Math.sqrt(safeTempo);

    const blockedByGate =
      safeDividerTipZ === undefined &&
      safeBlockingGateZ !== null &&
      this.z <= safeBlockingGateZ + 1.5;
    const engaged =
      !blockedByGate &&
      (safeDividerTipZ !== undefined ? distZ < 105 : distZ < ENGAGE_WAKE_DIST_Z);
    const inDuelRange = !blockedByGate && distZ <= effectiveDuelDist + 0.15 && distZ > -2.5;
    if (inDuelRange) {
      this.hasReachedDuelRange = true;
    }
    if (
      engaged &&
      !this.halfHpSummoned &&
      this.hp <= this.maxHp * 0.50 &&
      safePlayerSquad > 0
    ) {
      this.halfHpSummoned = true;
      this.lastStepSummonReinforcements = true;
    }
    let smashEvent: BruteClubSmashEvent | null = null;
    let targetBodyYaw = 0;
    let rearPitch = 0;
    let rearLiftY = 0;

    const applySiblingSeparation = (candidateX: number): number => {
      if (safeSiblingBruteX === null) {
        return Math.max(minAllowedX, Math.min(maxAllowedX, candidateX));
      }
      const sep = candidateX - safeSiblingBruteX;
      const minSep = 2.75;
      if (Math.abs(sep) < minSep) {
        const pushDir = sep === 0 ? (this.entityId % 2 === 0 ? -1 : 1) : Math.sign(sep);
        return Math.max(minAllowedX, Math.min(maxAllowedX, safeSiblingBruteX + pushDir * minSep));
      }
      return Math.max(minAllowedX, Math.min(maxAllowedX, candidateX));
    };

    const stopZ = squadZ - effectiveDuelDist;
    if (this.attackState === 'COOLDOWN' && engaged && !inDuelRange && distZ > effectiveDuelDist) {
      const maxBruteZ =
        safeBlockingGateZ !== null && safeDividerTipZ === undefined
          ? safeBlockingGateZ - 30.0
          : Infinity;
      const nextZ = this.z + this.speed * dt;
      this.z = Math.min(maxBruteZ, stopZ, nextZ);
      this.stridePhase += dt * (safeDividerTipZ !== undefined ? 7.8 : 6.8);
      const desiredX = applySiblingSeparation(squadX);
      const dx = desiredX - this.x;
      this.x = applySiblingSeparation(
        this.x + Math.sign(dx) * Math.min(Math.abs(dx), lateralPursueSpeed * dt)
      );
      targetBodyYaw = Math.max(-0.28, Math.min(0.28, Math.atan2(dx, Math.max(3.5, distZ))));
    } else if (inDuelRange || this.attackState !== 'COOLDOWN') {
      this.stridePhase += dt * 4.2;

      if (this.attackState === 'COOLDOWN') {
        this.dangerZoneGroup.visible = false;
        if (this.z < stopZ) {
          this.z = Math.min(stopZ, this.z + this.speed * dt);
        } else if (this.z > stopZ && safeDividerTipZ === undefined) {
          // Yield ground smoothly when the advancing squad pushes forward during slow-push duels
          this.z = stopZ;
        }
        const desiredX = applySiblingSeparation(squadX);
        const dx = desiredX - this.x;
        const duelLateral = LATERAL_CHASE_SPEED * Math.sqrt(safeTempo);
        this.x = applySiblingSeparation(
          this.x + Math.sign(dx) * Math.min(Math.abs(dx), duelLateral * dt)
        );
        targetBodyYaw = Math.max(-0.34, Math.min(0.34, Math.atan2(dx, Math.max(2.4, distZ))));
        this.clubArmPivot.rotation.x += (0 - this.clubArmPivot.rotation.x) * Math.min(1, dt * 9);
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.attackState = 'WINDUP';
          this.activeWideSlam = this.attackCycle % 2 === 1;
          this.attackCycle++;
          const baseWindup = this.activeWideSlam
            ? WIDE_SLAM_WINDUP_DURATION
            : CLUB_WINDUP_DURATION;
          this.activeWindupDur = Math.max(0.42, baseWindup / safeTempo);
          this.stateTimer = this.activeWindupDur;
          this.lockedSmashX = this.x;
        }
      } else if (this.attackState === 'WINDUP') {
        const progress = 1 - this.stateTimer / Math.max(0.1, this.activeWindupDur);
        targetBodyYaw = 0;

        this.clubArmPivot.rotation.x = progress * (this.activeWideSlam ? 1.44 : 1.24);
        this.clubArmPivot.rotation.z = -progress * 0.22;
        rearPitch = -progress * (this.activeWideSlam ? 0.68 : 0.54);
        rearLiftY = progress * (this.activeWideSlam ? 0.56 : 0.42);

        const slamRadius = this.activeWideSlam ? WIDE_SLAM_RADIUS_X : CLUB_SMASH_RADIUS_X;
        const zoneScale = slamRadius / CLUB_SMASH_RADIUS_X;
        this.dangerZoneGroup.visible = true;
        this.dangerZoneGroup.scale.set(zoneScale, 1, zoneScale);
        this.dangerZoneGroup.position.set(0, 0, CLUB_SMASH_OFFSET_Z);
        const pulse = 0.65 + 0.35 * Math.sin(progress * Math.PI * 7);
        const timingScale = 0.14 + Math.max(0, Math.min(1, progress)) * 0.86;
        this.dangerTimingDisc.scale.set(timingScale, timingScale, 1);
        this.dangerTimingMat.opacity = 0.28 + progress * 0.42;
        this.dangerFillMat.opacity = 0.18 + progress * 0.22;
        this.dangerRingMat.opacity = 0.74 + pulse * 0.26;

        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.clubArmPivot.rotation.x = -1.38;
          this.clubArmPivot.rotation.z = 0.08;
          this.dangerZoneGroup.visible = false;
          this.attackState = 'RECOVER';
          this.stateTimer = Math.max(0.22, CLUB_RECOVER_DURATION / safeTempo);

          const impactWorldX = this.lockedSmashX;
          const impactWorldZ = this.z + CLUB_SMASH_OFFSET_Z;
          const squadHalfW = computeSquadOuterRadius(safePlayerSquad);
          const hitX = Math.abs(squadX - impactWorldX) < slamRadius + squadHalfW * 0.24;
          const hitZ = Math.abs(squadZ - impactWorldZ) <= slamRadius + CLUB_SMASH_Z_PAD;
          const hitSquad = safePlayerSquad > 0 && hitX && hitZ;
          const rawDmg = this.activeWideSlam
            ? Math.ceil(this.clubDamage * 1.25)
            : this.clubDamage;

          smashEvent = {
            impactX: impactWorldX,
            impactZ: impactWorldZ,
            playerLosses: hitSquad ? Math.min(safePlayerSquad, rawDmg) : 0,
            isWideSlam: this.activeWideSlam,
          };
        }
      } else {
        const aimDx = this.lockedSmashX - this.x;
        targetBodyYaw = Math.max(-0.52, Math.min(0.52, Math.atan2(aimDx, Math.max(2.2, distZ))));
        this.stateTimer -= dt;
        const recT = 1 - Math.max(0, this.stateTimer / Math.max(0.1, CLUB_RECOVER_DURATION / safeTempo));
        this.clubArmPivot.rotation.x = -1.38 * (1 - recT * 0.85);
        this.clubArmPivot.rotation.z = 0.08 * (1 - recT);
        rearPitch = 0.32 * (1 - recT);
        rearLiftY = -0.06 * (1 - recT);
        if (this.stateTimer <= 0) {
          this.completedFullSwings += 1;
          this.attackState = 'COOLDOWN';
          this.stateTimer = Math.max(0.32, CLUB_COOLDOWN_DURATION / safeTempo);
        }
      }
    }

    const legSwing = engaged ? Math.sin(this.stridePhase) * 0.34 : 0;
    this.leftLegPivot.rotation.x = legSwing;
    this.rightLegPivot.rotation.x = -legSwing;
    this.leftArmPivot.rotation.x = -legSwing * 0.45;

    // 4-legged War-Unicorn trot + rearing hoof-pawing during WINDUP + forward horn-slam on RECOVER
    this.uniMountPivot.position.y = rearLiftY;
    this.uniMountPivot.rotation.x = rearPitch;
    if (this.attackState === 'WINDUP') {
      const paw = Math.sin(this.stridePhase * 3.2) * 0.42;
      this.uniFrontLeftLeg.rotation.x = -0.55 + paw;
      this.uniFrontRightLeg.rotation.x = -0.55 - paw;
      this.uniRearLeftLeg.rotation.x = 0.38;
      this.uniRearRightLeg.rotation.x = 0.38;
      this.uniNeckHeadPivot.rotation.x = 0.22;
    } else {
      const trotA = engaged ? Math.sin(this.stridePhase) * 0.36 : 0;
      const trotB = engaged ? Math.sin(this.stridePhase + Math.PI) * 0.36 : 0;
      this.uniFrontLeftLeg.rotation.x = trotA;
      this.uniRearRightLeg.rotation.x = trotA;
      this.uniFrontRightLeg.rotation.x = trotB;
      this.uniRearLeftLeg.rotation.x = trotB;
      this.uniNeckHeadPivot.rotation.x =
        this.attackState === 'RECOVER'
          ? 0.34
          : Math.sin(this.stridePhase * 2.0) * 0.06;
    }

    this.bodyRig.position.y = Math.abs(Math.sin(this.stridePhase)) * 0.09;
    this.bodyRig.rotation.y += (targetBodyYaw - this.bodyRig.rotation.y) * Math.min(1, dt * 10);
    this.bodyRig.rotation.z = Math.sin(this.stridePhase) * 0.035;

    this.root.position.set(this.x, 0, this.z);
    this.chestBarTex.redrawIfDirty(this.hp, this.maxHp, this.hitFlash, this.isApproachShieldActive);

    return smashEvent;
  }

  public probeBulletHitZ(
    bx: number,
    bz: number,
    prevBz: number,
    lastHitId: number,
    squadZ?: number,
    maxHitRangeZ = ENGAGE_WAKE_DIST_Z
  ): number {
    if (
      !this.active ||
      this.defeated ||
      this.hp <= 0 ||
      lastHitId === this.entityId ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(maxHitRangeZ) ||
      (squadZ !== undefined && !Number.isFinite(squadZ))
    ) {
      return -Infinity;
    }
    if (squadZ !== undefined && squadZ - this.z > maxHitRangeZ) {
      return -Infinity;
    }
    const minZ = Math.min(bz, prevBz) - 1.15;
    const maxZ = Math.max(bz, prevBz) + 1.15;
    if (this.z < minZ || this.z > maxZ) {
      return -Infinity;
    }
    if (Math.abs(bx - this.x) > 1.38) {
      return -Infinity;
    }
    return this.z;
  }

  public tryBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number,
    squadZ?: number,
    maxHitRangeZ = ENGAGE_WAKE_DIST_Z
  ): 'NONE' | 'HIT' | 'DEFEATED' {
    if (
      !this.active ||
      this.defeated ||
      this.hp <= 0 ||
      lastHitId === this.entityId ||
      !Number.isFinite(bx) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(prevBz) ||
      !Number.isFinite(damage) ||
      damage <= 0 ||
      !Number.isFinite(maxHitRangeZ) ||
      (squadZ !== undefined && !Number.isFinite(squadZ))
    ) {
      return 'NONE';
    }
    if (squadZ !== undefined && squadZ - this.z > maxHitRangeZ) {
      return 'NONE';
    }
    const minZ = Math.min(bz, prevBz) - 1.15;
    const maxZ = Math.max(bz, prevBz) + 1.15;
    if (this.z < minZ || this.z > maxZ) {
      return 'NONE';
    }
    if (Math.abs(bx - this.x) > 1.38) {
      return 'NONE';
    }

    const shieldMul = this.hasReachedDuelRange ? 1.0 : 0.25;
    const effDamage = damage * shieldMul * (this.exposedTimer > 0 ? 1.5 : 1.0);
    const minHp = this.completedFullSwings >= 1 ? 0 : 1;
    this.hp = Math.max(minHp, this.hp - effDamage);
    if (this.hitFlashCooldown <= 0) {
      this.hitFlash = 1.0;
      this.hitFlashCooldown = 0.14;
    }

    if (this.hp <= 0) {
      this.defeated = true;
      this.active = false;
      this.exposedTimer = 0;
      this.root.visible = false;
      this.dangerZoneGroup.visible = false;
      return 'DEFEATED';
    }

    return 'HIT';
  }

  public syncLabelTexture(): void {
    if (!this.active || this.defeated || !this.root.visible) {
      return;
    }
    this.chestBarTex.redrawIfDirty(this.hp, this.maxHp, this.hitFlash, this.isApproachShieldActive);
  }

  public getActiveDangerSmashX(): number | null {
    if (!this.active || this.defeated || this.hp <= 0 || this.attackState !== 'WINDUP') {
      return null;
    }
    return this.lockedSmashX;
  }
}

function dangerTimingDiscSetPos(mesh: THREE.Mesh): void {
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.036;
}
