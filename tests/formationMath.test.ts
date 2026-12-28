import { describe, expect, it } from 'vitest';
import {
  BRIDGE_PLAYABLE_HALF_WIDTH,
  buildHoneycombSlots,
  BULLET_PLAYABLE_RAIL_X,
  clampBulletSpawnX,
  clampSquadCenterX,
  computeSquadOuterRadius,
  EARLY_RANK_SPACING_X,
  ELITE_ROW_SPACING_Z,
  ELITE_SLOT_SPACING_X,
  evalSplitQueueOffsetZ,
  getEliteFormationOffset,
  PRECOMPUTED_HONEYCOMB_SLOTS,
  SOLDIER_BODY_RADIUS,
  SOLDIER_VISUAL_OVERHANG_LIMIT_X,
  SPLIT_2LANE_DIVIDER_X,
  SPLIT_2LANE_HORDE_CENTER_X,
  SPLIT_2LANE_LEFT_CENTER_X,
  SPLIT_DIVIDER_BULLET_HALF_WIDTH,
  SPLIT_DIVIDER_X,
  SPLIT_LEFT_DIVIDER_X,
  SPLIT_QUEUE_VISIBLE_SLOTS,
  SPLIT_RIGHT_DIVIDER_X,
  SQUAD_CENTER_BOUNDARY_X,
} from '../src/math/formationMath';

describe('formationMath', () => {
  it('gives 2-3 early soldiers crisp shoulder spacing and compresses the 40-soldier honeycomb to ~38% bridge width with zero body overlap', () => {
    const out = { x: 0, z: 0 };
    const minBodyDiameter = SOLDIER_BODY_RADIUS * 2;

    expect(EARLY_RANK_SPACING_X).toBeGreaterThan(minBodyDiameter);

    getEliteFormationOffset(0, 1, out);
    expect(out.x).toBeCloseTo(0);
    expect(out.z).toBeCloseTo(0);

    getEliteFormationOffset(0, 2, out);
    const x0 = out.x;
    getEliteFormationOffset(1, 2, out);
    const x1 = out.x;
    expect(x0).toBeCloseTo(-EARLY_RANK_SPACING_X * 0.5);
    expect(x1).toBeCloseTo(EARLY_RANK_SPACING_X * 0.5);

    // 3 soldiers stand shoulder-to-shoulder cleanly across front rank
    getEliteFormationOffset(0, 3, out);
    expect(out.x).toBeCloseTo(-EARLY_RANK_SPACING_X);
    getEliteFormationOffset(1, 3, out);
    expect(out.x).toBeCloseTo(0);
    getEliteFormationOffset(2, 3, out);
    expect(out.x).toBeCloseTo(EARLY_RANK_SPACING_X);

    // Precomputed honeycomb contains 40 raw slots strictly bounded to |x| <= 2.04m
    expect(PRECOMPUTED_HONEYCOMB_SLOTS).toHaveLength(40);
    for (const slot of PRECOMPUTED_HONEYCOMB_SLOTS) {
      expect(Math.abs(slot.x)).toBeLessThanOrEqual(2.04);
    }

    // Verify all 40 re-centered slots are distinct, bounded to |x| <= 2.04m, and strictly non-overlapping
    const seen = new Set<string>();
    const pts: Array<{ x: number; z: number }> = [];
    let maxAbsX = 0;
    for (let i = 0; i < 40; i++) {
      getEliteFormationOffset(i, 40, out);
      maxAbsX = Math.max(maxAbsX, Math.abs(out.x));
      expect(Math.abs(out.x)).toBeLessThanOrEqual(2.04);
      seen.add(`${out.x.toFixed(3)},${out.z.toFixed(3)}`);
      pts.push({ x: out.x, z: out.z });
    }
    expect(seen.size).toBe(40);
    expect(maxAbsX).toBeGreaterThanOrEqual(1.85);
    expect(maxAbsX).toBeLessThanOrEqual(2.04);

    let minPairDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dist = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
        if (dist < minPairDist) {
          minPairDist = dist;
        }
        expect(dist).toBeGreaterThan(minBodyDiameter);
      }
    }
    expect(minPairDist).toBeGreaterThanOrEqual(0.64);

    // Small & medium squads (n = 4, 8, 12) must also stay strictly non-overlapping
    for (const squadSize of [4, 8, 12]) {
      const subPts: Array<{ x: number; z: number }> = [];
      for (let i = 0; i < squadSize; i++) {
        getEliteFormationOffset(i, squadSize, out);
        subPts.push({ x: out.x, z: out.z });
      }
      for (let i = 0; i < subPts.length; i++) {
        for (let j = i + 1; j < subPts.length; j++) {
          const dist = Math.hypot(subPts[i].x - subPts[j].x, subPts[i].z - subPts[j].z);
          expect(dist).toBeGreaterThan(minBodyDiameter);
        }
      }
    }

    expect(ELITE_SLOT_SPACING_X).toBeGreaterThan(minBodyDiameter);
    expect(ELITE_ROW_SPACING_Z).toBeGreaterThan(minBodyDiameter);

    const outerR = computeSquadOuterRadius(40);
    const totalOuterWidth = outerR * 2;
    const bridgeWidth = BRIDGE_PLAYABLE_HALF_WIDTH * 2;
    const bridgeRatio = totalOuterWidth / bridgeWidth;

    expect(outerR).toBeLessThanOrEqual(2.38);
    expect(totalOuterWidth).toBeLessThanOrEqual(4.75);
    expect(bridgeRatio).toBeGreaterThanOrEqual(0.36);
    expect(bridgeRatio).toBeLessThanOrEqual(0.39);
  });

  it('clamps only squad center to outer-lane boundary so flanking soldiers overhang curb while bullets clamp to playable rail', () => {
    const r1 = computeSquadOuterRadius(1);
    const r8 = computeSquadOuterRadius(8);
    const r24 = computeSquadOuterRadius(24);
    const r40 = computeSquadOuterRadius(40);

    expect(r8).toBeGreaterThan(r1);
    expect(r24).toBeGreaterThan(r8);
    expect(r40).toBeGreaterThanOrEqual(r24);

    // Arcade center-clamped movement: 1-soldier and 40-soldier squads reach the exact same outer-lane center!
    expect(clampSquadCenterX(99, 1)).toBeCloseTo(SQUAD_CENTER_BOUNDARY_X, 5);
    expect(clampSquadCenterX(99, 40)).toBeCloseTo(SQUAD_CENTER_BOUNDARY_X, 5);
    expect(clampSquadCenterX(-99, 40)).toBeCloseTo(-SQUAD_CENTER_BOUNDARY_X, 5);

    // Full 40-soldier phalanx pushed to far outer lane still overhangs bridge curb visually
    const out = { x: 0, z: 0 };
    let maxAbsX = 0;
    for (let i = 0; i < 40; i++) {
      getEliteFormationOffset(i, 40, out);
      maxAbsX = Math.max(maxAbsX, Math.abs(out.x));
    }
    expect(SQUAD_CENTER_BOUNDARY_X + maxAbsX).toBeGreaterThan(BRIDGE_PLAYABLE_HALF_WIDTH);

    const outerMostSoldierX = clampSquadCenterX(99, 40) + computeSquadOuterRadius(40);
    expect(outerMostSoldierX).toBeGreaterThan(BRIDGE_PLAYABLE_HALF_WIDTH);
    expect(outerMostSoldierX).toBeLessThanOrEqual(SOLDIER_VISUAL_OVERHANG_LIMIT_X + 0.65);

    // Off-curb flanking bullet spawn X clamps strictly onto the playable outer-lane rail (±5.10m)
    expect(clampBulletSpawnX(0.4, 0)).toBeCloseTo(0.4, 5);
    expect(clampBulletSpawnX(-3.2, 5)).toBeCloseTo(-3.2, 5);
    for (let i = 0; i < 40; i++) {
      const clampedRight = clampBulletSpawnX(6.9, i);
      const clampedLeft = clampBulletSpawnX(-6.9, i);
      expect(clampedRight).toBeLessThanOrEqual(BULLET_PLAYABLE_RAIL_X);
      expect(clampedRight).toBeGreaterThanOrEqual(BULLET_PLAYABLE_RAIL_X - 0.35);
      expect(clampedLeft).toBeGreaterThanOrEqual(-BULLET_PLAYABLE_RAIL_X);
      expect(clampedLeft).toBeLessThanOrEqual(-BULLET_PLAYABLE_RAIL_X + 0.35);
    }
  });

  it('divides 3-lane Split Causeway into three crisp 4.08m lanes (Left Armory | Center Horde | Right Mega-Vault)', () => {
    const leftWidth = BRIDGE_PLAYABLE_HALF_WIDTH + SPLIT_LEFT_DIVIDER_X;
    const centerWidth = SPLIT_RIGHT_DIVIDER_X - SPLIT_LEFT_DIVIDER_X;
    const rightWidth = BRIDGE_PLAYABLE_HALF_WIDTH - SPLIT_RIGHT_DIVIDER_X;
    expect(SPLIT_DIVIDER_X).toBeCloseTo(SPLIT_LEFT_DIVIDER_X, 5);
    expect(leftWidth).toBeCloseTo(4.08, 2);
    expect(centerWidth).toBeCloseTo(4.08, 2);
    expect(rightWidth).toBeCloseTo(4.08, 2);
  });

  it('divides 2-lane odd Split Causeway into 38% Left Quick-Build and 62% Right Horde Arena with narrow 0.09m straddle dead-zone', () => {
    const bridgeWidth = BRIDGE_PLAYABLE_HALF_WIDTH * 2;
    const leftWidth = BRIDGE_PLAYABLE_HALF_WIDTH + SPLIT_2LANE_DIVIDER_X;
    const rightWidth = BRIDGE_PLAYABLE_HALF_WIDTH - SPLIT_2LANE_DIVIDER_X;

    expect(SPLIT_2LANE_DIVIDER_X).toBeCloseTo(-1.47, 5);
    expect(leftWidth).toBeCloseTo(4.65, 2);
    expect(rightWidth).toBeCloseTo(7.59, 2);
    expect(leftWidth + rightWidth).toBeCloseTo(bridgeWidth, 5);
    expect(leftWidth / bridgeWidth).toBeCloseTo(0.38, 2);
    expect(rightWidth / bridgeWidth).toBeCloseTo(0.62, 2);

    expect(SPLIT_2LANE_LEFT_CENTER_X).toBeCloseTo(
      (-BRIDGE_PLAYABLE_HALF_WIDTH + SPLIT_2LANE_DIVIDER_X) / 2,
      1
    );
    expect(SPLIT_2LANE_HORDE_CENTER_X).toBeCloseTo(
      (SPLIT_2LANE_DIVIDER_X + BRIDGE_PLAYABLE_HALF_WIDTH) / 2,
      1
    );
    expect(SPLIT_DIVIDER_BULLET_HALF_WIDTH).toBeCloseTo(0.09, 4);

    // Compact 40-visual squad fits cleanly inside the 2-lane Left Quick-Build lane!
    expect(computeSquadOuterRadius(40) * 2).toBeLessThanOrEqual(leftWidth);
  });

  it('spaces 9 Split Causeway conveyor bays with strictly expanding gaps spanning the full 108m corridor', () => {
    expect(SPLIT_QUEUE_VISIBLE_SLOTS).toBe(9);
    expect(evalSplitQueueOffsetZ(0)).toBeCloseTo(8.8, 5);

    let prevGap = 0;
    for (let i = 0; i < SPLIT_QUEUE_VISIBLE_SLOTS - 1; i++) {
      const gap = evalSplitQueueOffsetZ(i + 1) - evalSplitQueueOffsetZ(i);
      expect(gap).toBeGreaterThan(prevGap);
      prevGap = gap;
    }

    const tailOffset = evalSplitQueueOffsetZ(SPLIT_QUEUE_VISIBLE_SLOTS - 1);
    expect(tailOffset).toBeGreaterThanOrEqual(110);
    expect(tailOffset).toBeLessThanOrEqual(118);
  });

  it('maintains |x| <= 2.04m, 2-lane Left Quick-Build containment, non-overlap, and curb reach across all squad sizes n = 1..65', () => {
    const out = { x: 0, z: 0 };
    const minBodyDiameter = SOLDIER_BODY_RADIUS * 2;
    const leftWidth = BRIDGE_PLAYABLE_HALF_WIDTH + SPLIT_2LANE_DIVIDER_X;
    let globalMinPairDist = Infinity;

    for (let n = 1; n <= 65; n++) {
      const visualCount = Math.min(n, 40);
      const pts: Array<{ x: number; z: number }> = [];
      for (let i = 0; i < visualCount; i++) {
        getEliteFormationOffset(i, n, out);
        expect(Number.isFinite(out.x)).toBe(true);
        expect(Number.isFinite(out.z)).toBe(true);
        expect(Object.is(out.x, -0)).toBe(false);
        expect(Object.is(out.z, -0)).toBe(false);
        expect(Math.abs(out.x)).toBeLessThanOrEqual(2.04);

        // Centered in 2-lane Left Quick-Build lane (-3.80): full body edges stay inside [-6.12, -1.47]
        const leftBodyEdge = SPLIT_2LANE_LEFT_CENTER_X + out.x - SOLDIER_BODY_RADIUS;
        const rightBodyEdge = SPLIT_2LANE_LEFT_CENTER_X + out.x + SOLDIER_BODY_RADIUS;
        expect(leftBodyEdge).toBeGreaterThanOrEqual(-BRIDGE_PLAYABLE_HALF_WIDTH);
        expect(rightBodyEdge).toBeLessThanOrEqual(SPLIT_2LANE_DIVIDER_X);

        pts.push({ x: out.x, z: out.z });
      }

      const outerR = computeSquadOuterRadius(n);
      expect(outerR).toBeLessThanOrEqual(2.38);
      expect(outerR * 2).toBeLessThanOrEqual(leftWidth);

      if (n <= 40 && n >= 2) {
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < pts.length; j++) {
            const dist = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
            if (dist < globalMinPairDist) {
              globalMinPairDist = dist;
            }
            expect(dist).toBeGreaterThan(minBodyDiameter);
          }
        }
      }
    }

    expect(globalMinPairDist).toBeGreaterThanOrEqual(0.64);

    // Bidirectional outer curb reach at n = 40
    let minX40 = Infinity;
    let maxX40 = -Infinity;
    for (let i = 0; i < 40; i++) {
      getEliteFormationOffset(i, 40, out);
      minX40 = Math.min(minX40, out.x);
      maxX40 = Math.max(maxX40, out.x);
    }
    expect(SQUAD_CENTER_BOUNDARY_X + maxX40).toBeGreaterThan(BRIDGE_PLAYABLE_HALF_WIDTH);
    expect(-SQUAD_CENTER_BOUNDARY_X + minX40).toBeLessThan(-BRIDGE_PLAYABLE_HALF_WIDTH);
  });

  it('sanitizes fractional and non-finite inputs safely across buildHoneycombSlots, getEliteFormationOffset, and computeSquadOuterRadius', () => {
    const fracSlot = getEliteFormationOffset(1.5, 10);
    const intSlot = getEliteFormationOffset(1, 10);
    expect(fracSlot).toEqual(intSlot);

    for (const [slotIdx, count] of [
      [1.5, 10],
      [Number.NaN, 10],
      [0, Number.NaN],
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, 10],
      [Number.NEGATIVE_INFINITY, 10],
      [0, Number.POSITIVE_INFINITY],
      [0, Number.NEGATIVE_INFINITY],
    ] as const) {
      const res = getEliteFormationOffset(slotIdx, count);
      expect(Number.isFinite(res.x)).toBe(true);
      expect(Number.isFinite(res.z)).toBe(true);
      expect(Object.is(res.x, -0)).toBe(false);
      expect(Object.is(res.z, -0)).toBe(false);
    }

    expect(getEliteFormationOffset(0, Number.NaN)).toEqual({ x: 0, z: 0 });

    expect(computeSquadOuterRadius(Number.NaN)).toBe(0);
    expect(computeSquadOuterRadius(Number.POSITIVE_INFINITY)).toBe(0);
    expect(computeSquadOuterRadius(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(computeSquadOuterRadius(0)).toBe(0);
    expect(computeSquadOuterRadius(-5)).toBe(0);

    expect(buildHoneycombSlots(Number.NaN)).toHaveLength(1);
    expect(buildHoneycombSlots(Number.POSITIVE_INFINITY)).toHaveLength(1);
    expect(buildHoneycombSlots(0)).toHaveLength(1);
    expect(buildHoneycombSlots(-5)).toHaveLength(1);
    expect(buildHoneycombSlots(3.9)).toHaveLength(3);
  });
});

