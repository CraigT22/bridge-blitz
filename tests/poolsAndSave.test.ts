import { describe, expect, it } from 'vitest';
import { GameStateMachine, WIPEOUT_SLOWMO_DURATION } from '../src/core/GameStateMachine';
import { BulletPool, ParticlePool, RagdollPool } from '../src/core/ObjectPool';
import { createDefaultSaveData, sanitizeSaveData } from '../src/core/SaveManager';
import {
  applyDifficultyToStage,
  CAMPAIGN_STAGES,
  generateEndlessWaveStage,
  generateSplitCausewayStage,
  getBossVisualProfile,
  getCampaignStage,
} from '../src/core/StageData';
import type { SplitCausewayDefinition } from '../src/core/types';
import { selectBossSalvoLaneMask } from '../src/entities/BossEntity';
import { EnemyWaveSlot, WAVE_UNIT_ENTITY_STRIDE } from '../src/entities/EnemyWave';

async function withFakeCanvasDom<T>(fn: () => Promise<T>): Promise<T> {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const makeFakeCtx = (): unknown =>
    new Proxy(
      {
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
        measureText: (text: string) => ({ width: text.length * 24 }),
        createLinearGradient: () => ({ addColorStop: () => {} }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          return () => {};
        },
      }
    );
  (globalThis as { document: unknown }).document = {
    createElement: () => ({
      width: 512,
      height: 256,
      getContext: () => makeFakeCtx(),
    }),
  };
  try {
    return await fn();
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
  }
}

describe('ObjectPool & Core State Integrity', () => {
  it('maintains contiguous O(1) swap-remove invariants in BulletPool', () => {
    const pool = new BulletPool(10);
    const i0 = pool.spawn(1, 0.5, -5, 0, -40, 2, 1, 1.0, 1, 1, 0xffffff);
    const i1 = pool.spawn(2, 0.5, -10, 0, -40, 4, 2, 1.0, 1, 5, 0x36f3ff);
    const i2 = pool.spawn(3, 0.5, -15, 0, -40, 6, 1, 1.0, 1, 3, 0xffaa00);

    expect(i0).toBe(0);
    expect(i1).toBe(1);
    expect(i2).toBe(2);
    expect(pool.activeCount).toBe(3);

    pool.deactivate(0);
    expect(pool.activeCount).toBe(2);
    expect(pool.x[0]).toBe(3);
    expect(pool.damage[0]).toBe(6);
    expect(pool.x[1]).toBe(2);
  });

  it('expires particles cleanly in ParticlePool without leaking slots', () => {
    const p = new ParticlePool(32);
    p.spawnBurst(0, 1, -10, 12, 5, 0xffd166, 0.2, 0.4);
    expect(p.activeCount).toBe(12);

    p.update(0.2);
    expect(p.activeCount).toBe(12);

    p.update(0.25);
    expect(p.activeCount).toBe(0);
  });

  it('simulates RagdollPool knockback tumbles, asphalt bounces, and capacity recycling', () => {
    const ragdolls = new RagdollPool(4);
    ragdolls.spawnKnockback(0, -25, true, 1.0);
    ragdolls.spawnKnockback(1.2, -10, false, 1.15);
    expect(ragdolls.activeCount).toBe(2);
    expect(ragdolls.vz[0]).toBeLessThan(0);
    expect(ragdolls.vz[1]).toBeGreaterThan(0);

    ragdolls.spawnKnockback(-1, -20, true, 1.0);
    ragdolls.spawnKnockback(2, -22, true, 1.0);
    ragdolls.spawnKnockback(0.5, -24, true, 1.0);
    expect(ragdolls.activeCount).toBe(4);

    ragdolls.update(0.35);
    expect(ragdolls.activeCount).toBe(4);
    expect(ragdolls.y[0]).toBeGreaterThanOrEqual(Math.fround(0.16));

    ragdolls.update(0.35);
    expect(ragdolls.activeCount).toBe(0);
  });

  it('pauses and resumes both RUNNING and BOSS_FIGHT states with zeroed timeScale', () => {
    const fsm = new GameStateMachine();
    expect(fsm.pause()).toBe(false);

    fsm.transitionTo('RUNNING');
    expect(fsm.pause()).toBe(true);
    expect(fsm.state).toBe('PAUSED');
    expect(fsm.timeScale).toBe(0.0);
    expect(fsm.resumeTargetState).toBe('RUNNING');
    expect(fsm.resume()).toBe(true);
    expect(fsm.state).toBe('RUNNING');
    expect(fsm.timeScale).toBe(1.0);

    fsm.transitionTo('BOSS_FIGHT');
    expect(fsm.pause()).toBe(true);
    expect(fsm.state).toBe('PAUSED');
    expect(fsm.resumeTargetState).toBe('BOSS_FIGHT');
    expect(fsm.resume()).toBe(true);
    expect(fsm.state).toBe('BOSS_FIGHT');
  });

  it('runs a 0.35s slow-motion wipeout transition on DEFEAT before unlocking summary modal', () => {
    const fsm = new GameStateMachine();
    fsm.transitionTo('RUNNING');
    expect(fsm.timeScale).toBe(1.0);

    fsm.transitionTo('DEFEAT');
    expect(fsm.timeScale).toBeLessThan(1.0);
    expect(fsm.isWipeoutModalReady).toBe(false);

    expect(fsm.tickRealTime(0.15)).toBe(false);
    expect(fsm.isWipeoutModalReady).toBe(false);

    expect(fsm.tickRealTime(WIPEOUT_SLOWMO_DURATION)).toBe(true);
    expect(fsm.isWipeoutModalReady).toBe(true);
    expect(fsm.timeScale).toBe(1.0);
  });

  it('guarantees Boss telegraphed lane salvos target player lane, alternate safe lanes, and always leave >= 1 safe lane', () => {
    for (const x of [-3.85, 0.0, 3.85]) {
      const expectedPlayerLane = x < -1.45 ? 0 : x > 1.45 ? 2 : 1;

      const mask1 = selectBossSalvoLaneMask(x, 1, 0);
      expect(mask1[expectedPlayerLane]).toBe(true);
      expect(mask1.filter(Boolean)).toHaveLength(1);

      let prevSafe = -1;
      for (let cycle = 0; cycle < 4; cycle++) {
        const mask2 = selectBossSalvoLaneMask(x, 2, cycle, prevSafe);
        expect(mask2[expectedPlayerLane]).toBe(true);
        expect(mask2.filter(Boolean)).toHaveLength(2);
        const safeLane = mask2.findIndex((locked) => !locked);
        expect(safeLane).toBeGreaterThanOrEqual(0);
        if (prevSafe >= 0 && prevSafe !== expectedPlayerLane) {
          // Alternating safe-lane rule forces the player to actually move when they camp the prior safe lane
          expect(safeLane).not.toBe(prevSafe);
        }
        prevSafe = safeLane;
      }
    }
  });

  it('defines 10 valid 60-90s viaduct stages with Spiked Drums, Dilemma/Mystery/Oscillating Gates, Wildcard Orbs, and 2-lane Boss Salvos', () => {
    expect(CAMPAIGN_STAGES).toHaveLength(10);
    const seenChassis = new Set<string>();
    for (let i = 0; i < CAMPAIGN_STAGES.length; i++) {
      const stage = CAMPAIGN_STAGES[i];
      expect(stage.stageNumber).toBe(i + 1);
      expect(stage.trackLength).toBeGreaterThanOrEqual(390);
      expect(stage.trackLength).toBeLessThanOrEqual(510);
      expect(stage.supplyDrums.length).toBeGreaterThanOrEqual(24);
      expect(stage.supplyDrums[0].z).toBeGreaterThanOrEqual(-32);
      expect(stage.supplyDrums.every((d) => (d.rollSpeed ?? 0) > 0)).toBe(true);
      expect(stage.supplyDrums.some((d) => d.isHazard === true)).toBe(true);
      expect(stage.gatePairs.length).toBeGreaterThanOrEqual(6);
      expect(
        stage.gatePairs.some(
          (g) => (g.left?.isLocked && (g.left.operator === 'DIV' || g.left.initialValue < 0)) ||
                 (g.right?.isLocked && (g.right.operator === 'DIV' || g.right.initialValue < 0))
        )
      ).toBe(true);
      expect(stage.tireStacks.length).toBeGreaterThanOrEqual(6);
      expect(stage.enemyWaves.length).toBeGreaterThanOrEqual(8);
      expect(stage.enemyWaves[0].count).toBeGreaterThanOrEqual(40);
      expect(stage.enemyWaves[0].count).toBeLessThanOrEqual(80);
      expect(stage.enemyWaves[stage.enemyWaves.length - 1].count).toBeGreaterThanOrEqual(240);
      const totalWaveEnemies = stage.enemyWaves.reduce((sum, w) => sum + w.count, 0);
      expect(totalWaveEnemies).toBeGreaterThanOrEqual(1000);
      expect(stage.enemyWaves.some((w) => w.formation === 'WEDGE_BLITZ')).toBe(true);
      expect(stage.enemyWaves.some((w) => w.formation === 'PINCER_FLANK')).toBe(true);
      expect(stage.enemyWaves.some((w) => w.formation === 'SHIELD_PHALANX')).toBe(true);
      expect(stage.enemyWaves.some((w) => w.formation === 'FIRING_SQUAD')).toBe(false);
      expect(stage.enemyWaves.some((w) => w.formation === 'HORDE_TIDAL_WAVE')).toBe(true);
      expect(stage.enemyWaves.every((w) => (w.shooterCount ?? 0) === 0)).toBe(true);
      expect(stage.enemyWaves.some((w) => (w.chargerCount ?? 0) > 0)).toBe(true);
      expect(stage.midBrute).toBeDefined();
      expect(stage.midBrutes?.length).toBeGreaterThanOrEqual(2);
      expect(stage.midBrute!.maxHp).toBeGreaterThanOrEqual(6000);
      expect(stage.boss.maxHp).toBeGreaterThanOrEqual(16000);
      expect(stage.boss.salvoDamage).toBe(0);

      const expectedLayout = stage.stageNumber % 2 === 0 ? 'SPLIT_CAUSEWAY' : 'STANDARD_BRIDGE';
      expect(stage.boardLayout).toBe(expectedLayout);
      if (expectedLayout === 'STANDARD_BRIDGE') {
        expect((stage.wildcardOrbs ?? []).length).toBeGreaterThanOrEqual(3);
      }
      if (expectedLayout === 'SPLIT_CAUSEWAY') {
        expect(stage.splitCauseway).toBeDefined();
        expect(stage.splitCauseway!.leftQueue.length).toBe(28);
        expect(stage.splitCauseway!.rightEchelons.length).toBe(28);
        const totalRightTroopers = stage.splitCauseway!.rightEchelons.reduce(
          (sum, ech) => sum + ech.cols * ech.rows,
          0
        );
        expect(totalRightTroopers).toBeGreaterThanOrEqual(900);
        expect(totalRightTroopers).toBeLessThanOrEqual(2400);
        expect(stage.splitCauseway!.rightEchelons[0].rows).toBeGreaterThanOrEqual(5);
        expect(stage.splitCauseway!.rightEchelons.every((e) => (e.shooterRatio ?? 0) === 0)).toBe(true);
        expect(stage.splitCauseway!.goliathSpawns.length).toBe(3);
        expect(stage.splitCauseway!.marchSpeed).toBeGreaterThanOrEqual(3.8);
        expect(stage.splitCauseway!.marchSpeed).toBeLessThanOrEqual(4.6);
        expect(stage.splitCauseway!.leftQueue[0].barrelHp).toBeGreaterThanOrEqual(80);
        expect(stage.splitCauseway!.leftQueue[27].barrelHp).toBeGreaterThanOrEqual(12000);
        expect(stage.splitCauseway!.leftQueue[27].barrelHp).toBeLessThanOrEqual(55000);
        expect(stage.splitCauseway!.goliathSpawns[0].speed).toBeGreaterThanOrEqual(3.1);
        expect(stage.splitCauseway!.goliathSpawns[0].speed).toBeLessThanOrEqual(3.8);
      }

      seenChassis.add(stage.boss.chassis);
    }
    expect(seenChassis).toEqual(
      new Set(['WARDEN_MECH', 'SIEGE_TANK', 'KRAKEN_WALKER', 'SOVEREIGN_TITAN'])
    );

    const split1 = generateSplitCausewayStage(1);
    const split2 = generateSplitCausewayStage(2);
    const split6 = generateSplitCausewayStage(6);
    expect(split1.boardLayout).toBe('SPLIT_CAUSEWAY');
    expect(split1.splitCauseway?.leftQueue[0].reward).toEqual({
      kind: 'GATE',
      operator: 'ADD',
      value: 2,
    });
    expect(split1.boss.salvoLanes).toBe(2);
    expect(split2.boss.salvoLanes).toBe(2);
    expect(split1.splitCauseway!.marchSpeed).toBeGreaterThanOrEqual(3.8);
    expect(split1.splitCauseway!.marchSpeed).toBeLessThanOrEqual(4.6);
    expect(split6.splitCauseway!.marchSpeed).toBeGreaterThan(split1.splitCauseway!.marchSpeed);
    expect(split6.boss.maxHp).toBeGreaterThan(split1.boss.maxHp);

    const wave1 = generateEndlessWaveStage(1);
    const wave2 = generateEndlessWaveStage(2);
    const wave4 = generateEndlessWaveStage(4);
    const wave5 = generateEndlessWaveStage(5);
    expect(wave1.boardLayout).toBe('STANDARD_BRIDGE');
    expect(wave2.boardLayout).toBe('SPLIT_CAUSEWAY');
    expect(wave1.supplyDrums.length).toBeGreaterThanOrEqual(24);
    expect(wave1.tireStacks.length).toBeGreaterThanOrEqual(6);
    expect(wave1.midBrute).toBeDefined();
    expect(wave5.boss.maxHp).toBeGreaterThan(wave1.boss.maxHp);
    expect(wave1.boss.salvoLanes).toBe(2);
    expect(wave2.boss.salvoLanes).toBe(2);
    expect(wave5.boss.salvoLanes).toBe(2);
    expect(wave4.boss.chassis).toBe('SOVEREIGN_TITAN');

    // Every EnemyWave on Standard Bridge stages must maintain clear separation from GatePairs
    for (const stdStage of [
      ...CAMPAIGN_STAGES.filter((s) => s.boardLayout === 'STANDARD_BRIDGE'),
      wave1,
      wave5,
    ]) {
      for (const gate of stdStage.gatePairs) {
        for (const wv of stdStage.enemyWaves) {
          expect(Math.abs(wv.z - gate.z)).toBeGreaterThanOrEqual(22);
        }
      }
    }
  });

  it('defaults to TACTICAL skin & NORMAL difficulty while migrating/preserving legacy UNICORN saves and sanitizing Boss profiles', () => {
    const fresh = createDefaultSaveData();
    expect(fresh.settings.skinTheme).toBe('TACTICAL');
    expect(fresh.settings.skinDefaultV72Applied).toBe(true);
    expect(fresh.unicornUnlocked).toBe(false);
    expect(fresh.ftueStep).toBe(0);
    expect(fresh.difficulty).toBe('NORMAL');

    const clean = sanitizeSaveData({
      coins: 150.9,
      unlockedStage: 99,
      selectedStage: -4,
      selectedMode: 'SPLIT_CAUSEWAY',
      difficulty: 'NIGHTMARE',
      splitCausewayStage: 7.8,
      bestSplitStage: -2,
      upgrades: { fireRate: 3, bulletPower: 'bad' },
    });
    expect(clean.coins).toBe(150);
    expect(clean.unlockedStage).toBe(10);
    expect(clean.selectedStage).toBe(1);
    expect(clean.selectedMode).toBe('SPLIT_CAUSEWAY');
    expect(clean.difficulty).toBe('NIGHTMARE');
    expect(clean.splitCausewayStage).toBe(7);
    expect(clean.bestSplitStage).toBe(7);
    expect(clean.unicornUnlocked).toBe(true);
    expect(clean.ftueStep).toBe(3);
    expect(clean.upgrades.fireRate).toBe(3);
    expect(clean.upgrades.bulletPower).toBe(0);
    expect(clean.settings.skinTheme).toBe('TACTICAL');
    expect(clean.settings.skinDefaultV72Applied).toBe(true);

    // Legacy save with UNICORN already active preserves unlock and theme even on stage 1
    const legacyUnicorn = sanitizeSaveData({
      unlockedStage: 1,
      settings: { skinTheme: 'UNICORN' },
    });
    expect(legacyUnicorn.unicornUnlocked).toBe(true);
    expect(legacyUnicorn.settings.skinTheme).toBe('UNICORN');

    const invalidDiff = sanitizeSaveData({ difficulty: 'IMPOSSIBLE_MODE' });
    expect(invalidDiff.difficulty).toBe('NORMAL');

    const tacticalClean = sanitizeSaveData({
      difficulty: 'HARD',
      settings: {
        muted: true,
        haptics: false,
        skinTheme: 'TACTICAL',
        skinDefaultV72Applied: true,
      },
    });
    expect(tacticalClean.difficulty).toBe('HARD');
    expect(tacticalClean.settings.skinTheme).toBe('TACTICAL');
    expect(tacticalClean.settings.skinDefaultV72Applied).toBe(true);
    expect(tacticalClean.settings.muted).toBe(true);
    expect(tacticalClean.settings.haptics).toBe(false);

    const invalidSkinClean = sanitizeSaveData({
      settings: { skinTheme: 'RAINBOW_INVALID' },
    });
    expect(invalidSkinClean.settings.skinTheme).toBe('TACTICAL');

    // Verify Giant Battle Unicorn boss profiles across all 10 Campaign stages
    for (const stage of CAMPAIGN_STAGES) {
      const uniProfile = getBossVisualProfile(stage.boss, 'UNICORN');
      const tacProfile = getBossVisualProfile(stage.boss, 'TACTICAL');
      expect(uniProfile.name.length).toBeGreaterThan(4);
      expect(uniProfile.name).not.toBe(tacProfile.name);
      expect(uniProfile.archetypeLabel.length).toBeGreaterThan(4);
      expect(tacProfile.name).toBe(stage.boss.name);
    }
  });

  it('prevents enemy waves from marching toward or through uncollected Holo-Gates ahead of them', () => {
    const wave = new EnemyWaveSlot(0);
    wave.configure({
      z: -118,
      lane: 'CENTER',
      count: 36,
      hpPerEnemy: 12,
      speed: 2.8,
      coinPerKill: 4,
    });
    const initialFrontZ = wave.z;

    // Even if squad stands 2m in front of Gate (-74m) for 15s, wave holds behind the gate
    for (let t = 0; t < 150; t++) {
      wave.update(0.1, 0, -72, -74);
    }
    expect(wave.isMarching).toBe(false);
    expect(wave.z).toBeLessThanOrEqual(-74 - 32);
    expect(wave.z).toBeCloseTo(initialFrontZ, 3);

    // Once player passes through the gate (blockingGateZ = null) and approaches within 36m, wave engages!
    wave.update(0.5, 0, -86, null);
    expect(wave.isMarching).toBe(true);
    expect(wave.z).toBeGreaterThan(initialFrontZ);
  });

  it('rolls lane barrels & Spiked Hazard Drums toward squad with lethal-capable casualties, dodged pass-through, and break rewards', async () => {
    const {
      computeRollingBarrelAttrition,
      ROLLING_BARREL_CRASH_HALF_X,
      SupplyDrumSlot,
    } = await import('../src/entities/SupplyDrum');

    // v8.2 Attrition scales with remaining HP and removes artificial immortality floor on depleted squads,
    // while Spiked Hazard Drums deal strictly heavier damage than standard barrels!
    for (const squadSize of [6, 15, 40]) {
      const lossFull = computeRollingBarrelAttrition(squadSize, 100, 100, false);
      const lossLow = computeRollingBarrelAttrition(squadSize, 20, 100, false);
      const lossSpiked = computeRollingBarrelAttrition(squadSize, 100, 100, true);
      expect(lossFull).toBeGreaterThanOrEqual(2);
      expect(lossLow).toBeLessThanOrEqual(lossFull);
      expect(lossSpiked).toBeGreaterThan(lossFull);
    }
    // Small 2-soldier squad hit by a full-HP barrel can be wiped out (no artificial immortality!)
    expect(computeRollingBarrelAttrition(2, 100, 100, false)).toBe(2);
    expect(computeRollingBarrelAttrition(1, 50, 50, false)).toBe(1);

    // Rolling physics: translates +Z and rotates around local X-axis during combat
    const barrel = new SupplyDrumSlot(0);
    barrel.configure({
      z: -24,
      lane: 'CENTER',
      hp: 68,
      rewardType: 'COINS',
      rewardValue: 4,
      rollSpeed: 3.4,
      isHazard: true,
    });
    expect(barrel.isHazard).toBe(true);
    const startZ = barrel.z;
    barrel.update(0.5, 0, null, true);
    expect(barrel.isRolling).toBe(true);
    expect(barrel.z).toBeGreaterThan(startZ);
    expect(barrel.rollAngleX).toBeGreaterThan(0);

    // Dodged laterally: returns null so barrel rolls harmlessly past flank
    expect(
      barrel.resolveSquadCollision(ROLLING_BARREL_CRASH_HALF_X + 0.4, barrel.z, 10)
    ).toBeNull();

    // Direct center collision: flags isHazard=true, deals heavy casualties, and consumes barrel
    const crash = barrel.resolveSquadCollision(0, barrel.z, 10);
    expect(crash).not.toBeNull();
    expect(crash!.isHazard).toBe(true);
    expect(crash!.losses).toBeGreaterThanOrEqual(3);
    expect(barrel.broken).toBe(true);

    // Breaking a rolling barrel with bullets returns 'SHATTERED' with reward preserved
    const rewardBarrel = new SupplyDrumSlot(1);
    rewardBarrel.configure({
      z: -18,
      lane: 'RIGHT',
      hp: 25,
      rewardType: 'WEAPON',
      rewardValue: 2,
      rollSpeed: 3.0,
    });
    expect(rewardBarrel.tryBulletHit(rewardBarrel.x, -18, -16, 15, -1)).toBe('HIT');
    expect(rewardBarrel.tryBulletHit(rewardBarrel.x, -18, -16, 15, -1)).toBe('SHATTERED');
    expect(rewardBarrel.rewardType).toBe('WEAPON');
    expect(rewardBarrel.rewardValue).toBe(2);
  });

  it('simulates Ranged Enemy Shooters firing lane-locked bolts and Armored Lane Chargers rushing with 1.5x stop bonus', async () => {
    const THREE = await import('three');
    const {
      doesEnemyBoltHitSquad,
      EnemyProjectileSystem,
    } = await import('../src/entities/EnemyProjectileSystem');

    // Pure hit-test geometry: direct hit vs. lateral dodge
    expect(doesEnemyBoltHitSquad(0, 0, 10)).toBe(true);
    expect(doesEnemyBoltHitSquad(-2.6, 2.6, 10)).toBe(false);

    const scene = new THREE.Scene();
    const proj = new EnemyProjectileSystem(scene);
    const wave = new EnemyWaveSlot(2);
    wave.configure({
      z: -24,
      lane: 'CENTER',
      count: 14,
      hpPerEnemy: 18,
      speed: 3.0,
      heavyCount: 3,
      shooterCount: 4,
      chargerCount: 2,
      coinPerKill: 10,
    });

    let sawBoltFired = false;
    let sawChargeStart = false;
    for (let step = 0; step < 65; step++) {
      proj.beginTelegraphs();
      wave.update(0.05, 0, 0, null, proj, 1.35, 2);
      proj.finishTelegraphs();
      if (wave.lastStepFiredBolt) sawBoltFired = true;
      if (wave.lastStepStartedCharge) sawChargeStart = true;
      // Keep squad dodged far away so we can inspect bolts & rushing chargers cleanly
      proj.update(0.05, 4.8, 0, 12);
    }

    // Enemy ranged shooting is disabled globally while Armored Chargers still rush lanes
    expect(sawBoltFired).toBe(false);
    expect(proj.activeBoltCount).toBe(0);
    expect(sawChargeStart).toBe(true);

    // Direct bolt hit deducts exact bolt damage
    proj.clear();
    proj.spawnBolt(0, -1.0, 20, 3);
    proj.update(0.05, 0, 0, 10);
    expect(proj.lastStepHitDamage).toBe(3);

    // Dodged bolt increments lastStepDodgedCount with zero hit damage
    proj.spawnBolt(-3.5, 0.9, 20, 2);
    proj.update(0.05, 3.2, 0, 10);
    expect(proj.lastStepHitDamage).toBe(0);
    expect(proj.lastStepDodgedCount).toBe(1);
  });

  it('triggers Boss 50% HP Enrage Phase, Escort Squad Summons, Armor Segment pushback recoil, and ZERO ranged salvos', async () => {
    const THREE = await import('three');
    const { BossEntity } = await import('../src/entities/BossEntity');
    const scene = new THREE.Scene();
    const boss = new BossEntity(scene);
    boss.configure(CAMPAIGN_STAGES[0].boss, 100);
    expect(boss.salvoDamage).toBe(0);

    // Advance past the baseline segment lifetime, then break first armor segment -> triggers recoil pushback (-Z) and 0.48s dampener
    boss.update(2.65, true, 0, -100, 20, 1.0);
    const startZ = boss.z;
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.25, 1.0, -1);
    expect(boss.lastStepSegmentBroken).toBe(true);
    expect(boss.z).toBeLessThan(startZ);

    // Immediate follow-up inside the 0.48s armor-break window takes dampened (50%) damage
    const hpAfterBreak = boss.currentHp;
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.10, 1.0, -1);
    expect(hpAfterBreak - boss.currentHp).toBeLessThan(boss.maxHp * 0.08);

    // Break through subsequent segments (respecting baseline segment life) to drop below 50% HP -> triggers Enrage cleanly
    boss.update(2.65, true, 0, -100, 20, 1.0);
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.25, 1.0, -1);
    boss.update(2.65, true, 0, -100, 20, 1.0);
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.25, 1.0, -1);
    boss.update(0.05, true, 0, -100, 20, 1.0);
    expect(boss.isEnraged).toBe(true);
    expect(boss.lastStepEnrageTriggered).toBe(true);

    let summonedEscorts = false;
    let firedAnySalvo = false;
    let totalSalvoHitDmg = 0;
    for (let step = 0; step < 60; step++) {
      boss.update(0.05, true, 0, -100, 20, 1.3);
      if (boss.lastStepSummonEscorts && boss.lastStepEscortCount >= 6) {
        summonedEscorts = true;
      }
      if (boss.lastStepSalvoLaunched) firedAnySalvo = true;
      totalSalvoHitDmg += boss.lastStepSalvoHitDamage;
    }
    expect(summonedEscorts).toBe(true);
    expect(firedAnySalvo).toBe(false);
    expect(totalSalvoHitDmg).toBe(0);
  });

  it('keeps Split Causeway Left Armory & Right Mega-Vault tire-stack HP damage persistent across 2-lane odd and 3-lane even stages', async () => {
    const {
      LEFT_LANE_CENTER_X,
      RIGHT_VAULT_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');
    const {
      SPLIT_2LANE_DIVIDER_X,
      SPLIT_2LANE_LEFT_CENTER_X,
      SPLIT_LEFT_DIVIDER_X,
      SPLIT_RIGHT_DIVIDER_X,
    } = await import('../src/math/formationMath');

    // Part 1: Odd Stage 1 -> 2-Lane Wide Kiting Arena (Left Quick-Build + Right 62% Horde, no Right Mega-Vault)
    const split1 = generateSplitCausewayStage(1);
    expect(split1.splitCauseway!.laneCount).toBe(2);
    expect((split1.splitCauseway!.rightQueue ?? []).length).toBe(0);

    const ctrl1 = new SplitCausewayController();
    ctrl1.configure(split1.splitCauseway!, 0);
    expect(ctrl1.laneCount).toBe(2);
    expect(ctrl1.leftDividerX).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
    expect(ctrl1.rightDividerX).toBeNull();
    expect(ctrl1.leftLaneCenterX).toBeCloseTo(SPLIT_2LANE_LEFT_CENTER_X, 3);
    expect(ctrl1.getFrontRightBarrelHp()).toBe(0);
    expect(ctrl1.getRightQueueRemaining()).toBe(0);
    expect(ctrl1.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -10.4, -8.0, 45, -1).type).toBe(
      'NONE'
    );

    const s1StartHp = ctrl1.getFrontLeftBarrelHp();
    expect(s1StartHp).toBeGreaterThan(20);
    const s1Hit = ctrl1.tryLeftQueueBulletHit(ctrl1.leftLaneCenterX, -10.4, -8.0, 14, -1);
    expect(s1Hit.type).toBe('BARREL_HIT');
    const s1DamagedHp = ctrl1.getFrontLeftBarrelHp();
    expect(s1DamagedHp).toBeCloseTo(s1StartHp - 14, 3);
    for (let i = 0; i < 60; i++) {
      ctrl1.update(0.05, 2.0, 0, true);
    }
    expect(ctrl1.getFrontLeftBarrelHp()).toBeCloseTo(s1DamagedHp, 4);

    // Part 2: Even Stage 2 -> 3-Lane Mega-Vault (Left Armory | Center River | Right Mega-Vault)
    const split2 = generateSplitCausewayStage(2);
    expect(split2.splitCauseway!.laneCount).toBe(3);
    expect(split2.splitCauseway!.rightQueue).toBeDefined();
    expect(split2.splitCauseway!.rightQueue!.length).toBe(12);
    expect(split2.splitCauseway!.rightQueue![0].reward).toEqual({
      kind: 'GATE',
      operator: 'ADD',
      value: 15,
    });

    const ctrl2 = new SplitCausewayController();
    ctrl2.configure(split2.splitCauseway!, 0);
    expect(ctrl2.laneCount).toBe(3);
    expect(ctrl2.leftDividerX).toBeCloseTo(SPLIT_LEFT_DIVIDER_X, 3);
    expect(ctrl2.rightDividerX).toBeCloseTo(SPLIT_RIGHT_DIVIDER_X, 3);
    expect(ctrl2.leftLaneCenterX).toBeCloseTo(LEFT_LANE_CENTER_X, 3);

    const startHp = ctrl2.getFrontLeftBarrelHp();
    expect(startHp).toBeGreaterThan(20);
    const startRightHp = ctrl2.getFrontRightBarrelHp();
    expect(startRightHp).toBeGreaterThanOrEqual(450);

    const hit = ctrl2.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -10.4, -8.0, 14, -1);
    expect(hit.type).toBe('BARREL_HIT');
    const damagedHp = ctrl2.getFrontLeftBarrelHp();
    expect(damagedHp).toBeCloseTo(startHp - 14, 3);

    const rightHit = ctrl2.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -10.4, -8.0, 45, -1);
    expect(rightHit.type).toBe('BARREL_HIT');
    const damagedRightHp = ctrl2.getFrontRightBarrelHp();
    expect(damagedRightHp).toBeCloseTo(startRightHp - 45, 3);

    // Shift squad center for 3 full seconds while fighting Center-Channel enemies: neither side stack regenerates!
    for (let i = 0; i < 60; i++) {
      ctrl2.update(0.05, 0, 0, true);
    }
    expect(ctrl2.getFrontLeftBarrelHp()).toBeCloseTo(damagedHp, 4);
    expect(ctrl2.getFrontRightBarrelHp()).toBeCloseTo(damagedRightHp, 4);

    // Finish the Right Mega-Jackpot tire stack and verify it awards the +15 vault reward!
    const clearRight = ctrl2.tryRightQueueBulletHit(
      RIGHT_VAULT_CENTER_X,
      -10.4,
      -8.0,
      damagedRightHp + 10,
      -1
    );
    expect(clearRight.type).toBe('NODE_CLEARED');
    if (clearRight.type === 'NODE_CLEARED') {
      expect(clearRight.isRightMegaVault).toBe(true);
      expect(clearRight.reward).toEqual({ kind: 'GATE', operator: 'ADD', value: 15 });
    }
  });

  it('spawns Split Causeway enemies inside active 2-lane or 3-lane horde bounds and steers them toward squadX after clearing dividerTipZ', async () => {
    const {
      LEFT_LANE_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');
    const {
      BRIDGE_PLAYABLE_HALF_WIDTH,
      SPLIT_2LANE_DIVIDER_X,
      SPLIT_2LANE_HORDE_CENTER_X,
      SPLIT_LEFT_DIVIDER_X,
      SPLIT_RIGHT_DIVIDER_X,
    } = await import('../src/math/formationMath');

    // Part 1: Odd Stage 1 -> 2-Lane 62% wide right horde arena (-1.47 .. +6.12)
    const split1 = generateSplitCausewayStage(1);
    const ctrl1 = new SplitCausewayController();
    ctrl1.configure(split1.splitCauseway!, 0);
    expect(ctrl1.hordeMinX).toBeGreaterThan(SPLIT_2LANE_DIVIDER_X);
    expect(ctrl1.hordeMaxX).toBeLessThan(BRIDGE_PLAYABLE_HALF_WIDTH);
    expect(ctrl1.hordeCenterX).toBeCloseTo(SPLIT_2LANE_HORDE_CENTER_X, 3);

    let spawnedWideRight = 0;
    for (let i = 0; i < ctrl1.totalTroopers; i++) {
      expect(ctrl1.unitX[i]).toBeGreaterThan(SPLIT_2LANE_DIVIDER_X);
      expect(ctrl1.unitX[i]).toBeLessThan(BRIDGE_PLAYABLE_HALF_WIDTH);
      if (ctrl1.unitX[i] > SPLIT_RIGHT_DIVIDER_X) {
        spawnedWideRight++;
      }
    }
    expect(spawnedWideRight).toBeGreaterThan(0);

    const steeredLeftS1 = new Set<number>();
    for (let tick = 0; tick < 260; tick++) {
      ctrl1.update(0.05, ctrl1.leftLaneCenterX, 0, true);
      for (let i = 0; i < Math.min(30, ctrl1.totalTroopers); i++) {
        if (
          ctrl1.unitAlive[i] &&
          ctrl1.unitZ[i] > ctrl1.dividerTipZ &&
          ctrl1.unitZ[i] <= 4 &&
          ctrl1.unitX[i] < SPLIT_2LANE_DIVIDER_X - 0.1
        ) {
          steeredLeftS1.add(i);
        }
      }
    }
    expect(steeredLeftS1.size).toBeGreaterThanOrEqual(2);

    // Part 2: Even Stage 2 -> 3-Lane walled Center Channel (-2.04 .. +2.04)
    const split2 = generateSplitCausewayStage(2);
    const ctrl2 = new SplitCausewayController();
    ctrl2.configure(split2.splitCauseway!, 0);
    for (let i = 0; i < ctrl2.totalTroopers; i++) {
      expect(ctrl2.unitX[i]).toBeGreaterThan(SPLIT_LEFT_DIVIDER_X);
      expect(ctrl2.unitX[i]).toBeLessThan(SPLIT_RIGHT_DIVIDER_X);
    }

    const steeredLeftS2 = new Set<number>();
    for (let tick = 0; tick < 260; tick++) {
      ctrl2.update(0.05, LEFT_LANE_CENTER_X, 0, true);
      for (let i = 0; i < Math.min(30, ctrl2.totalTroopers); i++) {
        if (
          ctrl2.unitAlive[i] &&
          ctrl2.unitZ[i] > ctrl2.dividerTipZ &&
          ctrl2.unitZ[i] <= 4 &&
          ctrl2.unitX[i] < -1.8
        ) {
          steeredLeftS2.add(i);
        }
      }
    }
    expect(steeredLeftS2.size).toBeGreaterThanOrEqual(2);
  });

  it('supports up to 400-unit streaming WaveFormations with 512-stride piercing entityIds, zero enemy shooting, and Boss 75% HP escort phalanxes', async () => {
    const THREE = await import('three');
    const { BossEntity } = await import('../src/entities/BossEntity');
    const { EnemyProjectileSystem } = await import('../src/entities/EnemyProjectileSystem');

    // 1. 260-unit HORDE_TIDAL_WAVE fits cleanly with zero unit entityId collision across wave slots
    const waveA = new EnemyWaveSlot(0);
    const waveB = new EnemyWaveSlot(1);
    waveA.configure({
      z: -32,
      lane: 'CENTER',
      formation: 'HORDE_TIDAL_WAVE',
      count: 260,
      hpPerEnemy: 40,
      heavyCount: 30,
      shooterCount: 28,
      chargerCount: 6,
      speed: 3.4,
      coinPerKill: 6,
    });
    waveB.configure({
      z: -32,
      lane: 'CENTER',
      formation: 'PINCER_FLANK',
      count: 144,
      hpPerEnemy: 30,
      heavyCount: 16,
      shooterCount: 20,
      chargerCount: 4,
      speed: 3.4,
      coinPerKill: 6,
    });
    expect(waveA.aliveCount).toBe(260);
    expect(waveB.aliveCount).toBe(144);
    expect(waveA.formation).toBe('HORDE_TIDAL_WAVE');
    expect(waveB.formation).toBe('PINCER_FLANK');

    // Verify PINCER_FLANK places wing units across both outer flanks (<-2.2 and >+2.2)
    let leftWing = 0;
    let rightWing = 0;
    for (let i = 0; i < waveB.getConfiguredCount(); i++) {
      if (waveB.unitX[i] < -2.2) leftWing++;
      if (waveB.unitX[i] > 2.2) rightWing++;
      expect(waveB.unitIsShooter[i]).toBe(0);
    }
    expect(leftWing).toBeGreaterThanOrEqual(40);
    expect(rightWing).toBeGreaterThanOrEqual(40);

    // Verify 512-stride piercing entityId prevents double-hitting the same armored unit while piercing to the next unit
    const hitX = waveA.unitX[0];
    const hitZ = waveA.unitZ[0];
    const firstHit = waveA.tryBulletHit(hitX, hitZ, hitZ + 2, 10, -1);
    expect(firstHit).toBe(0);
    const firstUnitId = waveA.lastHitUnitEntityId;
    expect(firstUnitId).toBeGreaterThanOrEqual(waveA.entityId * WAVE_UNIT_ENTITY_STRIDE);
    expect(firstUnitId).toBeLessThan((waveA.entityId + 1) * WAVE_UNIT_ENTITY_STRIDE);
    const hitIdx = firstUnitId - waveA.entityId * WAVE_UNIT_ENTITY_STRIDE;
    const sameUnitHpBefore = waveA.unitHp[hitIdx];
    waveA.tryBulletHit(hitX, hitZ, hitZ + 0.1, 10, firstUnitId);
    expect(waveA.unitHp[hitIdx]).toBe(sameUnitHpBefore);

    // Verify ZERO bolts are fired even if a legacy caller passes FIRING_SQUAD & shooterCount > 0
    const scene = new THREE.Scene();
    const proj = new EnemyProjectileSystem(scene);
    const firingWave = new EnemyWaveSlot(2);
    firingWave.configure({
      z: -34,
      lane: 'CENTER',
      formation: 'FIRING_SQUAD',
      count: 72,
      hpPerEnemy: 30,
      heavyCount: 12,
      shooterCount: 24,
      chargerCount: 4,
      speed: 3.2,
      coinPerKill: 6,
    });
    let totalBoltsFired = 0;
    for (let step = 0; step < 35; step++) {
      proj.beginTelegraphs();
      firingWave.update(0.05, 0, 0, null, proj, 1.0, 2);
      proj.finishTelegraphs();
      if (firingWave.lastStepFiredBolt) totalBoltsFired++;
      proj.update(0.05, 4.9, 0, 20);
    }
    expect(totalBoltsFired).toBe(0);
    expect(proj.activeBoltCount).toBe(0);

    // 2. Boss 75% HP triggers >= 12-unit Escort Phalanx even on NORMAL difficulty (tempoMult = 1.0)
    const boss = new BossEntity(scene);
    boss.configure(CAMPAIGN_STAGES[0].boss, 100);
    boss.update(2.65, true, 0, -100, 25, 1.0);
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.28, 1.0, -1);
    boss.update(0.05, true, 0, -100, 25, 1.0);
    expect(boss.isEnraged).toBe(false);
    expect(boss.lastStepSummonEscorts).toBe(true);
    expect(boss.lastStepEscortCount).toBeGreaterThanOrEqual(12);
  });

  it('deploys Normal waves as long streaming grunt rivers (48 -> 340+ grunts) with zero shots, heavies, or chargers', async () => {
    const THREE = await import('three');
    const { applyDifficultyToStage } = await import('../src/core/StageData');
    const { EnemyProjectileSystem } = await import('../src/entities/EnemyProjectileSystem');

    const normStage = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL');
    const openerDef = normStage.enemyWaves[0];
    const finaleDef = normStage.enemyWaves[normStage.enemyWaves.length - 1];

    const opener = new EnemyWaveSlot(3);
    opener.configure(openerDef);
    const finale = new EnemyWaveSlot(4);
    finale.configure(finaleDef);

    expect(opener.aliveCount).toBe(openerDef.count);
    expect(opener.aliveCount).toBeGreaterThanOrEqual(24);
    expect(finale.aliveCount).toBe(finaleDef.count);
    expect(finale.aliveCount).toBeGreaterThanOrEqual(260);
    expect(finale.aliveCount).toBeLessThanOrEqual(400);

    // Measure longitudinal depth along Z: waves stretch into long streaming rivers rather than short wide blocks!
    let openMinZ = Infinity;
    let openMaxZ = -Infinity;
    for (let i = 0; i < opener.getConfiguredCount(); i++) {
      if (opener.unitZ[i] < openMinZ) openMinZ = opener.unitZ[i];
      if (opener.unitZ[i] > openMaxZ) openMaxZ = opener.unitZ[i];
      expect(opener.unitIsHeavy[i]).toBe(0);
      expect(opener.unitIsShooter[i]).toBe(0);
      expect(opener.unitIsCharger[i]).toBe(0);
    }

    let finMinZ = Infinity;
    let finMaxZ = -Infinity;
    let finHeavyCount = 0;
    for (let i = 0; i < finale.getConfiguredCount(); i++) {
      if (finale.unitZ[i] < finMinZ) finMinZ = finale.unitZ[i];
      if (finale.unitZ[i] > finMaxZ) finMaxZ = finale.unitZ[i];
      if (finale.unitIsHeavy[i] === 1) finHeavyCount++;
      expect(finale.unitIsShooter[i]).toBe(0);
      expect(finale.unitIsCharger[i]).toBe(0);
    }
    expect(finHeavyCount).toBeGreaterThan(0);

    const openerSpan = openMaxZ - openMinZ;
    const finaleSpan = finMaxZ - finMinZ;
    expect(openerSpan).toBeGreaterThanOrEqual(12.0);
    expect(finaleSpan).toBeGreaterThanOrEqual(65.0);
    expect(finaleSpan).toBeGreaterThan(openerSpan * 2.0);

    // Verify Normal finale wave fires ZERO bolts and triggers ZERO charger rushes during active engagement
    const scene = new THREE.Scene();
    const proj = new EnemyProjectileSystem(scene);
    const squadZ = finale.z + 24;
    let firedAny = false;
    let chargedAny = false;
    for (let step = 0; step < 50; step++) {
      proj.beginTelegraphs();
      finale.update(0.05, 0, squadZ, null, proj, 1.0, 0);
      proj.finishTelegraphs();
      if (finale.lastStepFiredBolt) firedAny = true;
      if (finale.lastStepStartedCharge) chargedAny = true;
      proj.update(0.05, 0, squadZ, 20);
    }
    expect(firedAny).toBe(false);
    expect(chargedAny).toBe(false);
    expect(proj.activeBoltCount).toBe(0);

    // Verify 512-stride piercing entityId remains collision-free even on 340+ unit waves
    const hitX = finale.unitX[0];
    const hitZ = finale.unitZ[0];
    const hitResult = finale.tryBulletHit(hitX, hitZ, hitZ + 2, 1, -1);
    expect(hitResult).toBeGreaterThanOrEqual(0);
    expect(finale.lastHitUnitEntityId).toBeGreaterThanOrEqual(finale.entityId * WAVE_UNIT_ENTITY_STRIDE);
    expect(finale.lastHitUnitEntityId).toBeLessThan((finale.entityId + 1) * WAVE_UNIT_ENTITY_STRIDE);
  });

  it('tracks BulletPool.isExplosive and EnemyWave archetypes, Golden Runners, ±7% scales, and explosive barrels', () => {
    const pool = new BulletPool(6);
    const b0 = pool.spawn(0, 1, -5, 0, -30, 5, 1, 1, 1, 2, 0xffffff, 1);
    const b1 = pool.spawn(1, 1, -5, 0, -30, 5, 1, 1, 1, 2, 0xffffff, 0);
    expect(pool.isExplosive[b0]).toBe(1);
    expect(pool.isExplosive[b1]).toBe(0);
    pool.deactivate(b0);
    expect(pool.isExplosive[0]).toBe(0);

    const wave = new EnemyWaveSlot(2);
    wave.configure({
      z: -120,
      lane: 'CENTER',
      count: 64,
      hpPerEnemy: 10,
      speed: 2.5,
      heavyCount: 0,
      goldenRunners: 2,
      explosiveBarrels: 2,
      coinPerKill: 4,
    });

    const archetypesSeen = new Set<number>();
    const palettesSeen = new Set<number>();
    let goldenCount = 0;
    let minRegScale = Infinity;
    let maxRegScale = -Infinity;

    for (let i = 0; i < wave.getConfiguredCount(); i++) {
      archetypesSeen.add(wave.unitArchetype[i]);
      palettesSeen.add(wave.unitPalette[i]);
      if (wave.unitIsGolden[i] === 1) {
        goldenCount++;
        expect(wave.unitPalette[i]).toBe(4);
        expect(wave.unitCoins[i]).toBe(32);
        expect(wave.unitMaxHp[i]).toBe(24);
      } else {
        if (wave.unitScale[i] < minRegScale) minRegScale = wave.unitScale[i];
        if (wave.unitScale[i] > maxRegScale) maxRegScale = wave.unitScale[i];
      }
    }

    expect(archetypesSeen.size).toBe(3);
    expect(palettesSeen.size).toBeGreaterThanOrEqual(4);
    expect(goldenCount).toBe(2);
    expect(minRegScale).toBeCloseTo(0.93, 2);
    expect(maxRegScale).toBeCloseTo(1.07, 2);
    expect(wave.barrelCount).toBe(2);
    expect(wave.barrelAlive[0]).toBe(1);

    const bx = wave.barrelX[0];
    const bz = wave.barrelZ[0];
    const boomRes = wave.tryBarrelBulletHit(bx, bz, bz + 2, wave.barrelMaxHp[0] + 10, -1);
    expect(boomRes).toBe('DETONATED');
    expect(wave.barrelAlive[0]).toBe(0);
    expect(wave.lastKillCount).toBeGreaterThan(0);
    expect(wave.aliveCount).toBeLessThan(64);
  });

  it('keeps Stage 10 Nightmare Boss TTK winnable and anchors Boss cleanly inside bastion pad bounds', async () => {
    const THREE = await import('three');
    const { BossEntity } = await import('../src/entities/BossEntity');
    const { BridgeEnvironment } = await import('../src/rendering/BridgeEnvironment');
    const { applyDifficultyToStage } = await import('../src/core/StageData');
    const { computeSquadVolleyPlan, WEAPON_SPECS } = await import('../src/math/weaponMath');
    const { getBulletPowerMultiplier, getFireRateMultiplier } = await import('../src/math/progressionMath');

    const nm10 = applyDifficultyToStage(CAMPAIGN_STAGES[9], 'NIGHTMARE');
    const rateMult = getFireRateMultiplier(16);
    const powerMult = getBulletPowerMultiplier(16);
    const plan = computeSquadVolleyPlan(60, 5, rateMult, powerMult);
    const bossArmor = WEAPON_SPECS[5].bossArmorFactor;
    const rawDps =
      ((plan.activeEmitters * plan.projectilesPerEmitter * plan.damagePerProjectile) /
        plan.intervalSeconds) *
      bossArmor;

    // Even factoring 2.6s of Sovereign Titan Enrage Aegis shield (45% damage absorption), 60-squad Lv5 + Lv16 stats clears cleanly < 36s at v9.4.0 weighty pace
    const timeTo50Pct = (nm10.boss.maxHp * 0.5) / rawDps;
    const remainingHpAfterAegis = Math.max(0, nm10.boss.maxHp * 0.5 - rawDps * 0.55 * 2.6);
    const timeToKill = timeTo50Pct + 2.6 + remainingHpAfterAegis / (rawDps * 1.18);
    expect(timeToKill).toBeLessThanOrEqual(36);

    const prevDoc = (globalThis as { document?: unknown }).document;
    const makeFakeCtx = (): unknown =>
      new Proxy(
        {
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
          createLinearGradient: () => ({ addColorStop: () => {} }),
          createRadialGradient: () => ({ addColorStop: () => {} }),
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop as keyof typeof target];
            return () => {};
          },
        }
      );
    (globalThis as { document: unknown }).document = {
      createElement: () => ({
        width: 512,
        height: 512,
        getContext: () => makeFakeCtx(),
      }),
    };
    try {
      const scene = new THREE.Scene();
      const env = new BridgeEnvironment();
      const boss = new BossEntity(scene);
      const bossTrackEnd = 780;
      env.configureBossPlatformZ(-bossTrackEnd, true);
      boss.configure(nm10.boss, bossTrackEnd);

      // Bastion deck spans [+2..-26] relative to bossPlatform.position.z
      const platform = env.root.children.find((c) => c.position.z < -700);
      expect(platform).toBeDefined();
      const padFrontZ = platform!.position.z + 2;
      const padBackZ = platform!.position.z - 26;
      expect(boss.z).toBeLessThan(padFrontZ - 15);
      expect(boss.z).toBeGreaterThan(padBackZ + 2);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });

  it('uses continuous lateral check in TireWeaponStack.checkCoreLaneCrash and enforces 0.09m straddle divider checks across 2-lane and 3-lane Split', async () => {
    await withFakeCanvasDom(async () => {
      const { TireWeaponStackSlot } = await import('../src/entities/TireWeaponStack');
      const { SplitCausewayController } = await import('../src/entities/SplitCausewayController');
      const {
        SPLIT_2LANE_DIVIDER_X,
        SPLIT_LEFT_DIVIDER_X,
        SPLIT_RIGHT_DIVIDER_X,
      } = await import('../src/math/formationMath');

      const stack = new TireWeaponStackSlot(0);
      stack.configure({ z: -50, lane: 'CENTER', breakCount: 100, coinReward: 25 });
      expect(stack.checkCoreLaneCrash(1.5, -50)).toBe(true);
      expect(stack.checkCoreLaneCrash(2.2, -50)).toBe(false);
      expect(stack.checkCoreLaneCrash(0, -50.25)).toBe(false);

      // 2-Lane Stage 1: single thin divider at SPLIT_2LANE_DIVIDER_X (-1.47m), 0.09m dead-zone
      const ctrl = new SplitCausewayController();
      const split1 = generateSplitCausewayStage(1);
      ctrl.configure(split1.splitCauseway!, 0);
      const behindTipZ = ctrl.dividerTipZ - 8;
      const aheadTipZ = ctrl.dividerTipZ + 1.0;

      expect(
        ctrl.checkDividerWallBlock(SPLIT_2LANE_DIVIDER_X, behindTipZ, SPLIT_2LANE_DIVIDER_X)
      ).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_2LANE_DIVIDER_X - 0.08,
          behindTipZ,
          SPLIT_2LANE_DIVIDER_X - 0.08
        )
      ).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_2LANE_DIVIDER_X + 0.08,
          behindTipZ,
          SPLIT_2LANE_DIVIDER_X + 0.08
        )
      ).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_2LANE_DIVIDER_X - 0.11,
          behindTipZ,
          SPLIT_2LANE_DIVIDER_X - 0.11
        )
      ).toBeNull();
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_2LANE_DIVIDER_X + 0.11,
          behindTipZ,
          SPLIT_2LANE_DIVIDER_X + 0.11
        )
      ).toBeNull();
      // Old 3-lane divider coordinates are completely open on 2-lane stages
      expect(
        ctrl.checkDividerWallBlock(SPLIT_LEFT_DIVIDER_X, behindTipZ, SPLIT_LEFT_DIVIDER_X)
      ).toBeNull();
      expect(
        ctrl.checkDividerWallBlock(SPLIT_RIGHT_DIVIDER_X, behindTipZ, SPLIT_RIGHT_DIVIDER_X)
      ).toBeNull();
      // Crossing shot across -1.47m wall is blocked
      expect(
        ctrl.checkDividerWallBlock(SPLIT_2LANE_DIVIDER_X - 0.4, behindTipZ, 1.2)
      ).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
      expect(ctrl.checkDividerWallBlock(SPLIT_2LANE_DIVIDER_X, aheadTipZ, 0.8)).toBeNull();

      expect(ctrl.isBulletBlockedFromHorde(SPLIT_2LANE_DIVIDER_X - 0.11, behindTipZ)).toBe(true);
      expect(ctrl.isBulletBlockedFromHorde(SPLIT_2LANE_DIVIDER_X + 0.08, behindTipZ)).toBe(true);
      expect(ctrl.isBulletBlockedFromHorde(SPLIT_2LANE_DIVIDER_X + 0.11, behindTipZ)).toBe(false);
      expect(ctrl.isBulletBlockedFromHorde(4.5, behindTipZ)).toBe(false);
      expect(ctrl.isBulletBlockedFromHorde(-4.0, aheadTipZ)).toBe(false);

      // 3-Lane Stage 2: dual thin dividers at ±2.04m, 0.09m dead-zone
      const split2 = generateSplitCausewayStage(2);
      ctrl.configure(split2.splitCauseway!, 0);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_LEFT_DIVIDER_X - 0.08,
          behindTipZ,
          SPLIT_LEFT_DIVIDER_X - 0.08
        )
      ).toBeCloseTo(SPLIT_LEFT_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_LEFT_DIVIDER_X + 0.08,
          behindTipZ,
          SPLIT_LEFT_DIVIDER_X + 0.08
        )
      ).toBeCloseTo(SPLIT_LEFT_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_LEFT_DIVIDER_X - 0.11,
          behindTipZ,
          SPLIT_LEFT_DIVIDER_X - 0.11
        )
      ).toBeNull();
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_LEFT_DIVIDER_X + 0.11,
          behindTipZ,
          SPLIT_LEFT_DIVIDER_X + 0.11
        )
      ).toBeNull();
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_RIGHT_DIVIDER_X - 0.08,
          behindTipZ,
          SPLIT_RIGHT_DIVIDER_X - 0.08
        )
      ).toBeCloseTo(SPLIT_RIGHT_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_RIGHT_DIVIDER_X + 0.08,
          behindTipZ,
          SPLIT_RIGHT_DIVIDER_X + 0.08
        )
      ).toBeCloseTo(SPLIT_RIGHT_DIVIDER_X, 3);
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_RIGHT_DIVIDER_X - 0.11,
          behindTipZ,
          SPLIT_RIGHT_DIVIDER_X - 0.11
        )
      ).toBeNull();
      expect(
        ctrl.checkDividerWallBlock(
          SPLIT_RIGHT_DIVIDER_X + 0.11,
          behindTipZ,
          SPLIT_RIGHT_DIVIDER_X + 0.11
        )
      ).toBeNull();
      expect(ctrl.checkDividerWallBlock(0.2, behindTipZ, 0.2)).toBeNull();
      expect(ctrl.checkDividerWallBlock(SPLIT_LEFT_DIVIDER_X, aheadTipZ, 0.8)).toBeNull();
      expect(ctrl.checkDividerWallBlock(SPLIT_RIGHT_DIVIDER_X, aheadTipZ, 0.8)).toBeNull();

      expect(ctrl.isBulletBlockedFromHorde(SPLIT_LEFT_DIVIDER_X + 0.08, behindTipZ)).toBe(true);
      expect(ctrl.isBulletBlockedFromHorde(SPLIT_LEFT_DIVIDER_X + 0.11, behindTipZ)).toBe(false);
      expect(ctrl.isBulletBlockedFromHorde(SPLIT_RIGHT_DIVIDER_X - 0.08, behindTipZ)).toBe(true);
      expect(ctrl.isBulletBlockedFromHorde(SPLIT_RIGHT_DIVIDER_X - 0.11, behindTipZ)).toBe(false);
      expect(ctrl.isBulletBlockedFromHorde(4.08, behindTipZ)).toBe(true);
      expect(ctrl.isBulletBlockedFromHorde(4.08, aheadTipZ)).toBe(false);
    });
  });

  it('persists SaveManager.updateDeferred() deltas on flush() cleanly', async () => {
    const memStore = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const mockWindow = {
      localStorage: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, v);
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
      },
      addEventListener: () => {},
    };
    (globalThis as { window: unknown }).window = mockWindow;
    try {
      const { SaveManager, SAVE_STORAGE_KEY } = await import('../src/core/SaveManager');
      const mgr = new SaveManager();
      mgr.updateDeferred((draft) => {
        draft.coins += 250;
      });
      // Not flushed yet before explicit flush()
      expect(memStore.has(SAVE_STORAGE_KEY)).toBe(false);
      mgr.flush();
      const parsed = JSON.parse(memStore.get(SAVE_STORAGE_KEY) ?? '{}');
      expect(parsed.coins).toBe(250);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('alternates 2-lane and 3-lane Split Causeway definitions across Dedicated Split, Campaign, Endless, and applyDifficultyToStage', () => {
    // Dedicated Split: S1,S3 -> 2-lane (empty rightQueue); S2,S4 -> 3-lane (12-node rightQueue)
    for (const sNum of [1, 2, 3, 4] as const) {
      const st = generateSplitCausewayStage(sNum);
      const expectedLanes = sNum % 2 === 1 ? 2 : 3;
      expect(st.boardLayout).toBe('SPLIT_CAUSEWAY');
      expect(st.splitCauseway!.laneCount).toBe(expectedLanes);
      expect(st.splitCauseway!.leftQueue.length).toBe(28);
      expect((st.splitCauseway!.rightQueue ?? []).length).toBe(expectedLanes === 2 ? 0 : 12);
    }
    // Non-finite / non-positive sanitization falls back safely to Stage 1 (2-lane)
    const fallbackSplit = generateSplitCausewayStage(Number.NaN);
    expect(fallbackSplit.stageNumber).toBe(1);
    expect(fallbackSplit.splitCauseway!.laneCount).toBe(2);
    expect((fallbackSplit.splitCauseway!.rightQueue ?? []).length).toBe(0);

    // Campaign Split stages (even stages 2, 4, 6, 8, 10) alternate by splitOrdinal = Math.ceil(stageNumber / 2)
    const campaignParity: ReadonlyArray<readonly [number, 2 | 3]> = [
      [1, 2], // Stage 2 (ordinal 1)
      [3, 3], // Stage 4 (ordinal 2)
      [5, 2], // Stage 6 (ordinal 3)
      [7, 3], // Stage 8 (ordinal 4)
      [9, 2], // Stage 10 (ordinal 5)
    ];
    for (const [idx, expectedLanes] of campaignParity) {
      const sc = CAMPAIGN_STAGES[idx].splitCauseway!;
      expect(sc.laneCount).toBe(expectedLanes);
      expect((sc.rightQueue ?? []).length).toBe(expectedLanes === 2 ? 0 : 12);
    }

    // Endless Split waves (even waves W2, W4, W6, W8) alternate by splitOrdinal; odd waves stay Standard
    expect(generateEndlessWaveStage(1).splitCauseway).toBeUndefined();
    expect(generateEndlessWaveStage(3).splitCauseway).toBeUndefined();
    expect(generateEndlessWaveStage(Number.NaN).stageNumber).toBe(1);
    for (const [wave, expectedLanes] of [
      [2, 2],
      [4, 3],
      [6, 2],
      [8, 3],
    ] as const) {
      const ew = generateEndlessWaveStage(wave);
      expect(ew.boardLayout).toBe('SPLIT_CAUSEWAY');
      expect(ew.splitCauseway!.laneCount).toBe(expectedLanes);
      expect((ew.splitCauseway!.rightQueue ?? []).length).toBe(expectedLanes === 2 ? 0 : 12);
    }

    // applyDifficultyToStage preserves laneCount and empty rightQueue on 2-lane across all difficulties
    const base2 = generateSplitCausewayStage(1);
    const base3 = generateSplitCausewayStage(2);
    for (const diff of ['NORMAL', 'HARD', 'NIGHTMARE'] as const) {
      const scaled2 = applyDifficultyToStage(base2, diff);
      expect(scaled2.splitCauseway!.laneCount).toBe(2);
      expect(scaled2.splitCauseway!.rightQueue).toEqual([]);

      const scaled3 = applyDifficultyToStage(base3, diff);
      expect(scaled3.splitCauseway!.laneCount).toBe(3);
      expect(scaled3.splitCauseway!.rightQueue!.length).toBe(12);
      expect(scaled3.splitCauseway!.rightQueue![0].barrelHp).toBeGreaterThanOrEqual(320);
    }
  });

  it('enforces 2-lane vs 3-lane SplitCausewayController straddle bullet hits, wide horde hits, barrel placement, and golden weave bounds', async () => {
    const { SplitCausewayController } = await import('../src/entities/SplitCausewayController');
    const {
      BRIDGE_PLAYABLE_HALF_WIDTH,
      SPLIT_2LANE_DIVIDER_X,
      SPLIT_2LANE_HORDE_CENTER_X,
      SPLIT_2LANE_LEFT_CENTER_X,
      SPLIT_LEFT_DIVIDER_X,
      SPLIT_RIGHT_DIVIDER_X,
    } = await import('../src/math/formationMath');

    const ctrl = new SplitCausewayController();
    ctrl.configure(generateSplitCausewayStage(1).splitCauseway!, 0);

    expect(ctrl.laneCount).toBe(2);
    expect(ctrl.leftDividerX).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 3);
    expect(ctrl.rightDividerX).toBeNull();
    expect(ctrl.leftLaneCenterX).toBeCloseTo(SPLIT_2LANE_LEFT_CENTER_X, 3);
    expect(ctrl.hordeCenterX).toBeCloseTo(SPLIT_2LANE_HORDE_CENTER_X, 3);
    expect(ctrl.hordeMinX).toBeGreaterThan(SPLIT_2LANE_DIVIDER_X);
    expect(ctrl.hordeMaxX).toBeLessThan(BRIDGE_PLAYABLE_HALF_WIDTH);
    expect(ctrl.getFrontBarrelPosition()!.x).toBeCloseTo(SPLIT_2LANE_LEFT_CENTER_X, 3);

    // Straddle left stack hit right outside 0.09m dead-zone (-1.47 - 0.11 = -1.58) succeeds; inside dead-zone (-1.55) misses
    expect(
      ctrl.tryLeftQueueBulletHit(SPLIT_2LANE_DIVIDER_X - 0.11, -10.4, -8.0, 5, -1).type
    ).toBe('BARREL_HIT');
    expect(
      ctrl.tryLeftQueueBulletHit(SPLIT_2LANE_DIVIDER_X - 0.08, -10.4, -8.0, 5, -1).type
    ).toBe('NONE');
    expect(
      ctrl.tryLeftQueueBulletHit(SPLIT_2LANE_DIVIDER_X + 0.11, -10.4, -8.0, 5, -1).type
    ).toBe('NONE');

    // Wide 62% horde hit well past legacy +2.04 wall succeeds; inside 0.09m dead-zone misses
    const targetZ = ctrl.dividerTipZ - 12;
    ctrl.unitAlive[0] = 1;
    ctrl.unitX[0] = 4.5;
    ctrl.unitZ[0] = targetZ;
    const wideHit = ctrl.tryRightArmyBulletHit(4.5, targetZ - 1, targetZ + 1, 5, -1);
    expect(wideHit.status === 'HIT' || wideHit.status === 'KILL').toBe(true);

    ctrl.unitAlive[1] = 1;
    ctrl.unitX[1] = SPLIT_2LANE_DIVIDER_X + 0.08;
    ctrl.unitZ[1] = targetZ;
    expect(
      ctrl.tryRightArmyBulletHit(
        SPLIT_2LANE_DIVIDER_X + 0.08,
        targetZ - 1,
        targetZ + 1,
        5,
        -1
      ).status
    ).toBe('MISS');

    // All spawned barrels sit inside active 2-lane horde arena (-1.47 .. +6.12)
    expect(ctrl.barrelCount).toBeGreaterThan(0);
    for (let b = 0; b < ctrl.barrelCount; b++) {
      expect(ctrl.barrelX[b]).toBeGreaterThan(SPLIT_2LANE_DIVIDER_X);
      expect(ctrl.barrelX[b]).toBeLessThan(BRIDGE_PLAYABLE_HALF_WIDTH);
    }

    // Golden runners weaving behind dividerTipZ remain strictly inside 2-lane bounds on S1
    for (let t = 0; t < 40; t++) {
      ctrl.update(0.05, 0, 0, true);
    }
    let goldenCheckedS1 = 0;
    for (let i = 0; i < ctrl.totalTroopers; i++) {
      if (ctrl.unitAlive[i] && ctrl.unitIsGolden[i] === 1 && ctrl.unitZ[i] < ctrl.dividerTipZ) {
        expect(ctrl.unitX[i]).toBeGreaterThan(SPLIT_2LANE_DIVIDER_X);
        expect(ctrl.unitX[i]).toBeLessThan(BRIDGE_PLAYABLE_HALF_WIDTH);
        goldenCheckedS1++;
      }
    }
    expect(goldenCheckedS1).toBeGreaterThan(0);

    // Golden runners weaving behind dividerTipZ remain strictly inside 3-lane center bounds on S2
    ctrl.configure(generateSplitCausewayStage(2).splitCauseway!, 0);
    for (let t = 0; t < 40; t++) {
      ctrl.update(0.05, 0, 0, true);
    }
    let goldenCheckedS2 = 0;
    for (let i = 0; i < ctrl.totalTroopers; i++) {
      if (ctrl.unitAlive[i] && ctrl.unitIsGolden[i] === 1 && ctrl.unitZ[i] < ctrl.dividerTipZ) {
        expect(ctrl.unitX[i]).toBeGreaterThan(SPLIT_LEFT_DIVIDER_X);
        expect(ctrl.unitX[i]).toBeLessThan(SPLIT_RIGHT_DIVIDER_X);
        goldenCheckedS2++;
      }
    }
    expect(goldenCheckedS2).toBeGreaterThan(0);
  });

  it('prevents phantom backline Split deaths, halts chase past squadZ + 0.35, despawns past squadZ + 12, and completes siege cleanly', async () => {
    const { SplitCausewayController } = await import('../src/entities/SplitCausewayController');

    const minimalDef: SplitCausewayDefinition = {
      laneCount: 2,
      siegeColumnSpan: 80,
      marchSpeed: 4.5,
      dividerStartZ: 7.4,
      dividerLength: 108,
      leftQueue: [{ barrelHp: 50, reward: { kind: 'GATE', operator: 'ADD', value: 2 } }],
      rightQueue: [],
      rightEchelons: [
        {
          startZ: 12,
          rows: 1,
          cols: 2,
          rank: 1,
          hpPerUnit: 20,
          speed: 4.5,
          coinPerKill: 4,
        },
      ],
      goliathSpawns: [],
    };

    const ctrl = new SplitCausewayController();
    ctrl.configure(minimalDef, 0);
    expect(ctrl.totalTroopers).toBe(2);
    expect(ctrl.rightAliveCount).toBe(2);

    // 1. Cleanly dodged trooper past old squadZ + 1.35 breach line causes ZERO phantom casualties
    ctrl.unitX[0] = 4.0;
    ctrl.unitZ[0] = 2.5;
    ctrl.unitX[1] = 4.5;
    ctrl.unitZ[1] = -10.0;
    expect(ctrl.resolveSquadCollision(-3.8, 0, 10)).toBeNull();
    expect(ctrl.unitAlive[0]).toBe(1);
    expect(ctrl.rightAliveCount).toBe(2);

    // 2. Real physical overlap still inflicts casualties and removes colliding trooper
    ctrl.unitX[1] = -3.8;
    ctrl.unitZ[1] = 0.0;
    const clash = ctrl.resolveSquadCollision(-3.8, 0, 10);
    expect(clash).not.toBeNull();
    expect(clash!.playerLosses).toBeGreaterThan(0);
    expect(ctrl.unitAlive[1]).toBe(0);
    expect(ctrl.rightAliveCount).toBe(1);

    // 3. Bypassed trooper past squadZ + 0.35 halts lateral chase, is excluded from threat queries, and marches straight +Z
    ctrl.unitX[0] = 3.5;
    ctrl.unitZ[0] = 0.5;
    for (let t = 0; t < 4; t++) {
      ctrl.update(0.2, -3.8, 0, true);
    }
    expect(Math.abs(ctrl.unitX[0] - 3.5)).toBeLessThan(1e-4);
    expect(ctrl.unitZ[0]).toBeGreaterThan(2.0);
    expect(ctrl.getClosestRightTarget(24)).toBeNull();
    expect(ctrl.getPostDividerChaserCount()).toBe(0);

    // 4. Trooper exits past squadZ + 12 -> despawns cleanly and completes siege without deadlock
    for (let t = 0; t < 40; t++) {
      ctrl.update(0.1, -3.8, 0, true);
    }
    expect(ctrl.unitAlive[0]).toBe(0);
    expect(ctrl.rightAliveCount).toBe(0);
    expect(ctrl.isSiegeComplete()).toBe(true);
  });

  it('allows snappy 0.10s follow-up firing onto the next stack in both Left Quick-Build and 3-Lane Right Mega-Vault queues', async () => {
    const {
      LEFT_LANE_CENTER_X,
      RIGHT_VAULT_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');

    const ctrl = new SplitCausewayController();
    ctrl.configure(generateSplitCausewayStage(2).splitCauseway!, 0);

    // Left Quick-Build queue
    const leftClear = ctrl.tryLeftQueueBulletHit(
      LEFT_LANE_CENTER_X,
      -10.4,
      -8.0,
      ctrl.getFrontLeftBarrelHp() + 10,
      -1
    );
    expect(leftClear.type).toBe('NODE_CLEARED');
    const nextLeftHp = ctrl.getFrontLeftBarrelHp();
    expect(nextLeftHp).toBeGreaterThan(20);

    // Same-frame and 0.05s (< 0.10s) follow-up shots are blocked
    expect(ctrl.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -22, -7, 15, -1).type).toBe('NONE');
    ctrl.update(0.05, LEFT_LANE_CENTER_X, 0, false);
    expect(ctrl.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -22, -7, 15, -1).type).toBe('NONE');

    // At t = 0.11s (> 0.10s), front-bay bullet segment immediately damages the next stack!
    ctrl.update(0.06, LEFT_LANE_CENTER_X, 0, false);
    const leftFollowUp = ctrl.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -10.4, -8.0, 15, -1);
    expect(leftFollowUp.type).toBe('BARREL_HIT');
    expect(ctrl.getFrontLeftBarrelHp()).toBeCloseTo(nextLeftHp - 15, 3);

    // Right Mega-Vault queue
    const rightClear = ctrl.tryRightQueueBulletHit(
      RIGHT_VAULT_CENTER_X,
      -10.4,
      -8.0,
      ctrl.getFrontRightBarrelHp() + 10,
      -1
    );
    expect(rightClear.type).toBe('NODE_CLEARED');
    const nextRightHp = ctrl.getFrontRightBarrelHp();
    expect(nextRightHp).toBeGreaterThan(400);

    expect(ctrl.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -22, -7, 40, -1).type).toBe('NONE');
    ctrl.update(0.05, RIGHT_VAULT_CENTER_X, 0, false);
    expect(ctrl.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -22, -7, 40, -1).type).toBe('NONE');

    ctrl.update(0.06, RIGHT_VAULT_CENTER_X, 0, false);
    const rightFollowUp = ctrl.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -10.4, -8.0, 40, -1);
    expect(rightFollowUp.type).toBe('BARREL_HIT');
    expect(ctrl.getFrontRightBarrelHp()).toBeCloseTo(nextRightHp - 40, 3);
  });

  it('slides physical Split rewards down-lane, triggers generous pickup claim, expires untouched after 3.0s, recycles pool overflow, and clears on reset', async () => {
    await withFakeCanvasDom(async () => {
      const {
        RIGHT_VAULT_CENTER_X,
        SplitCausewayController,
      } = await import('../src/entities/SplitCausewayController');
      type SplitSlidePickupClaim = import('../src/entities/SplitCausewayController').SplitSlidePickupClaim;

      const ctrl = new SplitCausewayController();
      const split1 = generateSplitCausewayStage(1);
      ctrl.configure(split1.splitCauseway!, 0);

      const claimed: SplitSlidePickupClaim[] = [];
      ctrl.spawnSlideOutReward(
        ctrl.leftLaneCenterX,
        -10.8,
        { kind: 'GATE', operator: 'ADD', value: 2 },
        false
      );
      expect(ctrl.activeSlidePickupCount).toBe(1);

      // Slide 2.0s (10.8m at 5.6 m/s -> arrives in 1.93s) while squad is far away on the right -> arrives without claiming
      for (let i = 0; i < 20; i++) {
        ctrl.updateSlidePickups(0.1, 3.5, 0, 1.0, (c) => claimed.push(c));
      }
      expect(claimed).toHaveLength(0);
      expect(ctrl.activeSlidePickupCount).toBe(1);

      // Step into generous pickup zone (|dx| = 2.40 <= squadHalfW(1.0) + 1.45 = 2.45) -> claimed immediately
      ctrl.updateSlidePickups(0.05, ctrl.leftLaneCenterX + 2.4, 0, 1.0, (c) => claimed.push(c));
      expect(claimed).toHaveLength(1);
      expect(claimed[0].reward).toEqual({ kind: 'GATE', operator: 'ADD', value: 2 });
      expect(claimed[0].isRightMegaVault).toBe(false);
      expect(ctrl.activeSlidePickupCount).toBe(0);

      // Untouched WEAPON and COINS pickups (-9.0m @ 5.6 m/s = 1.61s travel) stay alive at 3.6s (2.0s linger) and expire cleanly past 3.0s linger
      ctrl.spawnSlideOutReward(ctrl.leftLaneCenterX, -9.0, { kind: 'WEAPON', weaponTier: 3 }, false);
      ctrl.spawnSlideOutReward(RIGHT_VAULT_CENTER_X, -9.0, { kind: 'COINS', coins: 250 }, true);
      expect(ctrl.activeSlidePickupCount).toBe(2);

      for (let i = 0; i < 36; i++) {
        ctrl.updateSlidePickups(0.1, 0, 0, 0.5, (c) => claimed.push(c));
      }
      expect(ctrl.activeSlidePickupCount).toBe(2);
      expect(claimed).toHaveLength(1);

      for (let i = 0; i < 15; i++) {
        ctrl.updateSlidePickups(0.1, 0, 0, 0.5, (c) => claimed.push(c));
      }
      expect(ctrl.activeSlidePickupCount).toBe(0);
      expect(claimed).toHaveLength(1);

      // Pool overflow (>12 simultaneous pickups) recycles oldest cleanly without exceeding capacity 12
      for (let k = 0; k < 15; k++) {
        ctrl.spawnSlideOutReward(ctrl.leftLaneCenterX, -8.8, { kind: 'COINS', coins: 10 + k }, false);
        ctrl.updateSlidePickups(0.01, 4.0, 0, 0.5, (c) => claimed.push(c));
      }
      expect(ctrl.activeSlidePickupCount).toBe(12);

      // Clean clear across configure(), hide(), retractQueueForBoss(), and reset()
      ctrl.configure(split1.splitCauseway!, 0);
      expect(ctrl.activeSlidePickupCount).toBe(0);

      ctrl.spawnSlideOutReward(ctrl.leftLaneCenterX, -8.8, { kind: 'COINS', coins: 50 }, false);
      expect(ctrl.activeSlidePickupCount).toBe(1);
      ctrl.retractQueueForBoss();
      expect(ctrl.activeSlidePickupCount).toBe(0);

      ctrl.spawnSlideOutReward(ctrl.leftLaneCenterX, -8.8, { kind: 'COINS', coins: 50 }, false);
      expect(ctrl.activeSlidePickupCount).toBe(1);
      ctrl.reset();
      expect(ctrl.activeSlidePickupCount).toBe(0);
    });
  });

  it('simulates close-range MidBridgeBrute (3.0m stand-off, 2.2 m/s chase, body-anchored X+Z swings, march halt & 2-lane bounds)', async () => {
    const { MidBridgeBrute } = await import('../src/entities/MidBridgeBrute');

    // Pure-Node headless instantiation works cleanly without document
    const headlessBrute = new MidBridgeBrute(0);
    headlessBrute.configure({
      z: -12,
      initialX: 0,
      name: 'Headless Goliath',
      maxHp: 5000,
      speed: 3.0,
      clubDamage: 9,
      coinReward: 100,
      startAttackDelay: 0.25,
    });
    expect(headlessBrute.isHaltingMarch(0)).toBe(false);
    headlessBrute.z = -6.0;
    expect(headlessBrute.isHaltingMarch(0)).toBe(false);

    // Canvas-backed verification (verifies zero createImageData in chest bar too)
    await withFakeCanvasDom(async () => {
      const brute = new MidBridgeBrute(1);
      brute.configure({
        z: -12,
        initialX: 0,
        name: 'Duel Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
        startAttackDelay: 0.25,
      });

      // Slower lateral chase (~2.2 m/s at tempoMult = 1.0) over 1.0s
      for (let t = 0; t < 20; t++) {
        brute.update(0.05, 4.0, 0, 10);
      }
      expect(brute.x).toBeGreaterThan(1.8);
      expect(brute.x).toBeLessThan(2.65);

      // Advances cleanly down to 3.0m duel stand-off and halts Standard Bridge march
      for (let t = 0; t < 60; t++) {
        brute.update(0.05, brute.x, 0, 10);
      }
      expect(0 - brute.z).toBeGreaterThanOrEqual(2.5);
      expect(0 - brute.z).toBeLessThanOrEqual(3.5);
      expect(brute.isHaltingMarch(0)).toBe(true);

      // Body-anchored club swing: standing directly in front at 3.0m hits cleanly
      brute.configure({
        z: -3.0,
        initialX: 0,
        name: 'Front Hit Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
        startAttackDelay: 0.05,
      });
      let hitEvent = null;
      for (let t = 0; t < 30 && !hitEvent; t++) {
        hitEvent = brute.update(0.05, 0, 0, 10);
      }
      expect(hitEvent).not.toBeNull();
      expect(hitEvent!.playerLosses).toBeGreaterThan(0);
      expect(Math.abs(hitEvent!.impactX - brute.x)).toBeLessThan(0.05);
      expect(hitEvent!.impactZ).toBeCloseTo(brute.z + 2.35, 3);

      // Body-anchored windup: bait-and-sidestep leaves Giant X & lockedSmashX frozen -> 0 losses!
      brute.configure({
        z: -3.0,
        initialX: 0,
        name: 'Sidestep Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
        startAttackDelay: 0.05,
      });
      for (let t = 0; t < 10 && brute.getActiveDangerSmashX() === null; t++) {
        brute.update(0.05, 0, 0, 10);
      }
      const windupX = brute.x;
      expect(brute.getActiveDangerSmashX()).toBeCloseTo(windupX, 4);

      let dodgeEvent = null;
      for (let t = 0; t < 30 && !dodgeEvent; t++) {
        dodgeEvent = brute.update(0.05, -4.2, 0, 10);
        if (!dodgeEvent) {
          expect(brute.getActiveDangerSmashX()).toBeCloseTo(windupX, 4);
        }
      }
      expect(dodgeEvent).not.toBeNull();
      expect(Math.abs(brute.x - windupX)).toBeLessThan(0.05);
      expect(dodgeEvent!.impactX).toBeCloseTo(windupX, 4);
      expect(dodgeEvent!.playerLosses).toBe(0);

      // Body-anchored Z-range miss check: squad out of melee Z range (distZ = 6.5m) takes 0 losses
      brute.configure({
        z: -3.0,
        initialX: 0,
        name: 'Range Check Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
        startAttackDelay: 0.05,
      });
      for (let t = 0; t < 10 && brute.getActiveDangerSmashX() === null; t++) {
        brute.update(0.05, 0, 0, 10);
      }
      expect(brute.getActiveDangerSmashX()).not.toBeNull();
      let zMissEvent = null;
      for (let t = 0; t < 30 && !zMissEvent; t++) {
        zMissEvent = brute.update(0.05, 0, 3.5, 10);
      }
      expect(zMissEvent).not.toBeNull();
      expect(zMissEvent!.playerLosses).toBe(0);

      // Split 3-lane default clamping [-1.08, +1.08] vs 2-lane dynamic [-0.65, +5.15] & 3.0m Split stand-off
      brute.configure({
        z: -24,
        initialX: 0,
        name: '3-Lane Split Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      });
      for (let t = 0; t < 20; t++) {
        brute.update(0.1, 4.8, 0, 10, -7.4);
      }
      expect(brute.x).toBeLessThanOrEqual(1.08 + 1e-4);

      brute.configure({
        z: -24,
        initialX: 1.0,
        name: '2-Lane Split Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      });
      for (let t = 0; t < 20; t++) {
        brute.update(0.1, 4.8, 0, 10, -7.4, null, 1.0, null, -0.65, 5.15);
      }
      expect(brute.x).toBeGreaterThan(2.0);
      expect(brute.x).toBeLessThanOrEqual(5.15 + 1e-4);

      brute.configure({
        z: -24,
        initialX: 0.0,
        name: '2-Lane Left Clamp Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      });
      for (let t = 0; t < 20; t++) {
        brute.update(0.1, -4.5, 0, 10, -7.4, null, 1.0, null, -0.65, 5.15);
      }
      expect(brute.x).toBeGreaterThanOrEqual(-0.65 - 1e-4);

      // Split mode also closes to ~3.0m melee range (instead of old 6.5m halt)
      brute.configure({
        z: -6.0,
        initialX: 2.0,
        name: 'Split Stand-Off Goliath',
        maxHp: 5000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      });
      for (let t = 0; t < 30; t++) {
        brute.update(0.05, 2.0, 0, 10, -7.4, null, 1.0, null, -0.65, 5.15);
      }
      expect(0 - brute.z).toBeLessThanOrEqual(3.5);
      expect(0 - brute.z).toBeGreaterThanOrEqual(2.5);
    });
  });

  it('propagates SquadController weaponOvercharge DPS boost and BulletPool.overchargeRank across all tiers/branches and exposes activeVisualEmitterCount', async () => {
    const { SquadController } = await import('../src/entities/SquadController');
    const {
      getWeaponOverchargeMultiplier,
      MAX_VISUAL_SOLDIERS,
      MAX_WEAPON_OVERCHARGE,
    } = await import('../src/math/weaponMath');

    const squad = new SquadController();
    squad.resetForRun(1);
    expect(squad.activeVisualEmitterCount).toBe(1);
    squad.setLogicalCount(18);
    expect(squad.activeVisualEmitterCount).toBe(18);
    squad.setLogicalCount(40);
    expect(squad.activeVisualEmitterCount).toBe(40);
    squad.setLogicalCount(60);
    expect(squad.activeVisualEmitterCount).toBe(MAX_VISUAL_SOLDIERS);
    squad.setLogicalCount(0);
    expect(squad.activeVisualEmitterCount).toBe(0);
    squad.logicalCount = Number.NaN;
    expect(squad.activeVisualEmitterCount).toBe(0);

    // Measure Lv5 baseline damage at overcharge = 0
    const fireAndMeasure = (
      rankValue: number
    ): { damage: number; poolRank: number; count: number } => {
      const pool = new BulletPool(128);
      squad.resetForRun(6);
      squad.weaponTier = 5;
      squad.weaponOvercharge = rankValue;
      for (let t = 0; t < 30 && pool.activeCount === 0; t++) {
        squad.updateAutoFire(1 / 60, 1.0, 1.0, pool);
      }
      expect(pool.activeCount).toBeGreaterThan(0);
      for (let i = 0; i < pool.activeCount; i++) {
        expect(pool.overchargeRank[i]).toBe(pool.overchargeRank[0]);
      }
      return {
        damage: pool.damage[0],
        poolRank: pool.overchargeRank[0],
        count: pool.activeCount,
      };
    };

    const base = fireAndMeasure(0);
    expect(base.poolRank).toBe(0);

    for (const rank of [1, 2, 3] as const) {
      const m = fireAndMeasure(rank);
      expect(m.poolRank).toBe(rank);
      expect(m.damage / base.damage).toBeCloseTo(getWeaponOverchargeMultiplier(rank), 4);
    }

    // Hostile out-of-range / NaN values clamp cleanly to [0..MAX_WEAPON_OVERCHARGE]
    const overMax = fireAndMeasure(99);
    expect(overMax.poolRank).toBe(MAX_WEAPON_OVERCHARGE);
    expect(overMax.damage / base.damage).toBeCloseTo(
      getWeaponOverchargeMultiplier(MAX_WEAPON_OVERCHARGE),
      4
    );

    const negVal = fireAndMeasure(-3);
    expect(negVal.poolRank).toBe(0);
    expect(negVal.damage / base.damage).toBeCloseTo(1.0, 4);

    const nanVal = fireAndMeasure(Number.NaN);
    expect(nanVal.poolRank).toBe(0);
    expect(nanVal.damage / base.damage).toBeCloseTo(1.0, 4);

    // All weapon tiers Lv1..Lv5 + BURST_2 follow-ups, TWIN_CONVERGE barrels, and SPREAD_FAN bolts propagate overchargeRank
    for (const tier of [1, 2, 3, 4, 5] as const) {
      const pool = new BulletPool(256);
      squad.resetForRun(6);
      squad.weaponTier = tier;
      squad.weaponOvercharge = 2;
      const wildcard = tier === 3 ? 'SPREAD_FAN' : 'NONE';
      for (let t = 0; t < 24; t++) {
        squad.updateAutoFire(1 / 60, 1.0, 1.0, pool, undefined, 0, wildcard);
      }
      expect(pool.activeCount).toBeGreaterThan(0);
      for (let i = 0; i < pool.activeCount; i++) {
        expect(pool.overchargeRank[i]).toBe(2);
      }
    }

    // resetForRun() zeroes weaponOvercharge cleanly
    squad.weaponOvercharge = 3;
    squad.resetForRun(6);
    expect(squad.weaponOvercharge).toBe(0);
    const resetPool = new BulletPool(128);
    for (let t = 0; t < 30 && resetPool.activeCount === 0; t++) {
      squad.updateAutoFire(1 / 60, 1.0, 1.0, resetPool);
    }
    expect(resetPool.activeCount).toBeGreaterThan(0);
    for (let i = 0; i < resetPool.activeCount; i++) {
      expect(resetPool.overchargeRank[i]).toBe(0);
    }
  });

  it('sanitizes getCampaignStage(NaN) and deep-clones reward/locked-gate/wildcardOrb references in applyDifficultyToStage', () => {
    // D2: Non-finite stage numbers safely resolve to Stage 1 and scale cleanly
    for (const hostileStage of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const stage = getCampaignStage(hostileStage);
      expect(stage).toBeDefined();
      expect(stage.stageNumber).toBe(1);
      const scaled = applyDifficultyToStage(stage, 'NORMAL');
      expect(scaled.stageNumber).toBe(1);
    }

    // D3: applyDifficultyToStage never shares mutable nested references with base stage / CAMPAIGN_STAGES
    const bases = [
      getCampaignStage(2),
      getCampaignStage(4),
      generateSplitCausewayStage(1),
      generateSplitCausewayStage(2),
    ];
    for (const base of bases) {
      for (const diff of ['NORMAL', 'HARD', 'NIGHTMARE'] as const) {
        const scaled = applyDifficultyToStage(base, diff);

        for (let i = 0; i < base.splitCauseway!.leftQueue.length; i++) {
          expect(scaled.splitCauseway!.leftQueue[i]).not.toBe(base.splitCauseway!.leftQueue[i]);
          expect(scaled.splitCauseway!.leftQueue[i].reward).not.toBe(
            base.splitCauseway!.leftQueue[i].reward
          );
          expect(scaled.splitCauseway!.leftQueue[i].reward).toEqual(
            base.splitCauseway!.leftQueue[i].reward
          );
        }

        if ((scaled.splitCauseway!.rightQueue ?? []).length > 0) {
          for (let i = 0; i < base.splitCauseway!.rightQueue!.length; i++) {
            expect(scaled.splitCauseway!.rightQueue![i]).not.toBe(
              base.splitCauseway!.rightQueue![i]
            );
            expect(scaled.splitCauseway!.rightQueue![i].reward).not.toBe(
              base.splitCauseway!.rightQueue![i].reward
            );
          }
        }

        if (base.wildcardOrbs && base.wildcardOrbs.length > 0) {
          expect(scaled.wildcardOrbs).not.toBe(base.wildcardOrbs);
          for (let i = 0; i < base.wildcardOrbs.length; i++) {
            expect(scaled.wildcardOrbs![i]).not.toBe(base.wildcardOrbs[i]);
            expect(scaled.wildcardOrbs![i]).toEqual(base.wildcardOrbs[i]);
          }
        }

        for (let i = 0; i < base.gatePairs.length; i++) {
          const basePair = base.gatePairs[i];
          const scaledPair = scaled.gatePairs[i];
          if (basePair.left) expect(scaledPair.left).not.toBe(basePair.left);
          if (basePair.center) expect(scaledPair.center).not.toBe(basePair.center);
          if (basePair.right) expect(scaledPair.right).not.toBe(basePair.right);
          if (basePair.full) expect(scaledPair.full).not.toBe(basePair.full);
        }
      }
    }
  });

  it('hardens SplitCausewayController burst pickup eviction, re-entrant onClaim isolation, diagonal divider crossings, outer-curb hits, reset cleanup, and NaN damage guards', async () => {
    const {
      LEFT_LANE_CENTER_X,
      RIGHT_VAULT_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');
    const {
      SPLIT_2LANE_DIVIDER_X,
      SPLIT_LEFT_DIVIDER_X,
      SPLIT_RIGHT_DIVIDER_X,
    } = await import('../src/math/formationMath');
    type SplitSlidePickupClaim = import('../src/entities/SplitCausewayController').SplitSlidePickupClaim;

    const ctrl = new SplitCausewayController();

    // D1: Same-tick >12 burst (25 pickups with dt = 0) evicts TRUE oldest and retains exact [14..25]
    ctrl.configure(generateSplitCausewayStage(2).splitCauseway!, 0);
    for (let k = 1; k <= 25; k++) {
      ctrl.spawnSlideOutReward(LEFT_LANE_CENTER_X, 0, { kind: 'COINS', coins: k }, false);
    }
    expect(ctrl.activeSlidePickupCount).toBe(12);
    const burstClaimed: number[] = [];
    ctrl.updateSlidePickups(0.05, LEFT_LANE_CENTER_X, 0, 1.0, (c) => {
      if (c.reward.kind === 'COINS') burstClaimed.push(c.reward.coins);
    });
    burstClaimed.sort((a, b) => a - b);
    expect(burstClaimed).toEqual([14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(ctrl.activeSlidePickupCount).toBe(0);

    // Defensive 2: Re-entrant multi-spawn inside onClaim is NOT processed out-of-order on the same tick
    const reentrantOrder: number[] = [];
    ctrl.spawnSlideOutReward(LEFT_LANE_CENTER_X, 0, { kind: 'COINS', coins: 1 }, false);
    ctrl.updateSlidePickups(0.05, LEFT_LANE_CENTER_X, 0, 1.0, (c: SplitSlidePickupClaim) => {
      if (c.reward.kind === 'COINS') {
        reentrantOrder.push(c.reward.coins);
        if (c.reward.coins === 1) {
          ctrl.spawnSlideOutReward(LEFT_LANE_CENTER_X, 0, { kind: 'COINS', coins: 101 }, false);
          ctrl.spawnSlideOutReward(LEFT_LANE_CENTER_X, 0, { kind: 'COINS', coins: 102 }, false);
        }
      }
    });
    expect(reentrantOrder).toEqual([1]);
    expect(ctrl.activeSlidePickupCount).toBe(2);
    ctrl.updateSlidePickups(0.05, LEFT_LANE_CENTER_X, 0, 1.0, (c: SplitSlidePickupClaim) => {
      if (c.reward.kind === 'COINS') reentrantOrder.push(c.reward.coins);
    });
    expect(reentrantOrder).toEqual([1, 101, 102]);
    expect(ctrl.activeSlidePickupCount).toBe(0);

    // D4: Wall-center diagonal crossings blocked & outer playable curbs (±6.08 / ±6.12) hit queues cleanly
    ctrl.configure(generateSplitCausewayStage(1).splitCauseway!, 0);
    const behindTipZ = ctrl.dividerTipZ - 8;
    expect(ctrl.checkDividerWallBlock(-1.32, behindTipZ, -1.48)).toBeCloseTo(
      SPLIT_2LANE_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(-1.62, behindTipZ, -1.46)).toBeCloseTo(
      SPLIT_2LANE_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(-1.32, behindTipZ, -1.47)).toBeCloseTo(
      SPLIT_2LANE_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(-1.20, behindTipZ, -1.379)).toBeNull();
    expect(ctrl.checkDividerWallBlock(-2.10, behindTipZ, -1.561)).toBeNull();
    expect(ctrl.checkDividerWallBlock(Number.NaN, behindTipZ, -1.47)).toBeNull();
    expect(ctrl.tryLeftQueueBulletHit(-6.08, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');
    expect(ctrl.tryLeftQueueBulletHit(-6.12, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');

    ctrl.configure(generateSplitCausewayStage(2).splitCauseway!, 0);
    expect(ctrl.checkDividerWallBlock(-1.89, behindTipZ, -2.05)).toBeCloseTo(
      SPLIT_LEFT_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(-2.19, behindTipZ, -2.03)).toBeCloseTo(
      SPLIT_LEFT_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(2.19, behindTipZ, 2.03)).toBeCloseTo(
      SPLIT_RIGHT_DIVIDER_X,
      3
    );
    expect(ctrl.checkDividerWallBlock(1.89, behindTipZ, 2.05)).toBeCloseTo(
      SPLIT_RIGHT_DIVIDER_X,
      3
    );
    expect(ctrl.tryLeftQueueBulletHit(-6.08, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');
    expect(ctrl.tryLeftQueueBulletHit(-6.12, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');
    expect(ctrl.tryRightQueueBulletHit(6.08, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');
    expect(ctrl.tryRightQueueBulletHit(6.12, -10.4, -8.0, 5, -1).type).toBe('BARREL_HIT');

    // Defensive 1: Non-finite / non-positive damage never corrupts barrel or trooper HP to NaN
    const leftHpBefore = ctrl.getFrontLeftBarrelHp();
    const rightHpBefore = ctrl.getFrontRightBarrelHp();
    for (const badDmg of [Number.NaN, Number.POSITIVE_INFINITY, 0, -25]) {
      expect(ctrl.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -10.4, -8.0, badDmg, -1).type).toBe(
        'NONE'
      );
      expect(ctrl.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -10.4, -8.0, badDmg, -1).type).toBe(
        'NONE'
      );
    }
    expect(ctrl.getFrontLeftBarrelHp()).toBe(leftHpBefore);
    expect(ctrl.getFrontRightBarrelHp()).toBe(rightHpBefore);

    const barrelHpBefore = ctrl.barrelHp[0];
    expect(
      ctrl.tryRightBarrelBulletHit(
        ctrl.barrelX[0],
        ctrl.barrelZ[0] - 0.5,
        ctrl.barrelZ[0] + 0.5,
        Number.NaN,
        -1
      ).status
    ).toBe('MISS');
    expect(ctrl.barrelHp[0]).toBe(barrelHpBefore);

    const trooperHpBefore = ctrl.unitHp[0];
    expect(
      ctrl.tryRightArmyBulletHit(
        ctrl.unitX[0],
        ctrl.unitZ[0] - 0.5,
        ctrl.unitZ[0] + 0.5,
        Number.NaN,
        -1
      ).status
    ).toBe('MISS');
    expect(ctrl.applySplashDamage(ctrl.unitX[0], ctrl.unitZ[0], 5.0, Number.NaN)).toBe(0);
    expect(ctrl.unitHp[0]).toBe(trooperHpBefore);

    // D5: reset() clears siegeDistance, getProgress(), front barrel HPs, and hides all visual slots
    ctrl.configure(generateSplitCausewayStage(4).splitCauseway!, 0);
    for (let i = 0; i < 20; i++) {
      ctrl.update(0.25, 0, 0, true);
    }
    expect(ctrl.siegeDistance).toBeGreaterThan(0);
    expect(ctrl.getProgress()).toBeGreaterThan(0);
    ctrl.reset();
    expect(ctrl.siegeDistance).toBe(0);
    expect(ctrl.getProgress()).toBe(0);
    expect(ctrl.getFrontLeftBarrelHp()).toBe(0);
    expect(ctrl.getFrontRightBarrelHp()).toBe(0);
    expect(ctrl.getQueueRemaining()).toBe(0);
    expect(ctrl.getRightQueueRemaining()).toBe(0);
    const visibleChildrenAfterReset = ctrl.root.children.filter((c) => c.visible);
    expect(visibleChildrenAfterReset).toHaveLength(0);
    // Cleanly re-configures after reset()
    ctrl.configure(generateSplitCausewayStage(1).splitCauseway!, 0);
    expect(ctrl.laneCount).toBe(2);
    expect(ctrl.getFrontLeftBarrelHp()).toBeGreaterThan(0);
  });

  it('guards MidBridgeBrute non-finite inputs and SquadController resetForRun/setLogicalCount sanitization & shrink BURST_2 cleanup', async () => {
    const { MidBridgeBrute } = await import('../src/entities/MidBridgeBrute');
    const { SquadController } = await import('../src/entities/SquadController');
    const { MAX_SQUAD_COUNT } = await import('../src/math/weaponMath');

    // MidBridgeBrute finite guards
    const brute = new MidBridgeBrute(0);
    brute.configure(
      {
        z: -10,
        initialX: 1.5,
        name: 'Guard Goliath',
        maxHp: 2000,
        speed: 3.0,
        clubDamage: 8,
        coinReward: 100,
      },
      Number.NaN
    );
    expect(brute.x).toBe(1.5);
    expect(brute.update(0.05, Number.NaN, 0, 10)).toBeNull();
    expect(brute.update(0.05, 0, Number.NaN, 10)).toBeNull();
    expect(Number.isFinite(brute.x)).toBe(true);
    expect(Number.isFinite(brute.z)).toBe(true);
    expect(brute.tryBulletHit(1.5, -10.5, -9.5, Number.NaN, -1)).toBe('NONE');
    expect(brute.tryBulletHit(1.5, -10.5, -9.5, 0, -1)).toBe('NONE');
    expect(brute.tryBulletHit(1.5, -10.5, -9.5, -50, -1)).toBe('NONE');
    expect(brute.hp).toBe(2000);

    // D6: SquadController resetForRun(NaN / Infinity)
    const squad = new SquadController();
    squad.resetForRun(Number.NaN);
    expect(squad.logicalCount).toBe(1);
    expect(squad.peakCount).toBe(1);
    squad.resetForRun(Number.POSITIVE_INFINITY);
    expect(squad.logicalCount).toBe(1);
    expect(squad.peakCount).toBe(1);

    // D6: setLogicalCount(NaN) & shrink clear armed BURST_2 overchargeRank = 3 slots
    squad.resetForRun(6);
    squad.weaponTier = 3;
    squad.weaponOvercharge = 3;
    const pool = new BulletPool(200);
    squad.updateAutoFire(0.03, 1.0, 1.0, pool);
    expect(pool.activeCount).toBeGreaterThan(0);

    const nanOverflow = squad.setLogicalCount(Number.NaN);
    expect(nanOverflow).toBe(0);
    expect(squad.logicalCount).toBe(0);
    expect(squad.setLogicalCount(6)).toBe(0);
    squad.weaponOvercharge = 0;
    pool.clear();
    squad.updateAutoFire(0.06, 1.0, 1.0, pool);
    for (let i = 0; i < pool.activeCount; i++) {
      expect(pool.overchargeRank[i]).toBe(0);
    }

    // D6: Shrink clears dormant BURST_2 slots [nextVis..MAX_VISUAL_SOLDIERS)
    squad.resetForRun(6);
    squad.weaponTier = 3;
    squad.weaponOvercharge = 3;
    pool.clear();
    squad.updateAutoFire(0.03, 1.0, 1.0, pool);
    expect(squad.setLogicalCount(1)).toBe(0);
    // Even if logicalCount were mutated back directly, dead slots 1..5 carry no dormant OC=3 burst!
    squad.logicalCount = 6;
    squad.weaponOvercharge = 0;
    pool.clear();
    squad.updateAutoFire(0.06, 1.0, 1.0, pool);
    // Soldier 0 remained alive across shrink (allowed to finish its in-flight burst), slots 1..5 must be clean
    let oc3Count = 0;
    for (let i = 0; i < pool.activeCount; i++) {
      if (pool.overchargeRank[i] === 3) oc3Count++;
    }
    expect(oc3Count).toBeLessThanOrEqual(1);

    // D6: Fractional logicalCount (7.8) -> setLogicalCount(12) cleanly initializes integer slots 7..11
    const s2 = new SquadController();
    s2.resetForRun(6);
    s2.x = 3.0;
    s2.z = -50.0;
    s2.logicalCount = 7.8;
    expect(s2.setLogicalCount(12)).toBe(0);
    for (let i = 7; i < 12; i++) {
      expect(s2.soldierWorldZ[i]).toBeLessThan(-45);
      expect(Math.abs(s2.soldierWorldX[i] - 3.0)).toBeLessThan(2.5);
    }

    // D6: Infinity / -Infinity yield finite overflow = 0 and valid clamped logicalCount
    const s3 = new SquadController();
    s3.resetForRun(6);
    expect(s3.setLogicalCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(s3.logicalCount).toBe(MAX_SQUAD_COUNT);
    expect(s3.setLogicalCount(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(s3.logicalCount).toBe(0);
  });

  it('hardens SplitCausewayController hide() cleanup, non-finite bullet coords, retracted setSkinTheme, and NaN chargerDamageBonus', async () => {
    const {
      LEFT_LANE_CENTER_X,
      RIGHT_VAULT_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');

    const ctrl = new SplitCausewayController();

    // 1. D5-Incomplete: hide() performs full state cleanup and inactive getters return 0; subsequent configure(S2) restores cleanly
    ctrl.configure(generateSplitCausewayStage(4).splitCauseway!, 0);
    for (let i = 0; i < 40; i++) {
      ctrl.update(0.5, 0, 0, true);
    }
    ctrl.spawnSlideOutReward(-4.08, -8.8, { kind: 'COINS', coins: 99 }, false);
    expect(ctrl.getProgress()).toBeGreaterThan(0);
    expect(ctrl.frontBarrelHp).toBeGreaterThan(0);
    expect(ctrl.frontRightBarrelHp).toBeGreaterThan(0);
    expect(ctrl.getQueueRemaining()).toBeGreaterThan(0);
    expect(ctrl.getRightQueueRemaining()).toBeGreaterThan(0);
    expect(ctrl.activeSlidePickupCount).toBe(1);

    ctrl.hide();
    expect(ctrl.active).toBe(false);
    expect(ctrl.siegeDistance).toBe(0);
    expect(ctrl.getProgress()).toBe(0);
    expect(ctrl.frontBarrelHp).toBe(0);
    expect(ctrl.frontRightBarrelHp).toBe(0);
    expect(ctrl.getFrontLeftBarrelHp()).toBe(0);
    expect(ctrl.getFrontRightBarrelHp()).toBe(0);
    expect(ctrl.getQueueRemaining()).toBe(0);
    expect(ctrl.getRightQueueRemaining()).toBe(0);
    expect(ctrl.activeSlidePickupCount).toBe(0);
    expect(ctrl.root.visible).toBe(false);
    expect(ctrl.root.children.filter((c) => c.visible)).toHaveLength(0);

    ctrl.configure(generateSplitCausewayStage(2).splitCauseway!, 0);
    expect(ctrl.active).toBe(true);
    expect(ctrl.laneCount).toBe(3);
    expect(ctrl.root.visible).toBe(true);
    expect(ctrl.frontBarrelHp).toBeGreaterThan(0);
    expect(ctrl.frontRightBarrelHp).toBeGreaterThan(0);
    expect(ctrl.getQueueRemaining()).toBe(28);
    expect(ctrl.getRightQueueRemaining()).toBe(12);
    expect(ctrl.root.children.filter((c) => c.visible).length).toBeGreaterThanOrEqual(16);

    // 2. D7: Non-finite (NaN / ±Infinity) bullet coordinates fail closed with zero HP or alive mutations
    expect(ctrl.isBulletBlockedFromHorde(Number.NaN, -10)).toBe(true);
    expect(ctrl.isBulletBlockedFromHorde(0, Number.NaN)).toBe(true);
    expect(ctrl.isBulletBlockedFromHorde(Number.POSITIVE_INFINITY, -10)).toBe(true);
    expect(ctrl.isBulletBlockedFromHorde(0, Number.NEGATIVE_INFINITY)).toBe(true);

    const bZ = ctrl.barrelZ[0];
    const bX = ctrl.barrelX[0];
    const uZ = ctrl.unitZ[0];
    const uX = ctrl.unitX[0];
    const leftHpBefore = ctrl.frontBarrelHp;
    const rightHpBefore = ctrl.frontRightBarrelHp;
    const leftCursorBefore = ctrl.queueCursor;
    const rightCursorBefore = ctrl.rightQueueCursor;
    const barrelHpBefore = ctrl.barrelHp[0];
    const barrelAliveBefore = ctrl.barrelAlive[0];
    const unitHpBefore = ctrl.unitHp[0];
    const aliveBefore = ctrl.rightAliveCount;

    const badCoordTriples: ReadonlyArray<readonly [number, number, number]> = [
      [Number.NaN, -8.8, -7.8],
      [LEFT_LANE_CENTER_X, Number.NaN, -7.8],
      [LEFT_LANE_CENTER_X, -8.8, Number.NaN],
      [Number.POSITIVE_INFINITY, -8.8, -7.8],
      [LEFT_LANE_CENTER_X, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];
    for (const [bx, bz, prevBz] of badCoordTriples) {
      expect(ctrl.tryLeftQueueBulletHit(bx, bz, prevBz, 100000, -1).type).toBe('NONE');
    }

    const badRightTriples: ReadonlyArray<readonly [number, number, number]> = [
      [Number.NaN, -8.8, -7.8],
      [RIGHT_VAULT_CENTER_X, Number.NaN, -7.8],
      [RIGHT_VAULT_CENTER_X, -8.8, Number.NaN],
      [Number.NEGATIVE_INFINITY, -8.8, -7.8],
      [RIGHT_VAULT_CENTER_X, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];
    for (const [bx, bz, prevBz] of badRightTriples) {
      expect(ctrl.tryRightQueueBulletHit(bx, bz, prevBz, 100000, -1).type).toBe('NONE');
    }

    const badBarrelTriples: ReadonlyArray<readonly [number, number, number]> = [
      [Number.NaN, bZ, bZ + 1],
      [bX, Number.NaN, bZ + 1],
      [bX, bZ, Number.NaN],
      [Number.POSITIVE_INFINITY, bZ, bZ + 1],
      [bX, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];
    for (const [bx, bz, prevBz] of badBarrelTriples) {
      expect(ctrl.tryRightBarrelBulletHit(bx, bz, prevBz, 100000, -1).status).toBe('MISS');
    }

    const badArmyTriples: ReadonlyArray<readonly [number, number, number]> = [
      [Number.NaN, uZ, uZ + 1],
      [uX, Number.NaN, Number.NaN],
      [uX, uZ, Number.NaN],
      [Number.NEGATIVE_INFINITY, uZ, uZ + 1],
      [uX, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];
    for (const [bx, bz, prevBz] of badArmyTriples) {
      expect(ctrl.tryRightArmyBulletHit(bx, bz, prevBz, 100000, -1).status).toBe('MISS');
    }

    expect(ctrl.frontBarrelHp).toBe(leftHpBefore);
    expect(ctrl.frontRightBarrelHp).toBe(rightHpBefore);
    expect(ctrl.queueCursor).toBe(leftCursorBefore);
    expect(ctrl.rightQueueCursor).toBe(rightCursorBefore);
    expect(ctrl.barrelHp[0]).toBe(barrelHpBefore);
    expect(ctrl.barrelAlive[0]).toBe(barrelAliveBefore);
    expect(ctrl.unitHp[0]).toBe(unitHpBefore);
    expect(ctrl.rightAliveCount).toBe(aliveBefore);

    // 3. D8: setSkinTheme() during retractedForBoss === true never re-shows retracted visual slots
    ctrl.configure(generateSplitCausewayStage(4).splitCauseway!, 0);
    ctrl.retractQueueForBoss();
    for (let i = 0; i < 20; i++) {
      ctrl.update(0.05, 0, 0, false);
    }
    expect(ctrl.retractedForBoss).toBe(true);
    expect(ctrl.root.children.filter((c) => c.visible)).toHaveLength(0);

    ctrl.setSkinTheme('UNICORN');
    expect(ctrl.root.children.filter((c) => c.visible)).toHaveLength(0);
    ctrl.setSkinTheme('TACTICAL');
    expect(ctrl.root.children.filter((c) => c.visible)).toHaveLength(0);

    // 4. Defensive: resolveSquadCollision sanitizes NaN / non-finite chargerDamageBonus to 1 (5 + 1 = 6)
    ctrl.configure(generateSplitCausewayStage(1).splitCauseway!, 0);
    for (let i = 0; i < ctrl.totalTroopers; i++) {
      ctrl.unitAlive[i] = 0;
    }
    ctrl.unitAlive[0] = 1;
    ctrl.unitRank[0] = 2;
    ctrl.unitIsCharger[0] = 1;
    ctrl.unitChargeState[0] = 2;
    ctrl.unitX[0] = 0;
    ctrl.unitZ[0] = 0;
    ctrl.rightAliveCount = 1;

    const nanChargerHit = ctrl.resolveSquadCollision(0, 0, 10, Number.NaN);
    expect(nanChargerHit).not.toBeNull();
    expect(nanChargerHit!.hitByCharger).toBe(true);
    expect(Number.isFinite(nanChargerHit!.playerLosses)).toBe(true);
    expect(nanChargerHit!.playerLosses).toBe(5);

    ctrl.unitAlive[1] = 1;
    ctrl.unitRank[1] = 2;
    ctrl.unitIsCharger[1] = 1;
    ctrl.unitChargeState[1] = 2;
    ctrl.unitX[1] = 0;
    ctrl.unitZ[1] = 0;
    ctrl.rightAliveCount = 1;

    const infChargerHit = ctrl.resolveSquadCollision(0, 0, 10, Number.POSITIVE_INFINITY);
    expect(infChargerHit).not.toBeNull();
    expect(infChargerHit!.hitByCharger).toBe(true);
    expect(infChargerHit!.playerLosses).toBe(5);
  });

  it('hardens MidBridgeBrute (D9/D10) and SquadController (D11) against non-finite spatial, range, dt, delta, and multiplier inputs', async () => {
    const { MidBridgeBrute } = await import('../src/entities/MidBridgeBrute');
    const { SquadController } = await import('../src/entities/SquadController');

    // 1. D9: MidBridgeBrute.tryBulletHit rejects NaN / ±Infinity coords, squadZ, and maxHitRangeZ cleanly
    const nearBrute = new MidBridgeBrute(0);
    nearBrute.configure(
      {
        z: -10,
        initialX: 1.5,
        name: 'Near Guard Goliath',
        maxHp: 1000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      },
      1.5
    );
    const badNearCalls: ReadonlyArray<
      readonly [number, number, number, number, number, number | undefined, number | undefined]
    > = [
      [Number.NaN, -10, -10, 1000, -1, 0, 44],
      [1.5, Number.NaN, -10, 1000, -1, 0, 44],
      [1.5, -10, Number.NaN, 1000, -1, 0, 44],
      [Number.POSITIVE_INFINITY, -10, -10, 1000, -1, 0, 44],
      [1.5, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, 1000, -1, 0, 44],
      [1.5, -10, -10, 1000, -1, Number.NaN, 44],
      [1.5, -10, -10, 1000, -1, Number.POSITIVE_INFINITY, 44],
      [1.5, -10, -10, 1000, -1, 0, Number.NaN],
      [1.5, -10, -10, 1000, -1, 0, Number.POSITIVE_INFINITY],
      [1.5, -10, -10, 1000, -1, 0, Number.NEGATIVE_INFINITY],
    ];
    for (const [bx, bz, prevBz, dmg, lastId, sqZ, maxRange] of badNearCalls) {
      expect(nearBrute.tryBulletHit(bx, bz, prevBz, dmg, lastId, sqZ, maxRange)).toBe('NONE');
    }
    expect(nearBrute.hp).toBe(1000);
    expect(nearBrute.defeated).toBe(false);
    expect(nearBrute.active).toBe(true);
    // Valid finite hit still succeeds normally (25% approach shield applies before duel range)
    expect(nearBrute.tryBulletHit(1.5, -10.5, -9.5, 50, -1, 0, 44)).toBe('HIT');
    expect(nearBrute.hp).toBe(987.5);

    // Far Giant at z = -500 cannot be damaged/defeated via NaN/Infinity squadZ or maxHitRangeZ
    const farBrute = new MidBridgeBrute(1);
    farBrute.configure(
      {
        z: -500,
        initialX: 0,
        name: 'Far Guard Goliath',
        maxHp: 1000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      },
      0
    );
    expect(farBrute.tryBulletHit(0, -500, -500, 1000, -1, Number.NaN, 44)).toBe('NONE');
    expect(farBrute.tryBulletHit(0, -500, -500, 1000, -1, 0, Number.NaN)).toBe('NONE');
    expect(farBrute.tryBulletHit(0, -500, -500, 1000, -1, 0, Number.POSITIVE_INFINITY)).toBe('NONE');
    expect(
      farBrute.tryBulletHit(
        Number.NaN,
        Number.NaN,
        Number.NaN,
        1000,
        -1,
        Number.NaN,
        Number.NaN
      )
    ).toBe('NONE');
    expect(farBrute.hp).toBe(1000);
    expect(farBrute.defeated).toBe(false);

    // 2. D10: MidBridgeBrute.update, isHaltingMarch, & configure sanitize non-finite inputs
    const bruteD10 = new MidBridgeBrute(2);
    for (const badGateZ of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      bruteD10.configure(
        {
          z: -10,
          initialX: 0,
          name: 'Gate Guard Goliath',
          maxHp: 1000,
          speed: 3.0,
          clubDamage: 9,
          coinReward: 100,
        },
        0
      );
      bruteD10.update(0.1, 0, 0, 10, undefined, badGateZ, 1.0, null);
      expect(Number.isFinite(bruteD10.x)).toBe(true);
      expect(Number.isFinite(bruteD10.z)).toBe(true);
      expect(Number.isFinite(bruteD10.root.position.z)).toBe(true);
      expect(bruteD10.z).toBeCloseTo(-9.7, 3);
    }

    // dividerTipZ = NaN / ±Infinity uses Standard Bridge wake (44m), NOT Split 105m wake
    for (const badTipZ of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      bruteD10.configure(
        {
          z: -60,
          initialX: 0,
          name: 'Divider Guard Goliath',
          maxHp: 1000,
          speed: 3.0,
          clubDamage: 9,
          coinReward: 100,
        },
        0
      );
      bruteD10.update(0.2, 2.0, 0, 10, badTipZ, null, 1.0, null);
      expect(Number.isFinite(bruteD10.x)).toBe(true);
      expect(Number.isFinite(bruteD10.z)).toBe(true);
      expect(bruteD10.z).toBe(-60);
    }
    // Control check: finite Split dividerTipZ DOES wake Giant at z = -60 (< 105m)
    bruteD10.update(0.2, 0, 0, 10, -7.4, null, 1.0, null);
    expect(bruteD10.z).toBeGreaterThan(-60);

    // playerLogicalSquad = NaN / Infinity yields 0 losses & finite smash event (and no spurious half-HP summon)
    bruteD10.configure(
      {
        z: -3.0,
        initialX: 0,
        name: 'Squad NaN Goliath',
        maxHp: 1000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
        startAttackDelay: 0.05,
      },
      0
    );
    bruteD10.hp = 400;
    let nanSquadSmash = null;
    for (let t = 0; t < 30 && !nanSquadSmash; t++) {
      nanSquadSmash = bruteD10.update(0.05, 0, 0, Number.NaN);
      expect(bruteD10.lastStepSummonReinforcements).toBe(false);
    }
    expect(nanSquadSmash).not.toBeNull();
    expect(nanSquadSmash!.playerLosses).toBe(0);
    expect(Number.isFinite(nanSquadSmash!.impactX)).toBe(true);
    expect(Number.isFinite(nanSquadSmash!.impactZ)).toBe(true);

    expect(bruteD10.isHaltingMarch(Number.NaN)).toBe(false);
    expect(bruteD10.isHaltingMarch(Number.POSITIVE_INFINITY)).toBe(false);
    expect(bruteD10.isHaltingMarch(Number.NEGATIVE_INFINITY)).toBe(false);

    // configure() sanitizes hostile non-finite definition fields cleanly
    bruteD10.configure({
      z: Number.NaN,
      initialX: Number.POSITIVE_INFINITY,
      name: 'Hostile Def Goliath',
      maxHp: Number.NaN,
      speed: Number.NEGATIVE_INFINITY,
      clubDamage: Number.NaN,
      coinReward: Number.POSITIVE_INFINITY,
      startAttackDelay: Number.NaN,
    });
    expect(Number.isFinite(bruteD10.x)).toBe(true);
    expect(Number.isFinite(bruteD10.z)).toBe(true);
    expect(Number.isFinite(bruteD10.maxHp)).toBe(true);
    expect(bruteD10.maxHp).toBeGreaterThanOrEqual(100);
    expect(Number.isFinite(bruteD10.speed)).toBe(true);
    expect(Number.isFinite(bruteD10.clubDamage)).toBe(true);
    expect(bruteD10.clubDamage).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(bruteD10.coinReward)).toBe(true);

    // 3. D11: SquadController.updateMovement, funnelAroundStandingObstacle, updateAutoFire & cross-entity chain
    const squad = new SquadController();
    squad.resetForRun(10);
    const prevX = squad.x;
    const prevZ = squad.z;
    const prevMarch = squad.marchPhase;

    // Non-finite or negative dt performs zero state mutation
    for (const badDt of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1]) {
      squad.updateMovement(badDt, 1.5, true, true);
    }
    expect(squad.x).toBe(prevX);
    expect(squad.z).toBe(prevZ);
    expect(squad.marchPhase).toBe(prevMarch);

    // Non-finite horizontalDelta leaves x, z, and all soldier positions finite
    for (const badDelta of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      squad.updateMovement(0.016, badDelta, true, true);
    }
    squad.funnelAroundStandingObstacle(Number.NaN, 0, 1, 1, 0.016);
    squad.funnelAroundStandingObstacle(0, 0, 1, 1, Number.NaN);

    expect(Number.isFinite(squad.x)).toBe(true);
    expect(Number.isFinite(squad.z)).toBe(true);
    expect(Number.isFinite(squad.steerBankAngle)).toBe(true);
    expect(Number.isFinite(squad.legStrafeYaw)).toBe(true);
    expect(Number.isFinite(squad.strafeSpeed)).toBe(true);
    expect(Number.isFinite(squad.barrelSpinAngle)).toBe(true);
    for (let i = 0; i < squad.activeVisualEmitterCount; i++) {
      expect(Number.isFinite(squad.soldierWorldX[i])).toBe(true);
      expect(Number.isFinite(squad.soldierWorldZ[i])).toBe(true);
    }

    // Subsequent updateAutoFire (even with hostile NaN/Infinity multipliers) emits 100% finite bullets
    const pool = new BulletPool(256);
    for (let t = 0; t < 20; t++) {
      squad.updateAutoFire(
        1 / 60,
        t % 2 === 0 ? Number.NaN : Number.POSITIVE_INFINITY,
        t % 2 === 0 ? Number.NaN : Number.NEGATIVE_INFINITY,
        pool,
        Number.NaN,
        Number.NaN
      );
    }
    expect(pool.activeCount).toBeGreaterThan(0);

    // Cross-entity chain check: off-lane Giant at x = 4.8 takes 0 hits from squad firing near x = 0
    const offLaneBrute = new MidBridgeBrute(3);
    offLaneBrute.configure(
      {
        z: squad.z - 5,
        initialX: 4.8,
        name: 'Off-Lane Chain Goliath',
        maxHp: 1000,
        speed: 3.0,
        clubDamage: 9,
        coinReward: 100,
      },
      4.8
    );
    for (let i = 0; i < pool.activeCount; i++) {
      expect(Number.isFinite(pool.x[i])).toBe(true);
      expect(Number.isFinite(pool.z[i])).toBe(true);
      expect(Number.isFinite(pool.vx[i])).toBe(true);
      expect(Number.isFinite(pool.vz[i])).toBe(true);
      expect(Number.isFinite(pool.damage[i])).toBe(true);
      expect(pool.damage[i]).toBeGreaterThan(0);
      expect(Number.isFinite(pool.maxAge[i])).toBe(true);
      expect(pool.maxAge[i]).toBeGreaterThan(0);
      expect(pool.pierceLeft[i]).toBeGreaterThanOrEqual(1);
      expect(
        offLaneBrute.tryBulletHit(
          pool.x[i],
          offLaneBrute.z,
          pool.z[i],
          pool.damage[i],
          -1,
          squad.z
        )
      ).toBe('NONE');
    }
    expect(offLaneBrute.hp).toBe(1000);
  });

  it('M4-A: SoundSynthesizer.playGemSpend() and playWeaponOvercharge() safely no-op in pure Node and schedule ascending crystal/overcharge chimes with mock AudioContext', async () => {
    const { SoundSynthesizer } = await import('../src/audio/SoundSynthesizer');

    // Pure-Node no-op checks (muted and un-unlocked without window.AudioContext)
    const mutedSynth = new SoundSynthesizer({
      muted: true,
      haptics: false,
      skinTheme: 'TACTICAL',
      quality: 'hd',
    });
    expect(() => mutedSynth.playGemSpend(false)).not.toThrow();
    expect(() => mutedSynth.playGemSpend(true)).not.toThrow();
    expect(() => mutedSynth.playWeaponOvercharge(2)).not.toThrow();

    const unUnlockedSynth = new SoundSynthesizer({
      muted: false,
      haptics: false,
      skinTheme: 'UNICORN',
      quality: 'med',
    });
    expect(() => unUnlockedSynth.playGemSpend(false)).not.toThrow();
    expect(() => unUnlockedSynth.playWeaponOvercharge(3)).not.toThrow();

    // Mock AudioContext capturing every scheduled oscillator & exponential gain envelope
    interface ScheduledOsc {
      type: string;
      freq: number;
      startTime: number;
      stopTime: number;
      peakGain: number;
      endGain: number;
    }
    const scheduledOscs: ScheduledOsc[] = [];
    let noiseStarts = 0;

    class MockAudioContext {
      public readonly sampleRate = 8000;
      public readonly currentTime = 1.25;
      public readonly state = 'running';
      public readonly destination = {};

      public createDynamicsCompressor() {
        const param = { setValueAtTime: () => {} };
        return {
          threshold: param,
          knee: param,
          ratio: param,
          attack: param,
          release: param,
          connect: (node: unknown) => node,
        };
      }

      public createGain() {
        let peakGain = 0;
        let endGain = 0;
        const node = {
          gain: {
            setValueAtTime: (v: number) => {
              peakGain = v;
            },
            exponentialRampToValueAtTime: (v: number) => {
              endGain = v;
            },
          },
          getPeakGain: () => peakGain,
          getEndGain: () => endGain,
          connect: (next: unknown) => next,
        };
        return node;
      }

      public createOscillator() {
        let freq = 0;
        let startTime = 0;
        let stopTime = 0;
        let linkedGain: { getPeakGain: () => number; getEndGain: () => number } | null = null;
        const osc = {
          type: 'sine',
          frequency: {
            setValueAtTime: (v: number) => {
              freq = v;
            },
            exponentialRampToValueAtTime: () => {},
          },
          connect: (next: unknown) => {
            if (next && typeof next === 'object' && 'getPeakGain' in next) {
              linkedGain = next as { getPeakGain: () => number; getEndGain: () => number };
            }
            return next;
          },
          start: (t: number) => {
            startTime = t;
          },
          stop: (t: number) => {
            stopTime = t;
            scheduledOscs.push({
              type: osc.type,
              freq,
              startTime,
              stopTime,
              peakGain: linkedGain ? linkedGain.getPeakGain() : 0,
              endGain: linkedGain ? linkedGain.getEndGain() : 0,
            });
          },
        };
        return osc;
      }

      public createBuffer(_channels: number, length: number) {
        const channel = new Float32Array(length);
        return { getChannelData: () => channel };
      }

      public createBufferSource() {
        return {
          buffer: null as unknown,
          connect: (next: unknown) => next,
          start: () => {
            noiseStarts += 1;
          },
        };
      }

      public createBiquadFilter() {
        const param = { setValueAtTime: () => {} };
        return {
          type: 'bandpass',
          frequency: param,
          Q: param,
          connect: (next: unknown) => next,
        };
      }

      public resume() {
        return Promise.resolve();
      }
    }

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = { AudioContext: MockAudioContext };
    try {
      for (const skinTheme of ['TACTICAL', 'UNICORN'] as const) {
        scheduledOscs.length = 0;
        noiseStarts = 0;
        const synth = new SoundSynthesizer({
          muted: false,
          haptics: false,
          skinTheme,
          quality: 'hd',
        });
        synth.unlockOnGesture();

        synth.playGemSpend(false);
        expect(scheduledOscs.length).toBe(4);
        for (let i = 0; i < scheduledOscs.length; i++) {
          expect(Number.isFinite(scheduledOscs[i].freq)).toBe(true);
          expect(scheduledOscs[i].freq).toBeGreaterThan(0);
          expect(scheduledOscs[i].peakGain).toBeGreaterThan(0);
          expect(scheduledOscs[i].endGain).toBeGreaterThan(0);
          expect(scheduledOscs[i].stopTime).toBeGreaterThan(scheduledOscs[i].startTime);
          if (i > 0) {
            expect(scheduledOscs[i].freq).toBeGreaterThan(scheduledOscs[i - 1].freq);
          }
        }
        expect(noiseStarts).toBe(1);

        scheduledOscs.length = 0;
        synth.playGemSpend(true);
        expect(scheduledOscs.length).toBe(5);
        expect(scheduledOscs[4].freq).toBeGreaterThan(scheduledOscs[3].freq);

        scheduledOscs.length = 0;
        synth.playWeaponOvercharge(1);
        const rank1BaseFreq = scheduledOscs[0].freq;
        expect(scheduledOscs.length).toBe(4);

        scheduledOscs.length = 0;
        synth.playWeaponOvercharge(3);
        expect(scheduledOscs.length).toBe(4);
        expect(scheduledOscs[0].freq).toBeGreaterThan(rank1BaseFreq);

        // Muted mode schedules 0 oscillators
        scheduledOscs.length = 0;
        synth.setMuted(true);
        synth.playGemSpend(true);
        synth.playWeaponOvercharge(2);
        expect(scheduledOscs.length).toBe(0);
      }
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('M4-B: enforces Run Gem delta-credit idempotency across Second Chance revives and sanitizes non-finite inputs', async () => {
    const { computeRunGemCreditDelta } = await import('../src/core/BridgeBlitzGame');
    const { computeRunGemPayout } = await import('../src/math/progressionMath');
    const { SaveManager } = await import('../src/core/SaveManager');

    // Corrupt / negative / non-finite guard checks
    expect(computeRunGemCreditDelta(Number.NaN, 0)).toBe(0);
    expect(computeRunGemCreditDelta(5, Number.NaN)).toBe(5);
    expect(computeRunGemCreditDelta(-4, 0)).toBe(0);
    expect(computeRunGemCreditDelta(2, 5)).toBe(0);
    expect(computeRunGemCreditDelta(Number.POSITIVE_INFINITY, 1)).toBe(0);

    const memStore = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, v);
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
      },
      addEventListener: () => {},
    };
    try {
      const saveMgr = new SaveManager();
      let gemsCreditedThisRun = 0;

      // 1. First Defeat mid-run (50% progress, 40 kills, 2 breaks)
      const firstDefeat = computeRunGemPayout({
        enemiesDefeated: 40,
        tiresBroken: 1,
        drumsAndNodesBroken: 1,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.5,
      });
      expect(firstDefeat.totalGems).toBeGreaterThanOrEqual(2);
      const delta1 = computeRunGemCreditDelta(firstDefeat.totalGems, gemsCreditedThisRun);
      gemsCreditedThisRun += delta1;
      saveMgr.update((d) => {
        d.gems += delta1;
      });
      expect(saveMgr.getData().gems).toBe(firstDefeat.totalGems);

      // 2. Second Chance revive -> dies again immediately with identical run stats -> ZERO double credit!
      const secondDefeatSameStats = computeRunGemPayout({
        enemiesDefeated: 40,
        tiresBroken: 1,
        drumsAndNodesBroken: 1,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.5,
      });
      const delta2 = computeRunGemCreditDelta(
        secondDefeatSameStats.totalGems,
        gemsCreditedThisRun
      );
      expect(delta2).toBe(0);
      gemsCreditedThisRun += delta2;
      saveMgr.update((d) => {
        d.gems += delta2;
      });
      expect(saveMgr.getData().gems).toBe(firstDefeat.totalGems);

      // 3. Comeback Boss Victory after Second Chance -> credits ONLY incremental delta
      const comebackVictory = computeRunGemPayout({
        enemiesDefeated: 200,
        tiresBroken: 4,
        drumsAndNodesBroken: 4,
        bossHits: 60,
        bossSegmentsBroken: 2,
        clearedStage: true,
        progressRatio: 1.0,
      });
      expect(comebackVictory.totalGems).toBeGreaterThan(firstDefeat.totalGems);
      const delta3 = computeRunGemCreditDelta(comebackVictory.totalGems, gemsCreditedThisRun);
      expect(delta3).toBe(comebackVictory.totalGems - firstDefeat.totalGems);
      gemsCreditedThisRun += delta3;
      saveMgr.update((d) => {
        d.gems += delta3;
      });
      expect(saveMgr.getData().gems).toBe(comebackVictory.totalGems);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('M4-C: integrates legacy v9.2 save migration, Hub +1 SOLDIER Gem boosts atop 9/9 MAX Vanguard, Damage Gem Evolution Jump, and QUALITY persistence', async () => {
    const { SaveManager, SAVE_STORAGE_KEY } = await import('../src/core/SaveManager');
    const {
      attemptGemEvolutionJump,
      getGemSoldierBoostCost,
      getStarterWeaponTier,
      getStartingSquadCount,
      MAX_GEM_SOLDIER_BOOST,
      MAX_STARTING_SQUAD_LEVEL,
    } = await import('../src/math/progressionMath');

    const memStore = new Map<string, string>();
    // Seed a legacy v9.2 save JSON (strictly lacking `gems` and `settings.quality`)
    memStore.set(
      SAVE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        coins: 420,
        selectedMode: 'CAMPAIGN',
        selectedStage: 2,
        unlockedStage: 3,
        difficulty: 'HARD',
        upgrades: {
          startingSquad: MAX_STARTING_SQUAD_LEVEL,
          fireRate: 2,
          bulletPower: 3,
          warChest: 1,
        },
        settings: {
          muted: false,
          haptics: true,
          skinTheme: 'TACTICAL',
        },
      })
    );

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, v);
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
      },
      addEventListener: () => {},
    };
    try {
      const mgr = new SaveManager();
      const loaded = mgr.getData();
      expect(loaded.gems).toBe(0);
      expect(loaded.settings.quality).toBe('hd');
      expect(getStartingSquadCount(loaded.upgrades.startingSquad)).toBe(9);
      expect(getStarterWeaponTier(loaded.upgrades.bulletPower)).toBe(1);

      // Award 10 Star Gems and stack all 3 pre-run +1 SOLDIER boosts (1 + 2 + 3 = 6 Gems)
      mgr.update((d) => {
        d.gems += 10;
      });
      let queuedBonus = 0;
      const costs: number[] = [];
      for (let i = 0; i < MAX_GEM_SOLDIER_BOOST; i++) {
        const c = getGemSoldierBoostCost(queuedBonus);
        costs.push(c);
        expect(mgr.getData().gems).toBeGreaterThanOrEqual(c);
        mgr.update((d) => {
          d.gems -= c;
        });
        queuedBonus += 1;
      }
      expect(costs).toEqual([1, 2, 3]);
      expect(queuedBonus).toBe(3);
      expect(mgr.getData().gems).toBe(4);
      // Effective launch squad stacks cleanly atop 9/9 MAX Vanguard
      expect(getStartingSquadCount(mgr.getData().upgrades.startingSquad) + queuedBonus).toBe(12);
      // 4th stack is capped at MAX_GEM_SOLDIER_BOOST
      expect(queuedBonus < MAX_GEM_SOLDIER_BOOST).toBe(false);

      // Damage Evolution Jump from bulletPower 3 -> 5 (cost 4 Gems, Tier 1 -> Tier 2 v9.4.0 starter cap)
      const jump = attemptGemEvolutionJump(mgr.getData());
      expect(jump.ok).toBe(true);
      expect(jump.offer?.gemCost).toBe(4);
      expect(jump.offer?.targetLevel).toBe(5);
      mgr.save(jump.save);
      expect(mgr.getData().gems).toBe(0);
      expect(mgr.getData().upgrades.bulletPower).toBe(5);
      expect(getStarterWeaponTier(mgr.getData().upgrades.bulletPower)).toBe(2);

      // Toggle graphics quality HD -> MED and verify reload persistence
      mgr.update((d) => {
        d.settings.quality = 'med';
      });
      const reloaded = new SaveManager().getData();
      expect(reloaded.gems).toBe(0);
      expect(reloaded.upgrades.bulletPower).toBe(5);
      expect(reloaded.settings.quality).toBe('med');

      // Reset Campaign Data restores gems === 0 and quality === 'hd'
      const fresh = mgr.reset();
      expect(fresh.gems).toBe(0);
      expect(fresh.settings.quality).toBe('hd');
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('M4-D: chains Split slide-out WEAPON claims -> Always-Upgrade Overcharge (MK-II..IV) -> SquadController/BulletPool.overchargeRank & weapon badges', async () => {
    await withFakeCanvasDom(async () => {
      const { SplitCausewayController } = await import(
        '../src/entities/SplitCausewayController'
      );
      const { SquadController } = await import('../src/entities/SquadController');
      const {
        formatWeaponBadge,
        getWeaponOverchargeMultiplier,
        MAX_WEAPON_OVERCHARGE,
        resolveWeaponPickup,
      } = await import('../src/math/weaponMath');

      const splitStage1 = generateSplitCausewayStage(1);
      expect(splitStage1.splitCauseway?.laneCount).toBe(2);
      const ctrl = new SplitCausewayController();
      ctrl.configure(splitStage1.splitCauseway!, 0);
      expect(ctrl.laneCount).toBe(2);

      const squad = new SquadController();
      squad.resetForRun(10);
      squad.x = ctrl.leftLaneCenterX;
      squad.z = 0;

      // Claim 7 consecutive tier-1 weapon drops slid down-lane:
      // 4 advances (Lv1->Lv2->Lv3->Lv4->Lv5) + 3 Overcharges (MK-II, MK-III, MK-IV)
      const claimedTiers: number[] = [];
      for (let dropIdx = 0; dropIdx < 7; dropIdx++) {
        ctrl.spawnSlideOutReward(
          ctrl.leftLaneCenterX,
          -6.0,
          { kind: 'WEAPON', weaponTier: 1 },
          false
        );
        expect(ctrl.activeSlidePickupCount).toBe(1);

        let claimedThisStep = false;
        for (let tick = 0; tick < 80 && !claimedThisStep; tick++) {
          ctrl.updateSlidePickups(1 / 30, squad.x, squad.z, 1.5, (claim) => {
            claimedThisStep = true;
            expect(Number.isFinite(claim.x)).toBe(true);
            expect(Number.isFinite(claim.z)).toBe(true);
            if (claim.reward.kind === 'WEAPON') {
              const effectiveLaunchTier = Math.min(
                5,
                Math.max(squad.weaponTier + 1, claim.reward.weaponTier)
              );
              claimedTiers.push(effectiveLaunchTier);
              const res = resolveWeaponPickup(
                squad.weaponTier,
                claim.reward.weaponTier,
                'TACTICAL',
                squad.weaponOvercharge
              );
              expect(res.upgraded).toBe(true);
              squad.weaponTier = res.equippedTier;
              squad.weaponOvercharge = res.overchargeRank;
            }
          });
        }
        expect(claimedThisStep).toBe(true);
        expect(ctrl.activeSlidePickupCount).toBe(0);
      }

      expect(claimedTiers).toEqual([2, 3, 4, 5, 5, 5, 5]);
      expect(squad.weaponTier).toBe(5);
      expect(squad.weaponOvercharge).toBe(MAX_WEAPON_OVERCHARGE);

      // Verify exact integer DPS bonus percentages (zero IEEE-754 float noise) & badges
      expect(Math.round((getWeaponOverchargeMultiplier(1) - 1) * 100)).toBe(14);
      expect(Math.round((getWeaponOverchargeMultiplier(2) - 1) * 100)).toBe(28);
      expect(Math.round((getWeaponOverchargeMultiplier(3) - 1) * 100)).toBe(42);
      expect(formatWeaponBadge(5, 1, 'TACTICAL')).toBe('Lv5 PLASMA ★II');
      expect(formatWeaponBadge(5, 3, 'TACTICAL')).toBe('Lv5 PLASMA ★IV');
      expect(formatWeaponBadge(5, 2, 'UNICORN')).toBe('Lv5 ALICORN ★III');

      // Verify SquadController stamps BulletPool.overchargeRank across ranks 0..3
      const bulletPool = new BulletPool(256);
      for (const rank of [0, 1, 2, 3]) {
        bulletPool.clear();
        squad.weaponTier = 5;
        squad.weaponOvercharge = rank;
        squad.updateMovement(1 / 60, 0, false, false, false);
        let fired = false;
        for (let f = 0; f < 30 && !fired; f++) {
          fired = squad.updateAutoFire(1 / 60, 1, 1, bulletPool, 42, 0);
        }
        expect(fired).toBe(true);
        expect(bulletPool.activeCount).toBeGreaterThan(0);
        for (let b = 0; b < bulletPool.activeCount; b++) {
          expect(bulletPool.overchargeRank[b]).toBe(rank);
        }
      }
    });
  });

  it('M4-E: enforces portrait HUD DOM invariants (zero nested buttons, compact-defeat Gem visibility, required IDs) and full Unicorn CSS parity', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');

    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');

    // 1. All required M4 DOM IDs exist in index.html
    for (const id of [
      'btn-hub-mode-summary',
      'hub-mode-summary-text',
      'hub-controls-popover',
      'gem-pill',
      'gem-count',
      'gem-spend-pop',
      'side-recruit-rail',
      'btn-gem-soldier',
      'gem-soldier-queued',
      'gem-soldier-title',
      'gem-soldier-cost',
      'damage-upgrade-slot',
      'btn-gem-evolve',
      'gem-evolve-label',
      'gem-evolve-cost',
      'btn-toggle-quality',
      'badge-quality',
      'btn-pause-quality',
      'badge-pause-quality',
      'sum-gems-badge',
      'sum-gems-earned',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }

    // 2. Zero nested <button> inside Damage Card [data-upgrade="bulletPower"]
    const slotStart = html.indexOf('id="damage-upgrade-slot"');
    const gemBtnStart = html.indexOf('id="btn-gem-evolve"');
    const dmgBtnStart = html.indexOf('data-upgrade="bulletPower"');
    expect(slotStart).toBeGreaterThan(-1);
    expect(gemBtnStart).toBeGreaterThan(slotStart);
    expect(dmgBtnStart).toBeGreaterThan(gemBtnStart);
    const dmgBtnOpen = html.lastIndexOf('<button', dmgBtnStart);
    const dmgBtnClose = html.indexOf('</button>', dmgBtnStart);
    expect(dmgBtnOpen).toBeGreaterThan(-1);
    expect(dmgBtnClose).toBeGreaterThan(dmgBtnOpen);
    const dmgBtnInner = html.slice(dmgBtnOpen + 7, dmgBtnClose);
    expect(dmgBtnInner).not.toContain('<button');
    // #btn-gem-soldier must NOT carry data-upgrade (excluded from hold-to-buy repeat)
    const gemSoldierIdx = html.indexOf('id="btn-gem-soldier"');
    const gemSoldierTagEnd = html.indexOf('>', gemSoldierIdx);
    expect(html.slice(gemSoldierIdx, gemSoldierTagEnd)).not.toContain('data-upgrade');

    // 3. #sum-gems-badge sits AFTER .payout-hero-box and BEFORE/OUTSIDE .payout-breakdown & .payout-mini-stats
    const heroBoxIdx = html.indexOf('class="payout-hero-box"');
    const heroBoxCloseIdx = html.indexOf('</div>', heroBoxIdx);
    const sumGemsIdx = html.indexOf('id="sum-gems-badge"');
    const breakdownIdx = html.indexOf('class="payout-breakdown"');
    const miniStatsIdx = html.indexOf('class="payout-mini-stats"');
    expect(heroBoxIdx).toBeGreaterThan(-1);
    expect(sumGemsIdx).toBeGreaterThan(heroBoxCloseIdx);
    expect(sumGemsIdx).toBeLessThan(breakdownIdx);
    expect(sumGemsIdx).toBeLessThan(miniStatsIdx);

    // 4. CSS structural guards: Overcharge drop-shadow (clip-path safe) & no translateX(-50%) on .gem-evolve-pill
    const overchargeBlockStart = css.indexOf('.top-weapon-pill.is-overcharged {');
    const overchargeBlockEnd = css.indexOf('}', overchargeBlockStart);
    expect(css.slice(overchargeBlockStart, overchargeBlockEnd)).toContain('filter: drop-shadow(');

    const evolvePillStart = css.indexOf('.gem-evolve-pill {');
    const evolvePillEnd = css.indexOf('}', evolvePillStart);
    expect(css.slice(evolvePillStart, evolvePillEnd)).not.toContain('translateX(-50%)');

    // 5. Full [data-skin="UNICORN"] CSS parity for every new/updated M4 element
    for (const unicornSelector of [
      '.game-viewport[data-skin="UNICORN"] .hub-mode-summary-pill',
      '.game-viewport[data-skin="UNICORN"] .hub-controls-popover',
      '.game-viewport[data-skin="UNICORN"] .gem-pill',
      '.game-viewport[data-skin="UNICORN"] .gem-spend-pop',
      '.game-viewport[data-skin="UNICORN"] .gem-soldier-btn',
      '.game-viewport[data-skin="UNICORN"] .gem-evolve-pill',
      '.game-viewport[data-skin="UNICORN"] .top-weapon-pill.is-overcharged',
      '.game-viewport[data-skin="UNICORN"] .tactical-upg-card .mini-pips__seg.is-filled',
      '.game-viewport[data-skin="UNICORN"] .tactical-upg-card .mini-pips__seg.is-prestige',
      '.game-viewport[data-skin="UNICORN"] .settings-row__badge--quality.is-hd',
      '.game-viewport[data-skin="UNICORN"] .payout-hero-gems',
      '.game-viewport[data-skin="UNICORN"] .ftue-tooltip',
      '.game-viewport[data-skin="UNICORN"] .hud-toast',
    ]) {
      expect(css).toContain(unicornSelector);
    }
  });

  it('M4-F: preserves denied-tap Gem feedback via aria-disabled, closes Mode Popover on rail/slot pointerdown, enforces Unicorn state specificity parity, and clears portrait FTUE below #hub-left-tools', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');

    const hudTs = readFileSync(resolve(process.cwd(), 'src/ui/HudController.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');

    // 1. Visible Gem buttons must stay clickable (aria-disabled, not native disabled) so deny shake/SFX fire
    expect(hudTs).not.toContain('this.btnGemEvolve.disabled = !canAffordSkip');
    expect(hudTs).not.toContain('this.btnGemSoldier.disabled = gemMaxed || !canAffordGem');
    expect(hudTs).toContain("this.btnGemEvolve.setAttribute('aria-disabled', String(!canAffordSkip))");
    expect(hudTs).toContain(
      "this.btnGemSoldier.setAttribute('aria-disabled', String(gemMaxed || !canAffordGem))"
    );
    expect(hudTs).toContain('this.btnGemEvolve.disabled = false;');
    expect(hudTs).toContain('this.btnGemSoldier.disabled = false;');

    // 2. sideRecruitRailEl and damageUpgradeSlotEl pointerdown handlers must close Mode Popover
    const railDownIdx = hudTs.indexOf("this.sideRecruitRailEl.addEventListener('pointerdown'");
    const railDownEnd = hudTs.indexOf('});', railDownIdx);
    expect(railDownIdx).toBeGreaterThan(-1);
    expect(hudTs.slice(railDownIdx, railDownEnd)).toContain('this.closeModePopover();');

    const slotDownIdx = hudTs.indexOf("this.damageUpgradeSlotEl.addEventListener('pointerdown'");
    const slotDownEnd = hudTs.indexOf('});', slotDownIdx);
    expect(slotDownIdx).toBeGreaterThan(-1);
    expect(hudTs.slice(slotDownIdx, slotDownEnd)).toContain('this.closeModePopover();');

    // 3. Gem button :active press-sink scoped to .is-affordable (not :not(:disabled))
    expect(css).toContain('.gem-soldier-btn.is-affordable:active');
    expect(css).toContain('.gem-evolve-pill.is-affordable:active');
    expect(css).not.toContain('.gem-soldier-btn:active:not(:disabled)');
    expect(css).not.toContain('.gem-evolve-pill:active:not(:disabled)');

    // 4. Unicorn (0,4,0) state overrides sit AFTER their (0,3,0) Unicorn base rules
    const uniModeBase = css.indexOf('.game-viewport[data-skin="UNICORN"] .hub-mode-summary-pill {');
    const uniModeHard = css.indexOf(
      '.game-viewport[data-skin="UNICORN"] .hub-mode-summary-pill.is-hard'
    );
    const uniModeNightmare = css.indexOf(
      '.game-viewport[data-skin="UNICORN"] .hub-mode-summary-pill.is-nightmare'
    );
    expect(uniModeBase).toBeGreaterThan(-1);
    expect(uniModeHard).toBeGreaterThan(uniModeBase);
    expect(uniModeNightmare).toBeGreaterThan(uniModeBase);

    const uniGemBase = css.indexOf('.game-viewport[data-skin="UNICORN"] .gem-soldier-btn {');
    const uniGemMaxed = css.indexOf('.game-viewport[data-skin="UNICORN"] .gem-soldier-btn.is-maxed');
    const uniGemMaxedCost = css.indexOf(
      '.game-viewport[data-skin="UNICORN"] .gem-soldier-btn.is-maxed .gem-soldier-btn__cost'
    );
    expect(uniGemBase).toBeGreaterThan(-1);
    expect(uniGemMaxed).toBeGreaterThan(uniGemBase);
    expect(uniGemMaxedCost).toBeGreaterThan(uniGemMaxed);

    // 5. Portrait .ftue-tooltip top clears #hub-left-tools vertical stack (3 x 40px + 2 x 6px = 132px)
    const ftueMatch = css.match(
      /\.ftue-tooltip\s*\{[^}]*top:\s*calc\(var\(--safe-top-pad\)\s*\+\s*(\d+)px\)/
    );
    expect(ftueMatch).not.toBeNull();
    expect(Number(ftueMatch![1])).toBeGreaterThanOrEqual(140);
  });

  it('verifies Boss approach seismic slams & 1.35x Golden Crit Lane, Brute Exposed 1.5x Crit & revive pushback, bullet knockback/hit-slow, and nearest-Z probing', async () => {
    const THREE = await import('three');
    const { BossEntity } = await import('../src/entities/BossEntity');
    const { MidBridgeBrute } = await import('../src/entities/MidBridgeBrute');
    const { EnemyWaveSlot } = await import('../src/entities/EnemyWave');
    const { SplitCausewayController } = await import('../src/entities/SplitCausewayController');
    const { SupplyDrumSlot } = await import('../src/entities/SupplyDrum');
    const { TireWeaponStackSlot } = await import('../src/entities/TireWeaponStack');

    // 1. Boss approach seismic lane slam (<= 24m) & Moving Golden Weak-Point Crit Lane (1.35x) while keeping salvoDamage === 0
    const scene = new THREE.Scene();
    const boss = new BossEntity(scene);
    boss.configure(CAMPAIGN_STAGES[0].boss, 200);
    expect(boss.salvoDamage).toBe(0);

    const wpX = boss.activeWeakPointLaneX;
    const offWpX = wpX === 0 ? 2.0 : 0;
    expect(boss.getWeakPointMultiplier(wpX)).toBeCloseTo(1.35, 4);
    expect(boss.getWeakPointMultiplier(offWpX)).toBeCloseTo(1.0, 4);

    // Crit shot deals 1.35x more damage than non-crit shot
    const hp0 = boss.currentHp;
    boss.tryBulletHit(offWpX, boss.z, boss.z + 2, 100, 1.0, -1);
    const nonCritDmg = hp0 - boss.currentHp;
    const hp1 = boss.currentHp;
    boss.tryBulletHit(wpX, boss.z, boss.z + 2, 100, 1.0, -1);
    const critDmg = hp1 - boss.currentHp;
    expect(critDmg / nonCritDmg).toBeCloseTo(1.35, 2);

    // Approach telegraph fires within 24m while preserving zero ranged salvos
    let sawWarning = false;
    let sawSlamOrDodge = false;
    for (let s = 0; s < 120; s++) {
      boss.update(0.05, true, 0, boss.z + 18, 25, 1.0);
      if (boss.lastStepSalvoWarning) sawWarning = true;
      if (boss.lastStepSlamDamage > 0 || boss.lastStepSalvoDodgedCount > 0) {
        sawSlamOrDodge = true;
      }
      expect(boss.lastStepSalvoLaunched).toBe(false);
    }
    expect(sawWarning).toBe(true);
    expect(sawSlamOrDodge).toBe(true);

    // 2. MidBridgeBrute Exposed 1.5x Crit window & revive pushback
    const brute = new MidBridgeBrute(0);
    brute.configure({
      z: -50,
      name: 'Siege Goliath',
      initialX: 0,
      maxHp: 1000,
      speed: 1.5,
      clubDamage: 10,
      coinReward: 20,
    });
    const bHp0 = brute.hp;
    brute.tryBulletHit(0, -50, -49, 100, -1, -40);
    const baseBruteDmg = bHp0 - brute.hp;
    brute.triggerExposedWindow(1.65);
    expect(brute.isExposed).toBe(true);
    const bHp1 = brute.hp;
    brute.tryBulletHit(0, -50, -49, 100, -1, -40);
    const exposedBruteDmg = bHp1 - brute.hp;
    expect(exposedBruteDmg / baseBruteDmg).toBeCloseTo(1.5, 2);

    const zBeforePush = brute.z;
    brute.pushBackForRevive(6.5);
    expect(brute.z).toBeCloseTo(zBeforePush - 6.5, 3);

    // 3. EnemyWave bullet knockback, hit-slow, and armorBonus against Heavies
    const wave = new EnemyWaveSlot(0);
    wave.configure({
      z: -40,
      lane: 'CENTER',
      count: 6,
      hpPerEnemy: 100,
      speed: 3.0,
      heavyCount: 2,
      formation: 'WEDGE_BLITZ',
    });
    const probeZ = wave.probeBulletHitZ(0, -40.8, -38.5, -1);
    expect(probeZ).toBeGreaterThan(-Infinity);
    const hits = wave.tryBulletHit(0, -40.8, -38.5, 20, -1, 0.14, 1.25);
    expect(hits).toBe(0); // survived hit with knockback & hit-slow applied

    // 4. SplitCausewayController bullet knockback & armorBonus against right-corridor horde
    const splitCtrl = new SplitCausewayController();
    const splitStage = generateSplitCausewayStage(1);
    splitCtrl.configure(splitStage.splitCauseway!, 0);
    const frontTarget = splitCtrl.getClosestRightTarget(60);
    expect(frontTarget).not.toBeNull();
    const splitHit = splitCtrl.tryRightArmyBulletHit(
      frontTarget!.x,
      frontTarget!.z - 0.3,
      frontTarget!.z + 0.6,
      10,
      -1,
      0.12,
      1.25
    );
    expect(splitHit.status).not.toBe('MISS');

    // 5. Nearest-Z physical probe ordering: closer Drum (-25) beats farther Tire Stack (-26.2) along same ray
    const drum = new SupplyDrumSlot(0);
    drum.configure({
      z: -25,
      lane: 'CENTER',
      hp: 100,
      rewardType: 'COINS',
      rewardValue: 10,
    });
    const tire = new TireWeaponStackSlot(0);
    tire.configure({
      z: -26.2,
      lane: 'CENTER',
      breakCount: 100,
      coinReward: 10,
    });
    const zDrum = drum.probeBulletHitZ(0, -27, -24, -1);
    const zTire = tire.probeBulletHitZ(0, -27, -24, -1);
    expect(zDrum).toBeGreaterThan(zTire);
  });
});
