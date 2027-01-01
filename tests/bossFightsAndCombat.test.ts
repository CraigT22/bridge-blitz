import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BulletPool } from '../src/core/ObjectPool';
import { applyDifficultyToStage, CAMPAIGN_STAGES } from '../src/core/StageData';
import {
  BOSS_MIN_SEGMENT_LIFE_SEC,
  BOSS_SALVO_LANE_CENTERS,
  BOSS_SEGMENT_BASE_LIFE_SEC,
  BOSS_SEGMENT_FAST_LIFE_SEC,
  BOSS_SLAM_HIT_HALF_WIDTH,
  BOSS_SLAM_RAIL_WIDTH,
  BOSS_SLAM_STRIP_WIDTH,
  BossEntity,
} from '../src/entities/BossEntity';
import { computeRunCoinPayout, getDifficultyProfile } from '../src/math/progressionMath';
import { InstancedBatchRenderer } from '../src/rendering/InstancedBatchRenderer';

describe('Boss Fight Integrity, Safe Strips, Telegraph Visuals, Bullets & Coin Parity', () => {
  it('enforces a minimum 2.2s lifetime per boss armor segment before breaking', () => {
    const scene = new THREE.Scene();
    const boss = new BossEntity(scene);
    boss.configure(CAMPAIGN_STAGES[0].boss, 100);
    const segCount = boss.segments;
    const expectedSegFloor = ((segCount - 1) / segCount) * boss.maxHp;

    // Massive volley at t=0.5s cannot break the first segment early
    boss.update(0.5, true, 0, boss.z + 10, 150, 1.0);
    const resEarly = boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.9, 1.0, -1);
    expect(resEarly).toBe('HIT');
    expect(boss.lastStepSegmentBroken).toBe(false);
    expect(boss.currentHp).toBeGreaterThan(expectedSegFloor);

    // Once >= 2.2s elapses, the next hit breaks the segment cleanly and resets segmentAge
    boss.update(BOSS_MIN_SEGMENT_LIFE_SEC, true, 0, boss.z + 10, 150, 1.0);
    const resBreak = boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.25, 1.0, -1);
    expect(resBreak).toBe('HIT');
    expect(boss.lastStepSegmentBroken).toBe(true);
    expect(boss.currentHp).toBeLessThanOrEqual(expectedSegFloor);

    // Subsequent segment also refuses to break immediately after the previous break
    const nextSegFloor = ((segCount - 2) / segCount) * boss.maxHp;
    const resSecondEarly = boss.tryBulletHit(0, boss.z, boss.z + 2, boss.maxHp * 0.5, 1.0, -1);
    expect(resSecondEarly).toBe('HIT');
    expect(boss.lastStepSegmentBroken).toBe(false);
    expect(boss.currentHp).toBeGreaterThan(nextSegFloor);
  });

  it('hits a squad standing still at +1.92m or -1.92m for 40 seconds on every adjacent slam', () => {
    expect(BOSS_SLAM_HIT_HALF_WIDTH).toBe(1.95);

    for (const squadX of [1.92, -1.92]) {
      const scene = new THREE.Scene();
      const boss = new BossEntity(scene);
      const s1 = CAMPAIGN_STAGES[0];
      boss.configure({ ...s1.boss, maxHp: 1e9, advanceSpeed: 0 }, s1.trackLength);
      const squadZ = boss.z + 14.0;
      const dt = 1 / 60;
      const adjacentLanes = squadX > 0 ? [1, 2] : [0, 1];

      let slamsAimedAtAdjacent = 0;
      let adjacentHits = 0;
      let wasTelegraphing = false;
      let lastMask: readonly [boolean, boolean, boolean] = [false, false, false];

      for (let tick = 0; tick < 40 * 60; tick++) {
        boss.update(dt, true, squadX, squadZ, 100, 1.0);
        if (boss.isTelegraphingSalvo) {
          const mask = (
            boss as unknown as { slamLockedMask: readonly [boolean, boolean, boolean] }
          ).slamLockedMask;
          lastMask = [mask[0], mask[1], mask[2]];
        }
        if (wasTelegraphing && !boss.isTelegraphingSalvo) {
          if (adjacentLanes.some((l) => lastMask[l])) {
            slamsAimedAtAdjacent++;
            if (boss.lastStepSlamDamage > 0) {
              adjacentHits++;
            }
          }
        }
        wasTelegraphing = boss.isTelegraphingSalvo;
      }

      expect(slamsAimedAtAdjacent).toBeGreaterThanOrEqual(10);
      expect(adjacentHits).toBe(slamsAimedAtAdjacent);
    }
  });

  it('uses NormalBlending red danger slam telegraphs, white rails, raised golden lane at y=0.10, and 1.5x boss rigs', () => {
    const scene = new THREE.Scene();
    const boss = new BossEntity(scene);
    boss.configure(CAMPAIGN_STAGES[0].boss, 100);

    // Boss rigs scaled 1.5x and hitHalfX widened to match
    expect(boss.activeRig.root.scale.x).toBeCloseTo(1.5, 4);
    expect(boss.activeRig.root.scale.y).toBeCloseTo(1.5, 4);
    expect(boss.activeRig.root.scale.z).toBeCloseTo(1.5, 4);
    expect(boss.probeBulletHitZ(3.0, boss.z, boss.z + 2, -1)).toBe(boss.z);

    // Trigger slam telegraph and sync visuals
    const squadZ = boss.z + 14.0;
    for (let i = 0; i < 90 && !boss.isTelegraphingSalvo; i++) {
      boss.update(1 / 60, true, 0, squadZ, 50, 1.0);
    }
    expect(boss.isTelegraphingSalvo).toBe(true);

    const internal = boss as unknown as {
      laneVisuals: Array<{
        carpetMat: THREE.MeshBasicMaterial;
        railMat: THREE.MeshBasicMaterial;
        reticleMat: THREE.MeshBasicMaterial;
      }>;
      weakPointGroup: THREE.Group;
      weakPointCarpetMat: THREE.MeshBasicMaterial;
      weakPointRailMat: THREE.MeshBasicMaterial;
    };

    for (const vis of internal.laneVisuals) {
      expect(vis.carpetMat.blending).toBe(THREE.NormalBlending);
      expect(vis.railMat.blending).toBe(THREE.NormalBlending);
      expect(vis.reticleMat.blending).toBe(THREE.NormalBlending);
      expect(vis.carpetMat.color.getHex()).toBe(0xff1f3d);
      expect(vis.railMat.color.getHex()).toBe(0xffffff);
    }

    expect(internal.weakPointGroup.visible).toBe(true);
    expect(internal.weakPointGroup.position.y).toBeCloseTo(0.10, 4);
    expect(internal.weakPointCarpetMat.opacity).toBeGreaterThanOrEqual(0.28);
    expect(internal.weakPointRailMat.opacity).toBeGreaterThanOrEqual(0.75);
  });

  it('starts Stage 1 Normal Beat 1 right gate at 0 so steering right never wipes a new squad', () => {
    const stage1Normal = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL');
    const firstGate = stage1Normal.gatePairs[0];
    expect(firstGate.right).not.toBeNull();
    expect(firstGate.right?.initialValue).toBe(0);
  });

  it('keeps drawn bullets visible for their entire flight (<2% vanish while flying at 300+ live bullets)', () => {
    const scene = new THREE.Scene();
    const renderer = new InstancedBatchRenderer(scene, 1200, 100);
    const pool = new BulletPool(1200);
    const dt = 1 / 60;
    const vz = -46;
    const maxAge = 0.72;

    const bulletIds = new Int32Array(1200);
    let nextId = 1;
    const origDeactivate = pool.deactivate.bind(pool);
    pool.deactivate = (idx: number) => {
      const last = pool.activeCount - 1;
      origDeactivate(idx);
      if (idx >= 0 && idx <= last && idx !== last) {
        bulletIds[idx] = bulletIds[last];
      }
    };

    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const spawnOne = (emitterIdx: number) => {
      const x = -3.0 + (emitterIdx % 10) * 0.65 + ((emitterIdx * 0.17) % 0.2);
      const idx = pool.spawn(x, 1.1, -1.0, 0, vz, 10, 0, maxAge, 1.22, 5, 0x5affff, 0, 0);
      if (idx >= 0) {
        bulletIds[idx] = nextId++;
      }
    };

    for (let frame = 0; frame < 40; frame++) {
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        pool.prevZ[i] = pool.z[i];
        pool.z[i] += pool.vz[i] * dt;
        pool.age[i] += dt;
        if (pool.age[i] >= pool.maxAge[i]) pool.deactivate(i);
      }
      const spawnCount = 14 + Math.floor(rand() * 8);
      for (let e = 0; e < spawnCount; e++) {
        spawnOne((frame * 17 + e) % 40);
      }
    }

    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const sc = new THREE.Vector3();

    const getDrawnIds = (): Set<number> => {
      renderer.syncBullets(pool, 40, 1.0);
      const drawn = new Set<number>();
      for (const mesh of [renderer.bulletMesh, renderer.bulletArrowheadMesh]) {
        for (let k = 0; k < mesh.count; k++) {
          mesh.getMatrixAt(k, m);
          m.decompose(pos, quat, sc);
          for (let i = 0; i < pool.activeCount; i++) {
            if (Math.abs(pool.x[i] - pos.x) < 1e-3 && Math.abs(pool.z[i] - pos.z) < 1e-3) {
              drawn.add(bulletIds[i]);
              break;
            }
          }
        }
      }
      return drawn;
    };

    let prevDrawn = getDrawnIds();
    let totalChecked = 0;
    let totalVanished = 0;
    let minLive = Infinity;

    for (let step = 0; step < 60; step++) {
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        pool.prevZ[i] = pool.z[i];
        pool.z[i] += pool.vz[i] * dt;
        pool.age[i] += dt;
        if (pool.age[i] >= pool.maxAge[i] || (pool.z[i] < -6 && rand() < 0.045)) {
          pool.deactivate(i);
        }
      }
      const spawnCount = 12 + Math.floor(rand() * 17);
      for (let e = 0; e < spawnCount; e++) {
        spawnOne((step * 23 + e) % 40);
      }
      minLive = Math.min(minLive, pool.activeCount);

      const aliveIds = new Set<number>();
      for (let i = 0; i < pool.activeCount; i++) aliveIds.add(bulletIds[i]);
      const curDrawn = getDrawnIds();

      for (const id of prevDrawn) {
        if (aliveIds.has(id)) {
          totalChecked++;
          if (!curDrawn.has(id)) totalVanished++;
        }
      }
      prevDrawn = curDrawn;
    }

    expect(minLive).toBeGreaterThanOrEqual(300);
    expect(totalChecked).toBeGreaterThan(1000);
    const vanishPct = (totalVanished / totalChecked) * 100;
    expect(vanishPct).toBeLessThan(2);
  });

  it('keeps Stage 1 Hard-to-Normal total coin ratio between 1.5 and 3.0', () => {
    const s1Normal = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'NORMAL');
    const s1Hard = applyDifficultyToStage(CAMPAIGN_STAGES[0], 'HARD');

    const totalStageCoins = (stage: ReturnType<typeof applyDifficultyToStage>, diff: 'NORMAL' | 'HARD') => {
      const mult = getDifficultyProfile(diff).coinMultiplier;
      const waveCoins = stage.enemyWaves.reduce(
        (acc, w) => acc + w.count * (w.coinPerKill ?? 1),
        0
      );
      const bruteCoins = (stage.midBrutes ?? []).reduce((acc, b) => acc + b.coinReward, 0);
      const payout = computeRunCoinPayout({
        progressRatio: 1,
        stageNumber: stage.stageNumber,
        enemiesDefeated: 0,
        bonusCoinsCollected: 0,
        bossRewardCoins: stage.boss.rewardCoins,
        clearedStage: true,
        warChestLevel: 10,
        difficultyMultiplier: mult,
      });
      return Math.round((waveCoins + bruteCoins) * mult) + payout.totalCoinsEarned;
    };

    const normCoins = totalStageCoins(s1Normal, 'NORMAL');
    const hardCoins = totalStageCoins(s1Hard, 'HARD');
    const ratio = hardCoins / normCoins;
    expect(ratio).toBeGreaterThanOrEqual(1.5);
    expect(ratio).toBeLessThanOrEqual(3.0);
  });

  it('draws slam red strips at exact BOSS_SLAM_HIT_HALF_WIDTH*2 with edge rails, non-flickering overlap, unchanged golden lane, and 0.1m hit parity', () => {
    const scene = new THREE.Scene();
    const boss = new BossEntity(scene);
    boss.configure({ ...CAMPAIGN_STAGES[0].boss, maxHp: 1e9, advanceSpeed: 0 }, 100);

    const internal = boss as unknown as {
      laneVisuals: Array<{
        carpetGroup: THREE.Group;
        reticleRing: THREE.Mesh;
      }>;
      weakPointGroup: THREE.Group;
      slamLockedMask: readonly [boolean, boolean, boolean];
    };

    expect(BOSS_SLAM_STRIP_WIDTH).toBeCloseTo(BOSS_SLAM_HIT_HALF_WIDTH * 2, 6);

    // Check carpet geometry width & rail positions directly from scene graph
    const lane0Children = internal.laneVisuals[0].carpetGroup.children as THREE.Mesh[];
    const slamCarpetGeo = lane0Children[0].geometry as THREE.PlaneGeometry;
    expect(slamCarpetGeo.parameters.width).toBeCloseTo(BOSS_SLAM_HIT_HALF_WIDTH * 2, 6);
    const expectedRailX = BOSS_SLAM_HIT_HALF_WIDTH - BOSS_SLAM_RAIL_WIDTH * 0.5;
    expect(lane0Children[1].position.x).toBeCloseTo(-expectedRailX, 6);
    expect(lane0Children[2].position.x).toBeCloseTo(expectedRailX, 6);

    // Golden lane size remains unchanged (3.06m carpet, rails at ±1.48m)
    const wpChildren = internal.weakPointGroup.children as THREE.Mesh[];
    const wpGeo = wpChildren[0].geometry as THREE.PlaneGeometry;
    expect(wpGeo.parameters.width).toBeCloseTo(3.06, 6);
    expect(wpChildren[1].position.x).toBeCloseTo(-1.48, 6);
    expect(wpChildren[2].position.x).toBeCloseTo(1.48, 6);

    // Adjacent red lanes have distinct Y heights and renderOrder to prevent 5cm overlap flicker
    const squadZ = boss.z + 14.0;
    boss.isEnraged = true;
    for (let i = 0; i < 90 && !boss.isTelegraphingSalvo; i++) {
      boss.update(1 / 60, true, -3.85, squadZ, 50, 1.0);
    }
    expect(boss.isTelegraphingSalvo).toBe(true);
    const laneYs = internal.laneVisuals.map((v) => v.carpetGroup.position.y);
    // Force sync of all 3 lanes by checking carpetMesh renderOrders
    const carpetRenderOrders = internal.laneVisuals.map(
      (v) => (v.carpetGroup.children[0] as THREE.Mesh).renderOrder
    );
    expect(new Set(carpetRenderOrders).size).toBe(3);
    // Ensure active adjacent lanes have strictly distinct Y values
    const activeLaneIndices = [0, 1, 2].filter((idx) => internal.slamLockedMask[idx]);
    expect(activeLaneIndices.length).toBe(2);
    expect(laneYs[activeLaneIndices[0]]).not.toBe(laneYs[activeLaneIndices[1]]);

    // Sweep every 0.1m across [-6.0, +6.0] for both 1-lane and 2-lane (enraged) slams:
    // player is hit iff inside the drawn red strip (<= 0.1m edge tolerance)
    const drawnHalfW = slamCarpetGeo.parameters.width * 0.5;
    let mismatches = 0;
    for (const enraged of [false, true]) {
      for (let xi = -60; xi <= 60; xi++) {
        const testX = Number((xi * 0.1).toFixed(1));
        boss.configure({ ...CAMPAIGN_STAGES[0].boss, maxHp: 1e9, advanceSpeed: 0 }, 100);
        boss.isEnraged = enraged;
        const sz = boss.z + 14.0;
        let resolvedMask: readonly [boolean, boolean, boolean] = [false, false, false];
        let hit = false;
        let wasTel = false;
        for (let tick = 0; tick < 240; tick++) {
          boss.update(1 / 60, true, testX, sz, 100, 1.0);
          if (boss.isTelegraphingSalvo) {
            resolvedMask = [
              internal.slamLockedMask[0],
              internal.slamLockedMask[1],
              internal.slamLockedMask[2],
            ];
          }
          if (wasTel && !boss.isTelegraphingSalvo) {
            hit = boss.lastStepSlamDamage > 0;
            break;
          }
          wasTel = boss.isTelegraphingSalvo;
        }
        const inRed = [0, 1, 2].some(
          (lane) => resolvedMask[lane] && Math.abs(testX - BOSS_SALVO_LANE_CENTERS[lane]) <= drawnHalfW
        );
        const nearEdge = [0, 1, 2].some(
          (lane) =>
            resolvedMask[lane] &&
            Math.abs(Math.abs(testX - BOSS_SALVO_LANE_CENTERS[lane]) - drawnHalfW) <= 0.1
        );
        if (hit !== inRed && !nearEdge) {
          mismatches++;
        }
      }
    }
    expect(mismatches).toBe(0);
  });

  it('drains boss health smoothly via sliding floor (<0.5s stall) and shortens segment life with stronger guns', () => {
    const simFight = (dpsMultiplier: number) => {
      const boss = new BossEntity(new THREE.Scene());
      boss.configure({ ...CAMPAIGN_STAGES[0].boss, advanceSpeed: 0 }, 100);
      const segHp = boss.maxHp / boss.segments;
      const paceDps = segHp / BOSS_SEGMENT_BASE_LIFE_SEC;
      const bulletDps = paceDps * dpsMultiplier;
      const dt = 0.05;
      const squadZ = boss.z + 12.0;

      let elapsed = 0;
      let maxStall = 0;
      let curStall = 0;
      let prevHp = boss.currentHp;

      while (!boss.defeated && elapsed < 60) {
        boss.update(dt, true, 0, squadZ, 50, 1.0);
        boss.tryBulletHit(0, boss.z, boss.z + 2, bulletDps * dt, 1.0, -1);
        elapsed += dt;
        if (!boss.defeated) {
          const drop = prevHp - boss.currentHp;
          if (drop <= boss.maxHp * 0.0001) {
            curStall += dt;
            if (curStall > maxStall) maxStall = curStall;
          } else {
            curStall = 0;
          }
          prevHp = boss.currentHp;
        }
      }
      return { elapsed, maxStall, defeated: boss.defeated };
    };

    const baseRun = simFight(1.2);
    const strongRun = simFight(10.0);

    expect(baseRun.defeated).toBe(true);
    expect(strongRun.defeated).toBe(true);
    expect(baseRun.maxStall).toBeLessThan(0.5);
    expect(strongRun.maxStall).toBeLessThan(0.5);
    expect(BOSS_SEGMENT_FAST_LIFE_SEC).toBeLessThan(BOSS_SEGMENT_BASE_LIFE_SEC);
    // 10x firepower shortens fight by at least 20%
    expect(strongRun.elapsed).toBeLessThan(baseRun.elapsed * 0.8);
  });
});
