import { MAX_VISUAL_SOLDIERS } from './weaponMath';

export interface FormationSlot {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export const EARLY_RANK_SPACING_X = 0.96;
export const ELITE_SLOT_SPACING_X = 0.77;
export const ELITE_ROW_SPACING_Z = 0.68;
export const MAX_FRONT_RANK_WIDTH = 7;
export const SOLDIER_BODY_RADIUS = 0.28;
export const BRIDGE_PLAYABLE_HALF_WIDTH = 6.12;
export const GUARDRAIL_MARGIN = 0.22;
export const SOLDIER_SAFE_LIMIT_X = 5.62;
/**
 * Maximum squad center X for a 1-soldier squad (`BRIDGE_PLAYABLE_HALF_WIDTH - SOLDIER_BODY_RADIUS = 5.84m`,
 * tightened smoothly with squad outer radius in `clampSquadCenterX` so outer soldiers never float over water).
 */
export const SQUAD_CENTER_BOUNDARY_X = 5.56;
/**
 * Playable outer-lane bullet rail X (±5.88m):
 * Strictly inside the bridge guardrails (±6.12m) matching the outer muzzle envelope of curb-contained squads.
 */
export const BULLET_PLAYABLE_RAIL_X = 5.88;
/**
 * Hard curb containment limit for individual soldiers (strictly inside ±6.24m inner curb face).
 */
export const SOLDIER_VISUAL_OVERHANG_LIMIT_X = 5.84;
/**
 * v8.8.0 3-Lane Center-Horde Split Causeway Dividers divide [-6.12, +6.12] (12.24m) into three crisp 4.08m lanes:
 * - Left Quick-Build Armory Lane:  [-6.12, -2.04] (center -4.08)
 * - Center Walled Enemy River:     [-2.04, +2.04] (center  0.00)
 * - Right Mega-Jackpot Vault Lane: [+2.04, +6.12] (center +4.08)
 */
export const SPLIT_LEFT_DIVIDER_X = -2.04;
export const SPLIT_RIGHT_DIVIDER_X = 2.04;
export const SPLIT_DIVIDER_X = SPLIT_LEFT_DIVIDER_X;
/**
 * v9.3.0 Odd-Stage 2-Lane Wide Kiting Causeway divider splits [-6.12, +6.12] (12.24m) into:
 * - Left Quick-Build Armory Lane:  [-6.12, -1.47] (4.65m = 38.0%, midpoint -3.795 ≈ -3.80)
 * - Right Open Horde & Giant Arena: [-1.47, +6.12] (7.59m = 62.0%, midpoint +2.325 ≈ +2.32)
 * Narrow bullet divider dead-zone (±0.09m = 0.18m total) lets straddling squads split fire cleanly.
 */
export const SPLIT_2LANE_DIVIDER_X = -1.47;
export const SPLIT_2LANE_LEFT_CENTER_X = -3.80;
export const SPLIT_2LANE_HORDE_CENTER_X = 2.32;
export const SPLIT_DIVIDER_BULLET_HALF_WIDTH = 0.09;

interface HoneycombCandidate extends FormationSlot {
  readonly baseX: number;
  readonly baseZ: number;
}

/**
 * Deterministic compact concentric honeycomb crowd slots for 1..40 visual soldiers (~38% bridge width):
 * Staggered hex rows keep right-hand weapons from clipping through heads in the rank ahead while
 * preserving strictly non-overlapping body spacing (> 2 * SOLDIER_BODY_RADIUS) across all 40 slots.
 */
export function buildHoneycombSlots(
  maxCount = MAX_VISUAL_SOLDIERS,
  spacingX = ELITE_SLOT_SPACING_X,
  spacingZ = ELITE_ROW_SPACING_Z
): ReadonlyArray<FormationSlot> {
  const safeMax =
    typeof maxCount === 'number' && Number.isFinite(maxCount)
      ? Math.max(1, Math.floor(maxCount))
      : 1;
  const safeSpacingX =
    typeof spacingX === 'number' && Number.isFinite(spacingX) && spacingX > 0
      ? spacingX
      : ELITE_SLOT_SPACING_X;
  const safeSpacingZ =
    typeof spacingZ === 'number' && Number.isFinite(spacingZ) && spacingZ > 0
      ? spacingZ
      : ELITE_ROW_SPACING_Z;
  const candidates: HoneycombCandidate[] = [];

  for (let row = -6; row <= 6; row++) {
    const stagger = Math.abs(row) % 2 === 1 ? 0.5 : 0;
    for (let col = -5; col <= 5; col++) {
      const baseX = (col + stagger) * safeSpacingX;
      if (Math.abs(baseX) > 2.04) {
        continue;
      }
      const baseZ = row * safeSpacingZ;
      // Compact concentric phalanx (~38% of 12.24m bridge width at 40 visual soldiers)
      const distMetric = Math.hypot(baseX * 0.94, baseZ);
      const hash = Math.abs((row * 37 + col * 17 + 97) % 29);
      const jitterX = row === 0 && Math.abs(col) <= 1 ? 0 : ((hash % 7) - 3) * 0.018;
      const jitterZ = row === 0 && Math.abs(col) <= 1 ? 0 : (((hash * 3) % 7) - 3) * 0.020;
      candidates.push({
        x: baseX + jitterX,
        z: baseZ + jitterZ,
        radius: distMetric,
        baseX,
        baseZ,
      });
    }
  }

  candidates.sort((a, b) => {
    if (Math.abs(a.radius - b.radius) > 0.04) {
      return a.radius - b.radius;
    }
    // Prefer forward rows first, then symmetric inner-to-outer pairs so rows stay balanced
    if (Math.abs(a.baseZ - b.baseZ) > 0.01) {
      return a.baseZ - b.baseZ;
    }
    if (Math.abs(Math.abs(a.baseX) - Math.abs(b.baseX)) > 0.01) {
      return Math.abs(a.baseX) - Math.abs(b.baseX);
    }
    return a.baseX - b.baseX;
  });

  // Shift z uniformly across all slots (including idx === 0) so hex spacing stays collision-free
  const selected = candidates.slice(0, safeMax);
  let minZ = 0;
  for (let i = 0; i < Math.min(8, selected.length); i++) {
    if (selected[i].z < minZ) {
      minZ = selected[i].z;
    }
  }
  const shiftZ = -minZ * 0.65;
  return selected.map((s, idx) => {
    const rawX = idx === 0 ? 0 : s.x;
    const rawZ = s.z + shiftZ;
    const sx = rawX === 0 ? 0 : rawX;
    const sz = rawZ === 0 ? 0 : rawZ;
    return {
      x: sx,
      z: sz,
      radius: Math.hypot(sx, sz),
    };
  });
}

export const PRECOMPUTED_HONEYCOMB_SLOTS: ReadonlyArray<FormationSlot> =
  buildHoneycombSlots(MAX_VISUAL_SOLDIERS, ELITE_SLOT_SPACING_X, ELITE_ROW_SPACING_Z);

/**
 * Computes world-space formation offset `(x, z)` for soldier `slotIndex` in a `1..40` crowd:
 * - 1 soldier: `[0, 0]`
 * - 2 soldiers: clean shoulder-to-shoulder pair (`EARLY_RANK_SPACING_X = 0.96m`)
 * - 3 soldiers: crisp 3-soldier heroic front rank (`-0.96, 0, +0.96`)
 * - 4..40 soldiers: compact re-centered concentric honeycomb phalanx (~38% bridge width)!
 */
export function getEliteFormationOffset(
  slotIndex: number,
  squadCount: number,
  out?: { x: number; z: number }
): { x: number; z: number } {
  const rawCount =
    typeof squadCount === 'number' && Number.isFinite(squadCount)
      ? Math.floor(squadCount)
      : 1;
  const safeCount = Math.max(1, Math.min(MAX_VISUAL_SOLDIERS, rawCount));
  const rawIdx =
    typeof slotIndex === 'number' && Number.isFinite(slotIndex)
      ? Math.floor(slotIndex)
      : 0;
  const idx = Math.max(0, Math.min(safeCount - 1, rawIdx));

  let x = 0;
  let z = 0;

  if (safeCount === 1) {
    x = 0;
    z = 0;
  } else if (safeCount === 2) {
    x = (idx === 0 ? -0.5 : 0.5) * EARLY_RANK_SPACING_X;
    z = 0;
  } else if (safeCount === 3) {
    x = (idx - 1) * EARLY_RANK_SPACING_X;
    z = 0;
  } else {
    // Re-center X across the active subset so small/medium clusters stay perfectly balanced
    let sumX = 0;
    let minZ = 999;
    for (let k = 0; k < safeCount; k++) {
      const sl = PRECOMPUTED_HONEYCOMB_SLOTS[k];
      sumX += sl.x;
      if (sl.z < minZ) {
        minZ = sl.z;
      }
    }
    const meanX = sumX / safeCount;
    const slot = PRECOMPUTED_HONEYCOMB_SLOTS[idx];
    x = slot.x - meanX;
    z = slot.z - minZ;
  }

  if (x === 0) {
    x = 0;
  }
  if (z === 0) {
    z = 0;
  }

  if (out) {
    out.x = x;
    out.z = z;
    return out;
  }
  return { x, z };
}

/**
 * Returns the outer horizontal half-width of the active soldier crowd.
 */
export function computeSquadOuterRadius(logicalSquad: number): number {
  if (typeof logicalSquad !== 'number' || !Number.isFinite(logicalSquad) || logicalSquad <= 0) {
    return 0;
  }
  const safeCount = Math.max(1, Math.min(MAX_VISUAL_SOLDIERS, Math.floor(logicalSquad)));
  if (safeCount === 1) {
    return SOLDIER_BODY_RADIUS;
  }
  if (safeCount === 2) {
    return EARLY_RANK_SPACING_X * 0.5 + SOLDIER_BODY_RADIUS;
  }
  if (safeCount === 3) {
    return EARLY_RANK_SPACING_X + SOLDIER_BODY_RADIUS;
  }

  let sumX = 0;
  for (let k = 0; k < safeCount; k++) {
    sumX += PRECOMPUTED_HONEYCOMB_SLOTS[k].x;
  }
  const meanX = sumX / safeCount;
  let maxAbsX = 0;
  for (let k = 0; k < safeCount; k++) {
    const ax = Math.abs(PRECOMPUTED_HONEYCOMB_SLOTS[k].x - meanX);
    if (ax > maxAbsX) {
      maxAbsX = ax;
    }
  }
  return maxAbsX + SOLDIER_BODY_RADIUS;
}

/**
 * Dynamic curb-contained squad center clamp:
 * Tightens horizontal travel cleanly as squad formation radius grows so every soldier stays strictly
 * inside the ±6.12m bridge curbs (never floating over water) while still reaching the full Split
 * Causeway left lane center (-3.80m) and outer 3-lane corridors at max formation size.
 */
export function clampSquadCenterX(
  desiredX: number,
  logicalSquad = 1,
  centerBoundaryX = SQUAD_CENTER_BOUNDARY_X
): number {
  const outerRadius = computeSquadOuterRadius(logicalSquad);
  const deckLimit = Math.max(0, BRIDGE_PLAYABLE_HALF_WIDTH - outerRadius);
  const limit = Math.max(0, Math.min(centerBoundaryX, deckLimit));
  if (desiredX < -limit) {
    return -limit;
  }
  if (desiredX > limit) {
    return limit;
  }
  return desiredX;
}

/**
 * Clamps off-curb flanking soldier bullet spawn X onto the outer lane's playable rail (±5.10m)
 * with optional deterministic micro-inset so clamped flanking fire stays thick & lively while
 * landing 100% full parallel DPS straight down the far-left or far-right lane!
 */
export function clampBulletSpawnX(
  rawMuzzleX: number,
  soldierIdx = 0,
  railHalfWidth = BULLET_PLAYABLE_RAIL_X
): number {
  const limit = Math.max(0.5, railHalfWidth);
  if (rawMuzzleX > limit) {
    const inset = ((Math.abs(soldierIdx) * 7) % 5) * 0.055;
    return limit - inset;
  }
  if (rawMuzzleX < -limit) {
    const inset = ((Math.abs(soldierIdx) * 7) % 5) * 0.055;
    return -limit + inset;
  }
  return rawMuzzleX;
}

export const SPLIT_QUEUE_VISIBLE_SLOTS = 9;
export const SPLIT_QUEUE_FRONT_OFFSET_Z = 8.8;

/**
 * Progressive conveyor bay depth (meters ahead of sectorBaseZ) for continuous slot index `effSlot`.
 * Starts at 8.8m (unchanged front target) with gently growing gaps (11.1m -> 15.3m) so every
 * upcoming bay through slot 8 (114.4m) separates cleanly in perspective without label overlap.
 */
export function evalSplitQueueOffsetZ(effSlot: number): number {
  const u = Math.max(0, effSlot);
  return SPLIT_QUEUE_FRONT_OFFSET_Z + u * 10.8 + u * u * 0.30;
}

