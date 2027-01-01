import type { BulletPool } from '../core/ObjectPool';
import type { SkinThemeId, WeaponTierId, WildcardModifierId } from '../core/types';
import {
  clampBulletSpawnX,
  clampSquadCenterX,
  getEliteFormationOffset,
  SOLDIER_VISUAL_OVERHANG_LIMIT_X,
} from '../math/formationMath';
import {
  COMMANDO_MODEL_SCALE,
  computeParallelShotTrajectory,
  computeSquadVolleyPlan,
  getWeaponDisplaySpec,
  MAX_SQUAD_COUNT,
  MAX_VISUAL_SOLDIERS,
  MAX_WEAPON_OVERCHARGE,
  MINIGUN_SPINUP_MAX_MULT,
  MINIGUN_SPINUP_SECONDS,
  PARALLEL_SHOT_RANGE,
  WEAPON_SPECS,
  type ParallelShotTrajectory,
} from '../math/weaponMath';

/** v9.4.1 Harmonized tactical forward march speed (5.6 m/s -> crisp ~70-80s viaduct runs). */
export const SQUAD_MARCH_SPEED = 6.8;

const GOLDEN_RATIO_CONJ = 0.6180339887498949;
const _slotOffset = { x: 0, z: 0 };
const _shotTraj: ParallelShotTrajectory = { vx: 0, vz: -31, maxAge: 1.5 };

export class SquadController {
  public logicalCount = 1;
  public peakCount = 1;
  public weaponTier: WeaponTierId = 1;
  public weaponOvercharge = 0;
  public skinTheme: SkinThemeId = 'UNICORN';
  public x = 0;
  public z = 0;
  public prevX = 0;
  public prevZ = 0;
  public renderX = 0;
  public renderZ = 0;
  private targetX = 0;
  private smoothedVelX = 0;
  public marchPhase = 0;
  public prevMarchPhase = 0;
  public renderMarchPhase = 0;
  public steerBankAngle = 0;
  /** Decoupled lower-body yaw (radians around +Y) turning legs diagonally toward strafe direction. */
  public legStrafeYaw = 0;
  /** Instantaneous smoothed lateral strafe speed (m/s) used to drive diagonal leg stride amplitude. */
  public strafeSpeed = 0;
  public recoilImpulse = 0;
  public barrelSpinAngle = 0;
  public prevBarrelSpinAngle = 0;
  public renderBarrelSpinAngle = 0;

  public readonly soldierWorldX = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly soldierWorldZ = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly prevSoldierWorldX = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly prevSoldierWorldZ = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly renderSoldierWorldX = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly renderSoldierWorldZ = new Float32Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierVelX = new Float32Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierVelZ = new Float32Array(MAX_VISUAL_SOLDIERS);

  // Per-soldier staggered fire timers & pending BURST_2 second-shot timers (zero-GC SoA)
  private readonly soldierFireTimer = new Float32Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierBurstTimer = new Float32Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierBurstDamage = new Float32Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierBurstPierce = new Int16Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierBurstExplosive = new Uint8Array(MAX_VISUAL_SOLDIERS);
  private readonly soldierBurstOvercharge = new Uint8Array(MAX_VISUAL_SOLDIERS);

  // Zero-GC list of soldier indices that fired during the latest updateAutoFire tick (for muzzle VFX)
  public readonly lastFiredSoldierIndices = new Uint8Array(MAX_VISUAL_SOLDIERS);
  public readonly lastFiredMuzzleX = new Float32Array(MAX_VISUAL_SOLDIERS);
  public readonly lastFiredMuzzleZ = new Float32Array(MAX_VISUAL_SOLDIERS);
  public lastFiredCount = 0;
  public minigunSpinUp = 0;

  public get activeVisualEmitterCount(): number {
    if (!Number.isFinite(this.logicalCount) || this.logicalCount <= 0) {
      return 0;
    }
    return Math.min(Math.floor(this.logicalCount), MAX_VISUAL_SOLDIERS);
  }

  public resetForRun(startingSquad: number): void {
    const safeStart = Number.isFinite(startingSquad) ? Math.floor(startingSquad) : 1;
    this.logicalCount = Math.max(1, Math.min(MAX_SQUAD_COUNT, safeStart));
    this.peakCount = this.logicalCount;
    this.weaponTier = 1;
    this.weaponOvercharge = 0;
    this.x = 0;
    this.z = 0;
    this.prevX = 0;
    this.prevZ = 0;
    this.renderX = 0;
    this.renderZ = 0;
    this.targetX = 0;
    this.smoothedVelX = 0;
    this.marchPhase = 0;
    this.prevMarchPhase = 0;
    this.renderMarchPhase = 0;
    this.steerBankAngle = 0;
    this.legStrafeYaw = 0;
    this.strafeSpeed = 0;
    this.recoilImpulse = 0;
    this.barrelSpinAngle = 0;
    this.prevBarrelSpinAngle = 0;
    this.renderBarrelSpinAngle = 0;
    this.lastFiredCount = 0;
    this.minigunSpinUp = 0;

    const baseInterval = 1 / WEAPON_SPECS[1].fireRate;
    for (let i = 0; i < MAX_VISUAL_SOLDIERS; i++) {
      this.soldierVelX[i] = 0;
      this.soldierVelZ[i] = 0;
      // Golden-ratio phase stagger so any subset 1..MAX_VISUAL_SOLDIERS emits an organic continuous ribbon!
      const phase = i === 0 ? 0.04 : ((i * GOLDEN_RATIO_CONJ) % 1);
      this.soldierFireTimer[i] = phase * baseInterval;
      this.soldierBurstTimer[i] = -1;
      this.soldierBurstDamage[i] = 0;
      this.soldierBurstPierce[i] = 1;
      this.soldierBurstExplosive[i] = 0;
      this.soldierBurstOvercharge[i] = 0;
    }

    const vis = Math.min(this.logicalCount, MAX_VISUAL_SOLDIERS);
    for (let i = 0; i < vis; i++) {
      getEliteFormationOffset(i, vis, _slotOffset);
      const sx = this.x + _slotOffset.x;
      const sz = this.z + _slotOffset.z;
      this.soldierWorldX[i] = sx;
      this.soldierWorldZ[i] = sz;
      this.prevSoldierWorldX[i] = sx;
      this.prevSoldierWorldZ[i] = sz;
      this.renderSoldierWorldX[i] = sx;
      this.renderSoldierWorldZ[i] = sz;
    }
  }

  /**
   * Synchronizes `prev*` and `render*` snapshots to current `x/z` after an instantaneous reposition
   * (e.g., stage setup, Split Causeway sector lock, or boss transition).
   */
  public snapInterpolationToCurrent(): void {
    this.prevX = this.x;
    this.prevZ = this.z;
    this.renderX = this.x;
    this.renderZ = this.z;
    this.targetX = this.x;
    this.prevMarchPhase = this.marchPhase;
    this.renderMarchPhase = this.marchPhase;
    this.prevBarrelSpinAngle = this.barrelSpinAngle;
    this.renderBarrelSpinAngle = this.barrelSpinAngle;
    const vis = this.activeVisualEmitterCount;
    for (let i = 0; i < vis; i++) {
      this.prevSoldierWorldX[i] = this.soldierWorldX[i];
      this.prevSoldierWorldZ[i] = this.soldierWorldZ[i];
      this.renderSoldierWorldX[i] = this.soldierWorldX[i];
      this.renderSoldierWorldZ[i] = this.soldierWorldZ[i];
    }
  }

  /**
   * Computes smooth sub-frame interpolated render coordinates (`alpha` in `[0, 1]`) for 90Hz/120Hz displays.
   */
  public computeInterpolatedRenderState(alpha: number): void {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    this.renderX = this.prevX + (this.x - this.prevX) * a;
    this.renderZ = this.prevZ + (this.z - this.prevZ) * a;
    this.renderMarchPhase = this.prevMarchPhase + (this.marchPhase - this.prevMarchPhase) * a;
    this.renderBarrelSpinAngle =
      this.prevBarrelSpinAngle + (this.barrelSpinAngle - this.prevBarrelSpinAngle) * a;

    const vis = this.activeVisualEmitterCount;
    for (let i = 0; i < vis; i++) {
      const px = this.prevSoldierWorldX[i];
      const pz = this.prevSoldierWorldZ[i];
      this.renderSoldierWorldX[i] = px + (this.soldierWorldX[i] - px) * a;
      this.renderSoldierWorldZ[i] = pz + (this.soldierWorldZ[i] - pz) * a;
    }
  }

  /**
   * Updates squad count (clamped to MAX_SQUAD_COUNT) and returns any overflow soldiers
   * above the cap so the caller can convert excess reinforcements into bonus War Chest coins!
   */
  public setLogicalCount(nextCount: number): number {
    const prevVis = this.activeVisualEmitterCount;
    let floored: number;
    let overflow: number;
    if (!Number.isFinite(nextCount)) {
      floored = nextCount === Infinity ? MAX_SQUAD_COUNT : 0;
      overflow = 0;
    } else {
      floored = Math.max(0, Math.floor(nextCount));
      overflow = Math.max(0, floored - MAX_SQUAD_COUNT);
    }
    this.logicalCount = Math.min(MAX_SQUAD_COUNT, floored);

    if (!Number.isFinite(this.peakCount) || this.logicalCount > this.peakCount) {
      this.peakCount = Math.max(0, this.logicalCount);
    }
    this.x = clampSquadCenterX(Number.isFinite(this.x) ? this.x : 0, this.logicalCount);
    this.targetX = clampSquadCenterX(this.targetX, this.logicalCount);
    if (!Number.isFinite(this.z)) {
      this.z = 0;
    }

    const baseInterval = 1 / Math.max(0.5, WEAPON_SPECS[this.weaponTier].fireRate);
    const nextVis = this.activeVisualEmitterCount;
    for (let i = prevVis; i < nextVis; i++) {
      getEliteFormationOffset(i, nextVis, _slotOffset);
      const sx = Math.max(
        -SOLDIER_VISUAL_OVERHANG_LIMIT_X,
        Math.min(SOLDIER_VISUAL_OVERHANG_LIMIT_X, this.x + _slotOffset.x * 0.35)
      );
      const sz = this.z + _slotOffset.z * 0.35;
      this.soldierWorldX[i] = sx;
      this.soldierWorldZ[i] = sz;
      this.prevSoldierWorldX[i] = sx;
      this.prevSoldierWorldZ[i] = sz;
      this.renderSoldierWorldX[i] = sx;
      this.renderSoldierWorldZ[i] = sz;
      this.soldierVelX[i] = 0;
      this.soldierVelZ[i] = 0;
      this.soldierFireTimer[i] = ((i * GOLDEN_RATIO_CONJ) % 1) * baseInterval;
      this.soldierBurstTimer[i] = -1;
      this.soldierBurstDamage[i] = 0;
      this.soldierBurstPierce[i] = 1;
      this.soldierBurstExplosive[i] = 0;
      this.soldierBurstOvercharge[i] = 0;
    }
    for (let i = nextVis; i < MAX_VISUAL_SOLDIERS; i++) {
      this.soldierBurstTimer[i] = -1;
      this.soldierBurstDamage[i] = 0;
      this.soldierBurstPierce[i] = 1;
      this.soldierBurstExplosive[i] = 0;
      this.soldierBurstOvercharge[i] = 0;
    }

    return overflow;
  }

  public updateMovement(
    dt: number,
    horizontalDelta: number,
    advanceForward: boolean,
    animateMarch: boolean,
    _splitDividerActive = false,
    marchSpeedScale = 1.0
  ): void {
    const vis = this.activeVisualEmitterCount;
    if (vis <= 0 || !Number.isFinite(dt) || dt < 0) {
      return;
    }
    const safeHorizontalDelta = Number.isFinite(horizontalDelta) ? horizontalDelta : 0;
    const safeMarchScale = Number.isFinite(marchSpeedScale)
      ? Math.max(0, Math.min(2.0, marchSpeedScale))
      : 1.0;

    // Snapshot previous simulation coordinates before integrating this fixed tick
    this.prevX = this.x;
    this.prevZ = this.z;
    this.prevMarchPhase = this.marchPhase;
    this.prevBarrelSpinAngle = this.barrelSpinAngle;
    for (let i = 0; i < vis; i++) {
      this.prevSoldierWorldX[i] = this.soldierWorldX[i];
      this.prevSoldierWorldZ[i] = this.soldierWorldZ[i];
    }

    // Keep targetX synchronized if caller directly reassigned `this.x` externally
    if (Math.abs(this.targetX - this.x) > 3.5) {
      this.targetX = this.x;
    }

    // Direct target accumulation with ultra-crisp exponential leader tracking (~38ms settle)
    // so touch drag feels locked to the thumb while smoothing out 60Hz pointer-tick spikes
    this.targetX = clampSquadCenterX(this.targetX + safeHorizontalDelta, this.logicalCount);
    if (dt <= 0) {
      this.x = this.targetX;
    } else {
      const leaderFollow = 1 - Math.exp(-34.0 * dt);
      this.x = clampSquadCenterX(
        this.x + (this.targetX - this.x) * leaderFollow,
        this.logicalCount
      );
    }

    const rawVelX = dt > 0 ? (this.x - this.prevX) / dt : 0;
    const velSmooth = dt > 0 ? 1 - Math.exp(-22.0 * dt) : 1;
    this.smoothedVelX += (rawVelX - this.smoothedVelX) * velSmooth;

    // Subtle body bank + decoupled lower-body diagonal strafe yaw driven by jitter-free smoothed velocity
    const targetBank = Math.max(-0.14, Math.min(0.14, this.smoothedVelX * 0.012));
    this.steerBankAngle += (targetBank - this.steerBankAngle) * Math.min(1, dt * 16);

    // Rotating local -Z toward +X (right strafe) around +Y requires negative yaw; toward -X (left) requires positive yaw
    const targetLegYaw = Math.max(-0.74, Math.min(0.74, -this.smoothedVelX * 0.082));
    this.legStrafeYaw += (targetLegYaw - this.legStrafeYaw) * Math.min(1, dt * 18);
    const absVel = Math.abs(this.smoothedVelX);
    this.strafeSpeed += (absVel - this.strafeSpeed) * Math.min(1, dt * 16);

    if (this.recoilImpulse > 0) {
      this.recoilImpulse = Math.max(0, this.recoilImpulse - dt * 9.5);
    }

    if (advanceForward && safeMarchScale > 0) {
      this.z -= SQUAD_MARCH_SPEED * safeMarchScale * dt;
    }
    if (animateMarch || absVel > 0.35) {
      const strideRate = animateMarch ? 0.92 : Math.min(0.92, 0.36 + absVel * 0.10);
      this.marchPhase += dt * strideRate;
      this.barrelSpinAngle += dt * (this.weaponTier === 4 ? 19.0 : 3.2);
    } else {
      this.marchPhase += dt * 0.28;
      this.barrelSpinAngle += dt * 2.4;
    }

    // Critically damped (zeta = 1.0) responsive flock:
    // Leader and inner ranks snap tightly (~45-65ms) while outer ranks ripple organically (~75-95ms)
    // with zero underdamped wobble or hitbox-vs-visual disconnect!
    if (dt <= 0) {
      for (let i = 0; i < vis; i++) {
        getEliteFormationOffset(i, vis, _slotOffset);
        const sx = Math.max(
          -SOLDIER_VISUAL_OVERHANG_LIMIT_X,
          Math.min(SOLDIER_VISUAL_OVERHANG_LIMIT_X, this.x + _slotOffset.x)
        );
        this.soldierWorldX[i] = sx;
        this.soldierWorldZ[i] = this.z + _slotOffset.z;
      }
      return;
    }

    const safeDt = Math.min(0.05, dt);

    for (let i = 0; i < vis; i++) {
      getEliteFormationOffset(i, vis, _slotOffset);
      const targetSlotX = Math.max(
        -SOLDIER_VISUAL_OVERHANG_LIMIT_X,
        Math.min(SOLDIER_VISUAL_OVERHANG_LIMIT_X, this.x + _slotOffset.x)
      );
      const targetSlotZ = this.z + _slotOffset.z;

      // Exact analytic critically damped spring (omega = 26 -> 17 by rank, zeta = 1.0)
      const rankRatio = vis > 1 ? i / (vis - 1) : 0;
      const omegaX = 26.0 - rankRatio * 8.5;
      const omegaZ = 30.0 - rankRatio * 6.0;

      const expX = Math.exp(-omegaX * safeDt);
      const dx = this.soldierWorldX[i] - targetSlotX;
      const vx = this.soldierVelX[i];
      const c2x = vx + omegaX * dx;
      let nx = targetSlotX + (dx + c2x * safeDt) * expX;
      this.soldierVelX[i] = (c2x - omegaX * (dx + c2x * safeDt)) * expX;

      const expZ = Math.exp(-omegaZ * safeDt);
      const dz = this.soldierWorldZ[i] - targetSlotZ;
      const vz = this.soldierVelZ[i];
      const c2z = vz + omegaZ * dz;
      const nz = targetSlotZ + (dz + c2z * safeDt) * expZ;
      this.soldierVelZ[i] = (c2z - omegaZ * (dz + c2z * safeDt)) * expZ;

      if (nx < -SOLDIER_VISUAL_OVERHANG_LIMIT_X) {
        nx = -SOLDIER_VISUAL_OVERHANG_LIMIT_X;
        this.soldierVelX[i] = 0;
      } else if (nx > SOLDIER_VISUAL_OVERHANG_LIMIT_X) {
        nx = SOLDIER_VISUAL_OVERHANG_LIMIT_X;
        this.soldierVelX[i] = 0;
      }

      this.soldierWorldX[i] = nx;
      this.soldierWorldZ[i] = nz;
    }
  }

  /**
   * Smoothly funnels outer crowd soldiers around standing unbroken barricades
   * when the squad marches through an adjacent breached corridor!
   */
  public funnelAroundStandingObstacle(
    obsX: number,
    obsZ: number,
    radiusX: number,
    radiusZ: number,
    dt: number
  ): void {
    const vis = this.activeVisualEmitterCount;
    if (
      vis <= 0 ||
      !Number.isFinite(obsX) ||
      !Number.isFinite(obsZ) ||
      !Number.isFinite(radiusX) ||
      !Number.isFinite(radiusZ) ||
      !Number.isFinite(dt) ||
      dt < 0
    ) {
      return;
    }
    const pushSign = this.x >= obsX ? 1 : -1;
    const blend = Math.min(1, dt * 22);
    const padX = radiusX + 0.32;
    const padZ = radiusZ + 0.65;

    for (let i = 0; i < vis; i++) {
      const sz = this.soldierWorldZ[i];
      const dz = Math.abs(sz - obsZ);
      if (dz > padZ) {
        continue;
      }
      const sx = this.soldierWorldX[i];
      const dx = sx - obsX;
      if (Math.abs(dx) < padX) {
        const edgeX = obsX + pushSign * (padX + (i % 3) * 0.07);
        const safeEdgeX = Math.max(
          -SOLDIER_VISUAL_OVERHANG_LIMIT_X,
          Math.min(SOLDIER_VISUAL_OVERHANG_LIMIT_X, edgeX)
        );
        this.soldierWorldX[i] += (safeEdgeX - sx) * blend;
      }
    }
  }

  /**
   * v8.0 Parallel Straight-Ahead "Garden Hose" Staggered Auto-Fire:
   * - Every soldier ticks their own staggered fire timer (no synchronized horizontal bars!)
   * - Every bullet flies strictly parallel along world -Z (`vx = 0`, zero convergence, zero lateral drift!)
   * - Off-curb flanking soldier bullet spawns clamp onto ±BULLET_PLAYABLE_RAIL_X (±5.10m) for 100% outer-lane DPS!
   */
  public updateAutoFire(
    dt: number,
    fireRateMultiplier: number,
    bulletPowerMultiplier: number,
    bulletPool: BulletPool,
    maxRangeMeters = PARALLEL_SHOT_RANGE,
    extraPierce = 0,
    wildcard: WildcardModifierId = 'NONE'
  ): boolean {
    this.lastFiredCount = 0;
    const vis = this.activeVisualEmitterCount;
    if (vis <= 0 || !Number.isFinite(dt) || dt <= 0) {
      return false;
    }

    const overchargeRank = Number.isFinite(this.weaponOvercharge)
      ? Math.max(0, Math.min(MAX_WEAPON_OVERCHARGE, Math.floor(this.weaponOvercharge)))
      : 0;
    const safeFireRate =
      Number.isFinite(fireRateMultiplier) && fireRateMultiplier > 0 ? fireRateMultiplier : 1.0;
    const safeBulletPower =
      Number.isFinite(bulletPowerMultiplier) && bulletPowerMultiplier > 0
        ? bulletPowerMultiplier
        : 1.0;
    const safeMaxRange =
      Number.isFinite(maxRangeMeters) && maxRangeMeters > 0
        ? maxRangeMeters
        : PARALLEL_SHOT_RANGE;
    const safeExtraPierce = Number.isFinite(extraPierce)
      ? Math.max(0, Math.floor(extraPierce))
      : 0;

    if (this.weaponTier === 4) {
      this.minigunSpinUp = Math.min(1, this.minigunSpinUp + dt / MINIGUN_SPINUP_SECONDS);
    } else if (this.minigunSpinUp > 0) {
      this.minigunSpinUp = Math.max(0, this.minigunSpinUp - dt * 1.4);
    }
    const spinUpMult =
      this.weaponTier === 4
        ? 1 + this.minigunSpinUp * (MINIGUN_SPINUP_MAX_MULT - 1)
        : 1.0;

    const plan = computeSquadVolleyPlan(
      this.logicalCount,
      this.weaponTier,
      safeFireRate * spinUpMult,
      safeBulletPower,
      overchargeRank
    );
    const spec = getWeaponDisplaySpec(this.weaponTier, this.skinTheme);
    const interval = Math.max(0.035, plan.intervalSeconds);
    // Preserve exact total squad DPS from computeSquadVolleyPlan across all `vis` staggered emitters
    const damagePerShot = (plan.damagePerProjectile * plan.activeEmitters) / vis;
    const speed = spec.projectileSpeed;
    const muzzleLocalX = 0.255 * COMMANDO_MODEL_SCALE;
    const muzzleY = 0.548 * COMMANDO_MODEL_SCALE;
    const muzzleLocalZ = -0.68 * COMMANDO_MODEL_SCALE;
    const bulletScale = 1.22;
    const effPierce = spec.pierceCount + safeExtraPierce;
    const explosiveFlag = wildcard === 'BLAST_BOLTS' ? 1 : 0;

    computeParallelShotTrajectory(speed, safeMaxRange, _shotTraj);

    let firedAny = false;

    for (let i = 0; i < vis; i++) {
      // 1. Check pending BURST_2 second round for this soldier
      if (this.soldierBurstTimer[i] >= 0) {
        this.soldierBurstTimer[i] -= dt;
        if (this.soldierBurstTimer[i] <= 0) {
          this.soldierBurstTimer[i] = -1;
          const sx = clampBulletSpawnX(this.soldierWorldX[i] + muzzleLocalX, i);
          const sz = this.soldierWorldZ[i] + muzzleLocalZ;
          bulletPool.spawn(
            sx,
            muzzleY,
            sz,
            0,
            _shotTraj.vz,
            this.soldierBurstDamage[i],
            this.soldierBurstPierce[i],
            _shotTraj.maxAge,
            bulletScale,
            this.weaponTier,
            spec.colorHex,
            this.soldierBurstExplosive[i],
            this.soldierBurstOvercharge[i]
          );
          this.recordMuzzleEvent(i, sx, sz);
          firedAny = true;
        }
      }

      // 2. Tick staggered primary fire timer for soldier `i`
      this.soldierFireTimer[i] -= dt;
      if (this.soldierFireTimer[i] > 0) {
        continue;
      }

      // Catch-up modulo without snapping all soldiers back into phase
      this.soldierFireTimer[i] += interval;
      if (this.soldierFireTimer[i] <= 0) {
        this.soldierFireTimer[i] = (((i * GOLDEN_RATIO_CONJ) % 1) * 0.25 + 0.75) * interval;
      }

      const rawMuzzleX = this.soldierWorldX[i] + muzzleLocalX;
      const sx = clampBulletSpawnX(rawMuzzleX, i);
      const sz = this.soldierWorldZ[i] + muzzleLocalZ;

      if (spec.pattern === 'TWIN_CONVERGE') {
        // Wide twin strictly parallel rotary streams (±0.24m lane shred, vx = 0!)
        const leftX = clampBulletSpawnX(rawMuzzleX - 0.24, i);
        const rightX = clampBulletSpawnX(rawMuzzleX + 0.24, i + 1);
        const leadZ = -0.34;
        bulletPool.spawn(
          leftX,
          muzzleY,
          sz,
          0,
          _shotTraj.vz,
          damagePerShot,
          effPierce,
          _shotTraj.maxAge,
          bulletScale,
          this.weaponTier,
          spec.colorHex,
          explosiveFlag,
          overchargeRank
        );
        bulletPool.spawn(
          rightX,
          muzzleY,
          sz + leadZ,
          0,
          _shotTraj.vz,
          damagePerShot,
          effPierce,
          Math.max(0.08, _shotTraj.maxAge - Math.abs(leadZ) / speed),
          bulletScale,
          this.weaponTier,
          spec.colorHex,
          explosiveFlag,
          overchargeRank
        );
      } else {
        bulletPool.spawn(
          sx,
          muzzleY,
          sz,
          0,
          _shotTraj.vz,
          damagePerShot,
          effPierce,
          _shotTraj.maxAge,
          bulletScale,
          this.weaponTier,
          spec.colorHex,
          explosiveFlag,
          overchargeRank
        );
        if (spec.pattern === 'BURST_2') {
          this.soldierBurstTimer[i] = 0.058;
          this.soldierBurstDamage[i] = damagePerShot;
          // Lv3 Assault Rifle burst finisher punches through an extra rank (pierce + 1!)
          this.soldierBurstPierce[i] = effPierce + 1;
          this.soldierBurstExplosive[i] = explosiveFlag;
          this.soldierBurstOvercharge[i] = overchargeRank;
        }
      }

      if (wildcard === 'SPREAD_FAN' && (i % 2 === 0 || vis <= 2)) {
        const fanAge = Math.max(0.18, _shotTraj.maxAge * 0.85);
        bulletPool.spawn(
          sx,
          muzzleY,
          sz,
          -5.4,
          _shotTraj.vz,
          damagePerShot * 0.65,
          effPierce,
          fanAge,
          bulletScale * 0.92,
          this.weaponTier,
          spec.colorHex,
          explosiveFlag,
          overchargeRank
        );
        bulletPool.spawn(
          sx,
          muzzleY,
          sz,
          5.4,
          _shotTraj.vz,
          damagePerShot * 0.65,
          effPierce,
          fanAge,
          bulletScale * 0.92,
          this.weaponTier,
          spec.colorHex,
          explosiveFlag,
          overchargeRank
        );
      }

      this.recordMuzzleEvent(i, sx, sz);
      firedAny = true;
    }

    if (firedAny) {
      this.recoilImpulse = 0.92;
    }

    return firedAny;
  }

  private recordMuzzleEvent(soldierIdx: number, muzzleX: number, muzzleZ: number): void {
    if (this.lastFiredCount < MAX_VISUAL_SOLDIERS) {
      const idx = this.lastFiredCount++;
      this.lastFiredSoldierIndices[idx] = soldierIdx;
      this.lastFiredMuzzleX[idx] = muzzleX;
      this.lastFiredMuzzleZ[idx] = muzzleZ;
    }
  }
}
