import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SkinThemeId } from '../core/types';
import { computeSquadOuterRadius } from '../math/formationMath';

const MAX_ENEMY_BOLTS = 96;
const MAX_SHOOTER_TELEGRAPHS = 48;
const MAX_CHARGER_LANES = 24;

export const ENEMY_BOLT_BASE_SPEED = 20.5;

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();

function prepMergedPart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  nonIndexed.deleteAttribute('uv');
  geo.dispose();
  return nonIndexed;
}

/**
 * Bright hot-white inner plasma spear core pointing forward along +Z with tapered rear tail (-Z).
 */
function createEnemySpearInnerCoreGeometry(): THREE.BufferGeometry {
  const nose = new THREE.ConeGeometry(0.11, 0.80, 4, 1, false);
  nose.rotateX(Math.PI / 2); // Apex points +Z (toward player)
  nose.translate(0, 0, 0.44);

  const rear = new THREE.ConeGeometry(0.11, 0.90, 4, 1, false);
  rear.rotateX(-Math.PI / 2); // Apex points -Z (trailing tail)
  rear.translate(0, 0, -0.41);

  const parts = [prepMergedPart(nose), prepMergedPart(rear)];
  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  return merged;
}

/**
 * Saturated glowing outer plasma lance + 4 spinning radial fins + elongated tapered wake tail
 * pointing backward along -Z, with smooth front-to-tail `aAlpha` fade.
 */
function createEnemySpearOuterLanceGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Leading outer plasma spearhead pointing +Z
  const spearHead = new THREE.ConeGeometry(0.24, 1.06, 4, 1, false);
  spearHead.rotateX(Math.PI / 2);
  spearHead.translate(0, 0, 0.45);
  parts.push(prepMergedPart(spearHead));

  // 4 radial spinning plasma stabilizer fins around the spear shoulder
  for (let k = 0; k < 4; k++) {
    const ang = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const fin = new THREE.ConeGeometry(0.09, 0.78, 4, 1, false);
    fin.rotateX(-Math.PI / 2);
    fin.scale(0.32, 1.48, 1.0);
    fin.translate(0, 0.14, -0.14);
    fin.rotateZ(ang);
    parts.push(prepMergedPart(fin));
  }

  // Long tapered plasma wake tail cone pointing backward along -Z
  const wakeTail = new THREE.ConeGeometry(0.23, 2.08, 6, 4, true);
  wakeTail.rotateX(-Math.PI / 2); // Apex points -Z
  wakeTail.translate(0, 0, -1.04);
  parts.push(prepMergedPart(wakeTail));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }

  // Attach smooth front (+Z tip) -> rear (-Z tail) alpha fade so wake feathers cleanly to 0
  const posAttr = merged.attributes.position as THREE.BufferAttribute;
  const alphas = new Float32Array(posAttr.count);
  const tipZ = 0.98;
  const tailZ = -2.08;
  const span = tipZ - tailZ;
  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    const t = Math.max(0, Math.min(1, (tipZ - z) / span));
    alphas[i] = Math.pow(1 - t, 1.55);
  }
  merged.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  return merged;
}

/**
 * Crisp dark silhouette core shell (BackSide) around the leading spear body so incoming shots pop
 * cleanly against both bright Unicorn daylight and dark Tactical viaducts.
 */
function createEnemySpearOutlineGeometry(): THREE.BufferGeometry {
  const nose = new THREE.ConeGeometry(0.185, 0.90, 4, 1, false);
  nose.rotateX(Math.PI / 2);
  nose.translate(0, 0, 0.45);

  const rear = new THREE.ConeGeometry(0.185, 0.80, 4, 1, false);
  rear.rotateX(-Math.PI / 2);
  rear.translate(0, 0, -0.40);

  const parts = [prepMergedPart(nose), prepMergedPart(rear)];
  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  return merged;
}

function createEnemySpearOuterMaterial(cacheKey: string): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x24e6ff,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAlpha;
        varying float vAlpha;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAlpha = aAlpha;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vAlpha;`
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        gl_FragColor.a *= clamp(vAlpha, 0.0, 1.0);`
      );
  };
  return mat;
}

/**
 * Procedural scrolling crimson-gold warning chevron texture for Armored Charger rush lanes
 * (matches Boss salvo lane clarity so incoming charger rushes pop instantly in peripheral vision!).
 */
function createChargerChevronTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([255, 64, 84, 180]), 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Saturated crimson warning corridor fill
  ctx.fillStyle = 'rgba(255, 28, 62, 0.44)';
  ctx.fillRect(4, 0, 120, 128);

  // Crisp luminous crimson-gold hazard edge rails
  ctx.fillStyle = 'rgba(255, 56, 88, 0.92)';
  ctx.fillRect(0, 0, 10, 128);
  ctx.fillRect(118, 0, 10, 128);
  ctx.fillStyle = 'rgba(255, 224, 88, 0.95)';
  ctx.fillRect(10, 0, 4, 128);
  ctx.fillRect(114, 0, 4, 128);

  // Bold forward-pointing (+Z toward player) golden-crimson warning chevrons
  for (const cy of [26, 90]) {
    ctx.beginPath();
    ctx.moveTo(18, cy - 18);
    ctx.lineTo(64, cy + 16);
    ctx.lineTo(110, cy - 18);
    ctx.lineTo(110, cy + 4);
    ctx.lineTo(64, cy + 38);
    ctx.lineTo(18, cy + 4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 210, 68, 0.94)';
    ctx.fill();

    // Hot white-gold leading chevron crest
    ctx.beginPath();
    ctx.moveTo(22, cy - 2);
    ctx.lineTo(64, cy + 30);
    ctx.lineTo(106, cy - 2);
    ctx.strokeStyle = 'rgba(255, 248, 200, 0.88)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 5);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pure hit-test helper for lane-locked enemy projectiles so unit tests can verify dodge vs. hit geometry.
 */
export function doesEnemyBoltHitSquad(
  boltX: number,
  squadX: number,
  logicalSquad: number
): boolean {
  if (logicalSquad <= 0) {
    return false;
  }
  const squadRadius = computeSquadOuterRadius(logicalSquad);
  const hitHalfW = Math.min(1.85, squadRadius * 0.70 + 0.52);
  return Math.abs(boltX - squadX) <= hitHalfW;
}

/**
 * Zero-GC pooled single-pass WebGL system for v8.2 Active Enemy Threats:
 * 1. Ranged Enemy Spinning Plasma Spears (hot-white inner core + saturated outer lance/wake + cel-outline + road halo)
 * 2. Ranged Shooter charge-up telegraph orbs
 * 3. Armored Lane Charger scrolling crimson-gold chevron ground warning lanes
 */
export class EnemyProjectileSystem {
  public activeBoltCount = 0;
  public lastStepHitDamage = 0;
  public lastStepHitX = 0;
  public lastStepHitZ = 0;
  public lastStepDodgedCount = 0;

  public readonly boltX = new Float32Array(MAX_ENEMY_BOLTS);
  public readonly boltY = new Float32Array(MAX_ENEMY_BOLTS);
  public readonly boltZ = new Float32Array(MAX_ENEMY_BOLTS);
  public readonly boltSpeed = new Float32Array(MAX_ENEMY_BOLTS);
  public readonly boltDamage = new Int16Array(MAX_ENEMY_BOLTS);
  public readonly boltAge = new Float32Array(MAX_ENEMY_BOLTS);

  private readonly boltCoreMesh: THREE.InstancedMesh;
  private readonly boltInnerCoreMesh: THREE.InstancedMesh;
  private readonly boltOutlineMesh: THREE.InstancedMesh;
  private readonly boltHaloMesh: THREE.InstancedMesh;
  private readonly boltCoreMat: THREE.MeshBasicMaterial;
  private readonly boltHaloMat: THREE.MeshBasicMaterial;

  private readonly telegraphOrbMesh: THREE.InstancedMesh;
  private readonly telegraphOrbMat: THREE.MeshBasicMaterial;
  private telegraphOrbCursor = 0;

  private readonly chargerChevronTex: THREE.Texture;
  private readonly chargerLaneMesh: THREE.InstancedMesh;
  private readonly chargerLaneMat: THREE.MeshBasicMaterial;
  private chargerLaneCursor = 0;
  private maxChargerLaneLen = 14;

  private skinTheme: SkinThemeId = 'UNICORN';
  private animClock = 0;

  constructor(scene: THREE.Scene) {
    // 1. Directional Spinning Enemy Plasma Spears (Outer Lance + Hot-White Inner Core + Silhouette + Ground Halo)
    const outerLanceGeo = createEnemySpearOuterLanceGeometry();
    this.boltCoreMat = createEnemySpearOuterMaterial('enemy-plasma-spear-v84');
    this.boltCoreMesh = new THREE.InstancedMesh(outerLanceGeo, this.boltCoreMat, MAX_ENEMY_BOLTS);
    this.boltCoreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boltCoreMesh.frustumCulled = false;
    this.boltCoreMesh.count = 0;
    scene.add(this.boltCoreMesh);

    const innerCoreGeo = createEnemySpearInnerCoreGeometry();
    const innerCoreMat = new THREE.MeshBasicMaterial({
      color: 0xfff8f4,
      toneMapped: false,
    });
    this.boltInnerCoreMesh = new THREE.InstancedMesh(innerCoreGeo, innerCoreMat, MAX_ENEMY_BOLTS);
    this.boltInnerCoreMesh.instanceMatrix = this.boltCoreMesh.instanceMatrix;
    this.boltInnerCoreMesh.frustumCulled = false;
    this.boltInnerCoreMesh.count = 0;
    scene.add(this.boltInnerCoreMesh);

    const outlineGeo = createEnemySpearOutlineGeometry();
    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x070b14,
      side: THREE.BackSide,
    });
    this.boltOutlineMesh = new THREE.InstancedMesh(outlineGeo, outlineMat, MAX_ENEMY_BOLTS);
    this.boltOutlineMesh.instanceMatrix = this.boltCoreMesh.instanceMatrix;
    this.boltOutlineMesh.frustumCulled = false;
    this.boltOutlineMesh.count = 0;
    scene.add(this.boltOutlineMesh);

    const haloGeo = new THREE.RingGeometry(0.26, 0.64, 16);
    haloGeo.rotateX(-Math.PI / 2);
    this.boltHaloMat = new THREE.MeshBasicMaterial({
      color: 0x22ff7a,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    this.boltHaloMesh = new THREE.InstancedMesh(haloGeo, this.boltHaloMat, MAX_ENEMY_BOLTS);
    this.boltHaloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boltHaloMesh.frustumCulled = false;
    this.boltHaloMesh.count = 0;
    scene.add(this.boltHaloMesh);

    // 2. Shooter Charge-Up Telegraph Orbs
    const orbGeo = new THREE.OctahedronGeometry(0.32, 0);
    this.telegraphOrbMat = new THREE.MeshBasicMaterial({
      color: 0xffe44d,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.telegraphOrbMesh = new THREE.InstancedMesh(
      orbGeo,
      this.telegraphOrbMat,
      MAX_SHOOTER_TELEGRAPHS
    );
    this.telegraphOrbMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.telegraphOrbMesh.frustumCulled = false;
    this.telegraphOrbMesh.count = 0;
    scene.add(this.telegraphOrbMesh);

    // 3. Armored Charger Ground Warning Lanes (scrolling crimson-gold warning chevrons!)
    this.chargerChevronTex = createChargerChevronTexture();
    const laneGeo = new THREE.PlaneGeometry(1.68, 1.0);
    laneGeo.rotateX(-Math.PI / 2);
    this.chargerLaneMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.chargerChevronTex,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    this.chargerLaneMesh = new THREE.InstancedMesh(
      laneGeo,
      this.chargerLaneMat,
      MAX_CHARGER_LANES
    );
    this.chargerLaneMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chargerLaneMesh.frustumCulled = false;
    this.chargerLaneMesh.count = 0;
    scene.add(this.chargerLaneMesh);

    this.setSkinTheme('UNICORN');
  }

  public setSkinTheme(theme: SkinThemeId): void {
    this.skinTheme = theme;
    const isUnicorn = theme === 'UNICORN';
    this.boltCoreMat.color.setHex(isUnicorn ? 0x1ee6ff : 0xff2448);
    this.boltHaloMat.color.setHex(isUnicorn ? 0x22f890 : 0xff6e24);
    this.telegraphOrbMat.color.setHex(isUnicorn ? 0x52f8ff : 0xffcf40);
    // Keep crimson-gold warning chevron texture untinted so rush lanes pop vividly in both skins
    this.chargerLaneMat.color.setHex(0xffffff);
  }

  public clear(): void {
    this.activeBoltCount = 0;
    this.lastStepHitDamage = 0;
    this.lastStepDodgedCount = 0;
    this.telegraphOrbCursor = 0;
    this.chargerLaneCursor = 0;
    this.boltCoreMesh.count = 0;
    this.boltInnerCoreMesh.count = 0;
    this.boltOutlineMesh.count = 0;
    this.boltHaloMesh.count = 0;
    this.telegraphOrbMesh.count = 0;
    this.chargerLaneMesh.count = 0;
  }

  public spawnBolt(x: number, z: number, speed: number, damage: number): boolean {
    if (this.activeBoltCount >= MAX_ENEMY_BOLTS) {
      return false;
    }
    const idx = this.activeBoltCount++;
    this.boltX[idx] = x;
    this.boltY[idx] = 0.96;
    this.boltZ[idx] = z;
    this.boltSpeed[idx] = Math.max(8, speed);
    this.boltDamage[idx] = Math.max(1, Math.round(damage));
    this.boltAge[idx] = 0;
    return true;
  }

  public beginTelegraphs(): void {
    this.telegraphOrbCursor = 0;
    this.chargerLaneCursor = 0;
    this.maxChargerLaneLen = 6;
  }

  public pushShooterTelegraph(x: number, z: number, progress: number): void {
    if (this.telegraphOrbCursor >= MAX_SHOOTER_TELEGRAPHS) {
      return;
    }
    const idx = this.telegraphOrbCursor++;
    const p = Math.max(0, Math.min(1, progress));
    const pulse = 0.55 + p * 0.85 + Math.sin(this.animClock * 28 + idx) * 0.14;
    _pos.set(x, 1.92 + p * 0.22, z + 0.25);
    _euler.set(this.animClock * 6, this.animClock * 9 + idx, 0);
    _quat.setFromEuler(_euler);
    _scale.set(pulse, pulse, pulse);
    _mat4.compose(_pos, _quat, _scale);
    this.telegraphOrbMesh.setMatrixAt(idx, _mat4);
  }

  public pushChargerLane(
    x: number,
    startZ: number,
    endZ: number,
    progress: number,
    isRushing: boolean
  ): void {
    if (this.chargerLaneCursor >= MAX_CHARGER_LANES) {
      return;
    }
    const len = Math.max(1.5, endZ - startZ);
    if (len > this.maxChargerLaneLen) {
      this.maxChargerLaneLen = len;
    }
    const midZ = (startZ + endZ) * 0.5;
    const widthScale = isRushing
      ? 1.14
      : 0.62 + Math.max(0, Math.min(1, progress)) * 0.58;
    const idx = this.chargerLaneCursor++;
    _pos.set(x, 0.046, midZ);
    _quat.identity();
    _scale.set(widthScale, 1, len);
    _mat4.compose(_pos, _quat, _scale);
    this.chargerLaneMesh.setMatrixAt(idx, _mat4);
  }

  public finishTelegraphs(): void {
    this.telegraphOrbMesh.count = this.telegraphOrbCursor;
    if (this.telegraphOrbCursor > 0) {
      this.telegraphOrbMesh.instanceMatrix.needsUpdate = true;
    }
    this.chargerLaneMesh.count = this.chargerLaneCursor;
    if (this.chargerLaneCursor > 0) {
      this.chargerChevronTex.repeat.set(
        1,
        Math.max(2.5, Math.min(9.0, this.maxChargerLaneLen * 0.36))
      );
      this.chargerLaneMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public update(
    dt: number,
    squadX: number,
    squadZ: number,
    logicalSquad: number
  ): void {
    this.lastStepHitDamage = 0;
    this.lastStepDodgedCount = 0;
    this.animClock += dt;

    let i = 0;
    while (i < this.activeBoltCount) {
      const nextAge = this.boltAge[i] + dt;
      const nextZ = this.boltZ[i] + this.boltSpeed[i] * dt;
      const bx = this.boltX[i];

      let remove = false;
      if (nextAge > 4.2 || nextZ > squadZ + 1.35) {
        if (nextZ > squadZ + 1.15 && logicalSquad > 0) {
          this.lastStepDodgedCount++;
        }
        remove = true;
      } else if (
        logicalSquad > 0 &&
        nextZ >= squadZ - 0.55 &&
        nextZ <= squadZ + 0.72 &&
        doesEnemyBoltHitSquad(bx, squadX, logicalSquad)
      ) {
        this.lastStepHitDamage += this.boltDamage[i];
        this.lastStepHitX = bx;
        this.lastStepHitZ = squadZ;
        remove = true;
      }

      if (remove) {
        const last = this.activeBoltCount - 1;
        if (i !== last) {
          this.boltX[i] = this.boltX[last];
          this.boltY[i] = this.boltY[last];
          this.boltZ[i] = this.boltZ[last];
          this.boltSpeed[i] = this.boltSpeed[last];
          this.boltDamage[i] = this.boltDamage[last];
          this.boltAge[i] = this.boltAge[last];
        }
        this.activeBoltCount = last;
        continue;
      }

      this.boltAge[i] = nextAge;
      this.boltZ[i] = nextZ;

      // Spin cleanly around the longitudinal Z travel axis so spearhead always aims +Z and wake trails -Z!
      const spin = nextAge * 18.0 + i * 1.1;
      const radialPulse = 1.0 + Math.sin(spin * 0.9) * 0.08;
      _pos.set(bx, this.boltY[i], nextZ);
      _euler.set(0, 0, spin);
      _quat.setFromEuler(_euler);
      _scale.set(radialPulse, radialPulse, 1.08);
      _mat4.compose(_pos, _quat, _scale);
      this.boltCoreMesh.setMatrixAt(i, _mat4);

      _pos.set(bx, 0.052, nextZ - 0.18);
      _quat.identity();
      const hScale = 1.0 + Math.sin(spin * 0.9) * 0.14;
      _scale.set(hScale * 0.86, 1, hScale * 1.52);
      _mat4.compose(_pos, _quat, _scale);
      this.boltHaloMesh.setMatrixAt(i, _mat4);

      i++;
    }

    this.boltCoreMesh.count = this.activeBoltCount;
    this.boltInnerCoreMesh.count = this.activeBoltCount;
    this.boltOutlineMesh.count = this.activeBoltCount;
    this.boltHaloMesh.count = this.activeBoltCount;
    const hasBolts = this.activeBoltCount > 0;
    this.boltCoreMesh.visible = hasBolts;
    this.boltInnerCoreMesh.visible = hasBolts;
    this.boltOutlineMesh.visible = hasBolts;
    this.boltHaloMesh.visible = hasBolts;
    if (hasBolts) {
      this.boltCoreMesh.instanceMatrix.needsUpdate = true;
      this.boltHaloMesh.instanceMatrix.needsUpdate = true;
    }

    // Scroll crimson-gold warning chevrons rapidly toward player (+Z) & pulse visibility (0.55..0.78)
    this.chargerLaneMesh.visible = this.chargerLaneCursor > 0;
    this.telegraphOrbMesh.visible = this.telegraphOrbCursor > 0;
    if (this.chargerLaneCursor > 0) {
      this.chargerChevronTex.offset.y = (this.chargerChevronTex.offset.y + dt * 4.0) % 1;
      const flick = 0.665 + 0.115 * Math.sin(this.animClock * 18);
      this.chargerLaneMat.opacity = flick;
    }
    void this.skinTheme;
  }

  /** Returns the nearest incoming bolt threat X if it threatens the squad's current lane (for telemetry/AI dodge tests). */
  public getNearestThreatBoltX(squadX: number, squadZ: number): number | null {
    let bestZ = -999999;
    let threatX: number | null = null;
    for (let i = 0; i < this.activeBoltCount; i++) {
      const bz = this.boltZ[i];
      if (bz < squadZ && squadZ - bz < 18 && Math.abs(this.boltX[i] - squadX) < 1.9) {
        if (bz > bestZ) {
          bestZ = bz;
          threatX = this.boltX[i];
        }
      }
    }
    return threatX;
  }
}
