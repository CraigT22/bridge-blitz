import * as THREE from 'three';
import type { SkinThemeId } from '../core/types';

export interface RoadwayTextures {
  readonly albedo: THREE.CanvasTexture;
  readonly bump: THREE.CanvasTexture;
  readonly roughness: THREE.CanvasTexture;
  readonly hazardCurb: THREE.CanvasTexture;
  readonly steelPlate: THREE.CanvasTexture;
  readonly tireTread: THREE.CanvasTexture;
  readonly causewayAlbedo: THREE.CanvasTexture;
  readonly causewayBump: THREE.CanvasTexture;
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

  // 1. Midnight Storm Brushed Slate-Titanium Armored Viaduct Deck (Albedo + Bump + Roughness)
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

  // Cool medium-slate brushed titanium base (crisp moonlit contrast against dark cel-outlines)
  aCtx.fillStyle = '#4a5c73';
  aCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);
  rCtx.fillStyle = '#bcbcbc';
  rCtx.fillRect(0, 0, w, h);

  const aImg = aCtx.getImageData(0, 0, w, h);
  const bImg = bCtx.getImageData(0, 0, w, h);
  const rImg = rCtx.getImageData(0, 0, w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const u = x / w;

      // Subtle rain-slicked tactical transit tracks in left (~0.28) and right (~0.72) corridors
      const leftLaneDist = Math.abs(u - 0.285);
      const rightLaneDist = Math.abs(u - 0.715);
      const trackPolish =
        Math.exp(-leftLaneDist * leftLaneDist * 180) +
        Math.exp(-rightLaneDist * rightLaneDist * 180);

      // Armored naval deck plate grid (4 columns x 4 rows)
      const plateCol = Math.floor(x / 128);
      const plateRow = Math.floor(y / 128);
      const plateTone = ((plateCol * 7 + plateRow * 13) % 5 - 2) * 3.4;

      // Fine longitudinal brushed steel grain + diamond deck micro-tread
      const brush = (rand() - 0.5) * 11 + Math.sin(x * 0.42) * 2.5;
      const tread = ((x + y) % 8 === 0 || (x - y + 512) % 8 === 0) ? 4.5 : 0;
      const baseVal = 84 + plateTone - trackPolish * 5 + brush * 0.55 + tread;

      aImg.data[idx] = Math.max(46, Math.min(136, baseVal - 12));
      aImg.data[idx + 1] = Math.max(58, Math.min(156, baseVal + 4));
      aImg.data[idx + 2] = Math.max(74, Math.min(182, baseVal + 24));
      aImg.data[idx + 3] = 255;

      const bumpVal = Math.max(0, Math.min(255, 128 + tread * 5 + brush * 1.6));
      bImg.data[idx] = bumpVal;
      bImg.data[idx + 1] = bumpVal;
      bImg.data[idx + 2] = bumpVal;
      bImg.data[idx + 3] = 255;

      // Rain-sheen wet metallic polish along transit lanes
      const roughVal = Math.max(68, Math.min(224, 174 - trackPolish * 54 + brush * 0.9));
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
    aCtx.fillStyle = 'rgba(18, 26, 38, 0.78)';
    aCtx.fillRect(gx - 2, 0, 4, h);
    aCtx.fillStyle = 'rgba(148, 192, 228, 0.32)';
    aCtx.fillRect(gx + 2, 0, 2, h);
    bCtx.fillStyle = '#282828';
    bCtx.fillRect(gx - 2, 0, 4, h);
  }
  for (let gy = 0; gy < h; gy += 128) {
    const isMainJoint = gy === 0;
    aCtx.fillStyle = isMainJoint ? '#141d2b' : 'rgba(18, 26, 38, 0.76)';
    aCtx.fillRect(0, gy, w, isMainJoint ? 7 : 4);
    aCtx.fillStyle = 'rgba(154, 198, 236, 0.36)';
    aCtx.fillRect(0, gy + (isMainJoint ? 7 : 4), w, 2);
    bCtx.fillStyle = '#242424';
    bCtx.fillRect(0, gy, w, isMainJoint ? 7 : 4);

    // Flush structural deck bolts near transverse joints
    aCtx.fillStyle = 'rgba(168, 204, 235, 0.48)';
    for (let bx = 36; bx < w - 24; bx += 64) {
      aCtx.fillRect(bx - 2, gy + 12, 4, 4);
      if (gy + 112 < h) {
        aCtx.fillRect(bx - 2, gy + 112, 4, 4);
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

  // Center Spine Segmented Ice-Cyan Telemetry Rail
  for (let dy = 20; dy < h; dy += 128) {
    aCtx.fillStyle = 'rgba(42, 245, 216, 0.22)';
    aCtx.fillRect(w / 2 - 9, dy - 4, 18, 84);
    aCtx.fillStyle = 'rgba(196, 244, 255, 0.86)';
    aCtx.fillRect(w / 2 - 3, dy, 6, 76);
  }

  // Forward Tactical Lane Chevrons in Left & Right Corridors
  for (let cy = 44; cy < h; cy += 128) {
    aCtx.fillStyle = 'rgba(42, 245, 216, 0.36)';
    drawChevron(aCtx, 146, cy, 26, 16, 8);
    drawChevron(aCtx, w - 146, cy, 26, 16, 8);
  }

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

  const albedo = configureRepeat(new THREE.CanvasTexture(albedoCanvas), 1, 4, true);
  const bump = configureRepeat(new THREE.CanvasTexture(bumpCanvas), 1, 4, false);
  const roughness = configureRepeat(new THREE.CanvasTexture(roughCanvas), 1, 4, false);

  // 2. Obsidian & Electric-Cyan / Volt-Amber Viaduct Caution Curb Texture
  const curbCanvas = document.createElement('canvas');
  curbCanvas.width = 128;
  curbCanvas.height = 256;
  const cCtx = curbCanvas.getContext('2d')!;
  cCtx.fillStyle = '#131b26';
  cCtx.fillRect(0, 0, 128, 256);
  for (let y = -128; y < 384; y += 64) {
    cCtx.fillStyle = ((y / 64) & 1) === 0 ? '#22e6d2' : '#ff9e2c';
    cCtx.beginPath();
    cCtx.moveTo(0, y);
    cCtx.lineTo(128, y + 44);
    cCtx.lineTo(128, y + 70);
    cCtx.lineTo(0, y + 26);
    cCtx.closePath();
    cCtx.fill();
  }
  cCtx.fillStyle = 'rgba(10, 15, 22, 0.25)';
  for (let i = 0; i < 140; i++) {
    cCtx.fillRect(rand() * 128, rand() * 256, 2 + rand() * 7, 2 + rand() * 5);
  }
  const hazardCurb = configureRepeat(new THREE.CanvasTexture(curbCanvas), 1, 14, true);

  // 3. Riveted Obsidian-Titanium Naval Truss Plate Texture
  const steelCanvas = document.createElement('canvas');
  steelCanvas.width = 256;
  steelCanvas.height = 256;
  const sCtx = steelCanvas.getContext('2d')!;
  sCtx.fillStyle = '#6c7c90';
  sCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 650; i++) {
    const shade = 92 + Math.floor(rand() * 44);
    sCtx.fillStyle = `rgba(${shade - 6},${shade + 4},${shade + 16},0.22)`;
    sCtx.fillRect(rand() * 256, rand() * 256, 2 + rand() * 18, 1 + rand() * 3);
  }
  sCtx.strokeStyle = 'rgba(16, 23, 34, 0.65)';
  sCtx.lineWidth = 3;
  sCtx.strokeRect(4, 4, 248, 120);
  sCtx.strokeRect(4, 132, 248, 120);
  sCtx.fillStyle = '#b4cae0';
  for (let rx = 16; rx < 248; rx += 28) {
    for (const ry of [14, 114, 142, 242]) {
      sCtx.beginPath();
      sCtx.arc(rx, ry, 3, 0, Math.PI * 2);
      sCtx.fill();
    }
  }
  const steelPlate = configureRepeat(new THREE.CanvasTexture(steelCanvas), 1, 4, false);

  // 4. Bolted Hex-Armor Composite Barricade Texture (replaces rubber tire tread)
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

  // 5. Split-Causeway Interlocked Hex-Plate Armored Naval Deck (Left Ordnance Teal / Right Breach Crimson)
  const cwCanvas = document.createElement('canvas');
  cwCanvas.width = 512;
  cwCanvas.height = 512;
  const cwCtx = cwCanvas.getContext('2d')!;

  const cwbCanvas = document.createElement('canvas');
  cwbCanvas.width = 512;
  cwbCanvas.height = 512;
  const cwbCtx = cwbCanvas.getContext('2d')!;

  cwCtx.fillStyle = '#44566d';
  cwCtx.fillRect(0, 0, 512, 512);
  cwbCtx.fillStyle = '#808080';
  cwbCtx.fillRect(0, 0, 512, 512);

  // Staggered armored steel bulkhead tiles (8 rows x 6 cols, zero tan stone pavers!)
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
      // Left Power-Up Column occupies 3/7 (~42.9% = 219px) = 25% narrower than Right Enemy Column (4/7 = 293px)!
      const isRightCorridor = centerX > 219;
      const tone = (((col + 4) * 11 + row * 17) % 7 - 3) * 3.8;
      const r = Math.round((isRightCorridor ? 76 : 64) + tone);
      const g = Math.round((isRightCorridor ? 84 : 86) + tone);
      const b = Math.round((isRightCorridor ? 104 : 112) + tone);
      cwCtx.fillStyle = `rgb(${r},${g},${b})`;
      cwCtx.fillRect(px + 2.5, py + 2.5, cellW - 5, cellH - 5);

      // Brushed metallic bevel highlight
      cwCtx.fillStyle = 'rgba(172, 214, 248, 0.30)';
      cwCtx.fillRect(px + 2.5, py + 2.5, cellW - 5, 2);

      // Deep armored seam
      cwCtx.fillStyle = 'rgba(16, 23, 34, 0.82)';
      cwCtx.fillRect(px, py, cellW, 3);
      cwCtx.fillRect(px, py, 3, cellH);

      cwbCtx.fillStyle = '#2a2a2a';
      cwbCtx.fillRect(px, py, cellW, 3.5);
      cwbCtx.fillRect(px, py, 3.5, cellH);
    }
  }

  // Left-Corridor Emerald-Teal Ordnance Guide Rails & Chevrons vs Right-Corridor Crimson Breach Hazard Chevrons
  cwCtx.fillStyle = '#24f2d2';
  cwCtx.fillRect(18, 0, 6, 512);
  cwCtx.fillStyle = '#ff3864';
  cwCtx.fillRect(512 - 24, 0, 6, 512);

  for (let cy = 38; cy < 512; cy += 128) {
    cwCtx.fillStyle = 'rgba(36, 242, 210, 0.42)';
    drawChevron(cwCtx, 110, cy, 30, 17, 9);

    // Right corridor chevrons point +Z (warning incoming syndicate surge!)
    cwCtx.fillStyle = 'rgba(255, 56, 100, 0.44)';
    cwCtx.beginPath();
    cwCtx.moveTo(366 - 38, cy);
    cwCtx.lineTo(366, cy + 18);
    cwCtx.lineTo(366 + 38, cy);
    cwCtx.lineTo(366 + 38, cy + 9);
    cwCtx.lineTo(366, cy + 27);
    cwCtx.lineTo(366 - 38, cy + 9);
    cwCtx.closePath();
    cwCtx.fill();
  }

  const causewayAlbedo = configureRepeat(new THREE.CanvasTexture(cwCanvas), 1, 4, true);
  const causewayBump = configureRepeat(new THREE.CanvasTexture(cwbCanvas), 1, 4, false);

  return {
    albedo,
    bump,
    roughness,
    causewayAlbedo,
    causewayBump,
    hazardCurb,
    steelPlate,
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

export interface BiomeVisualPalette {
  readonly id: number;
  readonly name: string;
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
        vWorldDir = normalize(position);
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
        vec3 dir = normalize(vWorldDir);
        float y = dir.y;

        // 4-stop biome sky gradient
        float h1 = smoothstep(-0.02, 0.15, y);
        float h2 = smoothstep(0.11, 0.42, y);
        float h3 = smoothstep(0.36, 0.86, y);

        vec3 col = mix(uHorizon, uBand, h1);
        col = mix(col, uUpper, h2);
        col = mix(col, uZenith, h3);

        // Distant horizon aurora / naval blockade flare on far right
        vec3 siegeDir = normalize(vec3(0.52, 0.06, -0.85));
        float siegeCos = max(0.0001, dot(dir, siegeDir));
        col += uFlareCol * pow(siegeCos, 8.5) * 0.36;

        // Luminous celestial moon/sun halo & crisp disc gleaming in the upper horizon strip
        vec3 moonDir = normalize(vec3(-0.24, 0.088, -0.966));
        float moonCos = max(0.0001, dot(dir, moonDir));
        col += uCelestialCol * pow(moonCos, 12.0) * 0.48;
        col += (uCelestialCol * 0.62 + vec3(0.76)) * smoothstep(0.9982, 0.9995, moonCos);

        // Soft upper-sky aurora veil ribbon
        if (y > 0.05) {
          float ribbonWave = sin(dir.x * 5.2 + dir.z * 2.4 + uTime * 0.25) * 0.055;
          float ribbonDist = abs(y - (0.20 + ribbonWave));
          float ribbon = exp(-ribbonDist * ribbonDist * 95.0) * smoothstep(0.05, 0.16, y) * smoothstep(-0.2, 0.7, -dir.z);
          col += mix(uFlareCol, uCelestialCol, 0.45) * ribbon * 0.18;
        }

        // Rolling atmospheric clouds rim-lit by celestial glow + biome-tuned lightning shimmer
        float cloudCover = 0.0;
        if (y > 0.004) {
          vec2 cloudUv = dir.xz / (y + 0.16) * 1.55 + vec2(uTime * 0.018, -uTime * 0.009);
          float c1 = noise2(cloudUv * 2.3);
          float c2 = noise2(cloudUv * 5.4 - 2.8);
          cloudCover = smoothstep(0.45, 0.78, c1 * 0.66 + c2 * 0.34) * smoothstep(0.004, 0.068, y) * (1.0 - smoothstep(0.38, 0.74, y));
          float flash = pow(max(0.0001, 0.5 + 0.5 * sin(uTime * 1.9 + c1 * 4.2)), 14.0) * uLightningAmp;
          vec3 cloudRim = uCloudRim + (uCloudRim * 0.55 + vec3(0.35)) * flash;
          vec3 cloudCol = mix(uCloudDark, cloudRim, pow(moonCos, 2.2) * 0.78 + 0.20);
          col = mix(col, cloudCol, cloudCover * 0.70);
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

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

