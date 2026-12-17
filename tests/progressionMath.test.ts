import { describe, expect, it } from 'vitest';
import {
  attemptPurchaseUpgrade,
  computeRunCoinPayout,
  computeUpgradeCost,
  DIFFICULTY_ORDER,
  formatCoinAmount,
  formatObstacleHp,
  getBulletPowerMultiplier,
  getDifficultyProfile,
  getFireRateMultiplier,
  getStarterWeaponTier,
  getStartingSquadCount,
  getWarChestMultiplier,
  getWeaponEvolutionProgress,
  MAX_STARTING_SQUAD_LEVEL,
} from '../src/math/progressionMath';

describe('progressionMath', () => {
  it('follows the v8.2 Skill+Progression exponential upgrade cost curves', () => {
    expect(computeUpgradeCost('fireRate', 0)).toBe(40);
    expect(computeUpgradeCost('fireRate', 1)).toBe(Math.round(40 * 1.42));
    expect(computeUpgradeCost('bulletPower', 3)).toBe(Math.round(45 * Math.pow(1.44, 3)));
    expect(computeUpgradeCost('warChest', 2)).toBe(Math.round(45 * Math.pow(1.40, 2)));
    expect(computeUpgradeCost('startingSquad', 2)).toBe(Math.round(110 * Math.pow(1.72, 2)));
  });

  it('computes v8.2 smooth diminishing-returns stat multipliers and caps startingSquad at MAX_STARTING_SQUAD_LEVEL (8)', () => {
    expect(MAX_STARTING_SQUAD_LEVEL).toBe(8);
    expect(getFireRateMultiplier(0)).toBe(1);
    expect(getFireRateMultiplier(4)).toBeCloseTo(1 + (0.055 * 4) / (1 + 0.045 * 4), 5);
    expect(getBulletPowerMultiplier(2)).toBeCloseTo(1 + (0.085 * 2) / (1 + 0.038 * 2), 5);
    expect(getWarChestMultiplier(4)).toBeCloseTo(1 + (0.10 * 4) / (1 + 0.025 * 4), 5);

    // Diminishing returns: marginal gain from lv10->lv11 is strictly smaller than lv0->lv1, yet always positive
    const fireGainEarly = getFireRateMultiplier(1) - getFireRateMultiplier(0);
    const fireGainLate = getFireRateMultiplier(11) - getFireRateMultiplier(10);
    expect(fireGainLate).toBeGreaterThan(0);
    expect(fireGainLate).toBeLessThan(fireGainEarly);

    const powerGainEarly = getBulletPowerMultiplier(1) - getBulletPowerMultiplier(0);
    const powerGainLate = getBulletPowerMultiplier(11) - getBulletPowerMultiplier(10);
    expect(powerGainLate).toBeGreaterThan(0);
    expect(powerGainLate).toBeLessThan(powerGainEarly);

    expect(getStartingSquadCount(0)).toBe(1);
    expect(getStartingSquadCount(MAX_STARTING_SQUAD_LEVEL)).toBe(9);
    expect(getStartingSquadCount(99)).toBe(9);
  });

  it('defines strictly escalating NORMAL, HARD, and NIGHTMARE difficulty tier profiles with Normal swarm flags', () => {
    expect(DIFFICULTY_ORDER).toEqual(['NORMAL', 'HARD', 'NIGHTMARE']);
    const normal = getDifficultyProfile('NORMAL');
    const hard = getDifficultyProfile('HARD');
    const nightmare = getDifficultyProfile('NIGHTMARE');

    expect(normal.coinMultiplier).toBe(1.0);
    expect(hard.coinMultiplier).toBe(1.5);
    expect(nightmare.coinMultiplier).toBe(2.25);

    expect(normal.enableWaveShooters).toBe(false);
    expect(normal.enableWaveHeavies).toBe(false);
    expect(normal.enableWaveChargers).toBe(false);
    expect(normal.enableBruteAmbush).toBe(false);
    expect(normal.midBruteCount).toBe(2);

    expect(hard.enableWaveShooters).toBe(true);
    expect(hard.enableWaveHeavies).toBe(true);
    expect(hard.enableWaveChargers).toBe(true);
    expect(hard.enableBruteAmbush).toBe(true);
    expect(hard.midBruteCount).toBe(3);

    expect(nightmare.enableWaveShooters).toBe(true);
    expect(nightmare.midBruteCount).toBe(3);

    expect(hard.enemyHpMult).toBeGreaterThan(normal.enemyHpMult);
    expect(nightmare.enemyHpMult).toBeGreaterThan(hard.enemyHpMult);
    expect(hard.bossHpMult).toBeGreaterThan(normal.bossHpMult);
    expect(nightmare.bossHpMult).toBeGreaterThan(hard.bossHpMult);
    expect(hard.drumHpMult).toBeGreaterThan(normal.drumHpMult);
    expect(nightmare.drumHpMult).toBeGreaterThan(hard.drumHpMult);
    expect(hard.enemyBoltDamage).toBeGreaterThan(normal.enemyBoltDamage);
    expect(nightmare.enemyBoltDamage).toBeGreaterThan(hard.enemyBoltDamage);
    // Normal leans into big squishier swarms (higher waveCountMult, lower enemyHpMult)
    expect(normal.waveCountMult).toBeGreaterThan(hard.waveCountMult);
    expect(normal.enemyHpMult).toBeLessThan(0.75);
  });

  it('formats large coins with K/M/B suffixes while keeping < 10,000 obstacle/Brute HP raw integers', () => {
    expect(formatCoinAmount(950)).toBe('950');
    expect(formatCoinAmount(1250)).toBe('1.25K');
    expect(formatCoinAmount(48500)).toBe('48.5K');
    expect(formatCoinAmount(2400000)).toBe('2.4M');

    expect(formatObstacleHp(1750)).toBe('1750');
    expect(formatObstacleHp(8508)).toBe('8508');
    expect(formatObstacleHp(12500)).toBe('12.5K');
    expect(formatObstacleHp(76000)).toBe('76K');
  });

  it('deducts coins and increments level on valid upgrade purchase, rejecting insufficient coins or capped squad', () => {
    const base = { fireRate: 0, bulletPower: 0, startingSquad: 0, warChest: 0 };
    const fail = attemptPurchaseUpgrade(10, base, 'fireRate');
    expect(fail.purchased).toBe(false);
    expect(fail.remainingCoins).toBe(10);

    const ok = attemptPurchaseUpgrade(60, base, 'fireRate');
    expect(ok.purchased).toBe(true);
    expect(ok.remainingCoins).toBe(20);
    expect(ok.nextUpgrades.fireRate).toBe(1);

    const cappedSquad = { ...base, startingSquad: MAX_STARTING_SQUAD_LEVEL };
    const failCap = attemptPurchaseUpgrade(99999, cappedSquad, 'startingSquad');
    expect(failCap.purchased).toBe(false);
  });

  it('awards end-of-run distance and clear bonus coins scaled by Bounty (warChest) and Difficulty multipliers', () => {
    const expectedWarChest = getWarChestMultiplier(2);
    const partial = computeRunCoinPayout({
      progressRatio: 0.45,
      stageNumber: 1,
      enemiesDefeated: 0,
      bonusCoinsCollected: 0,
      bossRewardCoins: 260,
      clearedStage: false,
      warChestLevel: 2,
      difficultyMultiplier: 1.5,
    });

    expect(partial.distanceCoins).toBeGreaterThan(0);
    expect(partial.warChestMultiplier).toBeCloseTo(expectedWarChest, 5);
    expect(partial.difficultyMultiplier).toBe(1.5);
    expect(partial.totalCoinsEarned).toBe(
      Math.round(partial.distanceCoins * expectedWarChest * 1.5)
    );
  });

  it('maintains strictly monotonic Siege Goliath HP, Boss HP, v8.7 Normal arcade transforms, and Hard/Nightmare escalation across all 10 Campaign sectors', async () => {
    const { applyDifficultyToStage, CAMPAIGN_STAGES } = await import('../src/core/StageData');
    expect(CAMPAIGN_STAGES).toHaveLength(10);
    expect(CAMPAIGN_STAGES[0].boss.maxHp).toBe(18000);
    expect(CAMPAIGN_STAGES[9].boss.maxHp).toBe(92000);
    expect(CAMPAIGN_STAGES[0].boss.salvoLanes).toBe(2);

    for (let i = 1; i < CAMPAIGN_STAGES.length; i++) {
      const prev = CAMPAIGN_STAGES[i - 1];
      const curr = CAMPAIGN_STAGES[i];
      expect(curr.boss.maxHp).toBeGreaterThan(prev.boss.maxHp);
      expect(curr.boss.salvoLanes).toBe(2);
      expect(curr.midBrute).toBeDefined();
      expect(prev.midBrute).toBeDefined();
      expect(curr.midBrute!.maxHp).toBeGreaterThan(prev.midBrute!.maxHp);
    }

    // applyDifficultyToStage produces Normal v8.7 arcade mode, Hard tactical tier, and Nightmare gauntlet without mutating base stages
    const baseS1 = CAMPAIGN_STAGES[0];
    const normS1 = applyDifficultyToStage(baseS1, 'NORMAL');
    const hardS1 = applyDifficultyToStage(baseS1, 'HARD');
    const nmS1 = applyDifficultyToStage(baseS1, 'NIGHTMARE');
    expect(baseS1.boss.maxHp).toBe(18000);

    // Normal v8.7: zero gate decay, Twin Giant Brutes side-by-side at ~48%, 3-lane gate rows, opening -8 surge gate, X0.10 rescue gate, 0 shooters/heavies/chargers
    const normal = getDifficultyProfile('NORMAL');
    const hard = getDifficultyProfile('HARD');
    const nightmare = getDifficultyProfile('NIGHTMARE');
    expect(normal.gateDecayGraceSec).toBe(Infinity);
    expect(normal.lethalBarricadeCrash).toBe(false);
    expect(hard.lethalBarricadeCrash).toBe(true);
    expect(nightmare.lethalBarricadeCrash).toBe(true);
    expect(normS1.boss.maxHp).toBe(Math.round(18000 * 0.80));
    expect(normS1.trackLength).toBe(540);
    expect(normS1.enemyWaves).toHaveLength(6);
    expect(normS1.midBrutes).toHaveLength(2);
    expect(normS1.midBrutes![0].initialX).toBeLessThan(0);
    expect(normS1.midBrutes![1].initialX).toBeGreaterThan(0);
    expect(normS1.midBrutes![0].z).toBe(normS1.midBrutes![1].z);
    const bruteRatio = Math.abs(normS1.midBrutes![0].z) / normS1.trackLength;
    expect(bruteRatio).toBeGreaterThan(0.45);
    expect(bruteRatio).toBeLessThan(0.55);
    expect(normS1.gatePairs).toHaveLength(5);
    expect(normS1.gatePairs[0].full?.operator).toBe('ADD');
    expect(normS1.gatePairs[0].full?.initialValue).toBe(-8);
    expect(normS1.gatePairs.some((gp) => Boolean(gp.center))).toBe(true);
    expect(
      normS1.gatePairs.some(
        (gp) => gp.full?.operator === 'MUL' && Math.abs(gp.full.initialValue - 0.1) < 0.01
      )
    ).toBe(true);
    expect(
      normS1.gatePairs.every(
        (gp) =>
          (gp.left?.operator !== 'DIV') &&
          (gp.center?.operator !== 'DIV') &&
          (gp.right?.operator !== 'DIV') &&
          !(gp.left?.isLocked && gp.left.initialValue < 0) &&
          !(gp.center?.isLocked && gp.center.initialValue < 0) &&
          !(gp.right?.isLocked && gp.right.initialValue < 0)
      )
    ).toBe(true);
    expect(normS1.enemyWaves.every((w) => (w.shooterCount ?? 0) === 0)).toBe(true);
    expect(normS1.enemyWaves.every((w) => (w.heavyCount ?? 0) === 0)).toBe(true);
    expect(normS1.enemyWaves.every((w) => (w.chargerCount ?? 0) === 0)).toBe(true);
    expect(normS1.enemyWaves[0].count).toBeLessThanOrEqual(24); // sparse opener
    expect(normS1.enemyWaves[normS1.enemyWaves.length - 1].count).toBeGreaterThanOrEqual(216);
    expect(normS1.enemyWaves[normS1.enemyWaves.length - 1].count).toBeLessThanOrEqual(224);
    expect(normS1.enemyWaves.some((w) => (w.explosiveBarrels ?? 0) >= 1)).toBe(true);
    expect(normS1.enemyWaves.some((w) => (w.goldenRunners ?? 0) >= 1)).toBe(true);
    expect(normS1.enemyWaves[0].hpPerEnemy).toBeLessThan(baseS1.enemyWaves[0].hpPerEnemy);

    // Proportional barricade crash attrition on Normal preserves surviving squad rather than 1-frame wipeout
    const { computeBarricadeCrashAttrition } = await import('../src/entities/TireWeaponStack');
    expect(computeBarricadeCrashAttrition(0, 100, 100)).toBe(0);
    const fullCrashLoss = computeBarricadeCrashAttrition(40, 100, 100);
    const chippedCrashLoss = computeBarricadeCrashAttrition(40, 10, 100);
    expect(fullCrashLoss).toBeGreaterThan(chippedCrashLoss);
    expect(fullCrashLoss).toBeLessThan(40);
    expect(chippedCrashLoss).toBeGreaterThanOrEqual(4);

    // Hard & Nightmare: escalating Boss/Enemy HP, all 3 Brutes, shooters/heavies/chargers restored
    expect(hardS1.boss.maxHp).toBeGreaterThan(normS1.boss.maxHp);
    expect(nmS1.boss.maxHp).toBeGreaterThan(hardS1.boss.maxHp);
    expect(hardS1.midBrutes).toHaveLength(3);
    expect(nmS1.midBrutes).toHaveLength(3);
    expect(hardS1.enemyWaves.some((w) => (w.shooterCount ?? 0) > 0)).toBe(true);
    expect(hardS1.enemyWaves.some((w) => (w.heavyCount ?? 0) > 0)).toBe(true);
    expect(hardS1.enemyWaves.some((w) => (w.chargerCount ?? 0) > 0)).toBe(true);
    expect(hardS1.enemyWaves[0].count).toBeGreaterThan(baseS1.enemyWaves[0].count);
    expect(nmS1.enemyWaves[0].count).toBeGreaterThan(hardS1.enemyWaves[0].count);
    expect(nmS1.enemyWaves[nmS1.enemyWaves.length - 1].count).toBeLessThanOrEqual(240);
    expect(hardS1.enemyWaves[0].hpPerEnemy).toBeGreaterThan(normS1.enemyWaves[0].hpPerEnemy);
    expect(nmS1.enemyWaves[0].hpPerEnemy).toBeGreaterThan(hardS1.enemyWaves[0].hpPerEnemy);
    expect(nmS1.boss.salvoInterval).toBeLessThan(hardS1.boss.salvoInterval);

    // Split Causeway Normal parity: 1 Goliath, zero shooters/heavies/chargers, smoother opener startZ=34 & softer barrels 1..3
    const normSplit = applyDifficultyToStage(CAMPAIGN_STAGES[1], 'NORMAL');
    const hardSplit = applyDifficultyToStage(CAMPAIGN_STAGES[1], 'HARD');
    expect(normSplit.splitCauseway).toBeDefined();
    expect(normSplit.splitCauseway!.goliathSpawns).toHaveLength(1);
    expect(hardSplit.splitCauseway!.goliathSpawns).toHaveLength(3);
    expect(normSplit.splitCauseway!.rightEchelons[0].startZ).toBe(34);
    expect(normSplit.splitCauseway!.leftQueue[0].barrelHp).toBeLessThanOrEqual(32);
    expect(normSplit.splitCauseway!.leftQueue[1].barrelHp).toBeLessThanOrEqual(72);
    expect(normSplit.splitCauseway!.leftQueue[2].barrelHp).toBeLessThanOrEqual(132);
    expect(normSplit.splitCauseway!.rightEchelons.every((e) => e.rank !== 2)).toBe(true);
    expect(normSplit.splitCauseway!.rightEchelons.every((e) => (e.shooterRatio ?? 0) === 0)).toBe(true);
    expect(normSplit.splitCauseway!.rightEchelons.every((e) => (e.chargerRatio ?? 0) === 0)).toBe(true);
    const normSplitTroopers = normSplit.splitCauseway!.rightEchelons.reduce(
      (sum, e) => sum + e.cols * e.rows,
      0
    );
    expect(normSplitTroopers).toBeGreaterThanOrEqual(1100);
    expect(normSplitTroopers).toBeLessThanOrEqual(1600);
    const firstEch = normSplit.splitCauseway!.rightEchelons[0];
    const lastEch = normSplit.splitCauseway!.rightEchelons[normSplit.splitCauseway!.rightEchelons.length - 1];
    expect(firstEch.cols * firstEch.rows).toBeLessThanOrEqual(14);
    expect(lastEch.cols * lastEch.rows).toBeGreaterThanOrEqual(50);
  });

  it('evolves permanent starter weapon tiers at bulletPower milestones Lv4, Lv9, and Lv15', () => {
    expect(getStarterWeaponTier(0)).toBe(1);
    expect(getStarterWeaponTier(3)).toBe(1);
    expect(getStarterWeaponTier(4)).toBe(2);
    expect(getStarterWeaponTier(8)).toBe(2);
    expect(getStarterWeaponTier(9)).toBe(3);
    expect(getStarterWeaponTier(14)).toBe(3);
    expect(getStarterWeaponTier(15)).toBe(4);
    expect(getStarterWeaponTier(25)).toBe(4);

    const p0 = getWeaponEvolutionProgress(0);
    expect(p0.currentTier).toBe(1);
    expect(p0.nextTier).toBe(2);
    expect(p0.currentStep).toBe(0);
    expect(p0.requiredSteps).toBe(4);
    expect(p0.oneTapAway).toBe(false);

    const p3 = getWeaponEvolutionProgress(3);
    expect(p3.currentTier).toBe(1);
    expect(p3.nextTier).toBe(2);
    expect(p3.currentStep).toBe(3);
    expect(p3.requiredSteps).toBe(4);
    expect(p3.nextLevel).toBe(4);
    expect(p3.oneTapAway).toBe(true);

    const p4 = getWeaponEvolutionProgress(4);
    expect(p4.currentTier).toBe(2);
    expect(p4.nextTier).toBe(3);
    expect(p4.currentStep).toBe(0);
    expect(p4.requiredSteps).toBe(5);
    expect(p4.nextLevel).toBe(9);
    expect(p4.oneTapAway).toBe(false);

    const p8 = getWeaponEvolutionProgress(8);
    expect(p8.currentTier).toBe(2);
    expect(p8.nextTier).toBe(3);
    expect(p8.oneTapAway).toBe(true);

    const p14 = getWeaponEvolutionProgress(14);
    expect(p14.currentTier).toBe(3);
    expect(p14.nextTier).toBe(4);
    expect(p14.oneTapAway).toBe(true);

    const p15 = getWeaponEvolutionProgress(15);
    expect(p15.currentTier).toBe(4);
    expect(p15.nextTier).toBeNull();
    expect(p15.nextLevel).toBeNull();
    expect(p15.currentStep).toBe(1);
    expect(p15.requiredSteps).toBe(1);
    expect(p15.oneTapAway).toBe(false);
  });
});
