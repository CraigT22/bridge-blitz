import { describe, expect, it } from 'vitest';
import {
  computeEffectiveFiringSquad,
  computeSquadVolleyPlan,
  formatWeaponBadge,
  getWeaponOverchargeLabel,
  getWeaponOverchargeMultiplier,
  MAX_ACTIVE_VOLLEY_EMITTERS,
  MAX_SQUAD_COUNT,
  MAX_WEAPON_OVERCHARGE,
  resolveWeaponPickup,
  WEAPON_LOCK_BONUS_COINS,
  WEAPON_LOCK_BONUS_SQUAD,
  WEAPON_OVERCHARGE_DPS_STEP,
} from '../src/math/weaponMath';

describe('weaponMath', () => {
  it('upgrades weapon tier when shattering a higher-tier weapon drum or tire stack', () => {
    const res = resolveWeaponPickup(1, 3);
    expect(res.equippedTier).toBe(3);
    expect(res.overchargeRank).toBe(0);
    expect(res.upgraded).toBe(true);
    expect(res.overcharged).toBe(false);
    expect(res.lockedBonusTriggered).toBe(false);
    expect(res.bonusCoins).toBe(0);
    expect(res.bonusSquad).toBe(0);
  });

  it('always upgrades at least +1 tier up to Lv5, then stacks Overcharge MK-II..IV before granting max-rank bonus', () => {
    // Lower and equal drops below Lv5 always advance +1 tier (never downgrade or stall)
    const lv4ToLv5 = resolveWeaponPickup(4, 2);
    expect(lv4ToLv5.equippedTier).toBe(5);
    expect(lv4ToLv5.overchargeRank).toBe(0);
    expect(lv4ToLv5.upgraded).toBe(true);
    expect(lv4ToLv5.overcharged).toBe(false);
    expect(lv4ToLv5.lockedBonusTriggered).toBe(false);
    expect(lv4ToLv5.bonusCoins).toBe(0);
    expect(lv4ToLv5.bonusSquad).toBe(0);
    expect(lv4ToLv5.bannerText).toBe('Lv5 PLASMA EQUIPPED!');

    const eqPickup = resolveWeaponPickup(2, 2);
    expect(eqPickup.equippedTier).toBe(3);
    expect(eqPickup.overchargeRank).toBe(0);
    expect(eqPickup.upgraded).toBe(true);
    expect(eqPickup.overcharged).toBe(false);
    expect(eqPickup.bannerText).toBe('Lv3 RIFLE EQUIPPED!');

    const staleRank = resolveWeaponPickup(3, 1, 'TACTICAL', 2);
    expect(staleRank.equippedTier).toBe(4);
    expect(staleRank.overchargeRank).toBe(0);
    expect(staleRank.upgraded).toBe(true);
    expect(staleRank.overcharged).toBe(false);

    // At Lv5, drops stack Overcharge MK-II -> MK-III -> MK-IV regardless of drop tier
    const mk2 = resolveWeaponPickup(5, 2, 'TACTICAL', 0);
    expect(mk2.equippedTier).toBe(5);
    expect(mk2.overchargeRank).toBe(1);
    expect(mk2.upgraded).toBe(true);
    expect(mk2.overcharged).toBe(true);
    expect(mk2.lockedBonusTriggered).toBe(false);
    expect(mk2.bonusCoins).toBe(0);
    expect(mk2.bonusSquad).toBe(0);
    expect(mk2.bannerText).toBe('OVERCHARGE MK-II! +14% DPS');

    const mk3 = resolveWeaponPickup(5, 3, 'TACTICAL', 1);
    expect(mk3.equippedTier).toBe(5);
    expect(mk3.overchargeRank).toBe(2);
    expect(mk3.upgraded).toBe(true);
    expect(mk3.overcharged).toBe(true);
    expect(mk3.bannerText).toBe('OVERCHARGE MK-III! +14% DPS');

    const mk4 = resolveWeaponPickup(5, 5, 'TACTICAL', 2);
    expect(mk4.equippedTier).toBe(5);
    expect(mk4.overchargeRank).toBe(3);
    expect(mk4.upgraded).toBe(true);
    expect(mk4.overcharged).toBe(true);
    expect(mk4.bannerText).toBe('OVERCHARGE MK-IV! +14% DPS');

    // Unicorn themed Overcharge banner
    const uniMk2 = resolveWeaponPickup(5, 2, 'UNICORN', 0);
    expect(uniMk2.overchargeRank).toBe(1);
    expect(uniMk2.overcharged).toBe(true);
    expect(uniMk2.bannerText).toBe('MAGIC OVERCHARGE MK-II! +14% DPS');

    // Invalid/out-of-bounds currentOvercharge values sanitize cleanly
    expect(resolveWeaponPickup(5, 2, 'TACTICAL', -3).overchargeRank).toBe(1);
    expect(resolveWeaponPickup(5, 2, 'TACTICAL', Number.NaN).overchargeRank).toBe(1);
    expect(resolveWeaponPickup(5, 2, 'TACTICAL', Number.POSITIVE_INFINITY).overchargeRank).toBe(1);
    expect(resolveWeaponPickup(5, 2, 'TACTICAL', 1.8).overchargeRank).toBe(2);
    expect(resolveWeaponPickup(5, 2, 'TACTICAL', 9).lockedBonusTriggered).toBe(true);

    // At max Lv5 MK-IV, extra drops convert into bonus coins + 1 squad reinforcement
    const maxTac = resolveWeaponPickup(5, 5, 'TACTICAL', 3);
    expect(maxTac.equippedTier).toBe(5);
    expect(maxTac.overchargeRank).toBe(MAX_WEAPON_OVERCHARGE);
    expect(maxTac.upgraded).toBe(false);
    expect(maxTac.overcharged).toBe(false);
    expect(maxTac.lockedBonusTriggered).toBe(true);
    expect(maxTac.bonusCoins).toBe(WEAPON_LOCK_BONUS_COINS);
    expect(maxTac.bonusSquad).toBe(WEAPON_LOCK_BONUS_SQUAD);
    expect(maxTac.bannerText).toBe('MAX OVERCHARGE MK-IV! +25 COINS');

    const maxUni = resolveWeaponPickup(5, 4, 'UNICORN', 3);
    expect(maxUni.equippedTier).toBe(5);
    expect(maxUni.overchargeRank).toBe(MAX_WEAPON_OVERCHARGE);
    expect(maxUni.lockedBonusTriggered).toBe(true);
    expect(maxUni.bonusCoins).toBe(WEAPON_LOCK_BONUS_COINS);
    expect(maxUni.bonusSquad).toBe(WEAPON_LOCK_BONUS_SQUAD);
    expect(maxUni.bannerText).toBe('MAX ALICORN MK-IV! +25 COINS');
  });

  it('formats Tactical & Unicorn weapon badges and scales computeSquadVolleyPlan DPS by exact +14% per Overcharge rank', () => {
    expect(MAX_WEAPON_OVERCHARGE).toBe(3);
    expect(WEAPON_OVERCHARGE_DPS_STEP).toBeCloseTo(0.14, 6);

    expect(getWeaponOverchargeMultiplier(0)).toBeCloseTo(1.0, 5);
    expect(getWeaponOverchargeMultiplier(1)).toBeCloseTo(1.14, 5);
    expect(getWeaponOverchargeMultiplier(2)).toBeCloseTo(1.28, 5);
    expect(getWeaponOverchargeMultiplier(3)).toBeCloseTo(1.42, 5);
    expect(getWeaponOverchargeMultiplier(-2)).toBeCloseTo(1.0, 5);
    expect(getWeaponOverchargeMultiplier(1.9)).toBeCloseTo(1.14, 5);
    expect(getWeaponOverchargeMultiplier(99)).toBeCloseTo(1.42, 5);
    expect(getWeaponOverchargeMultiplier(Number.NaN)).toBeCloseTo(1.0, 5);
    expect(getWeaponOverchargeMultiplier(Number.POSITIVE_INFINITY)).toBeCloseTo(1.0, 5);

    expect(getWeaponOverchargeLabel(0)).toBe('');
    expect(getWeaponOverchargeLabel(1)).toBe('MK-II');
    expect(getWeaponOverchargeLabel(2)).toBe('MK-III');
    expect(getWeaponOverchargeLabel(3)).toBe('MK-IV');
    expect(getWeaponOverchargeLabel(-1)).toBe('');
    expect(getWeaponOverchargeLabel(9)).toBe('MK-IV');
    expect(getWeaponOverchargeLabel(Number.NaN)).toBe('');

    expect(formatWeaponBadge(5)).toBe('Lv5 PLASMA');
    expect(formatWeaponBadge(5, 0)).toBe('Lv5 PLASMA');
    expect(formatWeaponBadge(5, -1)).toBe('Lv5 PLASMA');
    expect(formatWeaponBadge(5, Number.NaN)).toBe('Lv5 PLASMA');
    expect(formatWeaponBadge(5, 0.9)).toBe('Lv5 PLASMA');
    expect(formatWeaponBadge(5, 1)).toBe('Lv5 PLASMA ★II');
    expect(formatWeaponBadge(5, 1.8)).toBe('Lv5 PLASMA ★II');
    expect(formatWeaponBadge(5, 2)).toBe('Lv5 PLASMA ★III');
    expect(formatWeaponBadge(5, 3)).toBe('Lv5 PLASMA ★IV');
    expect(formatWeaponBadge(5, 7)).toBe('Lv5 PLASMA ★IV');

    expect(formatWeaponBadge(2, 0, 'UNICORN')).toBe('Lv2 UNI-HORN');
    expect(formatWeaponBadge(5, 0, 'UNICORN')).toBe('Lv5 ALICORN');
    expect(formatWeaponBadge(5, 1, 'UNICORN')).toBe('Lv5 ALICORN ★II');
    expect(formatWeaponBadge(5, 2, 'UNICORN')).toBe('Lv5 ALICORN ★III');
    expect(formatWeaponBadge(5, 3, 'UNICORN')).toBe('Lv5 ALICORN ★IV');

    const basePlan = computeSquadVolleyPlan(40, 5, 1.25, 1.4);
    const plan0 = computeSquadVolleyPlan(40, 5, 1.25, 1.4, 0);
    expect(plan0.damagePerProjectile).toBeCloseTo(basePlan.damagePerProjectile, 6);

    const calcDps = (p: ReturnType<typeof computeSquadVolleyPlan>): number =>
      (p.activeEmitters * p.projectilesPerEmitter * p.damagePerProjectile) / p.intervalSeconds;
    const baseDps = calcDps(basePlan);

    for (const rank of [1, 2, 3, -1, 99, Number.NaN]) {
      const plan = computeSquadVolleyPlan(40, 5, 1.25, 1.4, rank);
      const expectedMult = getWeaponOverchargeMultiplier(rank);
      expect(plan.visualSoldiers).toBe(basePlan.visualSoldiers);
      expect(plan.activeEmitters).toBe(basePlan.activeEmitters);
      expect(plan.projectilesPerEmitter).toBe(basePlan.projectilesPerEmitter);
      expect(plan.intervalSeconds).toBeCloseTo(basePlan.intervalSeconds, 6);
      expect(plan.damagePerProjectile).toBeCloseTo(basePlan.damagePerProjectile * expectedMult, 6);
      expect(calcDps(plan) / baseDps).toBeCloseTo(expectedMult, 5);
    }

    const emptyPlan = computeSquadVolleyPlan(0, 5, 1.25, 1.4, 3);
    expect(emptyPlan.damagePerProjectile).toBe(0);
    expect(emptyPlan.activeEmitters).toBe(0);

    // Non-finite logicalSquad inputs return a clean zero volley plan without NaN leakage
    for (const badSquad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const badPlan = computeSquadVolleyPlan(badSquad, 5, 1, 1, 2);
      expect(badPlan.visualSoldiers).toBe(0);
      expect(badPlan.activeEmitters).toBe(0);
      expect(badPlan.projectilesPerEmitter).toBe(0);
      expect(badPlan.damagePerProjectile).toBe(0);
      expect(badPlan.intervalSeconds).toBe(1);
      expect(computeEffectiveFiringSquad(badSquad)).toBe(0);
    }
  });

  it('stores BulletPool.overchargeRank (defaulting to 0, clamping negatives/NaN/Infinity) and preserves it across O(1) swap-remove and clear()', async () => {
    const { BulletPool } = await import('../src/core/ObjectPool');
    const pool = new BulletPool(10);

    // Legacy 11-arg and 12-arg spawns default overchargeRank to 0
    const b0 = pool.spawn(1, 1, -5, 0, -40, 5, 1, 1.0, 1, 1, 0xffffff);
    const b1 = pool.spawn(2, 1, -6, 0, -40, 8, 2, 1.0, 1, 5, 0x38f6ff, 0, 2);
    const b2 = pool.spawn(3, 1, -7, 0, -40, 10, 2, 1.0, 1, 5, 0x38f6ff, 1, 3);
    const b3 = pool.spawn(4, 1, -8, 0, -40, 5, 1, 1.0, 1, 5, 0x38f6ff, 0, -2);
    const b4 = pool.spawn(5, 1, -9, 0, -40, 5, 1, 1.0, 1, 5, 0x38f6ff, 0, Number.NaN);
    const b5 = pool.spawn(6, 1, -10, 0, -40, 5, 1, 1.0, 1, 5, 0x38f6ff, 0, Number.POSITIVE_INFINITY);
    const b6 = pool.spawn(7, 1, -11, 0, -40, 5, 1, 1.0, 1, 5, 0x38f6ff, 0, 2.9);

    expect(pool.overchargeRank[b0]).toBe(0);
    expect(pool.overchargeRank[b1]).toBe(2);
    expect(pool.overchargeRank[b2]).toBe(3);
    expect(pool.overchargeRank[b3]).toBe(0);
    expect(pool.overchargeRank[b4]).toBe(0);
    expect(pool.overchargeRank[b5]).toBe(0);
    expect(pool.overchargeRank[b6]).toBe(2);

    // Swap-remove index 0 -> moves last (b6: x=7, rank=2) into slot 0
    pool.deactivate(0);
    expect(pool.activeCount).toBe(6);
    expect(pool.x[0]).toBe(7);
    expect(pool.overchargeRank[0]).toBe(2);

    // Pop trailing invalid-guard slots so b2 (x=3, explosive=1, rank=3) becomes last
    pool.deactivate(5);
    pool.deactivate(4);
    pool.deactivate(3);
    expect(pool.activeCount).toBe(3);

    // Swap-remove index 0 -> moves last (b2: x=3, explosive=1, rank=3) into slot 0
    pool.deactivate(0);
    expect(pool.activeCount).toBe(2);
    expect(pool.x[0]).toBe(3);
    expect(pool.isExplosive[0]).toBe(1);
    expect(pool.overchargeRank[0]).toBe(3);
    expect(pool.overchargeRank[1]).toBe(2);

    // clear() + respawn overwrites prior slot overchargeRank cleanly
    pool.clear();
    const fresh = pool.spawn(0, 1, -5, 0, -40, 3, 1, 1.0, 1, 1, 0xffffff);
    expect(fresh).toBe(0);
    expect(pool.overchargeRank[0]).toBe(0);

    // Regression (F3): deactivate(NaN | fractional | ±Infinity) must be strict no-ops across all SoA pools
    const { ParticlePool, RagdollPool } = await import('../src/core/ObjectPool');
    pool.clear();
    pool.spawn(10, 1, -5, 0, -40, 5, 1, 1.0, 1, 5, 0xffffff, 0, 1);
    pool.spawn(20, 1, -6, 0, -40, 6, 1, 1.0, 1, 5, 0xffffff, 0, 2);
    pool.spawn(30, 1, -7, 0, -40, 7, 1, 1.0, 1, 5, 0xffffff, 1, 3);

    for (const badIdx of [Number.NaN, 1.5, 0.25, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 3]) {
      pool.deactivate(badIdx);
      expect(pool.activeCount).toBe(3);
      expect([pool.x[0], pool.x[1], pool.x[2]]).toEqual([10, 20, 30]);
      expect([pool.overchargeRank[0], pool.overchargeRank[1], pool.overchargeRank[2]]).toEqual([1, 2, 3]);
    }

    const particles = new ParticlePool(8);
    particles.spawn(1, 2, 3, 0, 0, 0, -9, 1, 0.2, 0xffffff);
    particles.spawn(4, 5, 6, 0, 0, 0, -9, 1, 0.2, 0xffffff);
    particles.deactivate(Number.NaN);
    particles.deactivate(0.5);
    expect(particles.activeCount).toBe(2);
    expect([particles.x[0], particles.x[1]]).toEqual([1, 4]);

    const ragdolls = new RagdollPool(8);
    ragdolls.spawnKnockback(1, -2, true);
    ragdolls.spawnKnockback(3, -4, false);
    ragdolls.deactivate(Number.NaN);
    ragdolls.deactivate(0.5);
    expect(ragdolls.activeCount).toBe(2);
    expect([ragdolls.isEnemy[0], ragdolls.isEnemy[1]]).toEqual([1, 0]);
  });

  it('scales crowd DPS smoothly across 1..150 commandos while capping emitters at MAX_ACTIVE_VOLLEY_EMITTERS', () => {
    expect(MAX_SQUAD_COUNT).toBe(150);
    expect(computeEffectiveFiringSquad(1)).toBe(1);
    expect(computeEffectiveFiringSquad(20)).toBe(20);
    expect(computeEffectiveFiringSquad(40)).toBeCloseTo(20 + 20 * 0.78, 4);
    expect(computeEffectiveFiringSquad(100)).toBeCloseTo(20 + 40 * 0.78 + 40 * 0.58, 4);
    expect(computeEffectiveFiringSquad(150)).toBeGreaterThan(computeEffectiveFiringSquad(100));

    const plan1 = computeSquadVolleyPlan(1, 2, 1.0, 1.0);
    const plan150 = computeSquadVolleyPlan(150, 2, 1.0, 1.0);

    expect(plan150.visualSoldiers).toBe(40);
    expect(plan150.activeEmitters).toBe(MAX_ACTIVE_VOLLEY_EMITTERS);

    const dps1 =
      (plan1.activeEmitters * plan1.projectilesPerEmitter * plan1.damagePerProjectile) /
      plan1.intervalSeconds;
    const dps150 =
      (plan150.activeEmitters * plan150.projectilesPerEmitter * plan150.damagePerProjectile) /
      plan150.intervalSeconds;

    expect(dps150 / dps1).toBeCloseTo(computeEffectiveFiringSquad(150), 4);
  });

  it('fires strictly parallel vx = 0 staggered bullets and clamps off-curb flanking shots onto the outer-lane playable rail', async () => {
    const {
      computeParallelShotTrajectory,
      PARALLEL_SHOT_RANGE,
      WEAPON_SPECS,
    } = await import('../src/math/weaponMath');
    const {
      BRIDGE_PLAYABLE_HALF_WIDTH,
      BULLET_PLAYABLE_RAIL_X,
      SQUAD_CENTER_BOUNDARY_X,
    } = await import('../src/math/formationMath');
    const { BulletPool } = await import('../src/core/ObjectPool');
    const { SquadController } = await import('../src/entities/SquadController');

    expect(WEAPON_SPECS[4].pattern).toBe('TWIN_CONVERGE');

    const traj = { vx: 99, vz: 0, maxAge: 0 };
    computeParallelShotTrajectory(40, PARALLEL_SHOT_RANGE, traj);
    expect(traj.vx).toBe(0);
    expect(traj.vz).toBe(-40);
    expect(traj.maxAge).toBeCloseTo(PARALLEL_SHOT_RANGE / 40, 4);

    // Full 60-soldier squad emits staggered parallel shots over multiple 1/60s ticks (no synchronized horizontal bars!)
    const squad = new SquadController();
    squad.resetForRun(60);
    squad.weaponTier = 3;
    const pool = new BulletPool(512);
    let ticksWithShots = 0;
    const perTickCounts: number[] = [];
    for (let t = 0; t < 18; t++) {
      const before = pool.activeCount;
      squad.updateAutoFire(1 / 60, 1.0, 1.0, pool, 42);
      const spawned = pool.activeCount - before;
      if (spawned > 0) {
        ticksWithShots++;
        perTickCounts.push(spawned);
      }
    }
    expect(ticksWithShots).toBeGreaterThanOrEqual(6);
    expect(Math.max(...perTickCounts)).toBeLessThan(40);
    expect(pool.activeCount).toBeGreaterThan(20);
    for (let i = 0; i < pool.activeCount; i++) {
      expect(pool.vx[i]).toBe(0);
      expect(pool.vz[i]).toBeLessThan(0);
    }

    // Push full squad to far-right outer lane: all soldiers stay strictly inside bridge curbs and fire directly from muzzles
    pool.clear();
    squad.x = SQUAD_CENTER_BOUNDARY_X;
    squad.updateMovement(0, 0, false, true);
    let maxSoldierX = -Infinity;
    for (let i = 0; i < 40; i++) {
      maxSoldierX = Math.max(maxSoldierX, squad.soldierWorldX[i]);
    }
    expect(maxSoldierX).toBeLessThanOrEqual(BRIDGE_PLAYABLE_HALF_WIDTH);

    for (let t = 0; t < 20; t++) {
      squad.updateAutoFire(1 / 60, 1.0, 1.0, pool, 42);
    }
    expect(pool.activeCount).toBeGreaterThan(25);
    for (let i = 0; i < pool.activeCount; i++) {
      expect(pool.vx[i]).toBe(0);
      expect(Math.abs(pool.x[i])).toBeLessThanOrEqual(BULLET_PLAYABLE_RAIL_X + 1e-4);
    }

    // Verify smooth sub-frame alpha interpolation between fixed simulation steps
    const zBefore = squad.z;
    squad.updateMovement(1 / 60, 0, true, true);
    squad.computeInterpolatedRenderState(0.5);
    expect(squad.renderZ).toBeCloseTo((zBefore + squad.z) * 0.5, 5);
  });

  it('exposes Unicorn Magic Horns & Wands specs in UNICORN skin while preserving exact combat DPS parity', async () => {
    const {
      getArmoryWeaponMetrics,
      getWeaponDisplaySpec,
      UNICORN_WEAPON_SPECS,
      WEAPON_SPECS,
    } = await import('../src/math/weaponMath');

    for (const tier of [1, 2, 3, 4, 5] as const) {
      const tactical = getWeaponDisplaySpec(tier, 'TACTICAL');
      const unicorn = getWeaponDisplaySpec(tier, 'UNICORN');

      expect(tactical).toBe(WEAPON_SPECS[tier]);
      expect(unicorn).toBe(UNICORN_WEAPON_SPECS[tier]);
      expect(unicorn.damageMultiplier).toBe(tactical.damageMultiplier);
      expect(unicorn.fireRate).toBe(tactical.fireRate);
      expect(unicorn.pattern).toBe(tactical.pattern);
      expect(unicorn.projectileSpeed).toBe(tactical.projectileSpeed);
      expect(unicorn.pierceCount).toBe(tactical.pierceCount);
      expect(unicorn.bossArmorFactor).toBe(tactical.bossArmorFactor);
      expect(getArmoryWeaponMetrics(unicorn).sustainedDps).toBeCloseTo(
        getArmoryWeaponMetrics(tactical).sustainedDps,
        4
      );
      expect(unicorn.name).not.toBe(tactical.name);
      expect(unicorn.shortBadge).not.toBe(tactical.shortBadge);
    }

    expect(UNICORN_WEAPON_SPECS[1].name).toContain('Wand');
    expect(UNICORN_WEAPON_SPECS[2].name).toContain('Horn');
    expect(UNICORN_WEAPON_SPECS[3].name).toContain('Wand');
    expect(UNICORN_WEAPON_SPECS[4].name).toContain('Horn');
    expect(UNICORN_WEAPON_SPECS[5].name).toContain('Wand');

    const upUnicorn = resolveWeaponPickup(1, 5, 'UNICORN');
    expect(upUnicorn.upgraded).toBe(true);
    expect(upUnicorn.bannerText).toBe('Lv5 ALICORN EQUIPPED!');
  });

  it('differentiates Weapon Tiers 1-5 (armorBonus, knockback, Lv3 finisher pierce+1, Lv4 wide parallel vx=0 & spin-up) and caps overflow coins', async () => {
    const {
      MAX_OVERFLOW_EVENT_BASE_COINS,
      MINIGUN_SPINUP_MAX_MULT,
      OVERFLOW_SQUAD_COIN_BONUS,
      PLASMA_KILL_SPLASH_RADIUS,
      PLASMA_KILL_SPLASH_RATIO,
      WEAPON_SPECS,
    } = await import('../src/math/weaponMath');
    const { BulletPool } = await import('../src/core/ObjectPool');
    const { SquadController } = await import('../src/entities/SquadController');

    // P0.3 overflow economy trim
    expect(OVERFLOW_SQUAD_COIN_BONUS).toBe(4);
    expect(MAX_OVERFLOW_EVENT_BASE_COINS).toBe(55);

    // P1.8 Tier 1-5 mechanical traits
    expect(WEAPON_SPECS[2].knockbackStrength).toBeGreaterThan(WEAPON_SPECS[1].knockbackStrength);
    expect(WEAPON_SPECS[3].armorBonus).toBeCloseTo(1.25, 4);
    expect(WEAPON_SPECS[3].bossArmorFactor).toBeGreaterThan(WEAPON_SPECS[4].bossArmorFactor);
    expect(WEAPON_SPECS[5].pierceCount).toBe(2);
    expect(PLASMA_KILL_SPLASH_RADIUS).toBeCloseTo(1.25, 4);
    expect(PLASMA_KILL_SPLASH_RATIO).toBeCloseTo(0.35, 4);
    expect(MINIGUN_SPINUP_MAX_MULT).toBeGreaterThan(1.15);

    // Lv3 Rifle BURST_2 finisher emits delayed second round with pierce + 1
    const squad3 = new SquadController();
    squad3.resetForRun(4);
    squad3.weaponTier = 3;
    const pool3 = new BulletPool(256);
    for (let t = 0; t < 45; t++) {
      squad3.updateAutoFire(1 / 60, 1.0, 1.0, pool3, 42);
    }
    let sawBasePierce = false;
    let sawFinisherPierce = false;
    for (let i = 0; i < pool3.activeCount; i++) {
      expect(pool3.vx[i]).toBe(0);
      if (pool3.pierceLeft[i] === 1) sawBasePierce = true;
      if (pool3.pierceLeft[i] === 2) sawFinisherPierce = true;
    }
    expect(sawBasePierce).toBe(true);
    expect(sawFinisherPierce).toBe(true);

    // Lv4 Minigun TWIN_CONVERGE preserves strictly vx = 0, widens twin parallel spacing to ±0.24m, and spins up fire rate
    const squad4 = new SquadController();
    squad4.resetForRun(1);
    squad4.weaponTier = 4;
    const pool4 = new BulletPool(256);
    // Measure first 1.5s of firing vs steady-state 1.5s after 2.2s spin-up
    let earlyShots = 0;
    for (let t = 0; t < 90; t++) {
      const before = pool4.activeCount;
      squad4.updateAutoFire(1 / 60, 1.0, 1.0, pool4, 42);
      earlyShots += pool4.activeCount - before;
    }
    // Check twin spacing on the very first twin volley
    expect(pool4.activeCount).toBeGreaterThanOrEqual(2);
    expect(Math.abs(pool4.x[1] - pool4.x[0])).toBeCloseTo(0.48, 2);
    for (let i = 0; i < pool4.activeCount; i++) {
      expect(pool4.vx[i]).toBe(0);
    }
    for (let t = 0; t < 120; t++) {
      pool4.clear();
      squad4.updateAutoFire(1 / 60, 1.0, 1.0, pool4, 42);
    }
    let spunUpShots = 0;
    for (let t = 0; t < 90; t++) {
      pool4.clear();
      squad4.updateAutoFire(1 / 60, 1.0, 1.0, pool4, 42);
      spunUpShots += pool4.activeCount;
    }
    expect(spunUpShots).toBeGreaterThan(earlyShots);
  });
});
