import { describe, expect, it } from 'vitest';
import {
  attemptGemEvolutionJump,
  attemptPurchaseUpgrade,
  computeRunCoinPayout,
  computeRunGemPayout,
  computeUpgradeCost,
  DIFFICULTY_ORDER,
  formatCoinAmount,
  formatObstacleHp,
  GEM_EVOLVE_MAX_GAP,
  getBulletPowerMultiplier,
  getDifficultyProfile,
  getFireRateMultiplier,
  getGemEvolutionJumpOffer,
  getGemSoldierBoostCost,
  getStarterWeaponTier,
  getStartingSquadCount,
  getUpgradeDisplayTitle,
  getWarChestMultiplier,
  getWeaponEvolutionProgress,
  isDifficultyUnlocked,
  isEndlessModeUnlocked,
  isSplitModeUnlocked,
  isUnicornSkinUnlocked,
  MAX_GEM_SOLDIER_BOOST,
  MAX_STARTING_SQUAD_LEVEL,
} from '../src/math/progressionMath';

describe('progressionMath', () => {
  it('follows the Phase 3 arcade exponential upgrade cost curves', () => {
    expect(computeUpgradeCost('fireRate', 0)).toBe(30);
    expect(computeUpgradeCost('fireRate', 1)).toBe(Math.round(30 * 1.28));
    expect(computeUpgradeCost('bulletPower', 3)).toBe(Math.round(35 * Math.pow(1.30, 3)));
    expect(computeUpgradeCost('warChest', 2)).toBe(Math.round(35 * Math.pow(1.28, 2)));
    expect(computeUpgradeCost('startingSquad', 2)).toBe(Math.round(60 * Math.pow(1.38, 2)));
  });

  it('computes diminishing-returns multipliers with unbounded late-level tail past Lv10 and caps startingSquad at 8', () => {
    expect(MAX_STARTING_SQUAD_LEVEL).toBe(8);
    expect(getFireRateMultiplier(0)).toBe(1);
    expect(getFireRateMultiplier(4)).toBeCloseTo(1 + (0.080 * 4) / (1 + 0.025 * 4), 5);
    expect(getBulletPowerMultiplier(2)).toBeCloseTo(1 + (0.150 * 2) / (1 + 0.025 * 2), 5);
    expect(getWarChestMultiplier(4)).toBeCloseTo(1 + (0.120 * 4) / (1 + 0.020 * 4), 5);

    // Diminishing returns early (lv0->1 > lv8->9) + sustained unbounded linear tail past lv10
    const fireGainEarly = getFireRateMultiplier(1) - getFireRateMultiplier(0);
    const fireGainMid = getFireRateMultiplier(9) - getFireRateMultiplier(8);
    const fireTail = getFireRateMultiplier(20) - getFireRateMultiplier(10);
    expect(fireGainMid).toBeGreaterThan(0);
    expect(fireGainMid).toBeLessThan(fireGainEarly);
    expect(fireTail).toBeGreaterThan(0.20);

    const powerGainEarly = getBulletPowerMultiplier(1) - getBulletPowerMultiplier(0);
    const powerGainMid = getBulletPowerMultiplier(9) - getBulletPowerMultiplier(8);
    const powerTail = getBulletPowerMultiplier(20) - getBulletPowerMultiplier(10);
    expect(powerGainMid).toBeGreaterThan(0);
    expect(powerGainMid).toBeLessThan(powerGainEarly);
    expect(powerTail).toBeGreaterThan(0.35);

    expect(getStartingSquadCount(0)).toBe(1);
    expect(getStartingSquadCount(MAX_STARTING_SQUAD_LEVEL)).toBe(9);
    expect(getStartingSquadCount(99)).toBe(9);
  });

  it('enforces progressive unlock gates for Split, Endless, Hard, Nightmare, Unicorn skin, and themed titles', async () => {
    const { createDefaultSaveData } = await import('../src/core/SaveManager');
    const fresh = createDefaultSaveData();

    expect(isSplitModeUnlocked(fresh)).toBe(false);
    expect(isEndlessModeUnlocked(fresh)).toBe(false);
    expect(isUnicornSkinUnlocked(fresh)).toBe(false);
    expect(isDifficultyUnlocked(fresh, 'NORMAL')).toBe(true);
    expect(isDifficultyUnlocked(fresh, 'HARD')).toBe(false);
    expect(isDifficultyUnlocked(fresh, 'NIGHTMARE')).toBe(false);

    const stage2 = { ...fresh, unlockedStage: 2, unicornUnlocked: true };
    expect(isSplitModeUnlocked(stage2)).toBe(true);
    expect(isEndlessModeUnlocked(stage2)).toBe(true);
    expect(isUnicornSkinUnlocked(stage2)).toBe(true);
    expect(isDifficultyUnlocked(stage2, 'HARD')).toBe(true);
    expect(isDifficultyUnlocked(stage2, 'NIGHTMARE')).toBe(false);

    const stage3 = { ...stage2, unlockedStage: 3 };
    expect(isDifficultyUnlocked(stage3, 'NIGHTMARE')).toBe(true);

    expect(getUpgradeDisplayTitle('bulletPower', 'TACTICAL')).toBe('ORDNANCE');
    expect(getUpgradeDisplayTitle('bulletPower', 'UNICORN')).toBe('MAGIC POWER');
    expect(getUpgradeDisplayTitle('warChest', 'TACTICAL')).toBe('BOUNTY');
    expect(getUpgradeDisplayTitle('warChest', 'UNICORN')).toBe('TREASURE');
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
    expect(normal.enableWaveHeavies).toBe(true);
    expect(normal.enableWaveChargers).toBe(false);
    expect(normal.enableBruteAmbush).toBe(false);
    expect(normal.midBruteCount).toBe(1);

    expect(hard.enableWaveShooters).toBe(false);
    expect(hard.enableWaveHeavies).toBe(true);
    expect(hard.enableWaveChargers).toBe(true);
    expect(hard.enableBruteAmbush).toBe(true);
    expect(hard.midBruteCount).toBe(2);

    expect(nightmare.enableWaveShooters).toBe(false);
    expect(nightmare.midBruteCount).toBe(3);

    expect(hard.enemyHpMult).toBeGreaterThan(normal.enemyHpMult);
    expect(nightmare.enemyHpMult).toBeGreaterThan(hard.enemyHpMult);
    expect(hard.bossHpMult).toBeGreaterThan(normal.bossHpMult);
    expect(nightmare.bossHpMult).toBeGreaterThan(hard.bossHpMult);
    expect(hard.drumHpMult).toBeGreaterThan(normal.drumHpMult);
    expect(nightmare.drumHpMult).toBeGreaterThan(hard.drumHpMult);
    expect(normal.enemyBoltDamage).toBe(0);
    expect(hard.enemyBoltDamage).toBe(0);
    expect(nightmare.enemyBoltDamage).toBe(0);
    expect(normal.enemyHpMult).toBeGreaterThanOrEqual(1.05);
    expect(normal.enemySpeedMult).toBeLessThan(0.75);
    expect(hard.enemySpeedMult).toBeGreaterThan(normal.enemySpeedMult);
    expect(nightmare.enemySpeedMult).toBeGreaterThan(hard.enemySpeedMult);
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
    expect(ok.remainingCoins).toBe(30);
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

    const victory = computeRunCoinPayout({
      progressRatio: 1.0,
      stageNumber: 1,
      enemiesDefeated: 0,
      bonusCoinsCollected: 0,
      bossRewardCoins: 260,
      clearedStage: true,
      warChestLevel: 2,
      difficultyMultiplier: 1.5,
    });
    expect(victory.bonusCoins).toBeGreaterThan(partial.distanceCoins * 4);
    expect(victory.totalCoinsEarned).toBeGreaterThan(partial.totalCoinsEarned * 5);
  });

  it('maintains strictly monotonic Siege Goliath HP, Boss HP, Normal arcade transforms, and Hard/Nightmare escalation across all 10 Campaign sectors', async () => {
    const { applyDifficultyToStage, CAMPAIGN_STAGES } = await import('../src/core/StageData');
    expect(CAMPAIGN_STAGES).toHaveLength(10);
    expect(CAMPAIGN_STAGES[0].boss.maxHp).toBe(16000);
    expect(CAMPAIGN_STAGES[9].boss.maxHp).toBe(50000);
    expect(CAMPAIGN_STAGES[0].boss.salvoDamage).toBe(0);

    for (let i = 1; i < CAMPAIGN_STAGES.length; i++) {
      const prev = CAMPAIGN_STAGES[i - 1];
      const curr = CAMPAIGN_STAGES[i];
      expect(curr.boss.maxHp).toBeGreaterThan(prev.boss.maxHp);
      expect(curr.boss.salvoDamage).toBe(0);
      expect(curr.midBrute).toBeDefined();
      expect(prev.midBrute).toBeDefined();
      expect(curr.midBrute!.maxHp).toBeGreaterThan(prev.midBrute!.maxHp);
    }

    // applyDifficultyToStage produces Normal arcade mode, Hard tactical tier, and Nightmare gauntlet without mutating base stages
    const baseS1 = CAMPAIGN_STAGES[0];
    const normS1 = applyDifficultyToStage(baseS1, 'NORMAL');
    const normS5 = applyDifficultyToStage(CAMPAIGN_STAGES[4], 'NORMAL');
    const hardS1 = applyDifficultyToStage(baseS1, 'HARD');
    const nmS1 = applyDifficultyToStage(baseS1, 'NIGHTMARE');
    expect(baseS1.boss.maxHp).toBe(16000);

    const normal = getDifficultyProfile('NORMAL');
    const hard = getDifficultyProfile('HARD');
    const nightmare = getDifficultyProfile('NIGHTMARE');
    expect(normal.gateDecayGraceSec).toBe(Infinity);
    expect(normal.lethalBarricadeCrash).toBe(false);
    expect(hard.lethalBarricadeCrash).toBe(false);
    expect(nightmare.lethalBarricadeCrash).toBe(false);
    expect(normal.barricadeCrashSeverity).toBe(1.0);
    expect(hard.barricadeCrashSeverity).toBeGreaterThan(normal.barricadeCrashSeverity);
    expect(nightmare.barricadeCrashSeverity).toBeGreaterThan(hard.barricadeCrashSeverity);
    expect(normS1.boss.maxHp).toBe(Math.round(16000 * normal.bossHpMult));
    expect(normS1.boss.salvoDamage).toBe(0);
    expect(normS1.trackLength).toBe(384);
    expect(normS1.enemyWaves).toHaveLength(6);
    expect(normS1.wildcardOrbs).toHaveLength(4);
    // Stages 1-3 Normal feature a single telegraphed Siege Goliath; Stage 4+ escalates to Twin Brutes
    expect(normS1.midBrutes).toHaveLength(1);
    expect(normS1.midBrutes![0].initialX).toBe(0);
    expect(normS5.midBrutes).toHaveLength(2);
    expect(normS5.midBrutes![0].initialX).toBeLessThan(0);
    expect(normS5.midBrutes![1].initialX).toBeGreaterThan(0);
    expect(normS5.midBrutes![0].z).toBe(normS5.midBrutes![1].z);
    expect(hardS1.midBrutes![0].maxHp).toBeGreaterThan(normS1.midBrutes![0].maxHp);
    expect(hardS1.supplyDrums[0].hp).toBeGreaterThan(normS1.supplyDrums[0].hp);
    const bruteRatio = Math.abs(normS1.midBrutes![0].z) / normS1.trackLength;
    expect(bruteRatio).toBeGreaterThan(0.45);
    expect(bruteRatio).toBeLessThan(0.55);
    expect(normS1.gatePairs).toHaveLength(6);
    expect(normS1.gatePairs[1].full?.operator).toBe('ADD');
    expect(normS1.gatePairs[1].full?.initialValue).toBe(-3);
    expect(normS1.gatePairs[1].full?.damagePerIncrement).toBeGreaterThanOrEqual(5);
    expect(normS1.gatePairs.some((gp) => Boolean(gp.center))).toBe(true);
    expect(
      normS1.gatePairs.some(
        (gp) => gp.right?.operator === 'MUL' && gp.right.initialValue < 1
      )
    ).toBe(true);
    expect(
      normS1.gatePairs.every(
        (gp) =>
          gp.left?.operator !== 'DIV' &&
          gp.center?.operator !== 'DIV' &&
          gp.right?.operator !== 'DIV'
      )
    ).toBe(true);
    expect(normS1.enemyWaves.every((w) => (w.shooterCount ?? 0) === 0)).toBe(true);
    expect(normS1.enemyWaves.some((w) => (w.heavyCount ?? 0) > 0)).toBe(true);
    expect(normS1.enemyWaves.every((w) => (w.chargerCount ?? 0) === 0)).toBe(true);
    expect(normS1.enemyWaves[0].count).toBeGreaterThanOrEqual(24);
    expect(normS1.enemyWaves[0].count).toBeLessThanOrEqual(45);
    expect(normS1.enemyWaves[normS1.enemyWaves.length - 1].count).toBeGreaterThanOrEqual(260);
    expect(normS1.enemyWaves[normS1.enemyWaves.length - 1].count).toBeLessThanOrEqual(380);
    expect(normS1.enemyWaves.some((w) => (w.explosiveBarrels ?? 0) >= 2)).toBe(true);
    expect(normS1.enemyWaves.some((w) => (w.goldenRunners ?? 0) >= 1)).toBe(true);
    expect(normS1.enemyWaves[0].hpPerEnemy).toBeGreaterThanOrEqual(8);

    // Proportional barricade crash attrition scales cleanly across Normal / Hard / Nightmare without cheap 1-HP instant wipes
    const { computeBarricadeCrashAttrition } = await import('../src/entities/TireWeaponStack');
    expect(computeBarricadeCrashAttrition(0, 100, 100)).toBe(0);
    const fullCrashLoss = computeBarricadeCrashAttrition(40, 100, 100, normal.barricadeCrashSeverity);
    const chippedCrashLoss = computeBarricadeCrashAttrition(40, 10, 100, normal.barricadeCrashSeverity);
    const hardCrashLoss = computeBarricadeCrashAttrition(40, 100, 100, hard.barricadeCrashSeverity);
    const nmCrashLoss = computeBarricadeCrashAttrition(40, 100, 100, nightmare.barricadeCrashSeverity);
    const nmChippedLoss = computeBarricadeCrashAttrition(40, 1, 100, nightmare.barricadeCrashSeverity);
    expect(fullCrashLoss).toBeGreaterThan(chippedCrashLoss);
    expect(fullCrashLoss).toBeLessThan(40);
    expect(chippedCrashLoss).toBeGreaterThanOrEqual(4);
    expect(hardCrashLoss).toBeGreaterThan(fullCrashLoss);
    expect(nmCrashLoss).toBeGreaterThan(hardCrashLoss);
    expect(nmChippedLoss).toBeLessThan(40);

    // Hard & Nightmare: escalating Boss/Enemy HP, brute count, heavies/chargers, long grunt rivers, and ZERO shooters/boss salvos
    expect(hardS1.boss.maxHp).toBeGreaterThan(normS1.boss.maxHp);
    expect(nmS1.boss.maxHp).toBeGreaterThan(hardS1.boss.maxHp);
    expect(hardS1.boss.salvoDamage).toBe(0);
    expect(nmS1.boss.salvoDamage).toBe(0);
    expect(hardS1.midBrutes).toHaveLength(2);
    expect(nmS1.midBrutes).toHaveLength(3);
    expect(hardS1.enemyWaves.every((w) => (w.shooterCount ?? 0) === 0)).toBe(true);
    expect(nmS1.enemyWaves.every((w) => (w.shooterCount ?? 0) === 0)).toBe(true);
    expect(hardS1.enemyWaves.some((w) => (w.heavyCount ?? 0) > 0)).toBe(true);
    expect(hardS1.enemyWaves.some((w) => (w.chargerCount ?? 0) > 0)).toBe(true);
    expect(hardS1.enemyWaves[0].count).toBeGreaterThan(baseS1.enemyWaves[0].count);
    expect(nmS1.enemyWaves[0].count).toBeGreaterThan(hardS1.enemyWaves[0].count);
    expect(nmS1.enemyWaves[nmS1.enemyWaves.length - 1].count).toBeLessThanOrEqual(360);
    expect(hardS1.enemyWaves[0].hpPerEnemy).toBeGreaterThan(normS1.enemyWaves[0].hpPerEnemy);
    expect(nmS1.enemyWaves[0].hpPerEnemy).toBeGreaterThan(hardS1.enemyWaves[0].hpPerEnemy);
    expect(nmS1.boss.salvoInterval).toBeLessThan(hardS1.boss.salvoInterval);

    // Split Causeway Normal & Hard parity: zero shooters, Heavies active on Normal, 2 Goliaths, generous 32m opener
    const normSplit = applyDifficultyToStage(CAMPAIGN_STAGES[1], 'NORMAL');
    const hardSplit = applyDifficultyToStage(CAMPAIGN_STAGES[1], 'HARD');
    expect(normSplit.splitCauseway).toBeDefined();
    expect(normSplit.splitCauseway!.goliathSpawns).toHaveLength(2);
    expect(hardSplit.splitCauseway!.goliathSpawns).toHaveLength(3);
    expect(normSplit.splitCauseway!.rightEchelons[0].startZ).toBeCloseTo(
      32 + (normSplit.splitCauseway!.marchSpeed / 0.98) * 2.0,
      0
    );
    expect(normSplit.splitCauseway!.rightEchelons[0].startZ).toBeGreaterThanOrEqual(39);
    expect(normSplit.splitCauseway!.leftQueue[0].barrelHp).toBeGreaterThanOrEqual(80);
    expect(normSplit.splitCauseway!.leftQueue[27].barrelHp).toBeLessThanOrEqual(30000);
    expect(normSplit.splitCauseway!.marchSpeed).toBeGreaterThanOrEqual(3.7);
    expect(normSplit.splitCauseway!.marchSpeed).toBeLessThanOrEqual(4.6);
    expect(normSplit.splitCauseway!.rightEchelons.some((e) => e.rank === 2)).toBe(true);
    expect(normSplit.splitCauseway!.rightEchelons.every((e) => (e.shooterRatio ?? 0) === 0)).toBe(true);
    expect(hardSplit.splitCauseway!.rightEchelons.every((e) => (e.shooterRatio ?? 0) === 0)).toBe(true);
    expect(normSplit.splitCauseway!.rightEchelons.every((e) => (e.chargerRatio ?? 0) === 0)).toBe(true);
    const normSplitTroopers = normSplit.splitCauseway!.rightEchelons.reduce(
      (sum, e) => sum + e.cols * e.rows,
      0
    );
    expect(normSplitTroopers).toBeGreaterThanOrEqual(900);
    expect(normSplitTroopers).toBeLessThanOrEqual(2400);
    const firstEch = normSplit.splitCauseway!.rightEchelons[0];
    expect(firstEch.rows).toBeGreaterThanOrEqual(5);
  });

  it('unlocks permanent starter weapon evolution at Lv5 (Tier 2 SMG) and Lv12 (Tier 3 Rifle) so Tier 4-5 stay mid-run chases', () => {
    expect(getStarterWeaponTier(0)).toBe(1);
    expect(getStarterWeaponTier(4)).toBe(1);
    expect(getStarterWeaponTier(5)).toBe(2);
    expect(getStarterWeaponTier(11)).toBe(2);
    expect(getStarterWeaponTier(12)).toBe(3);
    expect(getStarterWeaponTier(15)).toBe(3);
    expect(getStarterWeaponTier(25)).toBe(3);

    const p0 = getWeaponEvolutionProgress(0);
    expect(p0.currentTier).toBe(1);
    expect(p0.nextTier).toBe(2);
    expect(p0.currentStep).toBe(0);
    expect(p0.requiredSteps).toBe(5);
    expect(p0.oneTapAway).toBe(false);

    const p4 = getWeaponEvolutionProgress(4);
    expect(p4.currentTier).toBe(1);
    expect(p4.nextTier).toBe(2);
    expect(p4.currentStep).toBe(4);
    expect(p4.requiredSteps).toBe(5);
    expect(p4.nextLevel).toBe(5);
    expect(p4.oneTapAway).toBe(true);

    const p5 = getWeaponEvolutionProgress(5);
    expect(p5.currentTier).toBe(2);
    expect(p5.nextTier).toBe(3);
    expect(p5.nextLevel).toBe(12);
    expect(p5.currentStep).toBe(0);
    expect(p5.requiredSteps).toBe(7);
    expect(p5.oneTapAway).toBe(false);

    const p11 = getWeaponEvolutionProgress(11);
    expect(p11.currentTier).toBe(2);
    expect(p11.nextTier).toBe(3);
    expect(p11.nextLevel).toBe(12);
    expect(p11.oneTapAway).toBe(true);

    const p12 = getWeaponEvolutionProgress(12);
    expect(p12.currentTier).toBe(3);
    expect(p12.nextTier).toBeNull();
    expect(p12.nextLevel).toBeNull();
    expect(p12.currentStep).toBe(1);
    expect(p12.requiredSteps).toBe(1);
    expect(p12.oneTapAway).toBe(false);
  });

  it('computes Star Gem run payouts with guaranteed floors, monotonic component scaling, and invalid-input clamping', async () => {
    // 0% instant defeat -> guaranteed floor of 1 Gem
    const instantDefeat = computeRunGemPayout({
      enemiesDefeated: 0,
      tiresBroken: 0,
      drumsAndNodesBroken: 0,
      bossHits: 0,
      bossSegmentsBroken: 0,
      clearedStage: false,
      progressRatio: 0,
    });
    expect(instantDefeat.killGems).toBe(0);
    expect(instantDefeat.tireBreakGems).toBe(0);
    expect(instantDefeat.bossHitGems).toBe(0);
    expect(instantDefeat.clearGems).toBe(0);
    expect(instantDefeat.floorApplied).toBe(true);
    expect(instantDefeat.totalGems).toBe(1);

    // Sub-threshold progress with zero combat still grants 1 Gem floor
    const subThreshold = computeRunGemPayout({
      enemiesDefeated: 0,
      tiresBroken: 0,
      drumsAndNodesBroken: 0,
      bossHits: 0,
      bossSegmentsBroken: 0,
      clearedStage: false,
      progressRatio: 0.079,
    });
    expect(subThreshold.floorApplied).toBe(true);
    expect(subThreshold.totalGems).toBe(1);

    // Any combat, break, boss hit, segment, or >= 8% progress raises floor to >= 2 Gems
    const triggers = [
      { progressRatio: 0.08 },
      { enemiesDefeated: 1 },
      { tiresBroken: 1 },
      { drumsAndNodesBroken: 1 },
      { bossHits: 1 },
      { bossSegmentsBroken: 1 },
    ];
    for (const override of triggers) {
      const res = computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0,
        ...override,
      });
      expect(res.floorApplied).toBe(true);
      expect(res.totalGems).toBeGreaterThanOrEqual(2);
    }

    // Component threshold checks
    expect(
      computeRunGemPayout({
        enemiesDefeated: 75,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.2,
      }).killGems
    ).toBe(1);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 150,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.4,
      }).killGems
    ).toBe(2);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 600,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.8,
      }).killGems
    ).toBe(4);

    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 4,
        drumsAndNodesBroken: 0,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.2,
      }).tireBreakGems
    ).toBe(1);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 4,
        drumsAndNodesBroken: 4,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.4,
      }).tireBreakGems
    ).toBe(2);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 8,
        drumsAndNodesBroken: 8,
        bossHits: 0,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.8,
      }).tireBreakGems
    ).toBe(3);

    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 30,
        bossSegmentsBroken: 0,
        clearedStage: false,
        progressRatio: 0.9,
      }).bossHitGems
    ).toBe(1);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 60,
        bossSegmentsBroken: 1,
        clearedStage: false,
        progressRatio: 0.9,
      }).bossHitGems
    ).toBe(3);
    expect(
      computeRunGemPayout({
        enemiesDefeated: 0,
        tiresBroken: 0,
        drumsAndNodesBroken: 0,
        bossHits: 90,
        bossSegmentsBroken: 6,
        clearedStage: false,
        progressRatio: 0.95,
      }).bossHitGems
    ).toBe(4);

    // Full stage clear payout
    const fullClear = computeRunGemPayout({
      enemiesDefeated: 600,
      tiresBroken: 4,
      drumsAndNodesBroken: 6,
      bossHits: 150,
      bossSegmentsBroken: 6,
      clearedStage: true,
      progressRatio: 1.0,
    });
    expect(fullClear.killGems).toBe(4);
    expect(fullClear.tireBreakGems).toBe(2);
    expect(fullClear.bossHitGems).toBe(4);
    expect(fullClear.clearGems).toBe(2);
    expect(fullClear.floorApplied).toBe(false);
    expect(fullClear.totalGems).toBe(
      fullClear.killGems + fullClear.tireBreakGems + fullClear.bossHitGems + fullClear.clearGems
    );
    expect(fullClear.totalGems).toBe(12);

    // Endless multi-boss clear scaling
    const endlessRun = computeRunGemPayout({
      enemiesDefeated: 900,
      tiresBroken: 5,
      drumsAndNodesBroken: 10,
      bossHits: 200,
      bossSegmentsBroken: 12,
      clearedStage: false,
      endlessBossesDefeated: 2,
      progressRatio: 1.0,
    });
    expect(endlessRun.clearGems).toBe(4);
    expect(endlessRun.totalGems).toBe(15);

    // Negative / NaN / Infinity inputs sanitize safely to 0 components + floor 1
    const corrupt = computeRunGemPayout({
      enemiesDefeated: -50,
      tiresBroken: Number.NaN,
      drumsAndNodesBroken: Number.POSITIVE_INFINITY,
      bossHits: Number.NEGATIVE_INFINITY,
      bossSegmentsBroken: -3,
      clearedStage: false,
      endlessBossesDefeated: Number.NaN,
      progressRatio: Number.NaN,
    });
    expect(corrupt.killGems).toBe(0);
    expect(corrupt.tireBreakGems).toBe(0);
    expect(corrupt.bossHitGems).toBe(0);
    expect(corrupt.clearGems).toBe(0);
    expect(corrupt.floorApplied).toBe(true);
    expect(corrupt.totalGems).toBe(1);
    expect(Number.isFinite(corrupt.totalGems)).toBe(true);

    // Regression (F4): huge finite endlessBossesDefeated values stay finite safe integers without overflowing
    const { sanitizeSaveData } = await import('../src/core/SaveManager');
    for (const hugeCount of [
      Math.floor(Number.MAX_SAFE_INTEGER / 2),
      1e308,
      Number.MAX_VALUE,
    ]) {
      const hugePayout = computeRunGemPayout({
        enemiesDefeated: hugeCount,
        tiresBroken: hugeCount,
        drumsAndNodesBroken: hugeCount,
        bossHits: hugeCount,
        bossSegmentsBroken: hugeCount,
        clearedStage: true,
        endlessBossesDefeated: hugeCount,
        progressRatio: hugeCount,
      });
      for (const field of [
        hugePayout.killGems,
        hugePayout.tireBreakGems,
        hugePayout.bossHitGems,
        hugePayout.clearGems,
        hugePayout.totalGems,
      ]) {
        expect(Number.isFinite(field)).toBe(true);
        expect(Number.isSafeInteger(field)).toBe(true);
        expect(field).toBeGreaterThanOrEqual(0);
      }
      expect(hugePayout.floorApplied).toBe(false);
      expect(hugePayout.totalGems).toBe(
        hugePayout.killGems +
          hugePayout.tireBreakGems +
          hugePayout.bossHitGems +
          hugePayout.clearGems
      );
      expect(hugePayout.totalGems).toBeGreaterThan(endlessRun.totalGems);

      const credited = sanitizeSaveData({ gems: 50 + hugePayout.totalGems });
      expect(credited.gems).toBe(50 + hugePayout.totalGems);
      expect(Number.isSafeInteger(credited.gems)).toBe(true);
    }
  });

  it('escalates Hub +1 SOLDIER Gem boost costs 1 -> 2 -> 3 with safe clamping', () => {
    expect(MAX_GEM_SOLDIER_BOOST).toBe(3);
    expect(getGemSoldierBoostCost(0)).toBe(1);
    expect(getGemSoldierBoostCost(1)).toBe(2);
    expect(getGemSoldierBoostCost(2)).toBe(3);
    expect(getGemSoldierBoostCost(3)).toBe(3);
    expect(getGemSoldierBoostCost(99)).toBe(3);
    expect(getGemSoldierBoostCost(-3)).toBe(1);
    expect(getGemSoldierBoostCost(Number.NaN)).toBe(1);
    expect(getGemSoldierBoostCost(Number.POSITIVE_INFINITY)).toBe(1);
    expect(getGemSoldierBoostCost(0.9)).toBe(1);
    expect(getGemSoldierBoostCost(1.8)).toBe(2);
  });

  it('surfaces Gem Evolution Jump offers within 1..2 levels of Lv5 (Tier 2 SMG) and Lv12 (Tier 3 Rifle) and applies immutable jumps safely', async () => {
    const { createDefaultSaveData } = await import('../src/core/SaveManager');

    expect(GEM_EVOLVE_MAX_GAP).toBe(2);

    const expectedOffers: Record<
      number,
      { targetLevel: number; targetTier: 2 | 3 | 4; remainingLevels: number; gemCost: number }
    > = {
      3: { targetLevel: 5, targetTier: 2, remainingLevels: 2, gemCost: 4 },
      4: { targetLevel: 5, targetTier: 2, remainingLevels: 1, gemCost: 2 },
      10: { targetLevel: 12, targetTier: 3, remainingLevels: 2, gemCost: 6 },
      11: { targetLevel: 12, targetTier: 3, remainingLevels: 1, gemCost: 3 },
    };

    for (let lv = 0; lv <= 20; lv++) {
      const offer = getGemEvolutionJumpOffer(lv);
      const expected = expectedOffers[lv];
      if (!expected) {
        expect(offer).toBeNull();
      } else {
        expect(offer).toEqual({
          available: true,
          currentLevel: lv,
          ...expected,
        });
      }
    }
    expect(getGemEvolutionJumpOffer(-5)).toBeNull();
    expect(getGemEvolutionJumpOffer(Number.NaN)).toBeNull();

    // Unavailable level (Lv0) rejects without mutating save
    const baseSave = createDefaultSaveData();
    const lv0Save = { ...baseSave, gems: 50 };
    const noOfferRes = attemptGemEvolutionJump(lv0Save);
    expect(noOfferRes.ok).toBe(false);
    expect(noOfferRes.offer).toBeNull();
    expect(noOfferRes.save).toBe(lv0Save);

    // Insufficient gems at Lv3 (needs 4 Gems) returns offer metadata without mutating save
    const poorSave = {
      ...baseSave,
      gems: 3,
      upgrades: { ...baseSave.upgrades, bulletPower: 3 },
    };
    const poorRes = attemptGemEvolutionJump(poorSave);
    expect(poorRes.ok).toBe(false);
    expect(poorRes.offer?.gemCost).toBe(4);
    expect(poorRes.save).toBe(poorSave);
    expect(poorSave.gems).toBe(3);
    expect(poorSave.upgrades.bulletPower).toBe(3);

    // Affordable jump at Lv3 -> Lv5 deducts 4 Gems immutably and unlocks Tier 2 starter
    const richSave = {
      ...baseSave,
      gems: 10,
      upgrades: { ...baseSave.upgrades, bulletPower: 3 },
      settings: { ...baseSave.settings },
    };
    const jumpRes = attemptGemEvolutionJump(richSave);
    expect(jumpRes.ok).toBe(true);
    expect(jumpRes.offer?.targetLevel).toBe(5);
    expect(jumpRes.save.gems).toBe(6);
    expect(jumpRes.save.upgrades.bulletPower).toBe(5);
    expect(getStarterWeaponTier(jumpRes.save.upgrades.bulletPower)).toBe(2);
    // Strict immutability check
    expect(jumpRes.save).not.toBe(richSave);
    expect(jumpRes.save.upgrades).not.toBe(richSave.upgrades);
    expect(jumpRes.save.settings).not.toBe(richSave.settings);
    expect(richSave.gems).toBe(10);
    expect(richSave.upgrades.bulletPower).toBe(3);
    // Chained jump immediately after reaching Lv5 has no offer (starter cap reached; Tier 3/4/5 earned mid-run)
    const secondJump = attemptGemEvolutionJump(jumpRes.save);
    expect(secondJump.ok).toBe(false);
    expect(secondJump.offer).toBeNull();

    // Exact-gem jump at Lv4 -> Lv5 (cost 2) leaves 0 Gems and unlocks Tier 2 starter
    const exactSave = {
      ...baseSave,
      gems: 2,
      upgrades: { ...baseSave.upgrades, bulletPower: 4 },
    };
    const exactRes = attemptGemEvolutionJump(exactSave);
    expect(exactRes.ok).toBe(true);
    expect(exactRes.save.gems).toBe(0);
    expect(exactRes.save.upgrades.bulletPower).toBe(5);
    expect(getStarterWeaponTier(exactRes.save.upgrades.bulletPower)).toBe(2);

    // Fractional & corrupt gems clamp to non-negative integers safely
    const fracReject = attemptGemEvolutionJump({
      ...baseSave,
      gems: 3.9,
      upgrades: { ...baseSave.upgrades, bulletPower: 3 },
    });
    expect(fracReject.ok).toBe(false);

    const fracOk = attemptGemEvolutionJump({
      ...baseSave,
      gems: 5.9,
      upgrades: { ...baseSave.upgrades, bulletPower: 3 },
    });
    expect(fracOk.ok).toBe(true);
    expect(fracOk.save.gems).toBe(1);

    expect(
      attemptGemEvolutionJump({
        ...baseSave,
        gems: -5,
        upgrades: { ...baseSave.upgrades, bulletPower: 4 },
      }).ok
    ).toBe(false);
    expect(
      attemptGemEvolutionJump({
        ...baseSave,
        gems: Number.NaN,
        upgrades: { ...baseSave.upgrades, bulletPower: 4 },
      }).ok
    ).toBe(false);
  });

  it('preserves 100% backward compatibility in sanitizeSaveData for legacy bridge_blitz_save_v1 payloads missing gems and settings.quality', async () => {
    const { createDefaultSaveData, sanitizeSaveData, SAVE_STORAGE_KEY } = await import(
      '../src/core/SaveManager'
    );

    expect(SAVE_STORAGE_KEY).toBe('bridge_blitz_save_v1');

    const defaults = createDefaultSaveData();
    expect(defaults.version).toBe(1);
    expect(defaults.gems).toBe(0);
    expect(defaults.settings.quality).toBe('hd');

    // Legacy v9.2 bridge_blitz_save_v1 payload without gems or settings.quality preserves every field identically
    const legacyV92Payload = {
      version: 1,
      coins: 1840,
      unlockedStage: 5,
      selectedStage: 4,
      selectedMode: 'SPLIT_CAUSEWAY',
      difficulty: 'HARD',
      splitCausewayStage: 3,
      bestSplitStage: 4,
      unicornUnlocked: true,
      ftueStep: 3,
      upgrades: {
        fireRate: 6,
        bulletPower: 7,
        startingSquad: 4,
        warChest: 5,
      },
      highScoreSquad: 54,
      bestEndlessDistance: 1290,
      settings: {
        muted: true,
        haptics: false,
        skinTheme: 'UNICORN',
        skinDefaultV72Applied: true,
      },
    };
    const migrated = sanitizeSaveData(legacyV92Payload);
    expect(migrated.version).toBe(1);
    expect(migrated.coins).toBe(1840);
    expect(migrated.gems).toBe(0);
    expect(migrated.unlockedStage).toBe(5);
    expect(migrated.selectedStage).toBe(4);
    expect(migrated.selectedMode).toBe('SPLIT_CAUSEWAY');
    expect(migrated.difficulty).toBe('HARD');
    expect(migrated.splitCausewayStage).toBe(3);
    expect(migrated.bestSplitStage).toBe(4);
    expect(migrated.unicornUnlocked).toBe(true);
    expect(migrated.ftueStep).toBe(3);
    expect(migrated.upgrades).toEqual({
      fireRate: 6,
      bulletPower: 7,
      startingSquad: 4,
      warChest: 5,
    });
    expect(migrated.highScoreSquad).toBe(54);
    expect(migrated.bestEndlessDistance).toBe(1290);
    expect(migrated.settings).toEqual({
      muted: true,
      haptics: false,
      skinTheme: 'UNICORN',
      skinDefaultV72Applied: true,
      quality: 'hd',
    });

    // Explicit valid v9.3.0 fields preserve cleanly
    const explicitV93 = sanitizeSaveData({
      gems: 24,
      settings: { quality: 'med' },
    });
    expect(explicitV93.gems).toBe(24);
    expect(explicitV93.settings.quality).toBe('med');

    // Corrupt / edge-case gems values sanitize cleanly to non-negative integers
    expect(sanitizeSaveData({ gems: 9.8 }).gems).toBe(9);
    expect(sanitizeSaveData({ gems: 0 }).gems).toBe(0);
    expect(Object.is(sanitizeSaveData({ gems: -0 }).gems, 0)).toBe(true);
    expect(sanitizeSaveData({ gems: -9 }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: -0.2 }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: Number.NaN }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: Number.POSITIVE_INFINITY }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: Number.NEGATIVE_INFINITY }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: '12' }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: null }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: true }).gems).toBe(0);
    expect(sanitizeSaveData({ gems: {} }).gems).toBe(0);

    // Corrupt / non-canonical settings.quality values fall back strictly to 'hd'
    for (const badQuality of ['HD', 'MED', 'low', 'ultra', '', null, 123, true, {}, []]) {
      expect(sanitizeSaveData({ settings: { quality: badQuality } }).settings.quality).toBe('hd');
    }
    expect(sanitizeSaveData({ settings: { quality: 'hd' } }).settings.quality).toBe('hd');

    // Corrupt top-level or settings container inputs fall back cleanly
    for (const badRaw of [null, undefined, 'corrupt', { settings: null }, { settings: 'invalid' }, { settings: [] }]) {
      const sanitized = sanitizeSaveData(badRaw);
      expect(sanitized.gems).toBe(0);
      expect(sanitized.settings.quality).toBe('hd');
    }
  });

  it('round-trips legacy bridge_blitz_save_v1 loads, gems, and settings.quality through SaveManager localStorage persistence', async () => {
    const { SaveManager, SAVE_STORAGE_KEY } = await import('../src/core/SaveManager');

    const storage = new Map<string, string>();
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const prevDocument = (globalThis as unknown as { document?: unknown }).document;

    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, val: string) => {
          storage.set(key, val);
        },
      },
      addEventListener: () => {},
    };
    (globalThis as unknown as { document?: unknown }).document = undefined;

    try {
      // Seed legacy v9.2 save JSON missing gems & settings.quality
      storage.set(
        SAVE_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          coins: 777,
          unlockedStage: 3,
          selectedStage: 2,
          settings: { muted: true, haptics: false, skinTheme: 'UNICORN' },
        })
      );

      const mgr1 = new SaveManager();
      expect(mgr1.getData().coins).toBe(777);
      expect(mgr1.getData().unlockedStage).toBe(3);
      expect(mgr1.getData().gems).toBe(0);
      expect(mgr1.getData().settings.quality).toBe('hd');
      expect(mgr1.getData().settings.skinTheme).toBe('UNICORN');

      mgr1.update((draft) => {
        draft.gems += 6;
        draft.settings.quality = 'med';
      });

      const mgr2 = new SaveManager();
      expect(mgr2.getData().gems).toBe(6);
      expect(mgr2.getData().settings.quality).toBe('med');

      mgr2.updateDeferred((draft) => {
        draft.gems += 4;
      });
      expect(mgr2.getData().gems).toBe(10);

      const exported = JSON.parse(mgr2.exportJson()) as {
        gems: number;
        settings: { quality: string };
      };
      expect(exported.gems).toBe(10);
      expect(exported.settings.quality).toBe('med');

      mgr2.update((draft) => {
        draft.gems = -50;
      });
      expect(mgr2.getData().gems).toBe(0);

      mgr2.reset();
      const mgr3 = new SaveManager();
      expect(mgr3.getData().gems).toBe(0);
      expect(mgr3.getData().settings.quality).toBe('hd');
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
      (globalThis as unknown as { document?: unknown }).document = prevDocument;
    }
  });

  it('rotates all 5 Wildcard orbs on Normal, places per-gate soft caps & Stage 2+ Mystery gates, and smooths late Split Causeway openers', async () => {
    const { applyDifficultyToStage, CAMPAIGN_STAGES } = await import('../src/core/StageData');
    const seenOrbs = new Set<string>();
    for (let seed = 0; seed < 5; seed++) {
      const s1 = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL', seed);
      for (const orb of s1.wildcardOrbs ?? []) {
        seenOrbs.add(orb.modifier);
      }
    }
    expect(seenOrbs.has('SHIELD_AEGIS')).toBe(true);
    expect(seenOrbs.has('SPREAD_FAN')).toBe(true);
    expect(seenOrbs.has('BLAST_BOLTS')).toBe(true);
    expect(seenOrbs.has('AIR_STRIKE')).toBe(true);
    expect(seenOrbs.has('COIN_FRENZY')).toBe(true);

    // Stage 1 Normal shootable gates carry per-gate maxValue soft caps (<= 26 ADD / <= 2.2 MUL)
    const normS1 = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL', 0);
    for (const gp of normS1.gatePairs) {
      for (const slot of [gp.left, gp.center, gp.right, gp.full]) {
        if (!slot || slot.isLocked) continue;
        expect(slot.maxValue).toBeDefined();
        if (slot.operator === 'ADD') {
          expect(slot.maxValue!).toBeLessThanOrEqual(26);
        } else if (slot.operator === 'MUL') {
          expect(slot.maxValue!).toBeLessThanOrEqual(2.2);
        }
      }
    }

    // Stage 2+ Normal Standard Bridge includes at least one Mystery ('?') gate
    const normS3 = applyDifficultyToStage(CAMPAIGN_STAGES[2], 'NORMAL', 0);
    expect(
      normS3.gatePairs.some(
        (gp) =>
          Boolean(gp.left?.isMystery) ||
          Boolean(gp.center?.isMystery) ||
          Boolean(gp.right?.isMystery)
      )
    ).toBe(true);

    // Stage 10 Split Causeway opener eases early pods (0..3) and first echelons relative to mid-run ramp
    const s10 = applyDifficultyToStage(CAMPAIGN_STAGES[9], 'NORMAL', 0);
    expect(s10.splitCauseway).toBeDefined();
    expect(s10.splitCauseway!.leftQueue[0].barrelHp).toBeLessThan(
      s10.splitCauseway!.leftQueue[6].barrelHp
    );
    expect(s10.splitCauseway!.rightEchelons[0].hpPerUnit).toBeLessThan(
      s10.splitCauseway!.rightEchelons[6].hpPerUnit
    );
  });
});

