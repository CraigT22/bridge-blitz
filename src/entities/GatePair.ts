import * as THREE from 'three';
import type { GateDefinition, GateOperator, GatePairDefinition, LaneSide } from '../core/types';
import {
  applyGateBulletHit,
  computeSplitGateRatio,
  formatGateLabel,
  isNegativeGateState,
  resolveGateSquadCount,
  SPLIT_SPAN_MAX_X,
  SPLIT_SPAN_MIN_X,
  stepGatePassiveDecay,
} from '../math/gateMath';
import { applyAnalyticSkyIbl } from '../rendering/AnalyticSkyIbl';
import { EditableGateTexture } from '../rendering/CanvasLabelCache';
import { createPadlockMesh } from '../rendering/ProceduralGeometries';
import { getSharedStripShadowTexture } from '../rendering/ProceduralTextures';

interface SingleGateSlot {
  readonly entityId: number;
  readonly laneTag: LaneSide;
  minX: number;
  maxX: number;
  centerX: number;
  panelWidth: number;
  readonly group: THREE.Group;
  readonly panelMesh: THREE.Mesh;
  readonly padlockGroup: THREE.Group;
  readonly lockBarMesh: THREE.Mesh;
  readonly labelTex: EditableGateTexture;
  active: boolean;
  operator: GateOperator;
  initialValue: number;
  value: number;
  maxValue?: number;
  atCap: boolean;
  hitAccumulator: number;
  damagePerIncrement: number;
  isLocked: boolean;
  isMystery: boolean;
  mysteryRevealed: boolean;
  ringProgress: number;
  flashTimer: number;
  flashCooldown: number;
  popTimer: number;
  timeSinceLastHit: number;
  decayAccumulator: number;
  decayPulseTimer: number;
}

export interface GateBulletImpactEvent {
  readonly lane: LaneSide;
  readonly entityId: number;
  readonly hitX: number;
  readonly hitZ: number;
  readonly newValue: number;
  readonly deltaIncrements: number;
  readonly crossedZeroOrPositive: boolean;
  readonly flippedToPositive: boolean;
  readonly ricochet: boolean;
  readonly atCap: boolean;
  readonly justReachedCap: boolean;
  readonly formattedLabel: string;
}

export interface GateSquadCollectEvent {
  readonly lane: LaneSide;
  readonly worldX: number;
  readonly worldZ: number;
  readonly nextSquadCount: number;
  readonly rawUnclampedCount: number;
  readonly deltaSquad: number;
  readonly label: string;
  readonly positive: boolean;
}

const SPLIT_WIDTH = 6.00;
const FULL_WIDTH = 12.08;
const PANEL_HEIGHT = 2.92;
const CENTER_POST_GAP = 0.04;

export class GatePairSlot {
  public readonly root = new THREE.Group();
  public z = 0;
  public active = false;
  public triggered = false;
  public isFullSpan = false;
  public isTripleSpan = false;
  public currentSplitX = 0;
  public targetSplitX = 0;
  public lastStepDecayTicks = 0;
  public lastStepDecayValue = 0;
  public lastStepFlippedBackToRed = false;
  public lastStepDecayX = 0;

  private appliedSplitX = Number.NaN;
  private oscillateAmp = 0;
  private oscillateSpeed = 0;
  private oscillatePhase = 0;
  private readonly centerPostGroup = new THREE.Group();
  private readonly innerLeftPostGroup = new THREE.Group();
  private readonly innerRightPostGroup = new THREE.Group();
  private readonly leftPylonMat: THREE.MeshStandardMaterial;
  private readonly centerPylonMat: THREE.MeshStandardMaterial;
  private readonly innerLeftPylonMat: THREE.MeshStandardMaterial;
  private readonly innerRightPylonMat: THREE.MeshStandardMaterial;
  private readonly rightPylonMat: THREE.MeshStandardMaterial;
  private readonly leftSlot: SingleGateSlot;
  private readonly centerSlot: SingleGateSlot;
  private readonly rightSlot: SingleGateSlot;
  private readonly fullSlot: SingleGateSlot;

  constructor(pairIndex: number) {
    const makePylonMat = () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0x1fd8ff,
        emissive: 0x064866,
        metalness: 0.36,
        roughness: 0.28,
      });
      applyAnalyticSkyIbl(m, 'gate-pylon-ibl-v1', { strength: 0.65 });
      return m;
    };
    this.leftPylonMat = makePylonMat();
    this.centerPylonMat = makePylonMat();
    this.innerLeftPylonMat = makePylonMat();
    this.innerRightPylonMat = makePylonMat();
    this.rightPylonMat = makePylonMat();

    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x090e16,
      side: THREE.BackSide,
    });

    // Feathered directional AO contact shadow strip beneath gate gantry
    const gantryShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(12.8, 0.92),
      new THREE.MeshBasicMaterial({
        map: getSharedStripShadowTexture(),
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      })
    );
    gantryShadow.rotation.x = -Math.PI / 2;
    gantryShadow.position.set(0.18, 0.018, 0.24);
    this.root.add(gantryShadow);

    const postGeo = new THREE.CylinderGeometry(0.15, 0.20, 3.12, 6);
    const postOutlineGeo = new THREE.CylinderGeometry(0.20, 0.25, 3.18, 6);
    const capGeo = new THREE.OctahedronGeometry(0.22, 0);
    const capOutlineGeo = new THREE.OctahedronGeometry(0.27, 0);

    const addPylon = (holder: THREE.Group, localX: number, pMat: THREE.MeshStandardMaterial) => {
      const post = new THREE.Mesh(postGeo, pMat);
      post.position.set(localX, 1.56, 0);
      const postOutline = new THREE.Mesh(postOutlineGeo, outlineMat);
      postOutline.position.set(localX, 1.56, 0);
      postOutline.visible = false;
      const cap = new THREE.Mesh(capGeo, pMat);
      cap.position.set(localX, 3.18, 0);
      const capOutline = new THREE.Mesh(capOutlineGeo, outlineMat);
      capOutline.position.set(localX, 3.18, 0);
      capOutline.visible = false;
      holder.add(post, postOutline, cap, capOutline);
    };

    // Faceted 6-sided Hexagonal Holo-Pylons & Octahedron Emitter Finials!
    addPylon(this.root, -6.08, this.leftPylonMat);
    addPylon(this.centerPostGroup, 0, this.centerPylonMat);
    addPylon(this.innerLeftPostGroup, 0, this.innerLeftPylonMat);
    addPylon(this.innerRightPostGroup, 0, this.innerRightPylonMat);
    addPylon(this.root, 6.08, this.rightPylonMat);

    this.innerLeftPostGroup.position.x = -2.01;
    this.innerRightPostGroup.position.x = 2.01;
    this.innerLeftPostGroup.visible = false;
    this.innerRightPostGroup.visible = false;
    this.root.add(this.centerPostGroup, this.innerLeftPostGroup, this.innerRightPostGroup);

    this.leftSlot = this.createGateSlot(pairIndex * 4 + 100, 'LEFT', -2.47, SPLIT_WIDTH, SPLIT_SPAN_MIN_X, -CENTER_POST_GAP, false);
    this.centerSlot = this.createGateSlot(pairIndex * 4 + 101, 'CENTER', 0, 3.94, -1.97, 1.97, false);
    this.rightSlot = this.createGateSlot(pairIndex * 4 + 102, 'RIGHT', 2.47, SPLIT_WIDTH, CENTER_POST_GAP, SPLIT_SPAN_MAX_X, false);
    this.fullSlot = this.createGateSlot(pairIndex * 4 + 103, 'LEFT', 0, FULL_WIDTH, SPLIT_SPAN_MIN_X, SPLIT_SPAN_MAX_X, true);

    this.root.visible = false;
  }

  private createGateSlot(
    entityId: number,
    laneTag: LaneSide,
    centerX: number,
    width: number,
    minX: number,
    maxX: number,
    wideTex: boolean
  ): SingleGateSlot {
    const group = new THREE.Group();
    group.position.set(centerX, 0, 0);

    const labelTex = new EditableGateTexture(wideTex);
    const panelMat = new THREE.MeshBasicMaterial({
      map: labelTex.texture,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    // Frameless-top unit-width curtain scaled dynamically along X as split ratios shift!
    const panelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, PANEL_HEIGHT),
      panelMat
    );
    panelMesh.scale.x = width;
    panelMesh.position.set(0, 1.48, 0);
    group.add(panelMesh);

    const padlockGroup = createPadlockMesh();
    padlockGroup.position.set(0, 3.15, 0.10);
    group.add(padlockGroup);

    const lockBarMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.0, 0.14, 0.18),
      new THREE.MeshStandardMaterial({
        color: 0xffc838,
        emissive: 0x5c2c00,
        roughness: 0.35,
        metalness: 0.45,
      })
    );
    lockBarMesh.scale.x = width;
    lockBarMesh.position.set(0, 2.94, 0.04);
    lockBarMesh.visible = false;
    group.add(lockBarMesh);

    this.root.add(group);

    return {
      entityId,
      laneTag,
      minX,
      maxX,
      centerX,
      panelWidth: width,
      group,
      panelMesh,
      padlockGroup,
      lockBarMesh,
      labelTex,
      active: false,
      operator: 'ADD',
      initialValue: 0,
      value: 0,
      maxValue: undefined,
      atCap: false,
      hitAccumulator: 0,
      damagePerIncrement: 1,
      isLocked: false,
      isMystery: false,
      mysteryRevealed: true,
      ringProgress: 0,
      flashTimer: 0,
      flashCooldown: 0,
      popTimer: 0,
      timeSinceLastHit: 0,
      decayAccumulator: 0,
      decayPulseTimer: 0,
    };
  }

  private applySlotGeometry(slot: SingleGateSlot, minX: number, maxX: number): void {
    const width = Math.max(1.2, maxX - minX);
    const centerX = (minX + maxX) * 0.5;
    slot.minX = minX;
    slot.maxX = maxX;
    slot.centerX = centerX;
    slot.panelWidth = width;
    slot.group.position.x = centerX;
    slot.panelMesh.scale.x = width;
    slot.lockBarMesh.scale.x = width;
  }

  private recomputeTargetSplitX(): void {
    if (this.isFullSpan || this.isTripleSpan || !this.leftSlot.active || !this.rightSlot.active) {
      this.targetSplitX = 0;
      return;
    }
    const leftRatio = computeSplitGateRatio(
      this.leftSlot.operator,
      this.leftSlot.value,
      this.leftSlot.isLocked,
      this.rightSlot.operator,
      this.rightSlot.value,
      this.rightSlot.isLocked
    );
    const totalSpan = SPLIT_SPAN_MAX_X - SPLIT_SPAN_MIN_X;
    this.targetSplitX = SPLIT_SPAN_MIN_X + totalSpan * leftRatio;
  }

  private applySplitLayout(splitX: number): void {
    this.appliedSplitX = splitX;
    this.centerPostGroup.position.x = splitX;
    this.applySlotGeometry(this.leftSlot, SPLIT_SPAN_MIN_X, splitX - CENTER_POST_GAP);
    this.applySlotGeometry(this.rightSlot, splitX + CENTER_POST_GAP, SPLIT_SPAN_MAX_X);
  }

  private applyPylonPolarity(
    mat: THREE.MeshStandardMaterial,
    isNeg: boolean,
    isMystery = false,
    isMaxed = false
  ): void {
    if (isMystery) {
      mat.color.setHex(0xb464ff);
      mat.emissive.setHex(0x3a1072);
    } else if (isMaxed && !isNeg) {
      mat.color.setHex(0xffd238);
      mat.emissive.setHex(0x6b4500);
    } else if (isNeg) {
      mat.color.setHex(0xff245c);
      mat.emissive.setHex(0x5c0822);
    } else {
      mat.color.setHex(0x18f2c8);
      mat.emissive.setHex(0x065448);
    }
  }

  private syncPylonColors(): void {
    if (this.isFullSpan) {
      const fullMystery = this.fullSlot.isMystery && !this.fullSlot.mysteryRevealed;
      const neg = isNegativeGateState(
        this.fullSlot.operator,
        this.fullSlot.value,
        this.fullSlot.isLocked
      );
      this.applyPylonPolarity(this.leftPylonMat, neg, fullMystery, this.fullSlot.atCap);
      this.applyPylonPolarity(this.rightPylonMat, neg, fullMystery, this.fullSlot.atCap);
      return;
    }
    const leftMystery = this.leftSlot.active && this.leftSlot.isMystery && !this.leftSlot.mysteryRevealed;
    const rightMystery = this.rightSlot.active && this.rightSlot.isMystery && !this.rightSlot.mysteryRevealed;
    const leftNeg = this.leftSlot.active
      ? isNegativeGateState(this.leftSlot.operator, this.leftSlot.value, this.leftSlot.isLocked)
      : false;
    const rightNeg = this.rightSlot.active
      ? isNegativeGateState(this.rightSlot.operator, this.rightSlot.value, this.rightSlot.isLocked)
      : false;
    if (this.isTripleSpan) {
      const centerMystery =
        this.centerSlot.active && this.centerSlot.isMystery && !this.centerSlot.mysteryRevealed;
      const centerNeg = this.centerSlot.active
        ? isNegativeGateState(
            this.centerSlot.operator,
            this.centerSlot.value,
            this.centerSlot.isLocked
          )
        : false;
      this.applyPylonPolarity(this.leftPylonMat, leftNeg, leftMystery, this.leftSlot.atCap);
      this.applyPylonPolarity(
        this.innerLeftPylonMat,
        leftNeg && centerNeg ? true : !leftNeg ? false : centerNeg,
        leftMystery || centerMystery,
        this.leftSlot.atCap || this.centerSlot.atCap
      );
      this.applyPylonPolarity(
        this.innerRightPylonMat,
        centerNeg && rightNeg ? true : !rightNeg ? false : centerNeg,
        centerMystery || rightMystery,
        this.centerSlot.atCap || this.rightSlot.atCap
      );
      this.applyPylonPolarity(this.rightPylonMat, rightNeg, rightMystery, this.rightSlot.atCap);
      return;
    }
    this.applyPylonPolarity(this.leftPylonMat, leftNeg, leftMystery, this.leftSlot.atCap);
    this.applyPylonPolarity(this.rightPylonMat, rightNeg, rightMystery, this.rightSlot.atCap);
    this.applyPylonPolarity(
      this.centerPylonMat,
      leftNeg && rightNeg ? true : rightNeg,
      leftMystery || rightMystery,
      this.leftSlot.atCap || this.rightSlot.atCap
    );
  }

  public configure(def: GatePairDefinition): void {
    this.z = def.z;
    this.active = true;
    this.triggered = false;
    this.root.position.set(0, 0, def.z);
    this.root.visible = true;
    this.oscillateAmp = Math.max(
      def.left?.oscillateAmp ?? 0,
      def.right?.oscillateAmp ?? 0,
      def.full?.oscillateAmp ?? 0
    );
    this.oscillateSpeed = Math.max(
      def.left?.oscillateSpeed ?? 0,
      def.right?.oscillateSpeed ?? 0,
      def.full?.oscillateSpeed ?? 0
    );
    this.oscillatePhase = 0;

    if (def.full) {
      this.isFullSpan = true;
      this.isTripleSpan = false;
      this.centerPostGroup.visible = false;
      this.innerLeftPostGroup.visible = false;
      this.innerRightPostGroup.visible = false;
      this.currentSplitX = 0;
      this.targetSplitX = 0;
      this.appliedSplitX = 0;
      this.applySlotGeometry(this.fullSlot, -FULL_WIDTH * 0.5, FULL_WIDTH * 0.5);
      this.configureSlot(this.leftSlot, null);
      this.configureSlot(this.centerSlot, null);
      this.configureSlot(this.rightSlot, null);
      this.configureSlot(this.fullSlot, def.full);
      this.syncPylonColors();
    } else if (def.center) {
      this.isFullSpan = false;
      this.isTripleSpan = true;
      this.centerPostGroup.visible = false;
      this.innerLeftPostGroup.visible = true;
      this.innerRightPostGroup.visible = true;
      this.currentSplitX = 0;
      this.targetSplitX = 0;
      this.appliedSplitX = 0;
      this.applySlotGeometry(this.leftSlot, SPLIT_SPAN_MIN_X, -2.01 - CENTER_POST_GAP);
      this.applySlotGeometry(this.centerSlot, -2.01 + CENTER_POST_GAP, 2.01 - CENTER_POST_GAP);
      this.applySlotGeometry(this.rightSlot, 2.01 + CENTER_POST_GAP, SPLIT_SPAN_MAX_X);
      this.configureSlot(this.fullSlot, null);
      this.configureSlot(this.leftSlot, def.left);
      this.configureSlot(this.centerSlot, def.center);
      this.configureSlot(this.rightSlot, def.right);
      this.syncPylonColors();
    } else {
      this.isFullSpan = false;
      this.isTripleSpan = false;
      this.centerPostGroup.visible = true;
      this.innerLeftPostGroup.visible = false;
      this.innerRightPostGroup.visible = false;
      this.configureSlot(this.fullSlot, null);
      this.configureSlot(this.centerSlot, null);
      this.configureSlot(this.leftSlot, def.left);
      this.configureSlot(this.rightSlot, def.right);
      this.syncPylonColors();
      this.recomputeTargetSplitX();
      this.currentSplitX = this.targetSplitX;
      this.applySplitLayout(this.currentSplitX);
      if (this.leftSlot.active) {
        this.leftSlot.labelTex.redrawIfDirty(
          this.leftSlot.operator,
          this.leftSlot.value,
          this.leftSlot.isLocked,
          0,
          0,
          this.leftSlot.panelWidth,
          0,
          'DEFAULT',
          this.leftSlot.isMystery && !this.leftSlot.mysteryRevealed,
          this.leftSlot.atCap
        );
      }
      if (this.rightSlot.active) {
        this.rightSlot.labelTex.redrawIfDirty(
          this.rightSlot.operator,
          this.rightSlot.value,
          this.rightSlot.isLocked,
          0,
          0,
          this.rightSlot.panelWidth,
          0,
          'DEFAULT',
          this.rightSlot.isMystery && !this.rightSlot.mysteryRevealed,
          this.rightSlot.atCap
        );
      }
    }
  }

  private configureSlot(slot: SingleGateSlot, def: GateDefinition | null): void {
    if (!def) {
      slot.active = false;
      slot.group.visible = false;
      return;
    }
    slot.active = true;
    slot.group.visible = true;
    slot.operator = def.operator;
    slot.initialValue = def.initialValue;
    slot.value = def.initialValue;
    slot.maxValue = def.maxValue;
    slot.atCap = false;
    slot.hitAccumulator = 0;
    slot.damagePerIncrement = def.damagePerIncrement;
    slot.isLocked = def.isLocked;
    slot.isMystery = Boolean(def.isMystery);
    slot.mysteryRevealed = !slot.isMystery;
    slot.ringProgress = 0;
    slot.flashTimer = 0;
    slot.flashCooldown = 0;
    slot.popTimer = 0;
    slot.timeSinceLastHit = 0;
    slot.decayAccumulator = 0;
    slot.decayPulseTimer = 0;
    slot.panelMesh.scale.y = 1.0;
    slot.panelMesh.position.y = 1.48;
    slot.padlockGroup.visible = def.isLocked;
    slot.lockBarMesh.visible = def.isLocked;
    slot.labelTex.redrawIfDirty(
      def.operator,
      def.initialValue,
      def.isLocked,
      0,
      0,
      slot.panelWidth,
      0,
      'DEFAULT',
      slot.isMystery && !slot.mysteryRevealed,
      false
    );
  }

  public hide(): void {
    this.active = false;
    this.triggered = true;
    this.root.visible = false;
  }

  public getDebugValues(): {
    z: number;
    left: number | null;
    center: number | null;
    right: number | null;
    full: number | null;
    leftInit: number | null;
    rightInit: number | null;
    fullInit: number | null;
    leftLocked: boolean;
    rightLocked: boolean;
    isTripleSpan: boolean;
  } {
    return {
      z: this.z,
      left: this.leftSlot.active ? this.leftSlot.value : null,
      center: this.centerSlot.active ? this.centerSlot.value : null,
      right: this.rightSlot.active ? this.rightSlot.value : null,
      full: this.fullSlot.active ? this.fullSlot.value : null,
      leftInit: this.leftSlot.active ? this.leftSlot.initialValue : null,
      rightInit: this.rightSlot.active ? this.rightSlot.initialValue : null,
      fullInit: this.fullSlot.active ? this.fullSlot.initialValue : null,
      leftLocked: this.leftSlot.active && this.leftSlot.isLocked,
      rightLocked: this.rightSlot.active && this.rightSlot.isLocked,
      isTripleSpan: this.isTripleSpan,
    };
  }

  private revealMysteryOnApproach(squadZ: number): void {
    if (squadZ - this.z > 14.0) {
      return;
    }
    let revealedAny = false;
    for (const slot of [this.leftSlot, this.centerSlot, this.rightSlot, this.fullSlot]) {
      if (slot.active && slot.isMystery && !slot.mysteryRevealed) {
        slot.mysteryRevealed = true;
        slot.popTimer = 0.85;
        slot.flashTimer = 0.85;
        revealedAny = true;
      }
    }
    if (revealedAny) {
      this.syncPylonColors();
    }
  }

  public updateVisuals(dt: number, squadZ: number, decayGraceSeconds?: number): void {
    this.lastStepDecayTicks = 0;
    this.lastStepFlippedBackToRed = false;
    if (!this.active) {
      return;
    }
    const distAhead = squadZ - this.z;
    if (!this.triggered && distAhead > 128) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const panelAlpha =
      distAhead <= 56 ? 1 : distAhead >= 78 ? 0 : (78 - distAhead) / 22;
    for (const slot of [this.leftSlot, this.centerSlot, this.rightSlot, this.fullSlot]) {
      if (slot.active) {
        (slot.panelMesh.material as THREE.MeshBasicMaterial).opacity = panelAlpha;
        slot.panelMesh.visible = panelAlpha > 0.02;
      }
    }
    this.revealMysteryOnApproach(squadZ);
    if (this.triggered || squadZ < this.z - 2.0) {
      this.triggered = true;
      this.root.position.y -= dt * 18.0;
      if (this.root.position.y <= -3.4 || squadZ < this.z - 4.8) {
        this.hide();
        return;
      }
    }
    if (!this.isFullSpan && !this.isTripleSpan) {
      const blend = 1 - Math.exp(-18 * dt);
      this.currentSplitX += (this.targetSplitX - this.currentSplitX) * blend;
      if (Math.abs(this.targetSplitX - this.currentSplitX) < 0.002) {
        this.currentSplitX = this.targetSplitX;
      }
      let nextSplitX = this.currentSplitX;
      if (this.oscillateAmp > 0.01 && !this.triggered && squadZ > this.z - 2.0) {
        this.oscillatePhase += dt * this.oscillateSpeed;
        const shifted = this.currentSplitX + Math.sin(this.oscillatePhase) * this.oscillateAmp;
        nextSplitX = Math.max(SPLIT_SPAN_MIN_X + 1.35, Math.min(SPLIT_SPAN_MAX_X - 1.35, shifted));
      }
      if (Math.abs(nextSplitX - this.appliedSplitX) > 0.001) {
        this.applySplitLayout(nextSplitX);
      }
    }
    this.tickSide(this.leftSlot, dt, decayGraceSeconds);
    this.tickSide(this.centerSlot, dt, decayGraceSeconds);
    this.tickSide(this.rightSlot, dt, decayGraceSeconds);
    this.tickSide(this.fullSlot, dt, decayGraceSeconds);
  }

  private tickSide(slot: SingleGateSlot, dt: number, decayGraceSeconds?: number): void {
    if (!slot.active) {
      return;
    }
    if (slot.flashCooldown > 0) {
      slot.flashCooldown = Math.max(0, slot.flashCooldown - dt);
    }
    if (slot.flashTimer > 0) {
      slot.flashTimer = Math.max(0, slot.flashTimer - dt * 11.0);
    }
    if (slot.decayPulseTimer > 0) {
      slot.decayPulseTimer = Math.max(0, slot.decayPulseTimer - dt * 8.5);
    }

    // v8.0 Shoot-to-Charge Gate Passive Decay after grace pause (zero-alloc fast path when at initial value)
    if (
      !this.triggered &&
      !slot.isLocked &&
      dt > 0 &&
      (slot.value > slot.initialValue + 1e-6 || slot.hitAccumulator > 0)
    ) {
      const decay = stepGatePassiveDecay(
        {
          operator: slot.operator,
          value: slot.value,
          initialValue: slot.initialValue,
          hitAccumulator: slot.hitAccumulator,
          damagePerIncrement: slot.damagePerIncrement,
          isLocked: slot.isLocked,
          timeSinceLastHit: slot.timeSinceLastHit,
          decayAccumulator: slot.decayAccumulator,
        },
        dt,
        decayGraceSeconds
      );
      slot.value = decay.value;
      slot.hitAccumulator = decay.hitAccumulator;
      slot.timeSinceLastHit = decay.timeSinceLastHit;
      slot.decayAccumulator = decay.decayAccumulator;
      slot.ringProgress = decay.ringProgress;

      if (decay.deltaDecrements > 0) {
        slot.atCap = false;
        slot.decayPulseTimer = 1.0;
        this.lastStepDecayTicks += decay.deltaDecrements;
        this.lastStepDecayValue = decay.value;
        this.lastStepDecayX = slot.centerX;
        if (decay.flippedBackToNegative) {
          this.lastStepFlippedBackToRed = true;
        }
        this.syncPylonColors();
        if (!this.isFullSpan) {
          this.recomputeTargetSplitX();
        }
      }
    }

    if (slot.popTimer > 0) {
      slot.popTimer = Math.max(0, slot.popTimer - dt * 9.5);
      const pop = Math.sin(slot.popTimer * Math.PI) * 0.055;
      slot.panelMesh.scale.y = 1 + pop;
      slot.panelMesh.position.y = 1.48 + pop * (PANEL_HEIGHT * 0.5);
    } else if (slot.decayPulseTimer > 0) {
      // Crisp downward tick-down pulse when value decays back toward spawn
      const dip = Math.sin(slot.decayPulseTimer * Math.PI) * 0.068;
      slot.panelMesh.scale.y = 1 - dip;
      slot.panelMesh.position.y = 1.48 - dip * (PANEL_HEIGHT * 0.5);
    } else {
      slot.panelMesh.scale.y = 1.0;
      slot.panelMesh.position.y = 1.48;
    }

    slot.labelTex.redrawIfDirty(
      slot.operator,
      slot.value,
      slot.isLocked,
      slot.ringProgress,
      slot.flashTimer,
      slot.panelWidth,
      slot.decayPulseTimer,
      'DEFAULT',
      slot.isMystery && !slot.mysteryRevealed,
      slot.atCap
    );
  }

  private findSlotAtX(bx: number): SingleGateSlot | null {
    if (this.isFullSpan && this.fullSlot.active) {
      return bx >= this.fullSlot.minX && bx <= this.fullSlot.maxX ? this.fullSlot : null;
    }
    if (this.isTripleSpan) {
      if (bx >= this.leftSlot.minX && bx <= this.leftSlot.maxX && this.leftSlot.active) {
        return this.leftSlot;
      }
      if (bx >= this.centerSlot.minX && bx <= this.centerSlot.maxX && this.centerSlot.active) {
        return this.centerSlot;
      }
      if (bx >= this.rightSlot.minX && bx <= this.rightSlot.maxX && this.rightSlot.active) {
        return this.rightSlot;
      }
      return null;
    }
    if (bx >= this.leftSlot.minX && bx <= this.leftSlot.maxX && this.leftSlot.active) {
      return this.leftSlot;
    }
    if (bx >= this.rightSlot.minX && bx <= this.rightSlot.maxX && this.rightSlot.active) {
      return this.rightSlot;
    }
    return null;
  }

  /**
   * Read-only nearest-Z probe for bullet targeting.
   * Returns -Infinity for already-MAXED shootable gates so bullets pass cleanly through to enemies behind!
   */
  public probeBulletHitZ(
    bx: number,
    bz: number,
    prevBz: number,
    lastHitId: number
  ): number {
    if (!this.active || this.triggered) {
      return -Infinity;
    }
    const minZ = Math.min(bz, prevBz) - 0.35;
    const maxZ = Math.max(bz, prevBz) + 0.35;
    if (this.z < minZ || this.z > maxZ) {
      return -Infinity;
    }
    const targetSlot = this.findSlotAtX(bx);
    if (!targetSlot || targetSlot.entityId === lastHitId || targetSlot.atCap) {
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
  ): GateBulletImpactEvent | null {
    if (!this.active || this.triggered) {
      return null;
    }
    const minZ = Math.min(bz, prevBz) - 0.35;
    const maxZ = Math.max(bz, prevBz) + 0.35;
    if (this.z < minZ || this.z > maxZ) {
      return null;
    }

    const targetSlot = this.findSlotAtX(bx);
    if (!targetSlot || targetSlot.entityId === lastHitId || targetSlot.atCap) {
      return null;
    }

    if (targetSlot.isMystery && !targetSlot.mysteryRevealed) {
      targetSlot.mysteryRevealed = true;
    }

    // Active fire resets passive decay grace timer & accumulator immediately!
    targetSlot.timeSinceLastHit = 0;
    targetSlot.decayAccumulator = 0;
    targetSlot.decayPulseTimer = 0;

    const res = applyGateBulletHit(
      {
        operator: targetSlot.operator,
        value: targetSlot.value,
        hitAccumulator: targetSlot.hitAccumulator,
        damagePerIncrement: targetSlot.damagePerIncrement,
        isLocked: targetSlot.isLocked,
        maxValue: targetSlot.maxValue,
      },
      damage
    );

    targetSlot.value = res.value;
    targetSlot.hitAccumulator = res.hitAccumulator;
    targetSlot.ringProgress = res.ringProgress;
    targetSlot.atCap = res.atCap;
    if (res.deltaIncrements > 0 || res.justReachedCap) {
      targetSlot.popTimer = 1.0;
      targetSlot.flashTimer = 1.0;
      targetSlot.flashCooldown = 0.12;
    } else if (targetSlot.flashCooldown <= 0) {
      targetSlot.flashTimer = 0.55;
      targetSlot.flashCooldown = 0.14;
    }
    this.syncPylonColors();
    if (!this.isFullSpan && !this.isTripleSpan && res.deltaIncrements > 0) {
      this.recomputeTargetSplitX();
    }

    return {
      lane: targetSlot.laneTag,
      entityId: targetSlot.entityId,
      hitX: bx,
      hitZ: this.z,
      newValue: res.value,
      deltaIncrements: res.deltaIncrements,
      crossedZeroOrPositive: res.crossedZeroOrPositive,
      flippedToPositive: res.flippedToPositive,
      ricochet: res.ricochet,
      atCap: res.atCap,
      justReachedCap: res.justReachedCap,
      formattedLabel: formatGateLabel(targetSlot.operator, res.value, targetSlot.isLocked),
    };
  }

  private syncSlotLabelTexture(slot: SingleGateSlot): void {
    if (!slot.active) {
      return;
    }
    slot.labelTex.redrawIfDirty(
      slot.operator,
      slot.value,
      slot.isLocked,
      slot.ringProgress,
      slot.flashTimer,
      slot.panelWidth,
      slot.decayPulseTimer,
      'DEFAULT',
      slot.isMystery && !slot.mysteryRevealed,
      slot.atCap
    );
  }

  public syncLabelTexture(): void {
    if (!this.active || !this.root.visible) {
      return;
    }
    this.syncSlotLabelTexture(this.leftSlot);
    this.syncSlotLabelTexture(this.centerSlot);
    this.syncSlotLabelTexture(this.rightSlot);
    this.syncSlotLabelTexture(this.fullSlot);
  }

  public trySquadCollect(
    squadX: number,
    squadZ: number,
    currentSquad: number
  ): GateSquadCollectEvent | null {
    if (!this.active || this.triggered) {
      return null;
    }
    if (squadZ > this.z + 0.48 || squadZ < this.z - 2.2) {
      return null;
    }

    let chosen: SingleGateSlot | null = null;
    if (this.isFullSpan && this.fullSlot.active) {
      chosen = this.fullSlot;
    } else if (this.isTripleSpan) {
      if (squadX < -2.01 && this.leftSlot.active) {
        chosen = this.leftSlot;
      } else if (squadX > 2.01 && this.rightSlot.active) {
        chosen = this.rightSlot;
      } else if (this.centerSlot.active) {
        chosen = this.centerSlot;
      } else {
        chosen = this.leftSlot.active ? this.leftSlot : this.rightSlot;
      }
    } else {
      const dividerX = Number.isFinite(this.appliedSplitX) ? this.appliedSplitX : this.currentSplitX;
      const chooseLeft =
        (squadX < dividerX && this.leftSlot.active) || !this.rightSlot.active;
      chosen = chooseLeft ? this.leftSlot : this.rightSlot;
    }

    if (!chosen || !chosen.active) {
      return null;
    }

    chosen.mysteryRevealed = true;
    this.triggered = true;
    chosen.active = false;
    chosen.group.visible = false;

    const rawUnclampedCount = resolveGateSquadCount(
      currentSquad,
      chosen.operator,
      chosen.value,
      9999
    );
    const nextSquadCount = resolveGateSquadCount(
      currentSquad,
      chosen.operator,
      chosen.value
    );
    const deltaSquad = nextSquadCount - currentSquad;
    const label = formatGateLabel(chosen.operator, chosen.value, chosen.isLocked);

    return {
      lane: chosen.laneTag,
      worldX: this.isFullSpan ? squadX : chosen.centerX,
      worldZ: this.z,
      nextSquadCount,
      rawUnclampedCount,
      deltaSquad,
      label,
      positive: rawUnclampedCount >= currentSquad,
    };
  }
}
