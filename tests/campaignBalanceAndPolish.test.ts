import { describe, expect, it } from 'vitest';
import {
  applyDifficultyToStage,
  CAMPAIGN_STAGES,
  ENDLESS_COIN_CAP_WAVE,
  ENDLESS_WAVE_GROWTH_BASE,
  ENDLESS_WAVE_SPEED_GROWTH,
  generateEndlessWaveStage,
  NORMAL_CAMPAIGN_ENEMY_BASE_HP,
} from '../src/core/StageData';
import { EnemyWaveSlot } from '../src/entities/EnemyWave';
import { MidBridgeBrute } from '../src/entities/MidBridgeBrute';
import { computeBarricadeCrashAttrition } from '../src/entities/TireWeaponStack';
import {
  computeLossPayoutCap,
  DIFFICULTY_PROFILES,
  estimateStageWinCoins,
  getDifficultyProfile,
  LOSS_PAYOUT_WIN_CAP_RATIO,
} from '../src/math/progressionMath';
import { WEAPON_SPECS } from '../src/math/weaponMath';
import { MAX_ACTIVE_POPUPS } from '../src/rendering/CombatTextOverlay';

describe('Campaign Balance, Goliath Duels, Endless Scaling & Combat Polish', () => {
  it('slides Normal per-stage difficulty across Stages 1 to 10 without exceeding Hard ceiling', () => {
    const s1 = getDifficultyProfile('NORMAL', 1);
    const s5 = getDifficultyProfile('NORMAL', 5);
    const s10 = getDifficultyProfile('NORMAL', 10);
    const hard = DIFFICULTY_PROFILES.HARD;

    expect(s1.enemySpeedMult).toBeCloseTo(0.72, 4);
    expect(s1.waveCountMult).toBeCloseTo(1.08, 4);
    expect(s1.gateCostMult).toBeCloseTo(1.15, 4);

    expect(s5.enemySpeedMult).toBeGreaterThan(s1.enemySpeedMult);
    expect(s10.enemySpeedMult).toBeGreaterThan(s5.enemySpeedMult);
    expect(s10.enemySpeedMult).toBeLessThanOrEqual(hard.enemySpeedMult);

    expect(s5.waveCountMult).toBeGreaterThan(s1.waveCountMult);
    expect(s10.waveCountMult).toBeGreaterThan(s5.waveCountMult);
    expect(s10.waveCountMult).toBeLessThanOrEqual(hard.waveCountMult);

    expect(s5.gateCostMult).toBeGreaterThan(s1.gateCostMult);
    expect(s10.gateCostMult).toBeGreaterThan(s5.gateCostMult);
    expect(s10.gateCostMult).toBeLessThanOrEqual(hard.gateCostMult);

    expect(s10.enemyHpMult).toBeLessThanOrEqual(hard.enemyHpMult);
    expect(s10.bossHpMult).toBeLessThanOrEqual(hard.bossHpMult);
  });

  it('caps Normal Stage 1 late multiplier gates (Beats 7 and 9) at x1.4 while keeping costs intact', () => {
    const normS1 = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL');
    const mulGates = normS1.gatePairs
      .flatMap((gp) => [gp.left, gp.center, gp.right, gp.full])
      .filter((g) => g && g.operator === 'MUL');

    expect(mulGates.length).toBeGreaterThanOrEqual(2);
    for (const gate of mulGates) {
      expect(gate!.maxValue).toBe(1.4);
      expect(gate!.damagePerIncrement).toBeGreaterThanOrEqual(16);
    }
  });

  it('applies Goliath 25% approach shield until duel range, guarantees one full swing before death, and uses 1.1s exposed window', () => {
    const brute = new MidBridgeBrute(0);
    brute.configure(
      {
        z: -30,
        initialX: 0,
        name: 'Duel Guard',
        maxHp: 400,
        speed: 3.0,
        clubDamage: 8,
        coinReward: 100,
      },
      0
    );

    // Shielded during approach: takes 25% damage and cannot die before completing one full swing
    expect(brute.isApproachShieldActive).toBe(true);
    expect(brute.tryBulletHit(0, -30, -29, 100, -1, 0, 44)).toBe('HIT');
    expect(brute.hp).toBe(375);

    // Massive overkill during approach clamps at 1 HP until one full swing completes
    expect(brute.tryBulletHit(0, -30, -29, 50000, -1, 0, 44)).toBe('HIT');
    expect(brute.hp).toBe(1);
    expect(brute.defeated).toBe(false);

    // Advance brute into duel range and through one complete swing (WINDUP -> SLAM -> RECOVER)
    let swings = 0;
    for (let i = 0; i < 200; i++) {
      const smash = brute.update(0.1, 0, -26, 20, undefined, null, 1.0);
      if (smash !== null) swings++;
      if (brute.hasCompletedFullSwing) break;
    }
    expect(brute.isApproachShieldActive).toBe(false);
    expect(swings).toBeGreaterThanOrEqual(1);
    expect(brute.hasCompletedFullSwing).toBe(true);

    // Default exposed window duration is 1.1s
    brute.triggerExposedWindow();
    expect(brute.exposedTimer).toBeCloseTo(1.1, 4);

    // Now that first full swing completed, lethal hit finishes the Goliath
    expect(brute.tryBulletHit(brute.x, brute.z, brute.z + 1, 50, -1, -26, 44)).toBe('DEFEATED');
    expect(brute.defeated).toBe(true);
  });

  it('escalates Endless wave HP and speed while capping per-wave coin scaling after wave 5', () => {
    expect(ENDLESS_WAVE_GROWTH_BASE).toBeGreaterThanOrEqual(1.45);
    expect(ENDLESS_WAVE_SPEED_GROWTH).toBeCloseTo(1.03, 4);
    expect(ENDLESS_COIN_CAP_WAVE).toBe(5);

    const w1 = generateEndlessWaveStage(1);
    const w3 = generateEndlessWaveStage(3);
    const w5 = generateEndlessWaveStage(5);
    const w7 = generateEndlessWaveStage(7);

    expect(w3.enemyWaves[0].hpPerEnemy).toBeGreaterThan(w1.enemyWaves[0].hpPerEnemy * 1.9);
    expect(w3.enemyWaves[0].speed).toBeGreaterThan(w1.enemyWaves[0].speed);
    expect(w7.boss.rewardCoins).toBe(w5.boss.rewardCoins);
    expect(w7.enemyWaves[0].coinPerKill).toBe(w5.enemyWaves[0].coinPerKill);
  });

  it('enforces fairness rules: 2s Split opener buffer, Hard 1.6x first-60m gate cost, and Normal non-wipe barricade attrition for small squads', () => {
    const hardS1 = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'HARD');
    const rawS1 = CAMPAIGN_STAGES[0];
    let checkedEarlyHardGate = false;
    for (let i = 0; i < rawS1.gatePairs.length; i++) {
      const gp = rawS1.gatePairs[i];
      if (Math.abs(gp.z) > 60) continue;
      for (const side of ['left', 'center', 'right', 'full'] as const) {
        const rawGate = gp[side];
        const hardGate = hardS1.gatePairs[i][side];
        if (rawGate && !rawGate.isLocked && hardGate) {
          expect(hardGate.damagePerIncrement).toBe(
            Math.max(5, Math.round(rawGate.damagePerIncrement * 1.6))
          );
          checkedEarlyHardGate = true;
        }
      }
    }
    expect(checkedEarlyHardGate).toBe(true);

    // Normal barricade cannot wipe a squad of 8 or fewer
    for (let sq = 1; sq <= 8; sq++) {
      const loss = computeBarricadeCrashAttrition(sq, 9999, 9999, 1.0);
      expect(sq - loss).toBeGreaterThanOrEqual(1);
    }

    // Split opener starts ~2 seconds further back than legacy 32m
    const splitS2 = applyDifficultyToStage(CAMPAIGN_STAGES[1], 'NORMAL');
    expect(splitS2.splitCauseway!.rightEchelons[0].startZ).toBeGreaterThanOrEqual(39);
  });

  it('sets Tier 5 damageMultiplier to 2.55, caps combat popups at 4, and records every blast kill past 28', () => {
    expect(WEAPON_SPECS[5].damageMultiplier).toBe(2.55);
    expect(MAX_ACTIVE_POPUPS).toBe(4);

    const wave = new EnemyWaveSlot(0);
    wave.configure({
      z: -20,
      lane: 'CENTER',
      formation: 'HORDE_TIDAL_WAVE',
      count: 60,
      hpPerEnemy: 10,
      speed: 2.0,
      coinPerKill: 2,
    });
    const kills = wave.applySplashDamage(0, -20, 40, 1000);
    expect(kills).toBe(60);
    expect(wave.lastKillCount).toBe(60);
    expect(wave.lastKills.length).toBeGreaterThanOrEqual(60);
    for (let i = 0; i < 60; i++) {
      expect(wave.lastKills[i].coinReward).toBeGreaterThan(0);
    }
  });

  it('preserves pre-Phase-2 Hard and Nightmare enemy HP scaling separate from Normal campaign curves', () => {
    // Hard & Nightmare draw directly from CAMPAIGN_STAGES base curves (Stage 3 base enemyBaseHp = 22.5, NOT Normal override)
    const rawS3 = CAMPAIGN_STAGES[2];
    const hardS3 = applyDifficultyToStage(rawS3, 'HARD');
    const nmS3 = applyDifficultyToStage(rawS3, 'NIGHTMARE');
    const expectedRawS3W1 = Math.max(8, Math.round(22.5 * 1.5 * 0.92 * 0.54));

    expect(rawS3.enemyWaves[0].hpPerEnemy).toBe(expectedRawS3W1);
    expect(hardS3.enemyWaves[0].hpPerEnemy).toBe(
      Math.round(expectedRawS3W1 * DIFFICULTY_PROFILES.HARD.enemyHpMult)
    );
    expect(nmS3.enemyWaves[0].hpPerEnemy).toBe(
      Math.round(expectedRawS3W1 * DIFFICULTY_PROFILES.NIGHTMARE.enemyHpMult)
    );

    // Every Hard & Nightmare stage remains strictly monotonic in wave/echelon HP without Normal overrides leaking in
    let prevHardStd = 0;
    let prevNmStd = 0;
    let prevHardSplit = 0;
    let prevNmSplit = 0;
    for (const raw of CAMPAIGN_STAGES) {
      const h = applyDifficultyToStage(raw, 'HARD');
      const n = applyDifficultyToStage(raw, 'NIGHTMARE');
      if (raw.boardLayout === 'STANDARD_BRIDGE') {
        const hLast = h.enemyWaves[h.enemyWaves.length - 1].hpPerEnemy;
        const nLast = n.enemyWaves[n.enemyWaves.length - 1].hpPerEnemy;
        expect(hLast).toBeGreaterThan(prevHardStd);
        expect(nLast).toBeGreaterThan(prevNmStd);
        expect(nLast).toBeGreaterThan(hLast);
        prevHardStd = hLast;
        prevNmStd = nLast;
      } else {
        const hLast = h.splitCauseway!.rightEchelons[h.splitCauseway!.rightEchelons.length - 1].hpPerUnit;
        const nLast = n.splitCauseway!.rightEchelons[n.splitCauseway!.rightEchelons.length - 1].hpPerUnit;
        expect(hLast).toBeGreaterThan(prevHardSplit);
        expect(nLast).toBeGreaterThan(prevNmSplit);
        expect(nLast).toBeGreaterThan(hLast);
        prevHardSplit = hLast;
        prevNmSplit = nLast;
      }
    }
  });

  it('caps non-victory loss coin payouts strictly at <= 80% of that stage win payout across all stages and difficulties', () => {
    expect(LOSS_PAYOUT_WIN_CAP_RATIO).toBe(0.8);
    expect(computeLossPayoutCap(0)).toBe(0);
    expect(computeLossPayoutCap(-100)).toBe(0);
    expect(computeLossPayoutCap(Number.NaN)).toBe(0);

    for (const diff of ['NORMAL', 'HARD', 'NIGHTMARE'] as const) {
      for (const raw of CAMPAIGN_STAGES) {
        const stage = applyDifficultyToStage(raw, diff);
        const prof = getDifficultyProfile(diff, stage.stageNumber);
        const isSplit = stage.boardLayout === 'SPLIT_CAUSEWAY' && Boolean(stage.splitCauseway);
        const rawEnemyCoins = isSplit
          ? stage.splitCauseway!.rightEchelons.reduce((a, e) => a + e.rows * e.cols * e.coinPerKill, 0)
          : stage.enemyWaves.reduce((a, w) => a + w.count * (w.coinPerKill ?? 1), 0);
        const rawBruteCoins = isSplit
          ? stage.splitCauseway!.goliathSpawns.reduce((a, b) => a + b.coinReward, 0)
          : (stage.midBrutes ?? []).reduce((a, b) => a + b.coinReward, 0);

        for (const warChestLevel of [0, 5, 15, 25]) {
          const winRef = estimateStageWinCoins({
            stageNumber: stage.stageNumber,
            rawEnemyCoins,
            rawBruteCoins,
            bossRewardCoins: stage.boss.rewardCoins,
            bossSegments: stage.boss.segments,
            warChestLevel,
            difficultyMultiplier: prof.coinMultiplier,
          });
          const cap = computeLossPayoutCap(winRef);
          expect(winRef).toBeGreaterThan(0);
          expect(cap).toBeLessThanOrEqual(Math.floor(winRef * 0.8));
          expect(cap / winRef).toBeLessThanOrEqual(0.8);
        }
      }
    }
  });

  it('smooths Normal enemy base HP and last-wave HP within each bridge type (<= 2.5x step ratio) and removes Endless Wave 1 center hazards', () => {
    const stdStages = [1, 3, 5, 7, 9];
    const splitStages = [2, 4, 6, 8, 10];

    let prevStdBase = 0;
    let prevStdLast = 0;
    for (const sNum of stdStages) {
      const base = NORMAL_CAMPAIGN_ENEMY_BASE_HP[sNum];
      const norm = applyDifficultyToStage(CAMPAIGN_STAGES[sNum - 1], 'NORMAL');
      const lastHp = norm.enemyWaves[norm.enemyWaves.length - 1].hpPerEnemy;
      expect(base).toBeGreaterThan(prevStdBase);
      if (prevStdLast > 0) {
        expect(lastHp).toBeGreaterThan(prevStdLast);
        expect(lastHp / prevStdLast).toBeLessThanOrEqual(2.5);
      }
      prevStdBase = base;
      prevStdLast = lastHp;
    }

    let prevSplitBase = 0;
    let prevSplitLast = 0;
    for (const sNum of splitStages) {
      const base = NORMAL_CAMPAIGN_ENEMY_BASE_HP[sNum];
      const norm = applyDifficultyToStage(CAMPAIGN_STAGES[sNum - 1], 'NORMAL');
      const echelons = norm.splitCauseway!.rightEchelons;
      const lastHp = echelons[echelons.length - 1].hpPerUnit;
      expect(base).toBeGreaterThan(prevSplitBase);
      if (prevSplitLast > 0) {
        expect(lastHp).toBeGreaterThan(prevSplitLast);
        expect(lastHp / prevSplitLast).toBeLessThanOrEqual(2.5);
      }
      prevSplitBase = base;
      prevSplitLast = lastHp;
    }

    // Endless Wave 1 has no DIV gates and no spiked center opener barrels, while Wave 3 introduces them
    const endlessW1 = applyDifficultyToStage(generateEndlessWaveStage(1), 'NORMAL');
    const endlessW3 = applyDifficultyToStage(generateEndlessWaveStage(3), 'NORMAL');
    const w1HasDiv = endlessW1.gatePairs.some(
      (gp) => gp.left?.operator === 'DIV' || gp.center?.operator === 'DIV' || gp.right?.operator === 'DIV'
    );
    const w3HasDiv = endlessW3.gatePairs.some(
      (gp) => gp.left?.operator === 'DIV' || gp.center?.operator === 'DIV' || gp.right?.operator === 'DIV'
    );
    expect(w1HasDiv).toBe(false);
    expect(w3HasDiv).toBe(true);
    expect(endlessW1.supplyDrums[0].isHazard).toBe(false);
    expect(endlessW3.supplyDrums[0].isHazard).toBe(true);
  });
});
