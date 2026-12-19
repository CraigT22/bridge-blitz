import * as THREE from 'three';
import type { WildcardModifierId, WildcardOrbDefinition } from '../core/types';

export type ActiveWildcardOrbKind = Exclude<WildcardModifierId, 'NONE'>;

const MODIFIER_COLORS: Readonly<Record<ActiveWildcardOrbKind, number>> = {
  SPREAD_FAN: 0x38f6ff,
  BLAST_BOLTS: 0xff7834,
  COIN_FRENZY: 0xffd84a,
  SHIELD_AEGIS: 0x52ff9a,
  AIR_STRIKE: 0xff4088,
};

const MODIFIER_BADGE_LABELS: Readonly<Record<ActiveWildcardOrbKind, string>> = {
  SPREAD_FAN: 'FAN SHOT',
  BLAST_BOLTS: 'BLAST',
  COIN_FRENZY: '2× COIN',
  SHIELD_AEGIS: 'SHIELD',
  AIR_STRIKE: 'STRIKE',
};

function createOrbLabelTexture(label: string, accentHex: number): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1);
    tex.needsUpdate = true;
    return tex as unknown as THREE.CanvasTexture;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d')!;
  const hexStr = `#${accentHex.toString(16).padStart(6, '0')}`;

  ctx.fillStyle = 'rgba(8, 16, 28, 0.90)';
  ctx.fillRect(4, 4, 248, 64);
  ctx.strokeStyle = hexStr;
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 64);

  ctx.fillStyle = hexStr;
  ctx.font = '900 32px "Segoe UI", Roboto, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 37);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const _labelTextureCache: Partial<Record<ActiveWildcardOrbKind, THREE.CanvasTexture>> = {};
function getOrbLabelTexture(kind: ActiveWildcardOrbKind): THREE.CanvasTexture {
  let tex = _labelTextureCache[kind];
  if (!tex) {
    tex = createOrbLabelTexture(MODIFIER_BADGE_LABELS[kind], MODIFIER_COLORS[kind]);
    _labelTextureCache[kind] = tex;
  }
  return tex;
}

export interface WildcardOrbPickupEvent {
  readonly modifier: ActiveWildcardOrbKind;
  readonly worldX: number;
  readonly worldZ: number;
  readonly colorHex: number;
}

interface WildcardOrbSlot {
  active: boolean;
  x: number;
  z: number;
  modifier: ActiveWildcardOrbKind;
  readonly root: THREE.Group;
  readonly coreMesh: THREE.Mesh;
  readonly ringMesh: THREE.Mesh;
  readonly coreMat: THREE.MeshStandardMaterial;
  readonly ringMat: THREE.MeshBasicMaterial;
  readonly beaconMat: THREE.MeshBasicMaterial;
  readonly badgeMesh: THREE.Mesh;
  readonly badgeMat: THREE.MeshBasicMaterial;
}

export const MAX_WILDCARD_ORBS = 8;

export class WildcardOrbSystem {
  public readonly root = new THREE.Group();
  private readonly slots: WildcardOrbSlot[] = [];
  private spinPhase = 0;

  constructor() {
    const coreGeo = new THREE.OctahedronGeometry(0.62, 0);
    const outlineGeo = new THREE.OctahedronGeometry(0.69, 0);
    const ringGeo = new THREE.TorusGeometry(0.95, 0.08, 8, 24);
    const beaconGeo = new THREE.CylinderGeometry(0.75, 0.92, 0.35, 16, 1, true);
    const badgeGeo = new THREE.PlaneGeometry(1.92, 0.54);
    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x060b12,
      side: THREE.BackSide,
    });

    for (let i = 0; i < MAX_WILDCARD_ORBS; i++) {
      const slotRoot = new THREE.Group();
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0x38f6ff,
        emissive: 0x104854,
        emissiveIntensity: 0.45,
        roughness: 0.22,
        metalness: 0.45,
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.position.y = 1.25;
      const coreOutline = new THREE.Mesh(outlineGeo, outlineMat);
      coreMesh.add(coreOutline);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x38f6ff,
        transparent: true,
        opacity: 0.9,
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = 1.25;
      ringMesh.rotation.x = Math.PI * 0.32;

      const beaconMat = new THREE.MeshBasicMaterial({
        color: 0x38f6ff,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
      beaconMesh.position.y = 0.20;

      const badgeMat = new THREE.MeshBasicMaterial({
        map: getOrbLabelTexture('SPREAD_FAN'),
        transparent: true,
        depthWrite: false,
      });
      const badgeMesh = new THREE.Mesh(badgeGeo, badgeMat);
      badgeMesh.position.set(0, 2.38, 0);

      slotRoot.add(coreMesh, ringMesh, beaconMesh, badgeMesh);
      slotRoot.visible = false;
      this.root.add(slotRoot);

      this.slots.push({
        active: false,
        x: 0,
        z: 0,
        modifier: 'SPREAD_FAN',
        root: slotRoot,
        coreMesh,
        ringMesh,
        coreMat,
        ringMat,
        beaconMat,
        badgeMesh,
        badgeMat,
      });
    }
  }

  public configureStage(defs: ReadonlyArray<WildcardOrbDefinition>, zBase = 0): void {
    for (let i = 0; i < MAX_WILDCARD_ORBS; i++) {
      const slot = this.slots[i];
      const def = defs[i];
      if (!def) {
        slot.active = false;
        slot.root.visible = false;
        continue;
      }
      slot.active = true;
      slot.modifier = def.modifier;
      slot.x = def.lane === 'LEFT' ? -3.88 : def.lane === 'RIGHT' ? 3.88 : 0;
      slot.z = zBase + def.z;

      const hex = MODIFIER_COLORS[def.modifier];
      slot.coreMat.color.setHex(hex);
      slot.coreMat.emissive.setHex(hex);
      slot.ringMat.color.setHex(hex);
      slot.beaconMat.color.setHex(hex);
      slot.badgeMat.map = getOrbLabelTexture(def.modifier);
      slot.badgeMat.needsUpdate = true;

      slot.root.position.set(slot.x, 0, slot.z);
      slot.root.visible = true;
    }
  }

  public clear(): void {
    for (let i = 0; i < MAX_WILDCARD_ORBS; i++) {
      this.slots[i].active = false;
      this.slots[i].root.visible = false;
    }
  }

  public update(dt: number, squadZ: number): void {
    this.spinPhase += dt * 2.6;
    for (let i = 0; i < MAX_WILDCARD_ORBS; i++) {
      const slot = this.slots[i];
      if (!slot.active) {
        continue;
      }
      if (squadZ < slot.z - 5.0) {
        slot.active = false;
        slot.root.visible = false;
        continue;
      }
      const near = squadZ - slot.z < 120;
      slot.root.visible = near;
      if (!near) {
        continue;
      }
      const bob = Math.sin(this.spinPhase * 1.4 + i) * 0.18;
      slot.coreMesh.position.y = 1.25 + bob;
      slot.coreMesh.rotation.y = this.spinPhase + i;
      slot.ringMesh.position.y = 1.25 + bob;
      slot.ringMesh.rotation.z = -this.spinPhase * 1.3;
      slot.badgeMesh.position.y = 2.38 + bob * 0.5;
    }
  }

  public trySquadCollect(
    squadX: number,
    squadZ: number,
    squadOuterRadius = 1.0
  ): WildcardOrbPickupEvent | null {
    const collectHalfX = Math.max(1.45, squadOuterRadius + 0.55);
    for (let i = 0; i < MAX_WILDCARD_ORBS; i++) {
      const slot = this.slots[i];
      if (!slot.active) {
        continue;
      }
      if (Math.abs(squadZ - slot.z) < 1.35 && Math.abs(squadX - slot.x) <= collectHalfX) {
        slot.active = false;
        slot.root.visible = false;
        return {
          modifier: slot.modifier,
          worldX: slot.x,
          worldZ: slot.z,
          colorHex: MODIFIER_COLORS[slot.modifier],
        };
      }
    }
    return null;
  }
}
