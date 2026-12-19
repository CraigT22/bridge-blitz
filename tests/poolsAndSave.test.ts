import { describe, expect, it } from 'vitest';
import { GameStateMachine, WIPEOUT_SLOWMO_DURATION } from '../src/core/GameStateMachine';
import { BulletPool, ParticlePool, RagdollPool } from '../src/core/ObjectPool';
import { createDefaultSaveData, sanitizeSaveData } from '../src/core/SaveManager';
import {
  CAMPAIGN_STAGES,
  generateEndlessWaveStage,
  generateSplitCausewayStage,
  getBossVisualProfile,
} from '../src/core/StageData';
import { selectBossSalvoLaneMask } from '../src/entities/BossEntity';
import { EnemyWaveSlot, WAVE_UNIT_ENTITY_STRIDE } from '../src/entities/EnemyWave';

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
      expect(stage.trackLength).toBeGreaterThanOrEqual(740);
      expect(stage.trackLength).toBeLessThanOrEqual(920);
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
        expect(stage.splitCauseway!.marchSpeed).toBeGreaterThanOrEqual(4.4);
        expect(stage.splitCauseway!.leftQueue[0].barrelHp).toBeGreaterThanOrEqual(35);
        expect(stage.splitCauseway!.leftQueue[27].barrelHp).toBeGreaterThanOrEqual(40000);
        expect(stage.splitCauseway!.goliathSpawns[0].speed).toBeGreaterThanOrEqual(3.8);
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
    expect(split1.splitCauseway!.marchSpeed).toBeGreaterThanOrEqual(4.4);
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

    const startZ = boss.z;
    // Break first armor segment (>20% of 5-segment boss HP) -> triggers recoil pushback (-Z)
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.25, 1.0, -1);
    expect(boss.lastStepSegmentBroken).toBe(true);
    expect(boss.z).toBeLessThan(startZ);

    // Drop below 50% HP -> triggers Enrage on next update & periodic Escort Summon shortly after
    boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.30, 1.0, -1);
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

  it('keeps Split Causeway Left Armory & Right Mega-Vault tire-stack HP damage persistent with zero passive decay', async () => {
    const {
      LEFT_LANE_CENTER_X,
      RIGHT_VAULT_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');

    const splitStage = generateSplitCausewayStage(1);
    expect(splitStage.splitCauseway!.rightQueue).toBeDefined();
    expect(splitStage.splitCauseway!.rightQueue!.length).toBe(12);
    expect(splitStage.splitCauseway!.rightQueue![0].reward).toEqual({
      kind: 'GATE',
      operator: 'ADD',
      value: 15,
    });

    const ctrl = new SplitCausewayController();
    ctrl.configure(splitStage.splitCauseway!, 0);

    const startHp = ctrl.getFrontLeftBarrelHp();
    expect(startHp).toBeGreaterThan(20);
    const startRightHp = ctrl.getFrontRightBarrelHp();
    expect(startRightHp).toBeGreaterThanOrEqual(450);

    const hit = ctrl.tryLeftQueueBulletHit(LEFT_LANE_CENTER_X, -10.4, -8.0, 14, -1);
    expect(hit.type).toBe('BARREL_HIT');
    const damagedHp = ctrl.getFrontLeftBarrelHp();
    expect(damagedHp).toBeCloseTo(startHp - 14, 3);

    const rightHit = ctrl.tryRightQueueBulletHit(RIGHT_VAULT_CENTER_X, -10.4, -8.0, 45, -1);
    expect(rightHit.type).toBe('BARREL_HIT');
    const damagedRightHp = ctrl.getFrontRightBarrelHp();
    expect(damagedRightHp).toBeCloseTo(startRightHp - 45, 3);

    // Shift squad center for 3 full seconds while fighting Center-Channel enemies: neither side stack regenerates!
    for (let i = 0; i < 60; i++) {
      ctrl.update(0.05, 0, 0, true);
    }
    expect(ctrl.getFrontLeftBarrelHp()).toBeCloseTo(damagedHp, 4);
    expect(ctrl.getFrontRightBarrelHp()).toBeCloseTo(damagedRightHp, 4);

    // Finish the Right Mega-Jackpot tire stack and verify it awards the +15 vault reward!
    const clearRight = ctrl.tryRightQueueBulletHit(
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

  it('spawns Split Causeway enemies inside the walled Center Channel and steers them toward squadX after clearing dividerTipZ', async () => {
    const {
      LEFT_LANE_CENTER_X,
      SplitCausewayController,
    } = await import('../src/entities/SplitCausewayController');
    const { SPLIT_LEFT_DIVIDER_X, SPLIT_RIGHT_DIVIDER_X } = await import(
      '../src/math/formationMath'
    );

    const splitStage = generateSplitCausewayStage(1);
    const ctrl = new SplitCausewayController();
    ctrl.configure(splitStage.splitCauseway!, 0);

    // All troopers start inside the Center Walled Enemy River [-2.04, +2.04]
    for (let i = 0; i < Math.min(30, ctrl.totalTroopers); i++) {
      expect(ctrl.unitX[i]).toBeGreaterThan(SPLIT_LEFT_DIVIDER_X);
      expect(ctrl.unitX[i]).toBeLessThan(SPLIT_RIGHT_DIVIDER_X);
    }

    // Hold squad in Left Armory Lane (-4.08) until front echelon marches past dividerTipZ (-7.4)
    for (let i = 0; i < 140; i++) {
      ctrl.update(0.05, LEFT_LANE_CENTER_X, 0, true);
    }

    // Front-row chasers must have crossed past dividerTipZ and peeled left toward squadX (-4.08)!
    let crossedAndSteeredLeft = 0;
    for (let i = 0; i < Math.min(20, ctrl.totalTroopers); i++) {
      if (ctrl.unitAlive[i] && ctrl.unitZ[i] > ctrl.dividerTipZ && ctrl.unitX[i] < -1.8) {
        crossedAndSteeredLeft++;
      }
    }
    expect(crossedAndSteeredLeft).toBeGreaterThanOrEqual(2);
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
    expect(opener.aliveCount).toBeGreaterThanOrEqual(40);
    expect(finale.aliveCount).toBe(finaleDef.count);
    expect(finale.aliveCount).toBeGreaterThanOrEqual(320);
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
    for (let i = 0; i < finale.getConfiguredCount(); i++) {
      if (finale.unitZ[i] < finMinZ) finMinZ = finale.unitZ[i];
      if (finale.unitZ[i] > finMaxZ) finMaxZ = finale.unitZ[i];
      expect(finale.unitIsHeavy[i]).toBe(0);
      expect(finale.unitIsShooter[i]).toBe(0);
      expect(finale.unitIsCharger[i]).toBe(0);
    }

    const openerSpan = openMaxZ - openMinZ;
    const finaleSpan = finMaxZ - finMinZ;
    expect(openerSpan).toBeGreaterThanOrEqual(20.0);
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

    // Even factoring 2.6s of Sovereign Titan Enrage Aegis shield (45% damage absorption), 60-squad Lv5 + Lv16 stats clears cleanly < 22s
    const timeTo50Pct = (nm10.boss.maxHp * 0.5) / rawDps;
    const remainingHpAfterAegis = Math.max(0, nm10.boss.maxHp * 0.5 - rawDps * 0.55 * 2.6);
    const timeToKill = timeTo50Pct + 2.6 + remainingHpAfterAegis / (rawDps * 1.18);
    expect(timeToKill).toBeLessThanOrEqual(22);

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

  it('uses continuous lateral check in TireWeaponStack.checkCoreLaneCrash and returns hit wallX from SplitCauseway divider checks', async () => {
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
        width: 256,
        height: 128,
        getContext: () => makeFakeCtx(),
      }),
    };
    try {
      const { TireWeaponStackSlot } = await import('../src/entities/TireWeaponStack');
      const { SplitCausewayController } = await import('../src/entities/SplitCausewayController');
      const { SPLIT_LEFT_DIVIDER_X } = await import('../src/math/formationMath');

      const stack = new TireWeaponStackSlot(0);
      stack.configure({ z: -50, lane: 'CENTER', breakCount: 100, coinReward: 25 });
      expect(stack.checkCoreLaneCrash(1.5, -50)).toBe(true);
      expect(stack.checkCoreLaneCrash(2.2, -50)).toBe(false);
      expect(stack.checkCoreLaneCrash(0, -50.25)).toBe(false);

      const ctrl = new SplitCausewayController();
      const split = generateSplitCausewayStage(1);
      ctrl.configure(split.splitCauseway!, 0);
      const behindTipZ = ctrl.dividerTipZ - 8;
      const aheadTipZ = ctrl.dividerTipZ + 1.0;
      expect(ctrl.checkDividerWallBlock(SPLIT_LEFT_DIVIDER_X - 0.1, behindTipZ, 1.2)).toBeCloseTo(
        SPLIT_LEFT_DIVIDER_X,
        3
      );
      expect(ctrl.checkDividerWallBlock(0.2, behindTipZ, 0.8)).toBeNull();
      expect(ctrl.checkDividerWallBlock(SPLIT_LEFT_DIVIDER_X, aheadTipZ, 0.8)).toBeNull();
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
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
});
