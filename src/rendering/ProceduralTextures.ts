import * as THREE from 'three';
import type { SkinThemeId } from '../core/types';
import {
  SPLIT_2LANE_DIVIDER_X,
  SPLIT_2LANE_HORDE_CENTER_X,
  SPLIT_2LANE_LEFT_CENTER_X,
} from '../math/formationMath';

/** Pixel X on 512px deck textures corresponding to the 2-lane divider at x = -1.47m on [-7.1, +7.1]. */
export const SPLIT_2LANE_DIVIDER_PX = Math.round(((SPLIT_2LANE_DIVIDER_X + 7.1) / 14.2) * 512);

export interface RoadwayTextures {
  readonly albedo: THREE.CanvasTexture;
  readonly bump: THREE.CanvasTexture;
  readonly normal: THREE.DataTexture;
  readonly roughness: THREE.CanvasTexture;
  readonly hazardCurb: THREE.CanvasTexture;
  readonly hazardCurbNormal: THREE.DataTexture;
  readonly hazardCurbRoughness: THREE.CanvasTexture;
  readonly steelPlate: THREE.CanvasTexture;
  readonly steelPlateNormal: THREE.DataTexture;
  readonly steelPlateRoughness: THREE.CanvasTexture;
  readonly concreteNormal: THREE.DataTexture;
  readonly concreteRoughness: THREE.CanvasTexture;
  readonly armoryDeckNormal: THREE.DataTexture;
  readonly armoryDeckRoughness: THREE.CanvasTexture;
  readonly tireTread: THREE.CanvasTexture;
  readonly causewayAlbedo: THREE.CanvasTexture;
  readonly causewayBump: THREE.CanvasTexture;
  readonly causewayNormal: THREE.DataTexture;
  readonly causewayRoughness: THREE.CanvasTexture;
  readonly causeway2LaneAlbedo: THREE.CanvasTexture;
  readonly causeway2LaneBump: THREE.CanvasTexture;
  readonly causeway2LaneNormal: THREE.DataTexture;
  readonly causeway2LaneRoughness: THREE.CanvasTexture;
}

/**
 * Deterministic PRNG so procedural surface wear & brushed titanium grain are 100% consistent.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fast integer 2D hash in [0, 1) for seamless periodic procedural noise.
 */
function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Tileable 2D value noise over [0, 1)^2 with exact integer period wrapping (zero tiling seams).
 */
export function periodicValueNoise2D(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const gx = u * periodX;
  const gy = v * periodY;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const ix1 = (ix0 + 1) % periodX;
  const iy1 = (iy0 + 1) % periodY;

  const n00 = hash2i(ix0, iy0, seed);
  const n10 = hash2i(ix1, iy0, seed);
  const n01 = hash2i(ix0, iy1, seed);
  const n11 = hash2i(ix1, iy1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Seamless 3-octave periodic 2D fBm noise in [0, 1].
 */
export function periodicFbm2D(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  seed: number
): number {
  const n1 = periodicValueNoise2D(u, v, basePeriodX, basePeriodY, seed);
  const n2 = periodicValueNoise2D(u, v, basePeriodX * 2, basePeriodY * 2, seed + 17);
  const n3 = periodicValueNoise2D(u, v, basePeriodX * 4, basePeriodY * 4, seed + 43);
  return n1 * 0.56 + n2 * 0.29 + n3 * 0.15;
}

/**
 * Converts a periodic grayscale height buffer (0..255) into a seamless OpenGL tangent-space
 * linear normal map (`THREE.DataTexture`, `NoColorSpace`) using a 3x3 Sobel kernel.
 */
export function createPeriodicNormalMapFromHeight(
  height: Uint8Array,
  width: number,
  heightPx: number,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.DataTexture {
  const rgba = new Uint8Array(width * heightPx * 4);
  const sample = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width;
    const wy = ((y % heightPx) + heightPx) % heightPx;
    return height[wy * width + wx] / 255;
  };

  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < width; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dX;
      let ny = dY; // OpenGL +Y tangent-space convention matching CanvasTexture flipY = true
      let nz = 1.0;
      const invLen = 1 / Math.max(0.0001, Math.hypot(nx, ny, nz));
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const dst = (y * width + x) * 4;
      rgba[dst] = Math.round((nx * 0.5 + 0.5) * 255);
      rgba[dst + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      rgba[dst + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      rgba[dst + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(rgba, width, heightPx, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Extracts luminance from a 2D canvas and builds a periodic Sobel tangent-space normal map.
 */
export function createPeriodicNormalMapFromCanvas(
  canvas: HTMLCanvasElement,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.DataTexture {
  const ctx = canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const count = canvas.width * canvas.height;
  const height = new Uint8Array(count);
  const d = img.data;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    height[i] = Math.round(d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114);
  }
  return createPeriodicNormalMapFromHeight(height, canvas.width, canvas.height, strength, repeatX, repeatY);
}

let _sharedRadialShadowTex: THREE.Texture | null = null;
let _sharedStripShadowTex: THREE.Texture | null = null;

/**
 * Shared soft radial AO contact shadow texture (reused across Bosses, Barricades, Drums, etc.).
 */
export function getSharedRadialShadowTexture(): THREE.Texture {
  if (_sharedRadialShadowTex) {
    return _sharedRadialShadowTex;
  }
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 180]), 1, 1);
    tex.needsUpdate = true;
    _sharedRadialShadowTex = tex;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 3, 32, 32, 30);
  grad.addColorStop(0.0, 'rgba(5, 8, 14, 0.88)');
  grad.addColorStop(0.45, 'rgba(5, 8, 14, 0.58)');
  grad.addColorStop(0.76, 'rgba(5, 8, 14, 0.20)');
  grad.addColorStop(1.0, 'rgba(5, 8, 14, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedRadialShadowTex = tex;
  return tex;
}

/**
 * Shared feathered linear shadow strip texture for Gates, Split Dividers, and Tower shadow bands.
 */
export function getSharedStripShadowTexture(): THREE.Texture {
  if (_sharedStripShadowTex) {
    return _sharedStripShadowTex;
  }
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 140]), 1, 1);
    tex.needsUpdate = true;
    _sharedStripShadowTex = tex;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const gradV = ctx.createLinearGradient(0, 0, 0, 64);
  gradV.addColorStop(0.0, 'rgba(5, 8, 14, 0.0)');
  gradV.addColorStop(0.24, 'rgba(5, 8, 14, 0.58)');
  gradV.addColorStop(0.50, 'rgba(5, 8, 14, 0.86)');
  gradV.addColorStop(0.76, 'rgba(5, 8, 14, 0.58)');
  gradV.addColorStop(1.0, 'rgba(5, 8, 14, 0.0)');
  ctx.fillStyle = gradV;
  ctx.fillRect(0, 0, 64, 64);

  // Softly taper left/right ends so strip never looks like a hard rectangle
  ctx.globalCompositeOperation = 'destination-in';
  const gradH = ctx.createLinearGradient(0, 0, 64, 0);
  gradH.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
  gradH.addColorStop(0.08, 'rgba(0, 0, 0, 1.0)');
  gradH.addColorStop(0.92, 'rgba(0, 0, 0, 1.0)');
  gradH.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = gradH;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedStripShadowTex = tex;
  return tex;
}

function drawChevron(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  rise: number,
  thickness: number
): void {
  ctx.beginPath();
  ctx.moveTo(cx - halfW, cy + rise);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx + halfW, cy + rise);
  ctx.lineTo(cx + halfW, cy + rise + thickness);
  ctx.lineTo(cx, cy + thickness);
  ctx.lineTo(cx - halfW, cy + rise + thickness);
  ctx.closePath();
  ctx.fill();
}

export function createProceduralSurfaceTextures(): RoadwayTextures {
  const rand = mulberry32(7015);

  const configureRepeat = (tex: THREE.CanvasTexture, rx: number, ry: number, srgb: boolean) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, ry);
    tex.anisotropy = 4;
    if (srgb) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    return tex;
  };

  // 1. Brushed Slate-Titanium Armored Viaduct Deck (Periodic fBm Albedo + Curb AO + Sobel Normal + Wet-Puddle Roughness)
  const w = 512;
  const h = 512;
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const aCtx = albedoCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = w;
  roughCanvas.height = h;
  const rCtx = roughCanvas.getContext('2d')!;

  const aImg = aCtx.getImageData(0, 0, w, h);
  const bImg = bCtx.getImageData(0, 0, w, h);
  const rImg = rCtx.getImageData(0, 0, w, h);

  // Precompute 256x256 seamless fBm fields and sample bilinearly for snappy mobile startup (<15ms)
  const nSize = 256;
  const puddleField = new Float32Array(nSize * nSize);
  const wearField = new Float32Array(nSize * nSize);
  for (let ny = 0; ny < nSize; ny++) {
    const v = ny / nSize;
    for (let nx = 0; nx < nSize; nx++) {
      const u = nx / nSize;
      puddleField[ny * nSize + nx] = periodicFbm2D(u, v, 4, 4, 101);
      wearField[ny * nSize + nx] = periodicFbm2D(u, v, 8, 16, 211);
    }
  }

  for (let y = 0; y < h; y++) {
    const ny = (y >> 1) & (nSize - 1);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const u = x / w;
      const nx = (x >> 1) & (nSize - 1);
      const fIdx = ny * nSize + nx;

      // Rain-slicked transit corridors (~0.285 and ~0.715) + organic periodic fBm rain puddles
      const leftLaneDist = Math.abs(u - 0.285);
      const rightLaneDist = Math.abs(u - 0.715);
      const trackPolish =
        Math.exp(-leftLaneDist * leftLaneDist * 165) +
        Math.exp(-rightLaneDist * rightLaneDist * 165);

      const fbmPuddle = puddleField[fIdx];
      const fbmWear = wearField[fIdx];
      // Organic rain puddle mask: concentrated in transit tracks & low pockets, avoiding direct curb walls
      const centerPlayMask = Math.min(1, Math.min(u / 0.14, (1 - u) / 0.14));
      const puddleRaw = fbmPuddle + trackPolish * 0.17 - 0.56;
      const puddleMask = Math.max(0, Math.min(1, puddleRaw * 4.4)) * centerPlayMask;

      // Baked ambient occlusion darkening along curb / blast-wall outer deck edges
      const edgeDist = Math.min(u, 1 - u);
      const curbAo = edgeDist < 0.095 ? 0.64 + 0.36 * (edgeDist / 0.095) : 1.0;

      // Armored naval deck plate grid (4 columns x 4 rows)
      const plateCol = Math.floor(x / 128);
      const plateRow = Math.floor(y / 128);
      const plateTone = (((plateCol * 7 + plateRow * 13) % 5) - 2) * 3.6;

      // Coherent longitudinal brushed grain + diamond micro-tread (suppressed inside calm rain puddles)
      const brush = (fbmWear - 0.5) * 18 + Math.sin(x * 0.42) * 2.2;
      const tread = (x + y) % 8 === 0 || (x - y + 512) % 8 === 0 ? 4.2 : 0;
      const wetDarken = 1 - puddleMask * 0.14;
      const baseVal = (84 + plateTone - trackPolish * 4.5 + brush * 0.52 + tread * (1 - puddleMask * 0.6)) * wetDarken * curbAo;

      aImg.data[idx] = Math.max(32, Math.min(142, baseVal - 12));
      aImg.data[idx + 1] = Math.max(40, Math.min(162, baseVal + 4));
      aImg.data[idx + 2] = Math.max(54, Math.min(188, baseVal + 24));
      aImg.data[idx + 3] = 255;

      // Calm water puddles flatten micro-bump so specular reflections read like liquid mirrors!
      const microHeight = (tread * 4.8 + brush * 1.45) * (1 - puddleMask * 0.85);
      const bumpVal = Math.max(0, Math.min(255, Math.round(132 + microHeight)));
      bImg.data[idx] = bumpVal;
      bImg.data[idx + 1] = bumpVal;
      bImg.data[idx + 2] = bumpVal;
      bImg.data[idx + 3] = 255;

      // Calibrated full-range roughness (used with deckMat.roughness = 1.0):
      // Damp brushed steel ~0.58-0.78 -> Rain puddles ~0.10-0.18!
      const dryRough = 186 - trackPolish * 38 + (fbmWear - 0.5) * 34 + (1 - curbAo) * 52;
      const roughVal = Math.max(24, Math.min(234, Math.round(dryRough * (1 - puddleMask) + 28 * puddleMask)));
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Recessed armored steel expansion seams + silver-cyan edge bevels + flush rivets
  for (let gx = 128; gx < w; gx += 128) {
    aCtx.fillStyle = 'rgba(14, 21, 32, 0.84)';
    aCtx.fillRect(gx - 2, 0, 4, h);
    aCtx.fillStyle = 'rgba(156, 202, 238, 0.34)';
    aCtx.fillRect(gx + 2, 0, 2, h);
    bCtx.fillStyle = '#242424';
    bCtx.fillRect(gx - 2, 0, 4, h);
    bCtx.fillStyle = '#a8a8a8';
    bCtx.fillRect(gx + 2, 0, 2, h);
    rCtx.fillStyle = '#d8d8d8';
    rCtx.fillRect(gx - 2, 0, 4, h);
  }
  for (let gy = 0; gy < h; gy += 128) {
    const isMainJoint = gy === 0;
    const jh = isMainJoint ? 7 : 4;
    aCtx.fillStyle = isMainJoint ? '#121a28' : 'rgba(16, 24, 36, 0.80)';
    aCtx.fillRect(0, gy, w, jh);
    aCtx.fillStyle = 'rgba(162, 208, 244, 0.38)';
    aCtx.fillRect(0, gy + jh, w, 2);
    bCtx.fillStyle = '#1e1e1e';
    bCtx.fillRect(0, gy, w, jh);
    bCtx.fillStyle = '#aeaeae';
    bCtx.fillRect(0, gy + jh, w, 2);
    rCtx.fillStyle = '#dedede';
    rCtx.fillRect(0, gy, w, jh);

    // Flush structural deck bolts near transverse joints (encoded in height + smooth metallic roughness)
    aCtx.fillStyle = 'rgba(176, 212, 242, 0.54)';
    bCtx.fillStyle = '#c8c8c8';
    rCtx.fillStyle = '#484848';
    for (let bx = 36; bx < w - 24; bx += 64) {
      aCtx.fillRect(bx - 2, gy + 12, 4, 4);
      bCtx.fillRect(bx - 2, gy + 12, 4, 4);
      rCtx.fillRect(bx - 2, gy + 12, 4, 4);
      if (gy + 112 < h) {
        aCtx.fillRect(bx - 2, gy + 112, 4, 4);
        bCtx.fillRect(bx - 2, gy + 112, 4, 4);
        rCtx.fillRect(bx - 2, gy + 112, 4, 4);
      }
    }
  }

  // Glowing Electric-Teal Outer Telemetry Conduit Strips
  aCtx.fillStyle = 'rgba(20, 232, 208, 0.26)';
  aCtx.fillRect(14, 0, 18, h);
  aCtx.fillRect(w - 32, 0, 18, h);
  aCtx.fillStyle = '#2af5d8';
  aCtx.fillRect(20, 0, 6, h);
  aCtx.fillRect(w - 26, 0, 6, h);
  rCtx.fillStyle = '#383838';
  rCtx.fillRect(20, 0, 6, h);
  rCtx.fillRect(w - 26, 0, 6, h);

  // Center Spine Segmented Ice-Cyan Telemetry Rail
  for (let dy = 20; dy < h; dy += 128) {
    aCtx.fillStyle = 'rgba(42, 245, 216, 0.22)';
    aCtx.fillRect(w / 2 - 9, dy - 4, 18, 84);
    aCtx.fillStyle = 'rgba(196, 244, 255, 0.86)';
    aCtx.fillRect(w / 2 - 3, dy, 6, 76);
    bCtx.fillStyle = '#b4b4b4';
    bCtx.fillRect(w / 2 - 3, dy, 6, 76);
  }

  // Forward Tactical Lane Chevrons in Left & Right Corridors
  for (let cy = 44; cy < h; cy += 128) {
    aCtx.fillStyle = 'rgba(42, 245, 216, 0.36)';
    drawChevron(aCtx, 146, cy, 26, 16, 8);
    drawChevron(aCtx, w - 146, cy, 26, 16, 8);
  }

  const albedo = configureRepeat(new THREE.CanvasTexture(albedoCanvas), 1, 4, true);
  const bump = configureRepeat(new THREE.CanvasTexture(bumpCanvas), 1, 4, false);
  const normal = createPeriodicNormalMapFromCanvas(bumpCanvas, 2.1, 1, 4);
  const roughness = configureRepeat(new THREE.CanvasTexture(roughCanvas), 1, 4, false);

  // 2. Obsidian & Electric-Cyan / Volt-Amber Viaduct Caution Curb (+ Normal + Roughness)
  const curbCanvas = document.createElement('canvas');
  curbCanvas.width = 128;
  curbCanvas.height = 256;
  const cCtx = curbCanvas.getContext('2d')!;
  const curbHeightCanvas = document.createElement('canvas');
  curbHeightCanvas.width = 128;
  curbHeightCanvas.height = 256;
  const chCtx = curbHeightCanvas.getContext('2d')!;
  const curbRoughCanvas = document.createElement('canvas');
  curbRoughCanvas.width = 128;
  curbRoughCanvas.height = 256;
  const crCtx = curbRoughCanvas.getContext('2d')!;

  cCtx.fillStyle = '#131b26';
  cCtx.fillRect(0, 0, 128, 256);
  chCtx.fillStyle = '#707070';
  chCtx.fillRect(0, 0, 128, 256);
  crCtx.fillStyle = '#c8c8c8';
  crCtx.fillRect(0, 0, 128, 256);

  for (let y = -128; y < 384; y += 64) {
    cCtx.fillStyle = ((y / 64) & 1) === 0 ? '#22e6d2' : '#ff9e2c';
    chCtx.fillStyle = '#a4a4a4';
    crCtx.fillStyle = '#626262'; // Glossy painted caution paint vs matte dark backing
    for (const ctx of [cCtx, chCtx, crCtx]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(128, y + 44);
      ctx.lineTo(128, y + 70);
      ctx.lineTo(0, y + 26);
      ctx.closePath();
      ctx.fill();
    }
  }
  cCtx.fillStyle = 'rgba(10, 15, 22, 0.25)';
  crCtx.fillStyle = 'rgba(210, 210, 210, 0.35)';
  for (let i = 0; i < 140; i++) {
    const sx = rand() * 128;
    const sy = rand() * 256;
    const sw = 2 + rand() * 7;
    const sh = 2 + rand() * 5;
    cCtx.fillRect(sx, sy, sw, sh);
    crCtx.fillRect(sx, sy, sw, sh);
  }
  const hazardCurb = configureRepeat(new THREE.CanvasTexture(curbCanvas), 1, 14, true);
  const hazardCurbNormal = createPeriodicNormalMapFromCanvas(curbHeightCanvas, 1.4, 1, 14);
  const hazardCurbRoughness = configureRepeat(new THREE.CanvasTexture(curbRoughCanvas), 1, 14, false);

  // 3. Riveted Obsidian-Titanium Naval Truss Plate (+ Periodic fBm Normal + Roughness)
  const steelCanvas = document.createElement('canvas');
  steelCanvas.width = 256;
  steelCanvas.height = 256;
  const sCtx = steelCanvas.getContext('2d')!;
  const steelRoughCanvas = document.createElement('canvas');
  steelRoughCanvas.width = 256;
  steelRoughCanvas.height = 256;
  const srCtx = steelRoughCanvas.getContext('2d')!;

  const sImg = sCtx.getImageData(0, 0, 256, 256);
  const srImg = srCtx.getImageData(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const n = periodicFbm2D(u, v, 6, 6, 307);
      const streak = periodicValueNoise2D(u, v, 32, 4, 331);
      const idx = (y * 256 + x) * 4;
      const hVal = Math.max(40, Math.min(220, Math.round(122 + (n - 0.5) * 44 + (streak - 0.5) * 20)));
      sImg.data[idx] = hVal;
      sImg.data[idx + 1] = hVal;
      sImg.data[idx + 2] = hVal;
      sImg.data[idx + 3] = 255;

      const rVal = Math.max(64, Math.min(185, Math.round(112 + (0.5 - n) * 58 + (streak - 0.5) * 22)));
      srImg.data[idx] = rVal;
      srImg.data[idx + 1] = rVal;
      srImg.data[idx + 2] = rVal;
      srImg.data[idx + 3] = 255;
    }
  }
  sCtx.putImageData(sImg, 0, 0);
  srCtx.putImageData(srImg, 0, 0);

  sCtx.strokeStyle = '#222222';
  sCtx.lineWidth = 4;
  sCtx.strokeRect(4, 4, 248, 120);
  sCtx.strokeRect(4, 132, 248, 120);
  srCtx.strokeStyle = '#d4d4d4';
  srCtx.lineWidth = 4;
  srCtx.strokeRect(4, 4, 248, 120);
  srCtx.strokeRect(4, 132, 248, 120);

  // Raised polished rivets along structural truss ribs
  sCtx.fillStyle = '#e8e8e8';
  srCtx.fillStyle = '#404040';
  for (let rx = 16; rx < 248; rx += 28) {
    for (const ry of [14, 114, 142, 242]) {
      sCtx.beginPath();
      sCtx.arc(rx, ry, 3.2, 0, Math.PI * 2);
      sCtx.fill();
      srCtx.beginPath();
      srCtx.arc(rx, ry, 3.2, 0, Math.PI * 2);
      srCtx.fill();
    }
  }
  const steelPlate = configureRepeat(new THREE.CanvasTexture(steelCanvas), 1, 4, false);
  const steelPlateNormal = createPeriodicNormalMapFromCanvas(steelCanvas, 2.2, 1, 4);
  const steelPlateRoughness = configureRepeat(new THREE.CanvasTexture(steelRoughCanvas), 1, 4, false);

  // 3b. Weathered Pitted Concrete K-Rail & Sea Pier Normal + Roughness
  const concHeight = new Uint8Array(256 * 256);
  const concRoughCanvas = document.createElement('canvas');
  concRoughCanvas.width = 256;
  concRoughCanvas.height = 256;
  const concRCtx = concRoughCanvas.getContext('2d')!;
  const concRImg = concRCtx.getImageData(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const coarse = periodicFbm2D(u, v, 8, 8, 419);
      const fine = periodicValueNoise2D(u, v, 32, 32, 443);
      const seam = x % 128 < 3 ? -34 : 0;
      const hv = Math.max(12, Math.min(244, Math.round(132 + (coarse - 0.5) * 62 + (fine - 0.5) * 34 + seam)));
      concHeight[y * 256 + x] = hv;

      const rv = Math.max(132, Math.min(242, Math.round(192 + (0.5 - coarse) * 44 - seam * 0.4)));
      const o = (y * 256 + x) * 4;
      concRImg.data[o] = rv;
      concRImg.data[o + 1] = rv;
      concRImg.data[o + 2] = rv;
      concRImg.data[o + 3] = 255;
    }
  }
  concRCtx.putImageData(concRImg, 0, 0);
  const concreteNormal = createPeriodicNormalMapFromHeight(concHeight, 256, 256, 1.9, 1, 4);
  const concreteRoughness = configureRepeat(new THREE.CanvasTexture(concRoughCanvas), 1, 4, false);

  // 3c. Armory Studio Brushed-Metal Radial Deck Normal + Roughness
  const armHeight = new Uint8Array(256 * 256);
  const armRoughCanvas = document.createElement('canvas');
  armRoughCanvas.width = 256;
  armRoughCanvas.height = 256;
  const armRCtx = armRoughCanvas.getContext('2d')!;
  const armRImg = armRCtx.getImageData(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const dx = u - 0.5;
      const dy = v - 0.5;
      const rad = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const lathe = Math.sin(rad * 240) * 2.5;
      const micro = (periodicFbm2D(u, v, 8, 8, 521) - 0.5) * 14;
      const ringSeam = Math.abs(rad - 0.24) < 0.008 || Math.abs(rad - 0.42) < 0.008 ? -28 : 0;
      const spokeDist = Math.abs(Math.sin(angle * 4)) * rad;
      const spokeSeam = rad > 0.14 && spokeDist < 0.0055 ? -20 : 0;
      const seam = Math.min(ringSeam, spokeSeam);
      armHeight[y * 256 + x] = Math.max(24, Math.min(232, Math.round(132 + lathe + micro + seam)));

      const rv = Math.max(54, Math.min(176, Math.round(92 + micro * 1.3 + (seam < 0 ? 48 : 0))));
      const o = (y * 256 + x) * 4;
      armRImg.data[o] = rv;
      armRImg.data[o + 1] = rv;
      armRImg.data[o + 2] = rv;
      armRImg.data[o + 3] = 255;
    }
  }
  armRCtx.putImageData(armRImg, 0, 0);
  const armoryDeckNormal = createPeriodicNormalMapFromHeight(armHeight, 256, 256, 0.95, 1, 1);
  const armoryDeckRoughness = configureRepeat(new THREE.CanvasTexture(armRoughCanvas), 1, 1, false);

  // 4. Bolted Hex-Armor Composite Barricade Texture
  const tireCanvas = document.createElement('canvas');
  tireCanvas.width = 256;
  tireCanvas.height = 128;
  const tCtx = tireCanvas.getContext('2d')!;
  tCtx.fillStyle = '#263447';
  tCtx.fillRect(0, 0, 256, 128);
  for (let tx = 0; tx < 256; tx += 32) {
    tCtx.fillStyle = '#3c5069';
    tCtx.fillRect(tx + 3, 8, 26, 48);
    tCtx.fillRect(tx + 3, 72, 26, 48);
    tCtx.fillStyle = 'rgba(166, 212, 248, 0.38)';
    tCtx.fillRect(tx + 3, 8, 26, 3);
    tCtx.fillRect(tx + 3, 72, 26, 3);
  }
  tCtx.fillStyle = '#24f0d2';
  tCtx.fillRect(0, 61, 256, 6);
  const tireTread = configureRepeat(new THREE.CanvasTexture(tireCanvas), 3, 1, true);

  // 5. v8.8 3-Lane Split-Causeway Armored Naval Deck (Albedo + Sobel Normal + Calibrated Roughness)
  // World deck spans [-7.1, +7.1] (14.2m); dividers sit at x = -2.04 (u = 0.356 => 182px) & +2.04 (u = 0.644 => 330px):
  // - Left Quick-Build Armory Lane (0..182px): Teal-slate armored tiles + forward (-Z) teal chevrons
  // - Center Walled Enemy River (182..330px): Crimson-obsidian breach deck + incoming (+Z) red chevrons
  // - Right Mega-Jackpot Vault Lane (330..512px): Obsidian-gold armored tiles + forward (-Z) gold chevrons
  const cwCanvas = document.createElement('canvas');
  cwCanvas.width = 512;
  cwCanvas.height = 512;
  const cwCtx = cwCanvas.getContext('2d')!;

  const cwbCanvas = document.createElement('canvas');
  cwbCanvas.width = 512;
  cwbCanvas.height = 512;
  const cwbCtx = cwbCanvas.getContext('2d')!;

  const cwrCanvas = document.createElement('canvas');
  cwrCanvas.width = 512;
  cwrCanvas.height = 512;
  const cwrCtx = cwrCanvas.getContext('2d')!;

  cwCtx.fillStyle = '#3d4f66';
  cwCtx.fillRect(0, 0, 512, 512);
  cwbCtx.fillStyle = '#848484';
  cwbCtx.fillRect(0, 0, 512, 512);
  cwrCtx.fillStyle = '#9e9e9e';
  cwrCtx.fillRect(0, 0, 512, 512);

  const LEFT_DIV_PX = 182;
  const RIGHT_DIV_PX = 330;
  const cols = 6;
  const rows = 8;
  const cellW = 512 / cols;
  const cellH = 512 / rows;

  for (let row = 0; row < rows; row++) {
    const stagger = (row & 1) === 1 ? cellW * 0.5 : 0;
    for (let col = -1; col <= cols; col++) {
      const px = col * cellW + stagger;
      const py = row * cellH;
      const centerX = px + cellW * 0.5;
      const laneIdx = centerX < LEFT_DIV_PX ? 0 : centerX > RIGHT_DIV_PX ? 2 : 1;
      const tone = ((((col + 4) * 11 + row * 17) % 7) - 3) * 3.8;
      const nSample = periodicFbm2D(
        (((centerX / 512) % 1) + 1) % 1,
        (py + cellH * 0.5) / 512,
        4,
        4,
        613
      );
      const damp = (nSample - 0.5) * 38;

      let r: number;
      let g: number;
      let b: number;
      if (laneIdx === 0) {
        // Left Armory Lane: cool emerald-steel
        r = Math.round(58 + tone);
        g = Math.round(88 + tone);
        b = Math.round(108 + tone);
      } else if (laneIdx === 1) {
        // Center Enemy River: dark crimson-slate
        r = Math.round(84 + tone);
        g = Math.round(62 + tone);
        b = Math.round(82 + tone);
      } else {
        // Right Mega-Jackpot Vault: warm obsidian-amber titanium
        r = Math.round(88 + tone);
        g = Math.round(82 + tone);
        b = Math.round(74 + tone);
      }

      cwCtx.fillStyle = `rgb(${r},${g},${b})`;
      cwCtx.fillRect(px + 2.5, py + 2.5, cellW - 5, cellH - 5);

      // Brushed metallic bevel highlight
      cwCtx.fillStyle =
        laneIdx === 2
          ? 'rgba(255, 220, 148, 0.28)'
          : laneIdx === 1
            ? 'rgba(255, 138, 168, 0.24)'
            : 'rgba(156, 232, 240, 0.30)';
      cwCtx.fillRect(px + 2.5, py + 2.5, cellW - 5, 2);

      // Tile roughness (smoother wet sheen in lane centers, matte in recessed seams)
      const tileRough = Math.max(54, Math.min(182, Math.round((laneIdx === 1 ? 132 : 108) - damp)));
      cwrCtx.fillStyle = `rgb(${tileRough},${tileRough},${tileRough})`;
      cwrCtx.fillRect(px + 3, py + 3, cellW - 6, cellH - 6);

      // Deep armored seam in albedo, bump, and rough
      cwCtx.fillStyle = 'rgba(14, 20, 30, 0.84)';
      cwCtx.fillRect(px, py, cellW, 3);
      cwCtx.fillRect(px, py, 3, cellH);

      cwbCtx.fillStyle = '#242424';
      cwbCtx.fillRect(px, py, cellW, 3.5);
      cwbCtx.fillRect(px, py, 3.5, cellH);

      cwrCtx.fillStyle = '#dcdcdc';
      cwrCtx.fillRect(px, py, cellW, 3.5);
      cwrCtx.fillRect(px, py, 3.5, cellH);
    }
  }

  // Baked AO darkening along outer curbs AND along both Split-Divider wall bases (182px & 330px)
  const addVerticalAoBand = (centerPx: number, halfWidth: number, maxAlpha: number) => {
    const grad = cwCtx.createLinearGradient(centerPx - halfWidth, 0, centerPx + halfWidth, 0);
    grad.addColorStop(0, 'rgba(6, 10, 16, 0)');
    grad.addColorStop(0.5, `rgba(6, 10, 16, ${maxAlpha})`);
    grad.addColorStop(1, 'rgba(6, 10, 16, 0)');
    cwCtx.fillStyle = grad;
    cwCtx.fillRect(centerPx - halfWidth, 0, halfWidth * 2, 512);
  };
  addVerticalAoBand(0, 44, 0.42);
  addVerticalAoBand(512, 44, 0.42);
  addVerticalAoBand(LEFT_DIV_PX, 22, 0.45);
  addVerticalAoBand(RIGHT_DIV_PX, 22, 0.45);

  // Lane Telemetry Guide Rails: Left Emerald-Teal | Center Crimson | Right Royal Gold
  cwCtx.fillStyle = '#24f2d2';
  cwCtx.fillRect(18, 0, 6, 512);
  cwCtx.fillStyle = '#ffcf48';
  cwCtx.fillRect(512 - 24, 0, 6, 512);
  cwCtx.fillStyle = 'rgba(255, 56, 100, 0.65)';
  cwCtx.fillRect(LEFT_DIV_PX + 8, 0, 4, 512);
  cwCtx.fillRect(RIGHT_DIV_PX - 12, 0, 4, 512);

  for (let cy = 38; cy < 512; cy += 128) {
    // Left Armory Lane forward chevrons (-Z)
    cwCtx.fillStyle = 'rgba(36, 242, 210, 0.44)';
    drawChevron(cwCtx, 102, cy, 26, 15, 8);

    // Center Enemy River incoming surge chevrons (+Z)
    cwCtx.fillStyle = 'rgba(255, 56, 100, 0.48)';
    cwCtx.beginPath();
    cwCtx.moveTo(256 - 28, cy);
    cwCtx.lineTo(256, cy + 16);
    cwCtx.lineTo(256 + 28, cy);
    cwCtx.lineTo(256 + 28, cy + 8);
    cwCtx.lineTo(256, cy + 24);
    cwCtx.lineTo(256 - 28, cy + 8);
    cwCtx.closePath();
    cwCtx.fill();

    // Right Mega-Jackpot Vault forward chevrons (-Z)
    cwCtx.fillStyle = 'rgba(255, 207, 72, 0.46)';
    drawChevron(cwCtx, 410, cy, 26, 15, 8);
  }

  const causewayAlbedo = configureRepeat(new THREE.CanvasTexture(cwCanvas), 1, 4, true);
  const causewayBump = configureRepeat(new THREE.CanvasTexture(cwbCanvas), 1, 4, false);
  const causewayNormal = createPeriodicNormalMapFromCanvas(cwbCanvas, 2.0, 1, 4);
  const causewayRoughness = configureRepeat(new THREE.CanvasTexture(cwrCanvas), 1, 4, false);

  // 6. v9.3 2-Lane Wide Kiting Split-Causeway Deck (Albedo + Sobel Normal + Calibrated Roughness)
  // World deck spans [-7.1, +7.1] (14.2m); single slim divider sits at x = -1.47m (u = 5.63/14.2 => 203px):
  // - Left Quick-Build Armory Lane (0..203px, 38% playable width): Teal-slate tiles + forward (-Z) teal chevrons
  // - Right Open Horde & Giant Kiting Arena (203..512px, 62% playable width): Crimson-slate tiles + incoming (+Z) chevrons
  const cw2Canvas = document.createElement('canvas');
  cw2Canvas.width = 512;
  cw2Canvas.height = 512;
  const cw2Ctx = cw2Canvas.getContext('2d')!;

  const cw2bCanvas = document.createElement('canvas');
  cw2bCanvas.width = 512;
  cw2bCanvas.height = 512;
  const cw2bCtx = cw2bCanvas.getContext('2d')!;

  const cw2rCanvas = document.createElement('canvas');
  cw2rCanvas.width = 512;
  cw2rCanvas.height = 512;
  const cw2rCtx = cw2rCanvas.getContext('2d')!;

  cw2Ctx.fillStyle = '#3d4f66';
  cw2Ctx.fillRect(0, 0, 512, 512);
  cw2bCtx.fillStyle = '#848484';
  cw2bCtx.fillRect(0, 0, 512, 512);
  cw2rCtx.fillStyle = '#9e9e9e';
  cw2rCtx.fillRect(0, 0, 512, 512);

  const DIV_2LANE_PX = SPLIT_2LANE_DIVIDER_PX;
  const LEFT_2LANE_CHEVRON_X = Math.round(((SPLIT_2LANE_LEFT_CENTER_X + 7.1) / 14.2) * 512);
  const HORDE_2LANE_CHEVRON_X = Math.round(((SPLIT_2LANE_HORDE_CENTER_X + 7.1) / 14.2) * 512);
  const rows2 = 8;
  const cellH2 = 512 / rows2;

  const paintTwoLaneTileBand = (
    bandStartX: number,
    bandEndX: number,
    bandCols: number,
    isLeftArmory: boolean
  ) => {
    const bandW = bandEndX - bandStartX;
    const bandCellW = bandW / bandCols;
    for (let row = 0; row < rows2; row++) {
      const stagger = (row & 1) === 1 ? bandCellW * 0.5 : 0;
      const py = row * cellH2;
      for (let col = -1; col <= bandCols; col++) {
        const rawX = bandStartX + col * bandCellW + stagger;
        const x0 = Math.max(bandStartX, rawX);
        const x1 = Math.min(bandEndX, rawX + bandCellW);
        const w = x1 - x0;
        if (w <= 0.5) {
          continue;
        }
        const centerX = (x0 + x1) * 0.5;
        const tone = ((((col + 4) * 11 + row * 17) % 7) - 3) * 3.8;
        const nSample = periodicFbm2D(
          (((centerX / 512) % 1) + 1) % 1,
          (py + cellH2 * 0.5) / 512,
          4,
          4,
          619
        );
        const damp = (nSample - 0.5) * 38;

        const r = Math.round((isLeftArmory ? 58 : 84) + tone);
        const g = Math.round((isLeftArmory ? 88 : 62) + tone);
        const b = Math.round((isLeftArmory ? 108 : 82) + tone);

        const innerW = Math.max(0, w - 5);
        if (innerW > 0) {
          cw2Ctx.fillStyle = `rgb(${r},${g},${b})`;
          cw2Ctx.fillRect(x0 + 2.5, py + 2.5, innerW, cellH2 - 5);

          cw2Ctx.fillStyle = isLeftArmory
            ? 'rgba(156, 232, 240, 0.30)'
            : 'rgba(255, 138, 168, 0.24)';
          cw2Ctx.fillRect(x0 + 2.5, py + 2.5, innerW, 2);
        }

        const roughW = Math.max(0, w - 6);
        if (roughW > 0) {
          const tileRough = Math.max(
            54,
            Math.min(182, Math.round((isLeftArmory ? 108 : 132) - damp))
          );
          cw2rCtx.fillStyle = `rgb(${tileRough},${tileRough},${tileRough})`;
          cw2rCtx.fillRect(x0 + 3, py + 3, roughW, cellH2 - 6);
        }

        // Deep armored tile seams in albedo, bump, and roughness
        cw2Ctx.fillStyle = 'rgba(14, 20, 30, 0.84)';
        cw2Ctx.fillRect(x0, py, w, 3);
        if (rawX >= bandStartX) {
          cw2Ctx.fillRect(x0, py, Math.min(3, w), cellH2);
        }

        cw2bCtx.fillStyle = '#242424';
        cw2bCtx.fillRect(x0, py, w, 3.5);
        if (rawX >= bandStartX) {
          cw2bCtx.fillRect(x0, py, Math.min(3.5, w), cellH2);
        }

        cw2rCtx.fillStyle = '#dcdcdc';
        cw2rCtx.fillRect(x0, py, w, 3.5);
        if (rawX >= bandStartX) {
          cw2rCtx.fillRect(x0, py, Math.min(3.5, w), cellH2);
        }
      }
    }
  };

  paintTwoLaneTileBand(0, DIV_2LANE_PX, 3, true);
  paintTwoLaneTileBand(DIV_2LANE_PX, 512, 4, false);

  // Recessed armored expansion seam directly along the single 2-lane divider line (203px)
  cw2Ctx.fillStyle = 'rgba(12, 18, 28, 0.90)';
  cw2Ctx.fillRect(DIV_2LANE_PX - 2, 0, 4, 512);
  cw2bCtx.fillStyle = '#1c1c1c';
  cw2bCtx.fillRect(DIV_2LANE_PX - 2, 0, 4, 512);
  cw2rCtx.fillStyle = '#e2e2e2';
  cw2rCtx.fillRect(DIV_2LANE_PX - 2, 0, 4, 512);

  // Baked AO darkening along outer curbs AND along the single slim 2-lane divider base (203px)
  const addVerticalAoBand2Lane = (centerPx: number, halfWidth: number, maxAlpha: number) => {
    const grad = cw2Ctx.createLinearGradient(centerPx - halfWidth, 0, centerPx + halfWidth, 0);
    grad.addColorStop(0, 'rgba(6, 10, 16, 0)');
    grad.addColorStop(0.5, `rgba(6, 10, 16, ${maxAlpha})`);
    grad.addColorStop(1, 'rgba(6, 10, 16, 0)');
    cw2Ctx.fillStyle = grad;
    cw2Ctx.fillRect(centerPx - halfWidth, 0, halfWidth * 2, 512);
  };
  addVerticalAoBand2Lane(0, 44, 0.42);
  addVerticalAoBand2Lane(512, 44, 0.42);
  addVerticalAoBand2Lane(DIV_2LANE_PX, 16, 0.42);

  // Lane Telemetry Guide Rails: Left Quick-Build Teal | Single Divider | Wide Right Crimson Arena
  cw2Ctx.fillStyle = '#24f2d2';
  cw2Ctx.fillRect(18, 0, 6, 512);
  cw2rCtx.fillStyle = '#484848';
  cw2rCtx.fillRect(18, 0, 6, 512);

  cw2Ctx.fillStyle = 'rgba(36, 242, 210, 0.58)';
  cw2Ctx.fillRect(DIV_2LANE_PX - 10, 0, 4, 512);

  cw2Ctx.fillStyle = 'rgba(255, 56, 100, 0.72)';
  cw2Ctx.fillRect(DIV_2LANE_PX + 6, 0, 4, 512);

  cw2Ctx.fillStyle = '#ff3b6b';
  cw2Ctx.fillRect(512 - 24, 0, 6, 512);
  cw2rCtx.fillStyle = '#484848';
  cw2rCtx.fillRect(512 - 24, 0, 6, 512);

  // Subtle dashed kiting center-guide ticks along the wide Right Horde Arena centerline (340px)
  cw2Ctx.fillStyle = 'rgba(255, 92, 128, 0.24)';
  for (let ty = 14; ty < 512; ty += 64) {
    cw2Ctx.fillRect(HORDE_2LANE_CHEVRON_X - 2, ty, 4, 26);
  }

  for (let cy = 38; cy < 512; cy += 128) {
    // Left Quick-Build Armory forward chevrons (-Z)
    cw2Ctx.fillStyle = 'rgba(36, 242, 210, 0.46)';
    drawChevron(cw2Ctx, LEFT_2LANE_CHEVRON_X, cy, 28, 15, 8);

    // Wide Right Open Horde Arena incoming surge chevrons (+Z)
    cw2Ctx.fillStyle = 'rgba(255, 56, 100, 0.48)';
    cw2Ctx.beginPath();
    cw2Ctx.moveTo(HORDE_2LANE_CHEVRON_X - 36, cy);
    cw2Ctx.lineTo(HORDE_2LANE_CHEVRON_X, cy + 18);
    cw2Ctx.lineTo(HORDE_2LANE_CHEVRON_X + 36, cy);
    cw2Ctx.lineTo(HORDE_2LANE_CHEVRON_X + 36, cy + 8);
    cw2Ctx.lineTo(HORDE_2LANE_CHEVRON_X, cy + 26);
    cw2Ctx.lineTo(HORDE_2LANE_CHEVRON_X - 36, cy + 8);
    cw2Ctx.closePath();
    cw2Ctx.fill();
  }

  const causeway2LaneAlbedo = configureRepeat(new THREE.CanvasTexture(cw2Canvas), 1, 4, true);
  const causeway2LaneBump = configureRepeat(new THREE.CanvasTexture(cw2bCanvas), 1, 4, false);
  const causeway2LaneNormal = createPeriodicNormalMapFromCanvas(cw2bCanvas, 2.0, 1, 4);
  const causeway2LaneRoughness = configureRepeat(new THREE.CanvasTexture(cw2rCanvas), 1, 4, false);

  return {
    albedo,
    bump,
    normal,
    roughness,
    causewayAlbedo,
    causewayBump,
    causewayNormal,
    causewayRoughness,
    causeway2LaneAlbedo,
    causeway2LaneBump,
    causeway2LaneNormal,
    causeway2LaneRoughness,
    hazardCurb,
    hazardCurbNormal,
    hazardCurbRoughness,
    steelPlate,
    steelPlateNormal,
    steelPlateRoughness,
    concreteNormal,
    concreteRoughness,
    armoryDeckNormal,
    armoryDeckRoughness,
    tireTread,
  };
}

export interface SkyDomeUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  readonly uTime: { value: number };
  readonly uZenith: { value: THREE.Color };
  readonly uUpper: { value: THREE.Color };
  readonly uBand: { value: THREE.Color };
  readonly uHorizon: { value: THREE.Color };
  readonly uCloudDark: { value: THREE.Color };
  readonly uCloudRim: { value: THREE.Color };
  readonly uCelestialCol: { value: THREE.Color };
  readonly uFlareCol: { value: THREE.Color };
  readonly uLightningAmp: { value: number };
}

export type BiomeWeatherMode = 0 | 1 | 2 | 3; // 0: Storm Rain, 1: Rising Embers, 2: Arctic Snow, 3: Starlight Motes

export interface BiomeVisualPalette {
  readonly id: number;
  readonly name: string;
  readonly exposure: number;
  readonly weatherMode: BiomeWeatherMode;
  // Sky dome shader uniforms (raw sRGB hex written directly by ShaderMaterial)
  readonly skyZenithHex: number;
  readonly skyUpperHex: number;
  readonly skyBandHex: number;
  readonly skyHorizonHex: number;
  readonly skyCloudDarkHex: number;
  readonly skyCloudRimHex: number;
  readonly skyCelestialHex: number;
  readonly skyFlareHex: number;
  readonly skyLightningAmp: number;
  // Scene atmosphere & 4-light forward rig
  readonly backgroundHex: number;
  readonly fogHex: number;
  readonly fogDensity: number;
  readonly hemiSkyHex: number;
  readonly hemiGroundHex: number;
  readonly hemiIntensity: number;
  readonly sunHex: number;
  readonly sunIntensity: number;
  readonly rimHex: number;
  readonly rimIntensity: number;
  readonly frontalFillHex: number;
  readonly frontalFillIntensity: number;
  // Ocean water shader uniforms
  readonly waterDeepHex: number;
  readonly waterSeaHex: number;
  readonly waterSkyHex: number;
  readonly waterSpecHex: number;
  readonly waterFogHex: number;
  readonly waterSssHex: number;
  // Bridge architectural materials & drifting motes
  readonly deckTintHex: number;
  readonly curbTintHex: number;
  readonly towerTintHex: number;
  readonly barrierTintHex: number;
  readonly gunmetalTintHex: number;
  readonly lampHex: number;
  readonly lampEmissiveHex: number;
  readonly beaconHex: number;
  readonly beaconEmissiveHex: number;
  readonly leftConduitHex: number;
  readonly rightConduitHex: number;
  readonly moteHexes: readonly [number, number, number];
  // Armory showcase studio accents
  readonly armoryBaseHex: number;
  readonly armoryMidHex: number;
  readonly armoryAccentHex: number;
  readonly armorySecondaryHex: number;
}

/**
 * Sets a THREE.Color uniform for raw ShaderMaterials (without <colorspace_fragment>)
 * so sRGB hex values keep their exact calibrated 0..1 channels without gamma darkening.
 */
export function setRawShaderColorHex(target: THREE.Color, hex: number): void {
  target.setHex(hex, THREE.LinearSRGBColorSpace);
}

function makeRawShaderColor(hex: number): THREE.Color {
  return new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
}

/**
 * Deterministic 5-biome sector rotation: shifts every 2 campaign sectors or endless waves.
 */
export function getBiomeIndex(stageNumber: number): number {
  const safeStage = Math.max(1, Math.floor(Number.isFinite(stageNumber) ? stageNumber : 1));
  return ((safeStage - 1) >> 1) % 5;
}

const UNICORN_BIOME_PALETTES: readonly BiomeVisualPalette[] = [
  {
    id: 0,
    name: 'Cotton-Candy Twilight',
    exposure: 1.21,
    weatherMode: 3,
    skyZenithHex: 0x1c0f38,
    skyUpperHex: 0x3d1e62,
    skyBandHex: 0x8c3b8e,
    skyHorizonHex: 0xf096a8,
    skyCloudDarkHex: 0x30174c,
    skyCloudRimHex: 0xffb8d4,
    skyCelestialHex: 0xffe296,
    skyFlareHex: 0xff7eb6,
    skyLightningAmp: 0.06,
    backgroundHex: 0x22123d,
    fogHex: 0x4c285e,
    fogDensity: 0.0024,
    hemiSkyHex: 0xd8c8ff,
    hemiGroundHex: 0x2a1d3d,
    hemiIntensity: 1.62,
    sunHex: 0xfff1dc,
    sunIntensity: 2.72,
    rimHex: 0xffe0a3,
    rimIntensity: 1.35,
    frontalFillHex: 0xffe4f0,
    frontalFillIntensity: 1.12,
    waterDeepHex: 0x1b0f35,
    waterSeaHex: 0x3d2366,
    waterSkyHex: 0xb86ca8,
    waterSpecHex: 0xffe39e,
    waterFogHex: 0x4c285e,
    waterSssHex: 0xff8ad8,
    deckTintHex: 0xd8c6ee,
    curbTintHex: 0xffc6e4,
    towerTintHex: 0x53386e,
    barrierTintHex: 0x6c5488,
    gunmetalTintHex: 0x7a6599,
    lampHex: 0xffb6e6,
    lampEmissiveHex: 0xff66cc,
    beaconHex: 0xffe480,
    beaconEmissiveHex: 0xffb824,
    leftConduitHex: 0xff72c8,
    rightConduitHex: 0xffe066,
    moteHexes: [0xff80d5, 0xffe066, 0xd8b4ff],
    armoryBaseHex: 0x150b24,
    armoryMidHex: 0x2c1648,
    armoryAccentHex: 0xff6ec7,
    armorySecondaryHex: 0xffe082,
  },
  {
    id: 1,
    name: 'Peach Sunset Skies',
    exposure: 1.24,
    weatherMode: 3,
    skyZenithHex: 0x28123c,
    skyUpperHex: 0x5c2658,
    skyBandHex: 0xc45672,
    skyHorizonHex: 0xffbe88,
    skyCloudDarkHex: 0x461c46,
    skyCloudRimHex: 0xffd296,
    skyCelestialHex: 0xffe99c,
    skyFlareHex: 0xff8a66,
    skyLightningAmp: 0.05,
    backgroundHex: 0x2d163c,
    fogHex: 0x683354,
    fogDensity: 0.0024,
    hemiSkyHex: 0xffe0d6,
    hemiGroundHex: 0x341c38,
    hemiIntensity: 1.60,
    sunHex: 0xffeed0,
    sunIntensity: 2.76,
    rimHex: 0xffd89c,
    rimIntensity: 1.36,
    frontalFillHex: 0xffeadc,
    frontalFillIntensity: 1.10,
    waterDeepHex: 0x261238,
    waterSeaHex: 0x552954,
    waterSkyHex: 0xd9848c,
    waterSpecHex: 0xffe496,
    waterFogHex: 0x683354,
    waterSssHex: 0xffa67a,
    deckTintHex: 0xe6cde0,
    curbTintHex: 0xffd6b0,
    towerTintHex: 0x663d64,
    barrierTintHex: 0x7d5a7c,
    gunmetalTintHex: 0x8c6884,
    lampHex: 0xffd2a6,
    lampEmissiveHex: 0xff8852,
    beaconHex: 0xffe680,
    beaconEmissiveHex: 0xffb420,
    leftConduitHex: 0xff9878,
    rightConduitHex: 0xffe272,
    moteHexes: [0xff9e7d, 0xffe478, 0xffa8db],
    armoryBaseHex: 0x1a0d22,
    armoryMidHex: 0x361938,
    armoryAccentHex: 0xffa86b,
    armorySecondaryHex: 0xffe488,
  },
  {
    id: 2,
    name: 'Mint Aurora Magic',
    exposure: 1.20,
    weatherMode: 2,
    skyZenithHex: 0x161440,
    skyUpperHex: 0x2a2666,
    skyBandHex: 0x4d7ca8,
    skyHorizonHex: 0x9ce8dc,
    skyCloudDarkHex: 0x241e52,
    skyCloudRimHex: 0xc4f8ee,
    skyCelestialHex: 0xfff0b8,
    skyFlareHex: 0x7af0d8,
    skyLightningAmp: 0.08,
    backgroundHex: 0x191844,
    fogHex: 0x363d6e,
    fogDensity: 0.0024,
    hemiSkyHex: 0xdfd8ff,
    hemiGroundHex: 0x252244,
    hemiIntensity: 1.60,
    sunHex: 0xfff5e4,
    sunIntensity: 2.70,
    rimHex: 0xffe6b0,
    rimIntensity: 1.32,
    frontalFillHex: 0xf0e8ff,
    frontalFillIntensity: 1.12,
    waterDeepHex: 0x141842,
    waterSeaHex: 0x28406e,
    waterSkyHex: 0x78c8cc,
    waterSpecHex: 0xfff0b5,
    waterFogHex: 0x363d6e,
    waterSssHex: 0x76ffe6,
    deckTintHex: 0xd6d8f2,
    curbTintHex: 0xd8f8f0,
    towerTintHex: 0x444278,
    barrierTintHex: 0x5d6294,
    gunmetalTintHex: 0x6c72a4,
    lampHex: 0xbcf8f0,
    lampEmissiveHex: 0x5ce8d8,
    beaconHex: 0xffb8e6,
    beaconEmissiveHex: 0xff64c4,
    leftConduitHex: 0x7af4dc,
    rightConduitHex: 0xff80d0,
    moteHexes: [0x88f8e4, 0xffe478, 0xff94dc],
    armoryBaseHex: 0x12102a,
    armoryMidHex: 0x22224c,
    armoryAccentHex: 0x82f0dc,
    armorySecondaryHex: 0xffb0e4,
  },
  {
    id: 3,
    name: 'Berry Starlight',
    exposure: 1.19,
    weatherMode: 3,
    skyZenithHex: 0x220a2c,
    skyUpperHex: 0x50164e,
    skyBandHex: 0xa62c72,
    skyHorizonHex: 0xff86b4,
    skyCloudDarkHex: 0x3b103c,
    skyCloudRimHex: 0xffb4d0,
    skyCelestialHex: 0xffe39e,
    skyFlareHex: 0xff5ca8,
    skyLightningAmp: 0.09,
    backgroundHex: 0x260c30,
    fogHex: 0x5a1e52,
    fogDensity: 0.0024,
    hemiSkyHex: 0xe8c4f4,
    hemiGroundHex: 0x321436,
    hemiIntensity: 1.60,
    sunHex: 0xfff0dc,
    sunIntensity: 2.74,
    rimHex: 0xffdaa0,
    rimIntensity: 1.36,
    frontalFillHex: 0xffe0ee,
    frontalFillIntensity: 1.12,
    waterDeepHex: 0x220a2c,
    waterSeaHex: 0x4e194c,
    waterSkyHex: 0xc85c94,
    waterSpecHex: 0xffe2a0,
    waterFogHex: 0x5a1e52,
    waterSssHex: 0xff6ec0,
    deckTintHex: 0xe0c0e4,
    curbTintHex: 0xffb8dc,
    towerTintHex: 0x5e285c,
    barrierTintHex: 0x784474,
    gunmetalTintHex: 0x885284,
    lampHex: 0xffa8dc,
    lampEmissiveHex: 0xff44a8,
    beaconHex: 0xffe484,
    beaconEmissiveHex: 0xffa824,
    leftConduitHex: 0xff68be,
    rightConduitHex: 0xffde70,
    moteHexes: [0xff5cb8, 0xffe272, 0xe8a4ff],
    armoryBaseHex: 0x1a0922,
    armoryMidHex: 0x361238,
    armoryAccentHex: 0xff52b0,
    armorySecondaryHex: 0xffe284,
  },
  {
    id: 4,
    name: 'Royal Prism Storm',
    exposure: 1.22,
    weatherMode: 3,
    skyZenithHex: 0x160936,
    skyUpperHex: 0x3a1874,
    skyBandHex: 0x7634b8,
    skyHorizonHex: 0xe89eff,
    skyCloudDarkHex: 0x291154,
    skyCloudRimHex: 0xffc8ff,
    skyCelestialHex: 0xffe694,
    skyFlareHex: 0xff72d2,
    skyLightningAmp: 0.16,
    backgroundHex: 0x1a0c3c,
    fogHex: 0x42206e,
    fogDensity: 0.0025,
    hemiSkyHex: 0xdcc6ff,
    hemiGroundHex: 0x281642,
    hemiIntensity: 1.64,
    sunHex: 0xfff2de,
    sunIntensity: 2.78,
    rimHex: 0xffe09c,
    rimIntensity: 1.38,
    frontalFillHex: 0xf0dcff,
    frontalFillIntensity: 1.14,
    waterDeepHex: 0x160b38,
    waterSeaHex: 0x381d6e,
    waterSkyHex: 0xa86ce0,
    waterSpecHex: 0xffe698,
    waterFogHex: 0x42206e,
    waterSssHex: 0xd084ff,
    deckTintHex: 0xd8c4f4,
    curbTintHex: 0xe8c4ff,
    towerTintHex: 0x4a2c7c,
    barrierTintHex: 0x644a96,
    gunmetalTintHex: 0x765ca8,
    lampHex: 0xdcb8ff,
    lampEmissiveHex: 0xb266ff,
    beaconHex: 0xffe678,
    beaconEmissiveHex: 0xffbc28,
    leftConduitHex: 0xc878ff,
    rightConduitHex: 0xffe46e,
    moteHexes: [0xd088ff, 0xffe46e, 0xff7ad8],
    armoryBaseHex: 0x120828,
    armoryMidHex: 0x281450,
    armoryAccentHex: 0xc878ff,
    armorySecondaryHex: 0xffe47a,
  },
];

const TACTICAL_BIOME_PALETTES: readonly BiomeVisualPalette[] = [
  {
    id: 0,
    name: 'Midnight Storm',
    exposure: 1.15,
    weatherMode: 0,
    skyZenithHex: 0x060c1d,
    skyUpperHex: 0x0f203c,
    skyBandHex: 0x184467,
    skyHorizonHex: 0x256586,
    skyCloudDarkHex: 0x0b1526,
    skyCloudRimHex: 0x47c7f5,
    skyCelestialHex: 0x6ad4f8,
    skyFlareHex: 0x9e3d1f,
    skyLightningAmp: 0.35,
    backgroundHex: 0x091322,
    fogHex: 0x11273d,
    fogDensity: 0.0026,
    hemiSkyHex: 0x94d8ff,
    hemiGroundHex: 0x1d2c40,
    hemiIntensity: 1.58,
    sunHex: 0xe2f3ff,
    sunIntensity: 2.82,
    rimHex: 0x2ef5dc,
    rimIntensity: 1.65,
    frontalFillHex: 0xcfe6ff,
    frontalFillIntensity: 1.12,
    waterDeepHex: 0x040b16,
    waterSeaHex: 0x092037,
    waterSkyHex: 0x2985ad,
    waterSpecHex: 0xb0f2ff,
    waterFogHex: 0x11273d,
    waterSssHex: 0x28e8d8,
    deckTintHex: 0xffffff,
    curbTintHex: 0xffffff,
    towerTintHex: 0x243447,
    barrierTintHex: 0x38485c,
    gunmetalTintHex: 0x485c74,
    lampHex: 0x74f8ff,
    lampEmissiveHex: 0x1ad8ff,
    beaconHex: 0xffa438,
    beaconEmissiveHex: 0xff6218,
    leftConduitHex: 0x24f2d2,
    rightConduitHex: 0xff3b6b,
    moteHexes: [0x2ef5dc, 0xff9f38, 0x9ed8ff],
    armoryBaseHex: 0x070f1b,
    armoryMidHex: 0x102236,
    armoryAccentHex: 0x28f2d4,
    armorySecondaryHex: 0x4ec8ff,
  },
  {
    id: 1,
    name: 'Golden Sunset Siege',
    exposure: 1.25,
    weatherMode: 1,
    skyZenithHex: 0x160d2a,
    skyUpperHex: 0x381d48,
    skyBandHex: 0x8c3c44,
    skyHorizonHex: 0xe88a42,
    skyCloudDarkHex: 0x261430,
    skyCloudRimHex: 0xffb45c,
    skyCelestialHex: 0xffcf70,
    skyFlareHex: 0xff5a28,
    skyLightningAmp: 0.10,
    backgroundHex: 0x1b1028,
    fogHex: 0x462634,
    fogDensity: 0.0025,
    hemiSkyHex: 0xffcaa0,
    hemiGroundHex: 0x2c1b28,
    hemiIntensity: 1.56,
    sunHex: 0xffe0b0,
    sunIntensity: 2.86,
    rimHex: 0xff9840,
    rimIntensity: 1.55,
    frontalFillHex: 0xffe4cc,
    frontalFillIntensity: 1.10,
    waterDeepHex: 0x120b1e,
    waterSeaHex: 0x321c34,
    waterSkyHex: 0xb86246,
    waterSpecHex: 0xffd278,
    waterFogHex: 0x462634,
    waterSssHex: 0xff9c48,
    deckTintHex: 0xf0e0d4,
    curbTintHex: 0xffe6cc,
    towerTintHex: 0x38283c,
    barrierTintHex: 0x4c3a4c,
    gunmetalTintHex: 0x5e4a58,
    lampHex: 0xffd27c,
    lampEmissiveHex: 0xff8c28,
    beaconHex: 0xff5e36,
    beaconEmissiveHex: 0xff3214,
    leftConduitHex: 0xffb442,
    rightConduitHex: 0xff4642,
    moteHexes: [0xffaa42, 0xff5a2c, 0xffde98],
    armoryBaseHex: 0x120b1c,
    armoryMidHex: 0x2a182c,
    armoryAccentHex: 0xffa838,
    armorySecondaryHex: 0xff6442,
  },
  {
    id: 2,
    name: 'Arctic Aurora',
    exposure: 1.19,
    weatherMode: 2,
    skyZenithHex: 0x04121e,
    skyUpperHex: 0x0b2a38,
    skyBandHex: 0x146664,
    skyHorizonHex: 0x4ad4b4,
    skyCloudDarkHex: 0x0a1e2a,
    skyCloudRimHex: 0x68ffc8,
    skyCelestialHex: 0xc0fff0,
    skyFlareHex: 0x26e89a,
    skyLightningAmp: 0.22,
    backgroundHex: 0x061622,
    fogHex: 0x123640,
    fogDensity: 0.0025,
    hemiSkyHex: 0xa6f4ea,
    hemiGroundHex: 0x162b36,
    hemiIntensity: 1.60,
    sunHex: 0xe2fffb,
    sunIntensity: 2.80,
    rimHex: 0x34f8b4,
    rimIntensity: 1.58,
    frontalFillHex: 0xd8f8ff,
    frontalFillIntensity: 1.14,
    waterDeepHex: 0x04121c,
    waterSeaHex: 0x0a303e,
    waterSkyHex: 0x32a89e,
    waterSpecHex: 0xb8ffee,
    waterFogHex: 0x123640,
    waterSssHex: 0x4affd4,
    deckTintHex: 0xe4f6fa,
    curbTintHex: 0xd4fff4,
    towerTintHex: 0x1e3844,
    barrierTintHex: 0x344e5c,
    gunmetalTintHex: 0x466474,
    lampHex: 0x88ffe0,
    lampEmissiveHex: 0x22e8a8,
    beaconHex: 0x70e8ff,
    beaconEmissiveHex: 0x24c2ff,
    leftConduitHex: 0x34ffb8,
    rightConduitHex: 0xff4672,
    moteHexes: [0x42ffb8, 0xd8f8ff, 0x5ce0ff],
    armoryBaseHex: 0x06121a,
    armoryMidHex: 0x0e2c34,
    armoryAccentHex: 0x38f8b8,
    armorySecondaryHex: 0x6ce8ff,
  },
  {
    id: 3,
    name: 'Volcanic Red-Alert',
    exposure: 1.17,
    weatherMode: 1,
    skyZenithHex: 0x14060c,
    skyUpperHex: 0x360e16,
    skyBandHex: 0x7c1c22,
    skyHorizonHex: 0xd8462a,
    skyCloudDarkHex: 0x200a0e,
    skyCloudRimHex: 0xff6842,
    skyCelestialHex: 0xff9458,
    skyFlareHex: 0xff2c3c,
    skyLightningAmp: 0.28,
    backgroundHex: 0x18080e,
    fogHex: 0x42161c,
    fogDensity: 0.0026,
    hemiSkyHex: 0xffb4a8,
    hemiGroundHex: 0x2c1216,
    hemiIntensity: 1.54,
    sunHex: 0xffdcd0,
    sunIntensity: 2.84,
    rimHex: 0xff5242,
    rimIntensity: 1.55,
    frontalFillHex: 0xffe0dc,
    frontalFillIntensity: 1.12,
    waterDeepHex: 0x16060a,
    waterSeaHex: 0x361018,
    waterSkyHex: 0xa83630,
    waterSpecHex: 0xffa868,
    waterFogHex: 0x42161c,
    waterSssHex: 0xff5838,
    deckTintHex: 0xe8d4d4,
    curbTintHex: 0xffd2cc,
    towerTintHex: 0x341c24,
    barrierTintHex: 0x482c34,
    gunmetalTintHex: 0x5a3c44,
    lampHex: 0xff9478,
    lampEmissiveHex: 0xff3828,
    beaconHex: 0xff5238,
    beaconEmissiveHex: 0xff1c28,
    leftConduitHex: 0xff9e38,
    rightConduitHex: 0xff2c42,
    moteHexes: [0xff4a38, 0xff9e32, 0xffb8a0],
    armoryBaseHex: 0x14070b,
    armoryMidHex: 0x2c1016,
    armoryAccentHex: 0xff4444,
    armorySecondaryHex: 0xff9642,
  },
  {
    id: 4,
    name: 'Omega Plasma',
    exposure: 1.21,
    weatherMode: 3,
    skyZenithHex: 0x0d0622,
    skyUpperHex: 0x240f4c,
    skyBandHex: 0x5a1c84,
    skyHorizonHex: 0xb840d4,
    skyCloudDarkHex: 0x180a34,
    skyCloudRimHex: 0xe878ff,
    skyCelestialHex: 0xf0a8ff,
    skyFlareHex: 0xff38a8,
    skyLightningAmp: 0.42,
    backgroundHex: 0x110828,
    fogHex: 0x30144c,
    fogDensity: 0.0026,
    hemiSkyHex: 0xd2b4ff,
    hemiGroundHex: 0x201038,
    hemiIntensity: 1.58,
    sunHex: 0xf0e4ff,
    sunIntensity: 2.84,
    rimHex: 0xd858ff,
    rimIntensity: 1.62,
    frontalFillHex: 0xe8dcff,
    frontalFillIntensity: 1.14,
    waterDeepHex: 0x0e0624,
    waterSeaHex: 0x2a1252,
    waterSkyHex: 0x8c3cb8,
    waterSpecHex: 0xf2a8ff,
    waterFogHex: 0x30144c,
    waterSssHex: 0xd85cff,
    deckTintHex: 0xe0d4f0,
    curbTintHex: 0xecc8ff,
    towerTintHex: 0x2c1c48,
    barrierTintHex: 0x423060,
    gunmetalTintHex: 0x544076,
    lampHex: 0xe29cff,
    lampEmissiveHex: 0xc43cff,
    beaconHex: 0xff62c8,
    beaconEmissiveHex: 0xff2298,
    leftConduitHex: 0xc458ff,
    rightConduitHex: 0xff3898,
    moteHexes: [0xd866ff, 0xff4cb8, 0x86c4ff],
    armoryBaseHex: 0x0d061c,
    armoryMidHex: 0x220e3c,
    armoryAccentHex: 0xd458ff,
    armorySecondaryHex: 0xff4eb8,
  },
];

export function getBiomeVisualPalette(
  skinTheme: SkinThemeId,
  stageNumber: number
): BiomeVisualPalette {
  const idx = getBiomeIndex(stageNumber);
  return skinTheme === 'UNICORN'
    ? UNICORN_BIOME_PALETTES[idx]
    : TACTICAL_BIOME_PALETTES[idx];
}

/**
 * Dynamic Uniform-Driven Viaduct Sky Dome supporting live skin & 5-biome shifts
 * with zero shader rebuilds (Cotton-Candy Starlight Twilight in UNICORN, Midnight Storm
 * / Sunset / Arctic Aurora / Volcanic / Omega Plasma in TACTICAL).
 * Keeps `createGoldenHourSkyDome` symbol name for drop-in SceneManager compatibility.
 * Strictly GLSL ES 3.00 safe: zero atan(y,0) divisions and strictly positive pow() bases.
 */
export function createGoldenHourSkyDome(): {
  mesh: THREE.Mesh;
  uniforms: SkyDomeUniforms;
} {
  const initPalette = UNICORN_BIOME_PALETTES[0];
  const uniforms: SkyDomeUniforms = {
    uTime: { value: 0 },
    uZenith: { value: makeRawShaderColor(initPalette.skyZenithHex) },
    uUpper: { value: makeRawShaderColor(initPalette.skyUpperHex) },
    uBand: { value: makeRawShaderColor(initPalette.skyBandHex) },
    uHorizon: { value: makeRawShaderColor(initPalette.skyHorizonHex) },
    uCloudDark: { value: makeRawShaderColor(initPalette.skyCloudDarkHex) },
    uCloudRim: { value: makeRawShaderColor(initPalette.skyCloudRimHex) },
    uCelestialCol: { value: makeRawShaderColor(initPalette.skyCelestialHex) },
    uFlareCol: { value: makeRawShaderColor(initPalette.skyFlareHex) },
    uLightningAmp: { value: initPalette.skyLightningAmp },
  };

  const geo = new THREE.SphereGeometry(235, 36, 24);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = position / max(0.0001, length(position));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uZenith;
      uniform vec3 uUpper;
      uniform vec3 uBand;
      uniform vec3 uHorizon;
      uniform vec3 uCloudDark;
      uniform vec3 uCloudRim;
      uniform vec3 uCelestialCol;
      uniform vec3 uFlareCol;
      uniform float uLightningAmp;
      varying vec3 vWorldDir;

      vec3 safeNormalize(vec3 v) {
        return v / max(0.0001, length(v));
      }

      float hash11(float p) {
        p = fract(p * 0.1031);
        p *= p + 33.33;
        p *= p + p;
        return fract(p);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash11(i.x + i.y * 57.0);
        float b = hash11(i.x + 1.0 + i.y * 57.0);
        float c = hash11(i.x + (i.y + 1.0) * 57.0);
        float d = hash11(i.x + 1.0 + (i.y + 1.0) * 57.0);
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        vec3 dir = safeNormalize(vWorldDir);
        float y = dir.y;

        // 4-stop biome sky gradient
        float h1 = smoothstep(-0.02, 0.15, y);
        float h2 = smoothstep(0.11, 0.42, y);
        float h3 = smoothstep(0.36, 0.86, y);

        vec3 col = mix(uHorizon, uBand, h1);
        col = mix(col, uUpper, h2);
        col = mix(col, uZenith, h3);

        // Distant horizon aurora / naval blockade flare on far right
        vec3 siegeDir = safeNormalize(vec3(0.52, 0.06, -0.85));
        float siegeCos = max(0.0001, dot(dir, siegeDir));
        col += uFlareCol * pow(siegeCos, 8.5) * 0.36;

        // Luminous celestial moon/sun halo, crisp disc & subtle crepuscular god-rays
        vec3 moonDir = safeNormalize(vec3(-0.24, 0.088, -0.966));
        float moonCos = max(0.0001, dot(dir, moonDir));
        col += uCelestialCol * pow(moonCos, 12.0) * 0.48;
        col += (uCelestialCol * 0.62 + vec3(0.76)) * smoothstep(0.9982, 0.9995, moonCos);

        // Safe tangent-basis crepuscular sky rays radiating from celestial body (zero atan division!)
        if (y > -0.01 && moonCos > 0.55) {
          vec3 moonRight = safeNormalize(cross(vec3(0.0, 1.0, 0.0), moonDir));
          vec3 moonUp = cross(moonDir, moonRight);
          vec2 rayOff = vec2(dot(dir, moonRight), dot(dir, moonUp));
          float rayLen = max(0.0001, length(rayOff));
          vec2 rayUnit = rayOff / rayLen;
          float shaftPattern =
            0.50 +
            0.30 * sin(rayUnit.x * 13.0 + rayUnit.y * 5.0 + uTime * 0.14) +
            0.20 * cos(rayUnit.x * 23.0 - rayUnit.y * 11.0 - uTime * 0.09);
          float rayFade = pow(moonCos, 6.5) * smoothstep(-0.01, 0.09, y) * (1.0 - smoothstep(0.28, 0.56, y));
          col += mix(uHorizon, uCelestialCol, 0.62) * pow(max(0.0001, shaftPattern), 2.4) * rayFade * 0.22;
        }

        // Soft upper-sky aurora veil ribbon
        if (y > 0.05) {
          float ribbonWave = sin(dir.x * 5.2 + dir.z * 2.4 + uTime * 0.25) * 0.055;
          float ribbonDist = abs(y - (0.20 + ribbonWave));
          float ribbon = exp(-ribbonDist * ribbonDist * 95.0) * smoothstep(0.05, 0.16, y) * smoothstep(-0.2, 0.7, -dir.z);
          col += mix(uFlareCol, uCelestialCol, 0.45) * ribbon * 0.18;
        }

        // Rolling 3-octave domain-warped atmospheric clouds rim-lit by celestial glow + lightning shimmer
        float cloudCover = 0.0;
        if (y > 0.004) {
          vec2 cloudUv = dir.xz / (y + 0.16) * 1.55 + vec2(uTime * 0.018, -uTime * 0.009);
          float warpN = noise2(cloudUv * 1.15 + vec2(0.0, uTime * 0.006));
          vec2 warpedUv = cloudUv + vec2(warpN - 0.5, (0.5 - warpN) * 0.7) * 0.38;
          float c1 = noise2(warpedUv * 2.2);
          float c2 = noise2(warpedUv * 5.1 - 2.8);
          float c3 = noise2(warpedUv * 10.6 + 4.1);
          float cloudDensity = c1 * 0.56 + c2 * 0.30 + c3 * 0.14;
          cloudCover = smoothstep(0.45, 0.78, cloudDensity) * smoothstep(0.004, 0.068, y) * (1.0 - smoothstep(0.38, 0.74, y));
          float flash = pow(max(0.0001, 0.5 + 0.5 * sin(uTime * 1.9 + c1 * 4.2)), 14.0) * uLightningAmp;
          vec3 cloudRim = uCloudRim + (uCloudRim * 0.55 + vec3(0.35)) * flash;
          // Silver-lining edge lift where thin cloud fringes catch the evening sun/moon
          float edgeRim = smoothstep(0.44, 0.58, cloudDensity) * (1.0 - smoothstep(0.60, 0.78, cloudDensity));
          vec3 cloudCol = mix(uCloudDark, cloudRim, pow(moonCos, 2.2) * 0.78 + 0.20) + uCelestialCol * edgeRim * pow(moonCos, 3.0) * 0.24;
          col = mix(col, cloudCol, cloudCover * 0.72);
        }

        // Subtle twinkling starlight high in the upper twilight vault
        if (y > 0.14) {
          vec2 starUv = (dir.xz / (y + 0.45)) * 28.0;
          vec2 cell = floor(starUv);
          vec2 local = fract(starUv) - 0.5;
          float rnd = hash11(cell.x * 127.1 + cell.y * 311.7);
          if (rnd > 0.915) {
            vec2 offset = vec2(hash11(rnd * 91.3) - 0.5, hash11(rnd * 47.7) - 0.5) * 0.58;
            float d2 = dot(local - offset, local - offset);
            float twinkle = 0.62 + 0.38 * sin(uTime * 2.6 + rnd * 62.8);
            float star = exp(-d2 * 125.0) * smoothstep(0.14, 0.46, y) * (1.0 - cloudCover * 0.85) * twinkle;
            col += mix(vec3(1.0), uCelestialCol, 0.35) * star * 0.68;
          }
        }

        // Distant armored bay headlands along horizon tinted cohesively to active biome
        float ridgeWave =
          0.030 +
          0.025 * sin(dir.x * 4.1 + dir.z * 2.3 + 0.9) +
          0.013 * sin(dir.x * 9.8 - dir.z * 7.1 - 1.4) +
          0.006 * cos(dir.x * 18.5 + dir.z * 12.5);
        float channelClear = smoothstep(0.09, 0.36, abs(dir.x));
        float ridge1 = ridgeWave * channelClear;

        if (y > -0.04 && y < ridge1) {
          vec3 mtnBase = mix(uZenith * 0.78, uCloudDark * 0.86, 0.5);
          vec3 mtnRim = mix(uBand * 0.46, uCelestialCol * 0.36, 0.42);
          vec3 mtnCol = mix(mtnBase, mtnRim, pow(moonCos, 3.0));
          col = mix(col, mtnCol, smoothstep(ridge1, ridge1 - 0.006, y));
        }

        // Soft highlight compression ONLY on additive excess > 1.0 (preserves all 10 calibrated base palettes!)
        vec3 excess = max(col - vec3(1.0), vec3(0.0));
        col = min(col, vec3(1.0)) + excess / (vec3(1.0) + excess * 1.45);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

