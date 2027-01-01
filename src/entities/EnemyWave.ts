import type { EnemyArchetypeId, EnemyWaveDefinition, WaveFormation } from '../core/types';
import { computeSquadOuterRadius } from '../math/formationMath';
import type { InstancedBatchRenderer } from '../rendering/InstancedBatchRenderer';
import type { EnemyProjectileSystem } from './EnemyProjectileSystem';

export const WAVE_UNIT_ENTITY_STRIDE = 512;
const MAX_UNITS_PER_WAVE = 400;
const MAX_WAVE_BARRELS = 3;
const CHARGER_TELEGRAPH_BASE_SEC = 0.54;

export interface EliminatedEnemyEvent {
  x: number;
  z: number;
  isHeavy: boolean;
  stoppedCharger: boolean;
  isGolden: boolean;
  coinReward: number;
}

export class EnemyWaveSlot {
  public readonly entityId: number;
  public active = false;
  public aliveCount = 0;
  public initialCount = 0;
  public hpPerEnemy = 15;
  public speed = 2.1;
  public formation: WaveFormation = 'STANDARD';
  public x = 0;
  public z = 0;
  public marchPhase = 0;
  public prevMarchPhase = 0;
  public isMarching = false;
  public lastStepFiredBolt = false;
  public lastStepStartedCharge = false;

  // Per-unit Struct-of-Arrays for massive 40-400 unit streaming swarms, armored chargers & hit-flashes!
  public readonly unitCountCap = MAX_UNITS_PER_WAVE;
  public readonly unitAlive = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitIsHeavy = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitIsVanguard = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitIsShooter = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitIsCharger = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitArchetype = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitPalette = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitIsGolden = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitScale = new Float32Array(MAX_UNITS_PER_WAVE);
  /** 0 = idle, 1 = telegraphing charge, 2 = actively rushing lane */
  public readonly unitChargeState = new Uint8Array(MAX_UNITS_PER_WAVE);
  public readonly unitChargeTimer = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitX = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitZ = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitPrevX = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitPrevZ = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitHp = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitMaxHp = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitHitFlash = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitHitSlowTimer = new Float32Array(MAX_UNITS_PER_WAVE);
  public readonly unitCoins = new Float32Array(MAX_UNITS_PER_WAVE);

  // In-wave explosive fuel barrels (up to 3 spaced down long rivers)
  public barrelCount = 0;
  public readonly barrelAlive = new Uint8Array(MAX_WAVE_BARRELS);
  public readonly barrelX = new Float32Array(MAX_WAVE_BARRELS);
  public readonly barrelZ = new Float32Array(MAX_WAVE_BARRELS);
  public readonly barrelPrevZ = new Float32Array(MAX_WAVE_BARRELS);
  public readonly barrelHp = new Float32Array(MAX_WAVE_BARRELS);
  public readonly barrelMaxHp = new Float32Array(MAX_WAVE_BARRELS);
  public readonly barrelHitFlash = new Float32Array(MAX_WAVE_BARRELS);

  // Reusable scratch buffer for kills resolved during bullet hits or barrel blasts (zero allocations)
  public lastKillCount = 0;
  public lastHitUnitEntityId = -1;
  public lastDetonatedBarrelX = 0;
  public lastDetonatedBarrelZ = 0;
  public readonly lastKills: EliminatedEnemyEvent[] = [];

  private totalConfigured = 0;
  private withinRenderRange = true;
  private minUnitZ = 0;
  private maxUnitZ = 0;
  private chargerWaveCooldown = 0.65;

  // Zero-GC flat Z-bucket spatial grid (2.0m buckets) for fast O(local) bullet hit checks
  private readonly zBucketHead = new Int16Array(64);
  private readonly zBucketNext = new Int16Array(MAX_UNITS_PER_WAVE);
  private zBucketMinZ = 0;
  private zBucketReady = false;

  constructor(waveIndex: number) {
    this.entityId = 800 + waveIndex;
    for (let i = 0; i < 28; i++) {
      this.lastKills.push({
        x: 0,
        z: 0,
        isHeavy: false,
        stoppedCharger: false,
        isGolden: false,
        coinReward: 0,
      });
    }
  }

  public configure(def: EnemyWaveDefinition): void {
    this.active = true;
    this.totalConfigured = Math.max(1, Math.min(MAX_UNITS_PER_WAVE, def.count));
    this.initialCount = this.totalConfigured;
    this.aliveCount = this.totalConfigured;
    this.hpPerEnemy = Math.max(2, def.hpPerEnemy);
    this.speed = def.speed;
    this.formation = def.formation ?? 'STANDARD';
    this.x = def.lane === 'LEFT' ? -1.85 : def.lane === 'RIGHT' ? 1.85 : 0;
    this.z = def.z;
    this.marchPhase = 0;
    this.isMarching = false;
    this.withinRenderRange = true;
    this.lastKillCount = 0;
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    this.chargerWaveCooldown = 0.65;
    this.unitHitSlowTimer.fill(0);

    const total = this.totalConfigured;
    const heavyTarget = Math.min(
      total,
      def.heavyCount ?? Math.max(2, Math.floor(total * 0.20))
    );
    const vanguardRatio = def.vanguardRatio ?? 0.34;
    const baseCoin = def.coinPerKill ?? 8;
    const spanHalfX =
      def.lane === 'CENTER'
        ? total <= 45
          ? 4.35
          : this.formation === 'HORDE_TIDAL_WAVE'
            ? 4.92
            : this.formation === 'SHIELD_PHALANX'
              ? 4.80
              : 4.65
        : 2.35;

    // Slimmer columns + generous longitudinal row spacing stretch waves into long continuous rivers
    // pouring down the bridge instead of compact wide blocks!
    const cols =
      def.lane !== 'CENTER'
        ? 4
        : total <= 64
          ? 4
          : total <= 130
            ? 5
            : total <= 250
              ? 6
              : 7;
    const totalRows = Math.max(1, Math.ceil(total / cols));
    const vanguardRowCutoff = Math.max(1, Math.round(totalRows * vanguardRatio));
    const centerCol = Math.floor(cols / 2);

    const maxDepth =
      def.maxDepthMeters ?? (total > 220 ? 78 : total > 110 ? 58 : 38);
    const desiredRowSpacing =
      total <= 64
        ? 2.15
        : total <= 130
          ? 1.94
          : total <= 250
            ? 1.78
            : 1.66;
    const gridRowSpacing = Math.max(
      1.05,
      Math.min(desiredRowSpacing, (maxDepth - 1.4) / Math.max(1, totalRows - 1))
    );

    const pincerWingCols = total <= 64 ? 2 : 3;
    const approxWingUnits = Math.ceil(Math.max(1, total - heavyTarget) * 0.5);
    const approxWingRows = Math.max(1, Math.ceil(approxWingUnits / pincerWingCols));
    const pincerRowSpacing = Math.max(
      1.05,
      Math.min(
        total <= 64 ? 2.02 : 1.76,
        (maxDepth - 1.4) / Math.max(1, approxWingRows - 1)
      )
    );

    const wedgeMaxWidth = total <= 64 ? 4 : total <= 160 ? 5 : 6;
    // Estimate total wedge rows so long wedges scale spacing smoothly within maxDepth
    let estWedgeRem = total;
    let estWedgeRows = 0;
    while (estWedgeRem > 0) {
      const rw = Math.min(wedgeMaxWidth, 1 + estWedgeRows * 2);
      estWedgeRem -= rw;
      estWedgeRows++;
    }
    const wedgeRowSpacing = Math.max(
      1.05,
      Math.min(
        total <= 64 ? 2.15 : 1.88,
        (maxDepth - 1.6) / Math.max(1, estWedgeRows - 1)
      )
    );

    const chargerTarget = Math.min(
      heavyTarget,
      def.chargerCount ?? Math.max(1, Math.ceil(heavyTarget * 0.55))
    );

    // Choose which indices become Armored Heavies based on formation tactics
    const heavyOrder: number[] = [];
    for (let i = 0; i < total; i++) {
      heavyOrder.push(i);
    }

    if (this.formation === 'SHIELD_PHALANX') {
      // Solid frontline armored shield wall across full bridge width
      heavyOrder.sort((a, b) => a - b);
    } else if (this.formation === 'HORDE_TIDAL_WAVE') {
      // Layered heavy anchor rows (row 0, row 5, row 10...) so armor walls recur throughout the long river
      heavyOrder.sort((a, b) => {
        const rowA = Math.floor(a / cols);
        const rowB = Math.floor(b / cols);
        const tierA = rowA % 5 === 0 ? 0 : 1;
        const tierB = rowB % 5 === 0 ? 0 : 1;
        if (tierA !== tierB) return tierA - tierB;
        if (rowA !== rowB) return rowA - rowB;
        return Math.abs((a % cols) - centerCol) - Math.abs((b % cols) - centerCol);
      });
    } else {
      // Front-center spearhead (WEDGE_BLITZ, PINCER_FLANK, STANDARD)
      heavyOrder.sort((a, b) => {
        const rowA = Math.floor(a / cols);
        const rowB = Math.floor(b / cols);
        if (rowA !== rowB) return rowA - rowB;
        return Math.abs((a % cols) - centerCol) - Math.abs((b % cols) - centerCol);
      });
    }
    const heavySet = new Set(heavyOrder.slice(0, Math.max(0, heavyTarget)));

    let assignedChargers = 0;
    let minConfiguredZ = def.z;
    let maxConfiguredZ = def.z;

    // Tapered Wedge row tracker (1, 3, 5, 7, ... units per row)
    let wedgeRow = 0;
    let wedgeCol = 0;
    let wedgeRowWidth = 1;

    // Pincer wing cursors
    let pincerCenterIdx = 0;
    let pincerLeftIdx = 0;
    let pincerRightIdx = 0;

    for (let i = 0; i < total; i++) {
      this.unitAlive[i] = 1;
      const isHeavy = heavySet.has(i) ? 1 : 0;
      this.unitIsHeavy[i] = isHeavy;
      const row = Math.floor(i / cols);
      this.unitIsVanguard[i] = !isHeavy && row < vanguardRowCutoff ? 1 : 0;
      this.unitIsGolden[i] = 0;

      if (isHeavy === 1) {
        this.unitArchetype[i] = 2;
        this.unitPalette[i] = 0;
        this.unitScale[i] = 1.0;
      } else {
        let arch: EnemyArchetypeId = 1;
        if (def.formation === 'WEDGE_BLITZ' && row <= 1) {
          arch = 0;
        } else if (this.unitIsVanguard[i] === 1 && i % 3 === 0) {
          arch = 2;
        } else {
          const mix = (i * 7 + row * 3) % 10;
          arch = mix < 3 ? 0 : mix < 8 ? 1 : 2;
        }
        this.unitArchetype[i] = arch;
        this.unitPalette[i] = (row + Math.floor((i % cols) / 2)) % 4;
        const sizeJitter = (((i * 23 + row * 11) % 15) - 7) / 100;
        this.unitScale[i] = 1 + sizeJitter;
      }

      // Designate Armored Chargers from front Heavies
      if (isHeavy === 1 && assignedChargers < chargerTarget) {
        this.unitIsCharger[i] = 1;
        assignedChargers++;
      } else {
        this.unitIsCharger[i] = 0;
      }

      // Enemy ranged shooting is disabled across all difficulty tiers and modes
      this.unitIsShooter[i] = 0;

      this.unitChargeState[i] = 0;
      this.unitChargeTimer[i] = 0;

      const hashX = (((i * 37 + row * 19 + 7) % 17) - 8) / 8;
      const hashZ = (((i * 29 + row * 13 + 5) % 15) - 7) / 7;
      const jitterX = hashX * (total <= 45 ? 0.58 : 0.42);
      let wx = this.x;
      let wz = def.z;

      if (this.formation === 'PINCER_FLANK' && def.lane === 'CENTER') {
        if (this.unitIsCharger[i] === 1 || (isHeavy === 1 && pincerCenterIdx < Math.max(2, chargerTarget))) {
          // Center spear of Armored Chargers rocketing between the two pincer wings
          const cCol = pincerCenterIdx % 2;
          const cRow = Math.floor(pincerCenterIdx / 2);
          wx = (cCol === 0 ? -0.68 : 0.68) + jitterX * 0.65;
          wz = def.z - 0.35 - cRow * 1.48 + hashZ * 0.38;
          pincerCenterIdx++;
        } else if (i % 2 === 0) {
          // Long Left Pincer Stream [-4.92, -1.92]
          const wCol = pincerLeftIdx % pincerWingCols;
          const wRow = Math.floor(pincerLeftIdx / pincerWingCols);
          const u = pincerWingCols > 1 ? wCol / (pincerWingCols - 1) : 0.5;
          const leadStagger = u * pincerRowSpacing * 0.55;
          wx = -4.92 + u * 2.95 + jitterX * 0.72;
          wz = def.z - wRow * pincerRowSpacing - leadStagger + hashZ * (pincerRowSpacing * 0.32);
          pincerLeftIdx++;
        } else {
          // Long Right Pincer Stream [+1.92, +4.92]
          const wCol = pincerRightIdx % pincerWingCols;
          const wRow = Math.floor(pincerRightIdx / pincerWingCols);
          const u = pincerWingCols > 1 ? wCol / (pincerWingCols - 1) : 0.5;
          const leadStagger = (1 - u) * pincerRowSpacing * 0.55;
          wx = 1.97 + u * 2.95 + jitterX * 0.72;
          wz = def.z - wRow * pincerRowSpacing - leadStagger + hashZ * (pincerRowSpacing * 0.32);
          pincerRightIdx++;
        }
      } else if (this.formation === 'WEDGE_BLITZ' && def.lane === 'CENTER') {
        // Tapered streaming spearhead led by sparse point runners opening into a deep flowing column
        const uNorm = wedgeRowWidth > 1 ? wedgeCol / (wedgeRowWidth - 1) - 0.5 : 0;
        const rowHalfSpan = Math.min(4.78, 0.58 + wedgeRow * 0.88);
        wx = this.x + uNorm * rowHalfSpan * 2 + jitterX * 0.78;
        wz =
          def.z -
          wedgeRow * wedgeRowSpacing -
          Math.abs(uNorm) * (wedgeRowSpacing * 0.95) +
          hashZ * (wedgeRowSpacing * 0.30);
        wedgeCol++;
        if (wedgeCol >= wedgeRowWidth) {
          wedgeCol = 0;
          wedgeRow++;
          wedgeRowWidth = Math.min(wedgeMaxWidth, 1 + wedgeRow * 2);
        }
      } else {
        const col = i % cols;
        const uNorm = cols > 1 ? col / (cols - 1) - 0.5 : 0;
        const rowShift = (row % 2) * 0.34 - 0.17;
        // Soft curved front edge + longitudinal wavelet so swarms stream organically instead of walling flat!
        const frontCurveScale =
          this.formation === 'SHIELD_PHALANX' && heavyTarget > 0 ? 0.35 : 0.90;
        const frontCurve = Math.abs(uNorm) * (gridRowSpacing * frontCurveScale);
        const clusterWave = Math.sin(row * 0.85 + col * 0.65) * (gridRowSpacing * 0.24);
        wx = this.x + uNorm * spanHalfX * 2 + jitterX + rowShift;
        wz =
          def.z -
          row * gridRowSpacing -
          frontCurve +
          clusterWave +
          hashZ * (gridRowSpacing * 0.34);
      }

      wx = Math.max(-5.12, Math.min(5.12, wx));
      wz = Math.min(def.z + 0.35, wz);

      this.unitX[i] = wx;
      this.unitZ[i] = wz;
      this.unitPrevX[i] = wx;
      this.unitPrevZ[i] = wz;
      if (i === 0 || wz < minConfiguredZ) {
        minConfiguredZ = wz;
      }
      if (i === 0 || wz > maxConfiguredZ) {
        maxConfiguredZ = wz;
      }

      const maxHp = isHeavy ? this.hpPerEnemy * 4.2 : this.hpPerEnemy;
      this.unitMaxHp[i] = maxHp;
      this.unitHp[i] = maxHp;
      this.unitHitFlash[i] = 0;
      this.unitCoins[i] = isHeavy ? Math.round(baseCoin * 3.2) : baseCoin;
    }

    // Designate weaving Golden Pinata Runners (2.4x HP, 8x coins!)
    const goldenTarget =
      total >= 8 ? Math.min(Math.floor(total * 0.2), def.goldenRunners ?? 0) : 0;
    for (let g = 0; g < goldenTarget; g++) {
      const candIdx = Math.min(
        total - 1,
        Math.floor(((g + 0.5) / goldenTarget) * Math.min(total, Math.max(6, Math.round(total * 0.65))))
      );
      for (let probe = candIdx; probe < total; probe++) {
        if (this.unitIsHeavy[probe] === 0 && this.unitIsGolden[probe] === 0) {
          this.unitIsGolden[probe] = 1;
          this.unitArchetype[probe] = 0;
          this.unitPalette[probe] = 4;
          this.unitScale[probe] = 1.16;
          this.unitMaxHp[probe] = Math.max(8, Math.round(this.unitMaxHp[probe] * 2.4));
          this.unitHp[probe] = this.unitMaxHp[probe];
          this.unitCoins[probe] = Math.round(this.unitCoins[probe] * 8);
          break;
        }
      }
    }

    // Plant up to 3 volatile fuel barrels spaced along mid-to-colossal streaming rivers
    const wantedBarrels =
      total >= 24 ? Math.min(MAX_WAVE_BARRELS, def.explosiveBarrels ?? 0) : 0;
    this.barrelCount = wantedBarrels;
    const waveDepthSpan = Math.max(3.5, maxConfiguredZ - minConfiguredZ);
    for (let b = 0; b < MAX_WAVE_BARRELS; b++) {
      if (b < wantedBarrels) {
        this.barrelAlive[b] = 1;
        const rawBx =
          wantedBarrels === 1
            ? this.x + ((Math.round(Math.abs(def.z)) & 1) === 0 ? -0.95 : 0.95)
            : wantedBarrels === 2
              ? b === 0
                ? -2.05
                : 2.05
              : b === 0
                ? -1.95
                : b === 1
                  ? 0.0
                  : 1.95;
        const depthFrac =
          wantedBarrels === 1
            ? 0.36
            : wantedBarrels === 2
              ? b === 0
                ? 0.28
                : 0.64
              : b === 0
                ? 0.22
                : b === 1
                  ? 0.50
                  : 0.78;
        this.barrelX[b] = Math.max(-4.35, Math.min(4.35, rawBx));
        const bz = def.z - waveDepthSpan * depthFrac;
        this.barrelZ[b] = bz;
        this.barrelPrevZ[b] = bz;
        const bHp = Math.max(16, Math.round(this.hpPerEnemy * (total >= 120 ? 1.85 : 1.45)));
        this.barrelMaxHp[b] = bHp;
        this.barrelHp[b] = bHp;
        this.barrelHitFlash[b] = 0;
      } else {
        this.barrelAlive[b] = 0;
      }
    }

    this.prevMarchPhase = this.marchPhase;
    this.minUnitZ = Math.fround(minConfiguredZ);
    this.maxUnitZ = Math.fround(maxConfiguredZ);
    this.z = this.maxUnitZ;
    this.zBucketReady = false;
  }

  public hide(): void {
    this.active = false;
    this.aliveCount = 0;
    this.totalConfigured = 0;
    this.barrelCount = 0;
    for (let b = 0; b < MAX_WAVE_BARRELS; b++) {
      this.barrelAlive[b] = 0;
    }
    this.isMarching = false;
  }

  public update(
    dt: number,
    squadX: number,
    squadZ: number,
    blockingGateZ: number | null = null,
    projectileSystem?: EnemyProjectileSystem,
    threatCadenceMult = 1.0,
    _boltDamage = 0,
    blockingWallZ: number | null = null
  ): void {
    this.lastStepFiredBolt = false;
    this.lastStepStartedCharge = false;
    if (!this.active || this.aliveCount <= 0) {
      return;
    }
    this.withinRenderRange = squadZ - this.z < 210;
    if (!this.withinRenderRange) {
      this.isMarching = false;
      return;
    }

    // Hold formation behind any uncollected Holo-Gate or intact 3-lane Barricade Wall between the player and this wave
    // so enemies never march straight through solid barricades/gates!
    const blockedByGate = blockingGateZ !== null && this.z <= blockingGateZ + 1.5;
    const blockedByWall = blockingWallZ !== null && this.z <= blockingWallZ + 1.5;
    const gateMaxZ = blockingGateZ !== null ? blockingGateZ - 9.0 : Infinity;
    const wallMaxZ = blockingWallZ !== null ? blockingWallZ - 8.5 : Infinity;
    const maxAllowedUnitZ = Math.min(gateMaxZ, wallMaxZ);
    const withinEngage = !blockedByGate && !blockedByWall && squadZ - this.z < 56;
    this.isMarching = withinEngage;

    const formationSpeedMul = this.formation === 'WEDGE_BLITZ' ? 1.09 : 1.0;
    const rearSurgeMul =
      this.initialCount >= 16 && this.aliveCount < this.initialCount * 0.65 ? 1.06 : 1.0;

    this.prevMarchPhase = this.marchPhase;
    if (withinEngage) {
      this.z = Math.min(maxAllowedUnitZ, this.z + this.speed * formationSpeedMul * dt);
      this.marchPhase += dt * (this.formation === 'WEDGE_BLITZ' ? 8.6 : 7.6);
    }

    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 0) {
        continue;
      }
      this.barrelPrevZ[b] = this.barrelZ[b];
      if (this.barrelHitFlash[b] > 0) {
        this.barrelHitFlash[b] = Math.max(0, this.barrelHitFlash[b] - dt * 24.0);
      }
      if (withinEngage) {
        this.barrelZ[b] = Math.min(
          maxAllowedUnitZ,
          this.barrelZ[b] + this.speed * formationSpeedMul * 0.92 * dt
        );
      } else if (this.barrelZ[b] > maxAllowedUnitZ) {
        this.barrelZ[b] = maxAllowedUnitZ;
      }
      if (this.barrelZ[b] > squadZ + 11) {
        this.barrelAlive[b] = 0;
      }
    }

    const cadence = Math.max(0.6, threatCadenceMult);
    const chargerTelegraphDur = CHARGER_TELEGRAPH_BASE_SEC / Math.sqrt(cadence);
    const maxConcurrentChargers =
      (cadence >= 1.7 ? 4 : cadence >= 1.3 ? 3 : 2) +
      (this.formation === 'WEDGE_BLITZ' ? 1 : 0);

    if (withinEngage) {
      this.chargerWaveCooldown = Math.max(0, this.chargerWaveCooldown - dt);
    }

    let activeChargers = 0;

    // Zero-GC top-2 armored charger candidate slots
    let bestCharger0 = -1;
    let bestChargerZ0 = -999999;
    let bestCharger1 = -1;
    let bestChargerZ1 = -999999;

    let alive = 0;
    let sumX = 0;
    let minZ = 999999;
    let maxZ = -999999;

    for (let i = 0; i < this.totalConfigured; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      this.unitPrevX[i] = this.unitX[i];
      this.unitPrevZ[i] = this.unitZ[i];
      if (this.unitHitFlash[i] > 0) {
        // Crisp 1-2 frame solid-white hit-flash (~0.038s)
        this.unitHitFlash[i] = Math.max(0, this.unitHitFlash[i] - dt * 26.0);
      }
      if (this.unitHitSlowTimer[i] > 0) {
        this.unitHitSlowTimer[i] = Math.max(0, this.unitHitSlowTimer[i] - dt);
      }
      const hitSlowMul =
        this.unitHitSlowTimer[i] > 0 ? (this.unitIsHeavy[i] === 1 ? 0.74 : 0.48) : 1.0;

      const uz = this.unitZ[i];
      const distZ = squadZ - uz;

      if (withinEngage) {
        const cState = this.unitChargeState[i];

        // 1. Armored Charger state machine (1 = telegraph red lane, 2 = high-speed lane rush!)
        if (this.unitIsCharger[i] === 1 && cState > 0) {
          activeChargers++;
          if (cState === 1) {
            this.unitChargeTimer[i] -= dt;
            const progress = 1 - Math.max(0, this.unitChargeTimer[i] / chargerTelegraphDur);
            this.unitHitFlash[i] = Math.max(this.unitHitFlash[i], 0.35 + progress * 0.45);
            if (projectileSystem) {
              projectileSystem.pushChargerLane(
                this.unitX[i],
                uz,
                Math.max(uz + 2.0, squadZ + 0.5),
                progress,
                false
              );
            }
            if (this.unitChargeTimer[i] <= 0) {
              this.unitChargeState[i] = 2;
              this.lastStepStartedCharge = true;
            }
          } else {
            // Sprint straight down locked lane at 2.25x speed!
            const rushSpeed = this.speed * 2.25;
            this.unitZ[i] = Math.min(maxAllowedUnitZ, uz + rushSpeed * dt);
            this.unitHitFlash[i] = Math.max(this.unitHitFlash[i], 0.42);
            if (projectileSystem) {
              projectileSystem.pushChargerLane(
                this.unitX[i],
                this.unitZ[i],
                Math.max(this.unitZ[i] + 2.4, squadZ + 0.5),
                1.0,
                true
              );
            }
          }
        } else {
          // 2. Standard melee streaming advance (zero ranged enemy shooting!)
          const speedMul =
            (this.unitIsHeavy[i] === 1
              ? 0.94
              : this.unitIsVanguard[i] === 1
                ? 1.16
                : 1.0) *
            formationSpeedMul *
            rearSurgeMul *
            hitSlowMul;

          if (this.unitIsCharger[i] === 1 && distZ >= 8.0 && distZ <= 36) {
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

          this.unitZ[i] = Math.min(
            maxAllowedUnitZ,
            uz + this.speed * speedMul * dt
          );

          if (this.unitIsGolden[i] === 1) {
            const weaveVel = Math.sin(this.marchPhase * 0.42 + i * 1.7) * 2.15;
            this.unitX[i] = Math.max(-4.85, Math.min(4.85, this.unitX[i] + weaveVel * dt));
          }

          // Controlled close-range flank squeeze (< 12m, nearby lanes within 3.6m):
          // Pressures passive camping while still rewarding carving a clean corridor through massive hordes!
          if (distZ <= 12.0 && distZ > 0.35) {
            const dx = squadX - this.unitX[i];
            if (Math.abs(dx) <= 3.6) {
              const lateralRate =
                this.formation === 'PINCER_FLANK'
                  ? 0.95
                  : this.unitIsVanguard[i] === 1
                    ? 0.72
                    : 0.54;
              this.unitX[i] = Math.max(
                -5.15,
                Math.min(5.15, this.unitX[i] + Math.sign(dx) * Math.min(Math.abs(dx), lateralRate * dt))
              );
            }
          }
        }
      } else if (uz > maxAllowedUnitZ) {
        this.unitZ[i] = maxAllowedUnitZ;
      }

      if (this.unitZ[i] > squadZ + 14) {
        this.unitAlive[i] = 0;
        continue;
      }

      alive++;
      sumX += this.unitX[i];
      if (this.unitZ[i] < minZ) {
        minZ = this.unitZ[i];
      }
      if (this.unitZ[i] > maxZ) {
        maxZ = this.unitZ[i];
      }
    }

    // Trigger armored charger blitz (up to 2 lanes simultaneously, always leaving >= 1 dodge lane!)
    if (
      withinEngage &&
      this.chargerWaveCooldown <= 0 &&
      activeChargers < maxConcurrentChargers &&
      bestCharger0 >= 0
    ) {
      const chargeBudget = Math.min(
        maxConcurrentChargers - activeChargers,
        this.formation === 'WEDGE_BLITZ' || cadence >= 1.3 ? 2 : 1
      );
      this.unitChargeState[bestCharger0] = 1;
      this.unitChargeTimer[bestCharger0] = chargerTelegraphDur;
      if (
        chargeBudget >= 2 &&
        bestCharger1 >= 0 &&
        Math.abs(this.unitX[bestCharger1] - this.unitX[bestCharger0]) >= 1.65
      ) {
        this.unitChargeState[bestCharger1] = 1;
        this.unitChargeTimer[bestCharger1] = chargerTelegraphDur + 0.12;
      }
      this.chargerWaveCooldown = (this.formation === 'WEDGE_BLITZ' ? 1.75 : 2.15) / cadence;
    }

    this.aliveCount = alive;
    if (alive <= 0) {
      this.barrelAlive.fill(0);
      this.barrelHitFlash.fill(0);
      this.active = false;
      this.zBucketReady = false;
    } else {
      this.x = sumX / alive;
      this.minUnitZ = minZ;
      this.maxUnitZ = maxZ;
      this.z = maxZ;
      this.rebuildZBuckets();
    }
  }

  private rebuildZBuckets(): void {
    this.zBucketHead.fill(-1);
    const origin = this.minUnitZ;
    this.zBucketMinZ = origin;
    for (let i = 0; i < this.totalConfigured; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      let b = Math.floor((this.unitZ[i] - origin) * 0.5);
      if (b < 0) {
        b = 0;
      } else if (b > 63) {
        b = 63;
      }
      this.zBucketNext[i] = this.zBucketHead[b];
      this.zBucketHead[b] = i;
    }
    this.zBucketReady = true;
  }

  public pushInstances(renderer: InstancedBatchRenderer, isCombatMoving = true, alpha = 1): void {
    if (!this.active || !this.withinRenderRange) {
      return;
    }
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    const renderPhase = this.prevMarchPhase + (this.marchPhase - this.prevMarchPhase) * a;
    const marching = isCombatMoving && this.isMarching;
    if (this.aliveCount > 0) {
      for (let i = 0; i < this.totalConfigured; i++) {
        if (this.unitAlive[i] === 0) {
          continue;
        }
        const rx = this.unitPrevX[i] + (this.unitX[i] - this.unitPrevX[i]) * a;
        const rz = this.unitPrevZ[i] + (this.unitZ[i] - this.unitPrevZ[i]) * a;
        if (this.unitIsHeavy[i] === 1) {
          const rushPhaseBoost = this.unitChargeState[i] === 2 ? 2.1 : 1.0;
          renderer.pushHeavyEnemySoldier(
            rx,
            rz,
            renderPhase * rushPhaseBoost + i * 0.65,
            this.unitHitFlash[i],
            marching || this.unitChargeState[i] === 2
          );
        } else {
          renderer.pushEnemySoldier(
            rx,
            rz,
            renderPhase + i * 0.85,
            this.unitHitFlash[i],
            marching,
            this.unitIsVanguard[i] === 1,
            this.unitArchetype[i] as EnemyArchetypeId,
            this.unitPalette[i],
            this.unitScale[i]
          );
        }
      }
    }

    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 1) {
        const rbz = this.barrelPrevZ[b] + (this.barrelZ[b] - this.barrelPrevZ[b]) * a;
        renderer.pushWaveBarrel(
          this.barrelX[b],
          rbz,
          renderPhase + b * 2.1,
          this.barrelHitFlash[b],
          Math.max(0, this.barrelHp[b] / Math.max(1, this.barrelMaxHp[b]))
        );
      }
    }
  }

  public probeBarrelHitZ(
    bx: number,
    bz: number,
    prevBz: number,
    lastHitId: number
  ): number {
    if (!this.active || this.barrelCount <= 0) {
      return -Infinity;
    }
    const segMinZ = Math.min(bz, prevBz) - 0.85;
    const segMaxZ = Math.max(bz, prevBz) + 0.85;
    let bestZ = -Infinity;
    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 0) {
        continue;
      }
      const bEntityId = this.entityId * WAVE_UNIT_ENTITY_STRIDE + 480 + b;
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
      if (bZ > bestZ) {
        bestZ = bZ;
      }
    }
    return bestZ;
  }

  public tryBarrelBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number
  ): 'MISS' | 'HIT' | 'DETONATED' {
    if (!this.active || this.barrelCount <= 0) {
      return 'MISS';
    }
    const segMinZ = Math.min(bz, prevBz) - 0.85;
    const segMaxZ = Math.max(bz, prevBz) + 0.85;
    for (let b = 0; b < this.barrelCount; b++) {
      if (this.barrelAlive[b] === 0) {
        continue;
      }
      const bEntityId = this.entityId * WAVE_UNIT_ENTITY_STRIDE + 480 + b;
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
      this.lastHitUnitEntityId = bEntityId;
      this.barrelHitFlash[b] = 1.0;
      this.barrelHp[b] -= damage;
      if (this.barrelHp[b] <= 0) {
        this.detonateBarrel(b);
        return 'DETONATED';
      }
      return 'HIT';
    }
    return 'MISS';
  }

  private detonateBarrel(b: number): void {
    const cx = this.barrelX[b];
    const cz = this.barrelZ[b];
    this.barrelAlive[b] = 0;
    this.lastDetonatedBarrelX = cx;
    this.lastDetonatedBarrelZ = cz;
    const blastDamage = Math.max(32, this.hpPerEnemy * 4.8);
    this.applySplashDamage(cx, cz, 5.4, blastDamage);
  }

  public applySplashDamage(cx: number, cz: number, radius: number, damage: number): number {
    if (!this.active || this.aliveCount <= 0) {
      this.lastKillCount = 0;
      return 0;
    }
    const r2 = radius * radius;
    let kills = 0;
    this.lastKillCount = 0;

    if (cz >= this.minUnitZ - radius && cz <= this.maxUnitZ + radius) {
      for (let i = 0; i < this.totalConfigured; i++) {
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
          const wasCharging = this.unitIsCharger[i] === 1 && this.unitChargeState[i] === 2;
          this.unitAlive[i] = 0;
          this.unitChargeState[i] = 0;
          this.unitHitSlowTimer[i] = 0;
          this.aliveCount = Math.max(0, this.aliveCount - 1);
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
          slot.isHeavy = this.unitIsHeavy[i] === 1;
          slot.stoppedCharger = wasCharging;
          slot.isGolden = this.unitIsGolden[i] === 1;
          slot.coinReward = wasCharging
            ? Math.round(this.unitCoins[i] * 1.5)
            : this.unitCoins[i];
          kills++;
        }
      }
    }

    if (this.aliveCount <= 0) {
      this.barrelAlive.fill(0);
      this.barrelHitFlash.fill(0);
      this.active = false;
    }
    return kills;
  }

  /**
   * Read-only nearest-Z probe for unit intersection (zero allocation, reuses O(local) Z-buckets).
   */
  public probeBulletHitZ(
    bx: number,
    bz: number,
    prevBz: number,
    lastHitId: number
  ): number {
    if (!this.active || this.aliveCount <= 0) {
      return -Infinity;
    }
    const segMinZ = Math.min(bz, prevBz);
    const segMaxZ = Math.max(bz, prevBz);
    if (segMaxZ < this.minUnitZ - 1.0 || segMinZ > this.maxUnitZ + 1.0) {
      return -Infinity;
    }
    if (!this.zBucketReady) {
      this.rebuildZBuckets();
    }
    let bStart = Math.floor((segMinZ - 0.88 - this.zBucketMinZ) * 0.5);
    let bEnd = Math.floor((segMaxZ + 0.88 - this.zBucketMinZ) * 0.5);
    if (bStart < 0) bStart = 0;
    else if (bStart > 63) bStart = 63;
    if (bEnd < 0) bEnd = 0;
    else if (bEnd > 63) bEnd = 63;

    let bestZ = -Infinity;
    for (let b = bEnd; b >= bStart; b--) {
      let i = this.zBucketHead[b];
      while (i !== -1) {
        if (this.unitAlive[i] !== 0) {
          const uEntityId = this.entityId * WAVE_UNIT_ENTITY_STRIDE + i;
          if (uEntityId !== lastHitId) {
            const hitRad = this.unitIsHeavy[i] === 1 ? 0.82 : 0.56;
            const uz = this.unitZ[i];
            if (
              uz >= segMinZ - hitRad &&
              uz <= segMaxZ + hitRad &&
              Math.abs(bx - this.unitX[i]) <= hitRad &&
              uz > bestZ
            ) {
              bestZ = uz;
            }
          }
        }
        i = this.zBucketNext[i];
      }
    }
    return bestZ;
  }

  /**
   * Checks per-trooper bullet hit (picking front-most hit trooper along bullet ray).
   * Returns >= 0 kill count on hit, or -1 if bullet missed all troopers in this wave.
   */
  public tryBulletHit(
    bx: number,
    bz: number,
    prevBz: number,
    damage: number,
    lastHitId: number,
    knockbackMeters = 0,
    armorBonus = 1.0
  ): number {
    if (!this.active || this.aliveCount <= 0) {
      return -1;
    }

    const segMinZ = Math.min(bz, prevBz);
    const segMaxZ = Math.max(bz, prevBz);
    if (segMaxZ < this.minUnitZ - 1.0 || segMinZ > this.maxUnitZ + 1.0) {
      return -1;
    }

    if (!this.zBucketReady) {
      this.rebuildZBuckets();
    }

    let bStart = Math.floor((segMinZ - 0.88 - this.zBucketMinZ) * 0.5);
    let bEnd = Math.floor((segMaxZ + 0.88 - this.zBucketMinZ) * 0.5);
    if (bStart < 0) {
      bStart = 0;
    } else if (bStart > 63) {
      bStart = 63;
    }
    if (bEnd < 0) {
      bEnd = 0;
    } else if (bEnd > 63) {
      bEnd = 63;
    }

    let bestIdx = -1;
    let bestZ = -999999;

    for (let b = bEnd; b >= bStart; b--) {
      let i = this.zBucketHead[b];
      while (i !== -1) {
        if (this.unitAlive[i] !== 0) {
          const uEntityId = this.entityId * WAVE_UNIT_ENTITY_STRIDE + i;
          if (uEntityId !== lastHitId) {
            const hitRad = this.unitIsHeavy[i] === 1 ? 0.82 : 0.56;
            const uz = this.unitZ[i];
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
        i = this.zBucketNext[i];
      }
    }

    if (bestIdx < 0) {
      return -1;
    }

    const isHeavy = this.unitIsHeavy[bestIdx] === 1;
    const effDamage = isHeavy && armorBonus > 1.0 ? damage * armorBonus : damage;
    this.lastHitUnitEntityId = this.entityId * WAVE_UNIT_ENTITY_STRIDE + bestIdx;
    this.lastKillCount = 0;
    this.unitHitFlash[bestIdx] = 1.0;
    this.unitHp[bestIdx] -= effDamage;

    if (this.unitHp[bestIdx] <= 0) {
      const wasCharging = this.unitIsCharger[bestIdx] === 1 && this.unitChargeState[bestIdx] === 2;
      this.unitAlive[bestIdx] = 0;
      this.unitChargeState[bestIdx] = 0;
      this.unitHitSlowTimer[bestIdx] = 0;
      this.aliveCount = Math.max(0, this.aliveCount - 1);
      const slot = this.lastKills[0];
      slot.x = this.unitX[bestIdx];
      slot.z = this.unitZ[bestIdx];
      slot.isHeavy = isHeavy;
      slot.stoppedCharger = wasCharging;
      slot.isGolden = this.unitIsGolden[bestIdx] === 1;
      slot.coinReward = wasCharging
        ? Math.round(this.unitCoins[bestIdx] * 1.5)
        : this.unitCoins[bestIdx];
      this.lastKillCount = 1;

      if (this.aliveCount <= 0) {
        this.barrelAlive.fill(0);
        this.barrelHitFlash.fill(0);
        this.active = false;
      }
      return 1;
    }

    // Tactile micro-knockback & hit-slow on surviving troopers (heavies/chargers resist pushback!)
    const isCharging = this.unitIsCharger[bestIdx] === 1 && this.unitChargeState[bestIdx] === 2;
    this.unitHitSlowTimer[bestIdx] = isHeavy ? 0.10 : 0.14;
    if (knockbackMeters > 0) {
      const kbScale = isCharging ? 0.15 : isHeavy ? 0.35 : 1.0;
      const nextZ = this.unitZ[bestIdx] - knockbackMeters * kbScale;
      this.unitZ[bestIdx] = nextZ;
      if (nextZ < this.minUnitZ) {
        this.minUnitZ = nextZ;
      }
    }

    return 0;
  }

  /**
   * Resolves physical collisions between surviving enemy troopers and the player's squad rank.
   * Regular troopers trade 1 commando; Heavy Juggernauts deal 3; rushing Armored Chargers deal 3 + bonus!
   */
  public resolveSquadCollision(
    squadX: number,
    squadZ: number,
    playerLogicalSquad: number,
    chargerDamageBonus = 2
  ): { playerLosses: number; hitX: number; hitZ: number; hitByCharger: boolean } | null {
    if (!this.active || this.aliveCount <= 0 || playerLogicalSquad <= 0) {
      return null;
    }

    const squadHalfW = computeSquadOuterRadius(playerLogicalSquad);
    let totalLosses = 0;
    let impactX = squadX;
    let impactZ = squadZ;
    let hitByCharger = false;

    for (let i = 0; i < this.totalConfigured; i++) {
      if (this.unitAlive[i] === 0) {
        continue;
      }
      const isHeavy = this.unitIsHeavy[i] === 1;
      const isRushingCharger = this.unitIsCharger[i] === 1 && this.unitChargeState[i] === 2;
      const unitRad = isHeavy ? 0.58 : 0.40;
      if (
        Math.abs(this.unitZ[i] - squadZ) <= (isRushingCharger ? 0.96 : 0.76) + unitRad * 0.42 &&
        Math.abs(this.unitX[i] - squadX) <= squadHalfW + unitRad
      ) {
        const dmg = isRushingCharger
          ? 4 + Math.max(0, chargerDamageBonus)
          : isHeavy
            ? 2
            : 1;
        if (isRushingCharger) {
          hitByCharger = true;
        }
        totalLosses += dmg;
        impactX = this.unitX[i];
        impactZ = this.unitZ[i];
        this.unitAlive[i] = 0;
        this.unitChargeState[i] = 0;
        this.aliveCount = Math.max(0, this.aliveCount - 1);

        if (totalLosses >= playerLogicalSquad) {
          break;
        }
      }
    }

    if (this.aliveCount <= 0) {
      this.barrelAlive.fill(0);
      this.barrelHitFlash.fill(0);
      this.active = false;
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

  public getConfiguredCount(): number {
    return this.totalConfigured;
  }
}
