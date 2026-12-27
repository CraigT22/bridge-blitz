import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SkinThemeId, WeaponTierId } from '../core/types';
import { createShowcaseWeaponGroup } from './WeaponRigFactory';

/**
 * Computes a position-welded `aOutlineNormal` (`vec3`) attribute across colocated vertices
 * sharing the same limb/spin group (`groupAttrName`) so `BackSide` inverted-hull cel-outlines
 * extrude 100% watertight at sharp `BoxGeometry` & faceted `CylinderGeometry` corners!
 */
export function attachWeldedOutlineNormals(
  geo: THREE.BufferGeometry,
  groupAttrName?: string
): void {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  const groupAttr = groupAttrName
    ? (geo.attributes[groupAttrName] as THREE.BufferAttribute | undefined)
    : undefined;

  const count = posAttr.count;
  const sumMap = new Map<string, [number, number, number]>();
  const keys = new Array<string>(count);

  for (let i = 0; i < count; i++) {
    const qx = Math.round(posAttr.getX(i) * 800);
    const qy = Math.round(posAttr.getY(i) * 800);
    const qz = Math.round(posAttr.getZ(i) * 800);
    const g = groupAttr ? Math.round(groupAttr.getX(i) * 10) : 0;
    const key = `${g}:${qx},${qy},${qz}`;
    keys[i] = key;

    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);

    let acc = sumMap.get(key);
    if (!acc) {
      acc = [nx, ny, nz];
      sumMap.set(key, acc);
    } else {
      acc[0] += nx;
      acc[1] += ny;
      acc[2] += nz;
    }
  }

  const outNormals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const acc = sumMap.get(keys[i])!;
    let ax = acc[0];
    let ay = acc[1];
    let az = acc[2];
    let len = Math.hypot(ax, ay, az);
    if (len < 0.0001) {
      ax = normAttr.getX(i);
      ay = normAttr.getY(i);
      az = normAttr.getZ(i);
      len = Math.max(0.0001, Math.hypot(ax, ay, az));
    }
    outNormals[i * 3] = ax / len;
    outNormals[i * 3 + 1] = ay / len;
    outNormals[i * 3 + 2] = az / len;
  }

  geo.setAttribute('aOutlineNormal', new THREE.BufferAttribute(outNormals, 3));
}

function tagPartGeometry(
  geo: THREE.BufferGeometry,
  hexColor: number,
  partId = 0
): THREE.BufferGeometry {
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  const nAttr = nonIndexed.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < nAttr.count; i++) {
    const nx = nAttr.getX(i);
    const ny = nAttr.getY(i);
    const nz = nAttr.getZ(i);
    const len = Math.max(0.0001, Math.hypot(nx, ny, azSafe(nz)));
    nAttr.setXYZ(i, nx / len, ny / len, nz / len);
  }

  const posAttr = nonIndexed.attributes.position as THREE.BufferAttribute;
  const count = posAttr.count;
  const colors = new Float32Array(count * 3);
  const parts = new Float32Array(count);
  const c = new THREE.Color(hexColor);

  for (let i = 0; i < count; i++) {
    // Subtle baked vertical & underside crevice AO (floored at 0.84 so enemy palette-swap chroma detection stays 100% intact!)
    const vy = posAttr.getY(i);
    const ny = nAttr.getY(i);
    const heightAo = 0.88 + 0.12 * Math.max(0, Math.min(1, vy / 0.92));
    const undersideAo = ny < 0 ? 1.0 + ny * 0.06 : 1.0 + ny * 0.02;
    const ao = Math.max(0.84, Math.min(1.02, heightAo * undersideAo));
    colors[i * 3] = Math.min(1, c.r * ao);
    colors[i * 3 + 1] = Math.min(1, c.g * ao);
    colors[i * 3 + 2] = Math.min(1, c.b * ao);
    parts[i] = partId;
  }

  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.setAttribute('aPartId', new THREE.BufferAttribute(parts, 1));
  nonIndexed.deleteAttribute('uv');
  return nonIndexed;
}

function azSafe(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

/**
 * Vanguard Stealth-Ops Exo-Commando (Player Elite Squad, facing -Z):
 * - Faceted 6-sided angular stealth combat helm with dorsal aero-crest & twin angled comms fins
 *   (zero round blue dome helmet!)
 * - Glowing wrap-around emerald-teal tactical visor (`0x28f8dc`) & chest reactor core
 * - Sleek stealth-navy undersuit (`0x18283d`) + brushed ice-titanium armor plates (`0x6684a3`)
 * - Right-offset two-handed firing arms (`x = +0.255, y = 0.555`) aligned to `WeaponRigFactory`!
 */
export function createPlayerSoldierGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const stealthSuit = 0x18283d;
  const titaniumPlate = 0x6a88a8;
  const helmArmor = 0x244266;
  const helmCrest = 0x86a8cc;
  const obsidianTrim = 0x0f1724;
  const visorTeal = 0x28f8dc;

  // --- LEGS (partId 1 = Left, partId 2 = Right — athletic armored exo-greaves) ---
  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.106;

    const thigh = new THREE.BoxGeometry(0.118, 0.18, 0.128);
    thigh.rotateX(-0.12);
    thigh.rotateZ(-sideSign * 0.04);
    thigh.translate(lx, 0.30, -0.012);
    parts.push(tagPartGeometry(thigh, stealthSuit, partId));

    const thighPlate = new THREE.BoxGeometry(0.098, 0.13, 0.045);
    thighPlate.rotateX(-0.12);
    thighPlate.translate(lx * 1.04, 0.305, -0.068);
    parts.push(tagPartGeometry(thighPlate, titaniumPlate, partId));

    const shin = new THREE.CylinderGeometry(0.056, 0.048, 0.17, 6);
    shin.rotateX(0.14);
    shin.translate(lx * 1.03, 0.14, 0.004);
    parts.push(tagPartGeometry(shin, titaniumPlate, partId));

    const boot = new THREE.BoxGeometry(0.11, 0.078, 0.175);
    boot.translate(lx * 1.03, 0.042, -0.026);
    parts.push(tagPartGeometry(boot, obsidianTrim, partId));
  }

  // --- PELVIS & EXO-BELT (partId 0) ---
  const pelvis = new THREE.CylinderGeometry(0.146, 0.130, 0.105, 6);
  pelvis.scale(1.12, 1, 0.86);
  pelvis.translate(0, 0.40, 0);
  parts.push(tagPartGeometry(pelvis, stealthSuit, 0));

  const belt = new THREE.BoxGeometry(0.31, 0.046, 0.23);
  belt.translate(0, 0.435, 0);
  parts.push(tagPartGeometry(belt, obsidianTrim, 0));

  // --- FACETED TITANIUM EXO-CHEST & GLOWING TEAL CORE (partId 0) ---
  const torsoCore = new THREE.CylinderGeometry(0.185, 0.142, 0.33, 6);
  torsoCore.scale(1.14, 1, 0.86);
  torsoCore.translate(0, 0.568, 0);
  parts.push(tagPartGeometry(torsoCore, stealthSuit, 0));

  const chestArmor = new THREE.BoxGeometry(0.32, 0.21, 0.185);
  chestArmor.translate(0, 0.595, -0.015);
  parts.push(tagPartGeometry(chestArmor, titaniumPlate, 0));

  const backSpine = new THREE.BoxGeometry(0.12, 0.23, 0.058);
  backSpine.translate(0, 0.59, 0.102);
  parts.push(tagPartGeometry(backSpine, helmArmor, 0));

  const spineGlow = new THREE.BoxGeometry(0.036, 0.16, 0.025);
  spineGlow.translate(0, 0.595, 0.132);
  parts.push(tagPartGeometry(spineGlow, visorTeal, 0));

  const frontReactor = new THREE.BoxGeometry(0.09, 0.07, 0.03);
  frontReactor.translate(0, 0.60, -0.112);
  parts.push(tagPartGeometry(frontReactor, visorTeal, 0));

  for (const sideSign of [-1, 1]) {
    const pauldron = new THREE.BoxGeometry(0.125, 0.088, 0.165);
    pauldron.rotateZ(-sideSign * 0.22);
    pauldron.translate(sideSign * 0.205, 0.685, -0.005);
    parts.push(tagPartGeometry(pauldron, helmArmor, 0));

    const pauldronTrim = new THREE.BoxGeometry(0.132, 0.024, 0.145);
    pauldronTrim.rotateZ(-sideSign * 0.22);
    pauldronTrim.translate(sideSign * 0.212, 0.718, -0.005);
    parts.push(tagPartGeometry(pauldronTrim, visorTeal, 0));
  }

  // --- FACETED 6-SIDED STEALTH HELMET + GLOWING TEAL VISOR + COMMS FINS (partId 0) ---
  const neckCollar = new THREE.CylinderGeometry(0.095, 0.115, 0.085, 6);
  neckCollar.translate(0, 0.745, -0.005);
  parts.push(tagPartGeometry(neckCollar, obsidianTrim, 0));

  const helmShell = new THREE.CylinderGeometry(0.138, 0.172, 0.195, 6);
  helmShell.scale(1.04, 1.0, 1.10);
  helmShell.translate(0, 0.865, -0.008);
  parts.push(tagPartGeometry(helmShell, helmArmor, 0));

  const helmCrownCap = new THREE.CylinderGeometry(0.082, 0.138, 0.068, 6);
  helmCrownCap.scale(1.04, 1.0, 1.10);
  helmCrownCap.translate(0, 0.985, -0.008);
  parts.push(tagPartGeometry(helmCrownCap, titaniumPlate, 0));

  // Dorsal aero-fin crest
  const dorsalCrest = new THREE.BoxGeometry(0.048, 0.065, 0.24);
  dorsalCrest.rotateX(0.14);
  dorsalCrest.translate(0, 1.015, 0.005);
  parts.push(tagPartGeometry(dorsalCrest, helmCrest, 0));

  // Wide wrap-around glowing emerald-teal visor (front -Z + side chevrons so visible from behind/3-quarter!)
  const visorFront = new THREE.BoxGeometry(0.255, 0.068, 0.11);
  visorFront.translate(0, 0.872, -0.132);
  parts.push(tagPartGeometry(visorFront, visorTeal, 0));

  // Angled side comms fins on helmet
  for (const sideSign of [-1, 1]) {
    const commsFin = new THREE.BoxGeometry(0.032, 0.155, 0.072);
    commsFin.rotateZ(-sideSign * 0.26);
    commsFin.rotateX(-0.24);
    commsFin.translate(sideSign * 0.175, 0.945, 0.032);
    parts.push(tagPartGeometry(commsFin, helmCrest, 0));
  }

  // --- RIGHT-SIDE TWO-HANDED FIRING ARMS (partId 4 — aligned to EQUIPPED_GUN_PIVOT_X = +0.255!) ---
  const rUpperArm = new THREE.BoxGeometry(0.095, 0.175, 0.095);
  rUpperArm.rotateZ(0.32);
  rUpperArm.rotateX(0.48);
  rUpperArm.translate(0.215, 0.61, -0.05);
  parts.push(tagPartGeometry(rUpperArm, stealthSuit, 4));

  const rForearm = new THREE.BoxGeometry(0.088, 0.185, 0.088);
  rForearm.rotateX(1.28);
  rForearm.rotateY(-0.08);
  rForearm.translate(0.255, 0.555, -0.165);
  parts.push(tagPartGeometry(rForearm, titaniumPlate, 4));

  const rGauntlet = new THREE.BoxGeometry(0.095, 0.09, 0.095);
  rGauntlet.translate(0.255, 0.55, -0.245);
  parts.push(tagPartGeometry(rGauntlet, obsidianTrim, 4));

  const lUpperArm = new THREE.BoxGeometry(0.092, 0.185, 0.092);
  lUpperArm.rotateX(0.82);
  lUpperArm.rotateZ(-0.55);
  lUpperArm.translate(-0.145, 0.60, -0.095);
  parts.push(tagPartGeometry(lUpperArm, stealthSuit, 4));

  const lForearm = new THREE.BoxGeometry(0.084, 0.23, 0.084);
  lForearm.rotateX(1.38);
  lForearm.rotateZ(-0.95);
  lForearm.translate(0.075, 0.56, -0.285);
  parts.push(tagPartGeometry(lForearm, titaniumPlate, 4));

  const lGauntlet = new THREE.BoxGeometry(0.092, 0.088, 0.092);
  lGauntlet.translate(0.235, 0.56, -0.405);
  parts.push(tagPartGeometry(lGauntlet, obsidianTrim, 4));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Horned Syndicate Raider Mech (Standard Enemy Assault Unit, facing +Z toward player):
 * - Angular dark-obsidian chassis (`0x221b30`) + sharp crimson-magenta armor (`0xe82258`)
 * - Faceted 6-sided battle-helm crowned with twin swept metallic horns (zero round dome, zero bare skin!)
 * - Glowing molten-amber mono-optic visor (`0xffb82e`) & angular blade-carbine!
 */
export function shadeHex(hex: number, mult: number): number {
  const r = Math.min(255, Math.max(0, Math.round(((hex >> 16) & 0xff) * mult)));
  const g = Math.min(255, Math.max(0, Math.round(((hex >> 8) & 0xff) * mult)));
  const b = Math.min(255, Math.max(0, Math.round((hex & 0xff) * mult)));
  return (r << 16) | (g << 8) | b;
}

/**
 * Archetype 0 — Tactical Cyber-Scout (Agile Recon Runner, facing +Z):
 * - Slate-indigo armored jumpsuit with steel knee-caps, crimson thigh straps, & dual cyan pack thrusters
 * - Rounded recon helmet tilted toward overhead camera with cyan wrap-around visor & twin comms antennae
 * - Forearm wrist-guard (partId 4) & lightweight shock pistol (partId 5)
 */
export function createTacticalScoutGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const slateArmor = 0x3f4c72;
  const slateDark = shadeHex(slateArmor, 0.78);
  const crimsonAccent = 0xe8245a;
  const steelTrim = 0xa8bede;
  const gunmetal = 0x526282;
  const opticCyan = 0x28f4ff;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.098;

    const thigh = new THREE.CylinderGeometry(0.056, 0.048, 0.165, 7);
    thigh.translate(lx, 0.30, 0);
    parts.push(tagPartGeometry(thigh, slateArmor, partId));

    const kneePad = new THREE.BoxGeometry(0.088, 0.068, 0.062);
    kneePad.rotateX(0.18);
    kneePad.translate(lx, 0.215, 0.036);
    parts.push(tagPartGeometry(kneePad, steelTrim, partId));

    const shin = new THREE.CylinderGeometry(0.050, 0.040, 0.16, 7);
    shin.translate(lx, 0.132, 0.004);
    parts.push(tagPartGeometry(shin, crimsonAccent, partId));

    const boot = new THREE.BoxGeometry(0.098, 0.066, 0.165);
    boot.translate(lx, 0.036, 0.028);
    parts.push(tagPartGeometry(boot, slateDark, partId));

    const toeCap = new THREE.BoxGeometry(0.092, 0.044, 0.055);
    toeCap.translate(lx, 0.030, 0.105);
    parts.push(tagPartGeometry(toeCap, steelTrim, partId));
  }

  const pelvis = new THREE.CylinderGeometry(0.132, 0.118, 0.10, 7);
  pelvis.scale(1.12, 1, 0.86);
  pelvis.translate(0, 0.395, 0);
  parts.push(tagPartGeometry(pelvis, slateDark, 0));

  const belt = new THREE.BoxGeometry(0.29, 0.045, 0.22);
  belt.translate(0, 0.43, 0.005);
  parts.push(tagPartGeometry(belt, crimsonAccent, 0));

  const torso = new THREE.CylinderGeometry(0.165, 0.125, 0.285, 7);
  torso.scale(1.12, 1, 0.85);
  torso.translate(0, 0.56, 0);
  parts.push(tagPartGeometry(torso, slateArmor, 0));

  const sling = new THREE.BoxGeometry(0.28, 0.058, 0.205);
  sling.rotateZ(0.42);
  sling.translate(0, 0.57, 0.015);
  parts.push(tagPartGeometry(sling, crimsonAccent, 0));

  const chestBadge = new THREE.OctahedronGeometry(0.046, 0);
  chestBadge.translate(0.04, 0.60, 0.125);
  parts.push(tagPartGeometry(chestBadge, opticCyan, 0));

  for (const sideSign of [-1, 1]) {
    const packCell = new THREE.CylinderGeometry(0.042, 0.042, 0.19, 7);
    packCell.rotateX(-0.12);
    packCell.translate(sideSign * 0.072, 0.585, -0.14);
    parts.push(tagPartGeometry(packCell, gunmetal, 0));

    const packCore = new THREE.CylinderGeometry(0.026, 0.026, 0.05, 6);
    packCore.translate(sideSign * 0.072, 0.675, -0.15);
    parts.push(tagPartGeometry(packCore, opticCyan, 0));
  }

  // Fluttering recon scarf tail (partId 3)
  const scarf = new THREE.BoxGeometry(0.115, 0.21, 0.032);
  scarf.rotateX(-0.38);
  scarf.translate(-0.02, 0.54, -0.19);
  parts.push(tagPartGeometry(scarf, crimsonAccent, 3));

  const neck = new THREE.CylinderGeometry(0.068, 0.085, 0.07, 7);
  neck.translate(0, 0.725, 0.01);
  parts.push(tagPartGeometry(neck, gunmetal, 0));

  // Tilted aerodynamic recon helmet facing +Y/+Z camera angle
  const helmDome = new THREE.SphereGeometry(0.142, 10, 8);
  helmDome.scale(1.02, 1.04, 1.12);
  helmDome.rotateX(-0.16);
  helmDome.translate(0, 0.865, 0.015);
  parts.push(tagPartGeometry(helmDome, slateArmor, 0));

  const visor = new THREE.BoxGeometry(0.21, 0.062, 0.085);
  visor.rotateX(-0.16);
  visor.translate(0, 0.865, 0.125);
  parts.push(tagPartGeometry(visor, opticCyan, 0));

  const chinPlate = new THREE.BoxGeometry(0.175, 0.068, 0.075);
  chinPlate.rotateX(-0.16);
  chinPlate.translate(0, 0.80, 0.115);
  parts.push(tagPartGeometry(chinPlate, steelTrim, 0));

  for (const sideSign of [-1, 1]) {
    const antenna = new THREE.CylinderGeometry(0.014, 0.022, 0.20, 5);
    antenna.rotateX(-0.35);
    antenna.rotateZ(-sideSign * 0.26);
    antenna.translate(sideSign * 0.125, 0.99, -0.025);
    parts.push(tagPartGeometry(antenna, steelTrim, 0));
  }

  // Left arm + wrist pad (partId 4)
  const lUpper = new THREE.CylinderGeometry(0.044, 0.038, 0.18, 6);
  lUpper.rotateX(-0.52);
  lUpper.rotateZ(0.24);
  lUpper.translate(-0.182, 0.59, 0.055);
  parts.push(tagPartGeometry(lUpper, slateArmor, 4));

  const lWrist = new THREE.BoxGeometry(0.072, 0.12, 0.088);
  lWrist.rotateX(-0.92);
  lWrist.translate(-0.195, 0.515, 0.135);
  parts.push(tagPartGeometry(lWrist, crimsonAccent, 4));

  // Right arm + shock pistol (partId 5)
  const rUpper = new THREE.CylinderGeometry(0.044, 0.038, 0.18, 6);
  rUpper.rotateX(-0.72);
  rUpper.rotateZ(-0.18);
  rUpper.translate(0.182, 0.59, 0.07);
  parts.push(tagPartGeometry(rUpper, slateArmor, 5));

  const pistol = new THREE.BoxGeometry(0.058, 0.078, 0.30);
  pistol.translate(0.195, 0.525, 0.22);
  parts.push(tagPartGeometry(pistol, gunmetal, 5));

  const pistolCore = new THREE.BoxGeometry(0.044, 0.034, 0.12);
  pistolCore.translate(0.195, 0.545, 0.32);
  parts.push(tagPartGeometry(pistolCore, opticCyan, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Archetype 1 — Tactical Assault Trooper (Balanced Striker, facing +Z):
 * - High-contrast crimson plate & indigo-steel armor with silver knee-caps & chest reactor
 * - Rounded horned cyber-helmet with bright amber mono-optic & flared wing pauldrons
 * - Forearm buckler shield (partId 4) & pulse carbine (partId 5)
 */
export function createTacticalTrooperGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const crimsonPlate = 0xec245c;
  const crimsonDark = shadeHex(crimsonPlate, 0.72);
  const slateChassis = 0x3b486c;
  const hornSteel = 0xcfe0f4;
  const gunmetal = 0x526486;
  const opticAmber = 0xffc032;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.104;

    const thigh = new THREE.CylinderGeometry(0.062, 0.052, 0.17, 7);
    thigh.translate(lx, 0.30, 0);
    parts.push(tagPartGeometry(thigh, slateChassis, partId));

    const kneeCap = new THREE.BoxGeometry(0.095, 0.07, 0.068);
    kneeCap.translate(lx, 0.215, 0.038);
    parts.push(tagPartGeometry(kneeCap, hornSteel, partId));

    const shinPlate = new THREE.CylinderGeometry(0.058, 0.046, 0.165, 7);
    shinPlate.translate(lx, 0.132, 0.005);
    parts.push(tagPartGeometry(shinPlate, crimsonPlate, partId));

    const boot = new THREE.BoxGeometry(0.108, 0.072, 0.175);
    boot.translate(lx, 0.038, 0.032);
    parts.push(tagPartGeometry(boot, slateChassis, partId));

    const toeGuard = new THREE.BoxGeometry(0.098, 0.042, 0.05);
    toeGuard.translate(lx, 0.032, 0.11);
    parts.push(tagPartGeometry(toeGuard, hornSteel, partId));
  }

  const pelvis = new THREE.CylinderGeometry(0.148, 0.132, 0.11, 7);
  pelvis.scale(1.14, 1, 0.86);
  pelvis.translate(0, 0.40, 0);
  parts.push(tagPartGeometry(pelvis, crimsonDark, 0));

  const torsoCore = new THREE.CylinderGeometry(0.188, 0.138, 0.315, 7);
  torsoCore.scale(1.18, 1, 0.86);
  torsoCore.translate(0, 0.565, 0);
  parts.push(tagPartGeometry(torsoCore, slateChassis, 0));

  const chestVPlate = new THREE.BoxGeometry(0.32, 0.20, 0.19);
  chestVPlate.translate(0, 0.59, 0.02);
  parts.push(tagPartGeometry(chestVPlate, crimsonPlate, 0));

  const chestCore = new THREE.OctahedronGeometry(0.056, 0);
  chestCore.translate(0, 0.60, 0.125);
  parts.push(tagPartGeometry(chestCore, opticAmber, 0));

  const backpack = new THREE.BoxGeometry(0.22, 0.22, 0.11);
  backpack.translate(0, 0.59, -0.145);
  parts.push(tagPartGeometry(backpack, gunmetal, 0));

  for (const sideSign of [-1, 1]) {
    const finPauldron = new THREE.ConeGeometry(0.096, 0.21, 5);
    finPauldron.rotateZ(-sideSign * 0.65);
    finPauldron.translate(sideSign * 0.22, 0.70, 0.01);
    parts.push(tagPartGeometry(finPauldron, crimsonPlate, 0));

    const trimStrip = new THREE.BoxGeometry(0.08, 0.032, 0.12);
    trimStrip.rotateZ(-sideSign * 0.25);
    trimStrip.translate(sideSign * 0.20, 0.66, 0.02);
    parts.push(tagPartGeometry(trimStrip, hornSteel, 0));
  }

  // Rear armored hip tasset tail (partId 3)
  const hipCape = new THREE.BoxGeometry(0.20, 0.22, 0.038);
  hipCape.rotateX(-0.28);
  hipCape.translate(0, 0.42, -0.175);
  parts.push(tagPartGeometry(hipCape, crimsonDark, 3));

  const neck = new THREE.CylinderGeometry(0.082, 0.098, 0.08, 7);
  neck.translate(0, 0.745, 0.01);
  parts.push(tagPartGeometry(neck, gunmetal, 0));

  // Rounded helm tilted up slightly toward camera
  const helm = new THREE.SphereGeometry(0.15, 10, 8);
  helm.scale(1.04, 1.02, 1.08);
  helm.rotateX(-0.15);
  helm.translate(0, 0.875, 0.012);
  parts.push(tagPartGeometry(helm, slateChassis, 0));

  const helmFace = new THREE.BoxGeometry(0.22, 0.135, 0.085);
  helmFace.rotateX(-0.15);
  helmFace.translate(0, 0.865, 0.118);
  parts.push(tagPartGeometry(helmFace, crimsonPlate, 0));

  const optic = new THREE.BoxGeometry(0.215, 0.054, 0.055);
  optic.rotateX(-0.15);
  optic.translate(0, 0.892, 0.15);
  parts.push(tagPartGeometry(optic, opticAmber, 0));

  for (const sideSign of [-1, 1]) {
    const horn = new THREE.ConeGeometry(0.044, 0.24, 5);
    horn.rotateZ(-sideSign * 0.45);
    horn.rotateX(-0.24);
    horn.translate(sideSign * 0.155, 1.02, -0.01);
    parts.push(tagPartGeometry(horn, hornSteel, 0));
  }

  // Left arm + compact forearm buckler shield (partId 4)
  const lArm = new THREE.CylinderGeometry(0.048, 0.042, 0.22, 6);
  lArm.rotateX(-0.75);
  lArm.rotateZ(0.25);
  lArm.translate(-0.19, 0.58, 0.08);
  parts.push(tagPartGeometry(lArm, slateChassis, 4));

  const buckler = new THREE.BoxGeometry(0.055, 0.22, 0.18);
  buckler.rotateY(0.28);
  buckler.translate(-0.225, 0.56, 0.165);
  parts.push(tagPartGeometry(buckler, crimsonPlate, 4));

  const bucklerRim = new THREE.BoxGeometry(0.064, 0.12, 0.06);
  bucklerRim.rotateY(0.28);
  bucklerRim.translate(-0.23, 0.56, 0.185);
  parts.push(tagPartGeometry(bucklerRim, hornSteel, 4));

  // Right arm + pulse carbine (partId 5)
  const rArm = new THREE.CylinderGeometry(0.048, 0.042, 0.22, 6);
  rArm.rotateX(-0.85);
  rArm.rotateZ(-0.18);
  rArm.translate(0.19, 0.58, 0.09);
  parts.push(tagPartGeometry(rArm, slateChassis, 5));

  const enemyRifle = new THREE.BoxGeometry(0.068, 0.092, 0.42);
  enemyRifle.translate(0.195, 0.535, 0.25);
  parts.push(tagPartGeometry(enemyRifle, gunmetal, 5));

  const muzzleGlow = new THREE.BoxGeometry(0.052, 0.042, 0.09);
  muzzleGlow.translate(0.195, 0.545, 0.44);
  parts.push(tagPartGeometry(muzzleGlow, opticAmber, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

export function createEnemySoldierGeometry(): THREE.BufferGeometry {
  return createTacticalTrooperGeometry();
}

/**
 * Archetype 2 — Tactical Vanguard Breacher-Sergeant (facing +Z):
 * - Broad reinforced chest armor, heavy spiked shoulder pauldrons, flowing half-cape (partId 3)
 * - Crested Centurion helm with tall golden plume crest & glowing optic slit
 * - Tower riot-shield (partId 4) & crackling amber shock-baton (partId 5)
 */
export function createTacticalVanguardGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const crimsonPlate = 0xe82054;
  const indigoArmor = 0x45537c;
  const indigoDark = shadeHex(indigoArmor, 0.78);
  const silverSteel = 0xc8dbf2;
  const goldCrest = 0xffc636;
  const gunmetal = 0x526286;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.112;

    const thigh = new THREE.CylinderGeometry(0.068, 0.058, 0.175, 7);
    thigh.translate(lx, 0.30, 0);
    parts.push(tagPartGeometry(thigh, indigoArmor, partId));

    const shin = new THREE.BoxGeometry(0.116, 0.175, 0.125);
    shin.translate(lx, 0.138, 0.008);
    parts.push(tagPartGeometry(shin, crimsonPlate, partId));

    const kneeBoss = new THREE.BoxGeometry(0.105, 0.072, 0.065);
    kneeBoss.translate(lx, 0.225, 0.05);
    parts.push(tagPartGeometry(kneeBoss, silverSteel, partId));

    const boot = new THREE.BoxGeometry(0.124, 0.078, 0.19);
    boot.translate(lx, 0.04, 0.036);
    parts.push(tagPartGeometry(boot, indigoDark, partId));
  }

  const pelvis = new THREE.CylinderGeometry(0.16, 0.145, 0.115, 7);
  pelvis.scale(1.16, 1, 0.88);
  pelvis.translate(0, 0.405, 0);
  parts.push(tagPartGeometry(pelvis, indigoDark, 0));

  const torso = new THREE.CylinderGeometry(0.21, 0.155, 0.33, 7);
  torso.scale(1.18, 1, 0.90);
  torso.translate(0, 0.575, 0);
  parts.push(tagPartGeometry(torso, indigoArmor, 0));

  const cuirass = new THREE.BoxGeometry(0.35, 0.22, 0.21);
  cuirass.translate(0, 0.60, 0.024);
  parts.push(tagPartGeometry(cuirass, crimsonPlate, 0));

  const crestEmblem = new THREE.OctahedronGeometry(0.064, 0);
  crestEmblem.translate(0, 0.61, 0.14);
  parts.push(tagPartGeometry(crestEmblem, goldCrest, 0));

  for (const sideSign of [-1, 1]) {
    const heavyPauldron = new THREE.BoxGeometry(0.145, 0.15, 0.19);
    heavyPauldron.rotateZ(-sideSign * 0.34);
    heavyPauldron.translate(sideSign * 0.24, 0.70, 0.01);
    parts.push(tagPartGeometry(heavyPauldron, indigoArmor, 0));

    const spike = new THREE.ConeGeometry(0.042, 0.14, 5);
    spike.rotateZ(-sideSign * 0.45);
    spike.translate(sideSign * 0.275, 0.79, 0.01);
    parts.push(tagPartGeometry(spike, silverSteel, 0));
  }

  // Heroic crimson half-cape fluttering at back (partId 3)
  const cape = new THREE.BoxGeometry(0.30, 0.38, 0.042);
  cape.rotateX(-0.24);
  cape.translate(0, 0.49, -0.19);
  parts.push(tagPartGeometry(cape, crimsonPlate, 3));

  const capeTrim = new THREE.BoxGeometry(0.31, 0.055, 0.048);
  capeTrim.rotateX(-0.24);
  capeTrim.translate(0, 0.32, -0.23);
  parts.push(tagPartGeometry(capeTrim, goldCrest, 3));

  const helm = new THREE.SphereGeometry(0.155, 10, 8);
  helm.scale(1.04, 1.04, 1.08);
  helm.rotateX(-0.14);
  helm.translate(0, 0.89, 0.012);
  parts.push(tagPartGeometry(helm, indigoArmor, 0));

  const faceMask = new THREE.BoxGeometry(0.22, 0.13, 0.088);
  faceMask.rotateX(-0.14);
  faceMask.translate(0, 0.875, 0.125);
  parts.push(tagPartGeometry(faceMask, silverSteel, 0));

  const visorSlit = new THREE.BoxGeometry(0.225, 0.052, 0.058);
  visorSlit.rotateX(-0.14);
  visorSlit.translate(0, 0.905, 0.152);
  parts.push(tagPartGeometry(visorSlit, goldCrest, 0));

  // Tall Centurion Crest Plume!
  const crestHolder = new THREE.BoxGeometry(0.055, 0.08, 0.24);
  crestHolder.translate(0, 1.03, -0.01);
  parts.push(tagPartGeometry(crestHolder, silverSteel, 0));

  const crestPlume = new THREE.BoxGeometry(0.068, 0.12, 0.28);
  crestPlume.translate(0, 1.09, -0.025);
  parts.push(tagPartGeometry(crestPlume, goldCrest, 0));

  // Left arm + Tower Riot-Shield (partId 4)
  const lArm = new THREE.CylinderGeometry(0.05, 0.045, 0.21, 6);
  lArm.rotateX(-0.78);
  lArm.translate(-0.20, 0.58, 0.08);
  parts.push(tagPartGeometry(lArm, indigoArmor, 4));

  const towerShield = new THREE.BoxGeometry(0.23, 0.34, 0.055);
  towerShield.rotateY(-0.22);
  towerShield.translate(-0.215, 0.56, 0.205);
  parts.push(tagPartGeometry(towerShield, indigoArmor, 4));

  const shieldStripe = new THREE.BoxGeometry(0.11, 0.30, 0.062);
  shieldStripe.rotateY(-0.22);
  shieldStripe.translate(-0.215, 0.56, 0.21);
  parts.push(tagPartGeometry(shieldStripe, crimsonPlate, 4));

  const shieldSlot = new THREE.BoxGeometry(0.16, 0.052, 0.068);
  shieldSlot.rotateY(-0.22);
  shieldSlot.translate(-0.215, 0.65, 0.214);
  parts.push(tagPartGeometry(shieldSlot, goldCrest, 4));

  // Right arm + Shock Baton (partId 5)
  const rArm = new THREE.CylinderGeometry(0.05, 0.045, 0.21, 6);
  rArm.rotateX(-0.88);
  rArm.translate(0.21, 0.58, 0.085);
  parts.push(tagPartGeometry(rArm, indigoArmor, 5));

  const batonShaft = new THREE.CylinderGeometry(0.032, 0.028, 0.38, 7);
  batonShaft.rotateX(0.95);
  batonShaft.translate(0.23, 0.58, 0.24);
  parts.push(tagPartGeometry(batonShaft, gunmetal, 5));

  const batonHead = new THREE.OctahedronGeometry(0.068, 0);
  batonHead.translate(0.23, 0.68, 0.39);
  parts.push(tagPartGeometry(batonHead, goldCrest, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Horned Ironclad Syndicate Enforcer (Heavy Armored Elite, facing +Z toward player):
 * - Hulking obsidian-violet & royal-crimson heavy mecha plate (`0x261d3a` + `0xd41c54`) — zero olive-green!
 * - Spiked titanium shoulder pauldrons, molten-amber chest reactor core, horned siege battle-helm,
 *   and twin-barrel heavy autocannon!
 */
export function createHeavyEnemyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const obsidianViolet = 0x261d3a;
  const crimsonHeavy = 0xd41c54;
  const titaniumTrim = 0x9eb4cc;
  const reactorAmber = 0xffaa24;
  const obsidian = 0x131722;
  const gunmetal = 0x3d4b5e;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.138;

    const thigh = new THREE.BoxGeometry(0.155, 0.19, 0.165);
    thigh.translate(lx, 0.31, 0);
    parts.push(tagPartGeometry(thigh, obsidianViolet, partId));

    const kneeSpike = new THREE.ConeGeometry(0.068, 0.13, 4);
    kneeSpike.rotateX(Math.PI / 2);
    kneeSpike.translate(lx, 0.215, 0.105);
    parts.push(tagPartGeometry(kneeSpike, crimsonHeavy, partId));

    const shin = new THREE.CylinderGeometry(0.084, 0.074, 0.18, 6);
    shin.translate(lx, 0.13, 0);
    parts.push(tagPartGeometry(shin, crimsonHeavy, partId));

    const boot = new THREE.BoxGeometry(0.15, 0.088, 0.21);
    boot.translate(lx, 0.045, 0.04);
    parts.push(tagPartGeometry(boot, obsidian, partId));
  }

  const pelvis = new THREE.CylinderGeometry(0.205, 0.185, 0.13, 6);
  pelvis.scale(1.18, 1, 0.88);
  pelvis.translate(0, 0.41, 0);
  parts.push(tagPartGeometry(pelvis, obsidian, 0));

  const torso = new THREE.CylinderGeometry(0.265, 0.195, 0.38, 6);
  torso.scale(1.26, 1, 0.94);
  torso.translate(0, 0.59, 0);
  parts.push(tagPartGeometry(torso, obsidianViolet, 0));

  const chestArmor = new THREE.BoxGeometry(0.42, 0.27, 0.23);
  chestArmor.translate(0, 0.605, 0.048);
  parts.push(tagPartGeometry(chestArmor, crimsonHeavy, 0));

  const chestReactor = new THREE.CylinderGeometry(0.075, 0.075, 0.05, 6);
  chestReactor.rotateX(Math.PI / 2);
  chestReactor.translate(0, 0.615, 0.168);
  parts.push(tagPartGeometry(chestReactor, reactorAmber, 0));

  for (const sideSign of [-1, 1]) {
    const pauldron = new THREE.BoxGeometry(0.22, 0.16, 0.24);
    pauldron.rotateZ(-sideSign * 0.22);
    pauldron.translate(sideSign * 0.315, 0.705, 0.02);
    parts.push(tagPartGeometry(pauldron, obsidianViolet, 0));

    const spike = new THREE.ConeGeometry(0.058, 0.19, 5);
    spike.rotateZ(-sideSign * 0.38);
    spike.translate(sideSign * 0.355, 0.835, 0.02);
    parts.push(tagPartGeometry(spike, titaniumTrim, 0));
  }

  const collar = new THREE.CylinderGeometry(0.18, 0.21, 0.095, 6);
  collar.translate(0, 0.79, 0.02);
  parts.push(tagPartGeometry(collar, gunmetal, 0));

  const helm = new THREE.CylinderGeometry(0.165, 0.195, 0.22, 6);
  helm.scale(1.08, 1.0, 1.12);
  helm.translate(0, 0.905, 0.025);
  parts.push(tagPartGeometry(helm, crimsonHeavy, 0));

  const visor = new THREE.BoxGeometry(0.26, 0.062, 0.06);
  visor.translate(0, 0.90, 0.19);
  parts.push(tagPartGeometry(visor, reactorAmber, 0));

  for (const sideSign of [-1, 1]) {
    const horn = new THREE.ConeGeometry(0.055, 0.27, 5);
    horn.rotateZ(-sideSign * 0.48);
    horn.rotateX(-0.18);
    horn.translate(sideSign * 0.195, 1.055, 0.0);
    parts.push(tagPartGeometry(horn, titaniumTrim, 0));

    const arm = new THREE.BoxGeometry(0.13, 0.26, 0.13);
    arm.rotateX(-0.92);
    arm.rotateZ(-sideSign * 0.22);
    arm.translate(sideSign * 0.25, 0.56, 0.16);
    parts.push(tagPartGeometry(arm, obsidianViolet, 4));
  }

  const cannonBody = new THREE.BoxGeometry(0.17, 0.14, 0.52);
  cannonBody.translate(0, 0.50, 0.34);
  parts.push(tagPartGeometry(cannonBody, gunmetal, 4));

  for (const bx of [-0.042, 0.042]) {
    const barrel = new THREE.CylinderGeometry(0.026, 0.026, 0.28, 6);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(bx, 0.51, 0.65);
    parts.push(tagPartGeometry(barrel, reactorAmber, 4));
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

export function createWeaponPickupGroup(
  tier: WeaponTierId,
  skinTheme: SkinThemeId = 'TACTICAL'
): THREE.Group {
  return createShowcaseWeaponGroup(tier, skinTheme).root;
}

/**
 * Pink Magical Squad Girl (Unicorn Skin Player Squad, facing -Z):
 * - Vibrant Bubblegum & Hot-Pink outfit (`0xff3d9a` bodice + `0xff8fd4` puff sleeves + pearl-white collar)
 * - Flared pleated Rose-Pink battle skirt (`partId = 3` gentle march sway!) with golden starlight hem
 * - Pearl-white & pink knee-high boots (`partId = 1, 2`)
 * - Bubblegum-Pink Helmet with cute unicorn ears, golden tiara crest, pastel sparkle visor,
 *   and twin sunny-blonde ponytails tied with hot-pink bows!
 */
export function createPinkGirlSoldierGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const hotPinkOutfit = 0xff3399;
  const sakuraPink = 0xff8ad4;
  const deepRose = 0xd91670;
  const pearlWhite = 0xfff5fb;
  const blushTights = 0xffcbe6;
  const tiaraGold = 0xffcf38;
  const blondeHair = 0xffd25a;
  const sparkleVisor = 0x72f8e8;
  const warmSkin = 0xffd4b8;

  // --- LEGS & PEARL-PINK KNEE BOOTS (partId 1 = Left, partId 2 = Right) ---
  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.102;

    const thigh = new THREE.CylinderGeometry(0.052, 0.048, 0.17, 7);
    thigh.translate(lx, 0.295, -0.008);
    parts.push(tagPartGeometry(thigh, blushTights, partId));

    const bootShaft = new THREE.CylinderGeometry(0.056, 0.048, 0.165, 7);
    bootShaft.translate(lx * 1.02, 0.14, 0.002);
    parts.push(tagPartGeometry(bootShaft, pearlWhite, partId));

    const bootCuff = new THREE.CylinderGeometry(0.062, 0.058, 0.042, 7);
    bootCuff.translate(lx * 1.02, 0.215, 0.002);
    parts.push(tagPartGeometry(bootCuff, hotPinkOutfit, partId));

    const bootFoot = new THREE.BoxGeometry(0.104, 0.072, 0.168);
    bootFoot.translate(lx * 1.02, 0.04, -0.024);
    parts.push(tagPartGeometry(bootFoot, deepRose, partId));
  }

  // --- FLARED PLEATED PINK BATTLE SKIRT + BACK WAIST BOW (partId 3 for march sway!) ---
  const skirt = new THREE.CylinderGeometry(0.125, 0.238, 0.175, 8);
  skirt.scale(1.08, 1.0, 0.96);
  skirt.translate(0, 0.405, 0.005);
  parts.push(tagPartGeometry(skirt, hotPinkOutfit, 3));

  const skirtHem = new THREE.CylinderGeometry(0.228, 0.246, 0.032, 8);
  skirtHem.scale(1.08, 1.0, 0.96);
  skirtHem.translate(0, 0.328, 0.005);
  parts.push(tagPartGeometry(skirtHem, pearlWhite, 3));

  for (const sideSign of [-1, 1]) {
    const waistBowLoop = new THREE.BoxGeometry(0.095, 0.068, 0.042);
    waistBowLoop.rotateZ(sideSign * 0.28);
    waistBowLoop.translate(sideSign * 0.058, 0.465, 0.135);
    parts.push(tagPartGeometry(waistBowLoop, sakuraPink, 3));
  }

  // --- PINK OUTFIT BODICE, PEARL COLLAR & PUFF SLEEVES (partId 0) ---
  const waistBelt = new THREE.CylinderGeometry(0.132, 0.138, 0.052, 8);
  waistBelt.translate(0, 0.478, 0);
  parts.push(tagPartGeometry(waistBelt, tiaraGold, 0));

  const bodice = new THREE.CylinderGeometry(0.162, 0.128, 0.24, 8);
  bodice.scale(1.08, 1.0, 0.88);
  bodice.translate(0, 0.595, 0);
  parts.push(tagPartGeometry(bodice, hotPinkOutfit, 0));

  const sailorCollar = new THREE.BoxGeometry(0.28, 0.055, 0.20);
  sailorCollar.translate(0, 0.695, 0.005);
  parts.push(tagPartGeometry(sailorCollar, pearlWhite, 0));

  const frontHeartBrooch = new THREE.OctahedronGeometry(0.052, 0);
  frontHeartBrooch.translate(0, 0.615, -0.118);
  parts.push(tagPartGeometry(frontHeartBrooch, tiaraGold, 0));

  for (const sideSign of [-1, 1]) {
    const puffShoulder = new THREE.DodecahedronGeometry(0.088, 0);
    puffShoulder.translate(sideSign * 0.188, 0.675, -0.005);
    parts.push(tagPartGeometry(puffShoulder, sakuraPink, 0));
  }

  // --- GIRL HEAD, BUBBLEGUM-PINK HELMET, CUTE EARS & TWIN PONYTAILS (partId 0) ---
  const neck = new THREE.CylinderGeometry(0.068, 0.078, 0.075, 7);
  neck.translate(0, 0.742, -0.005);
  parts.push(tagPartGeometry(neck, warmSkin, 0));

  const faceChin = new THREE.CylinderGeometry(0.115, 0.098, 0.13, 8);
  faceChin.translate(0, 0.825, -0.02);
  parts.push(tagPartGeometry(faceChin, warmSkin, 0));

  const pinkHelm = new THREE.CylinderGeometry(0.145, 0.176, 0.19, 8);
  pinkHelm.scale(1.04, 1.0, 1.08);
  pinkHelm.translate(0, 0.885, 0.0);
  parts.push(tagPartGeometry(pinkHelm, hotPinkOutfit, 0));

  const helmCrown = new THREE.CylinderGeometry(0.086, 0.145, 0.072, 8);
  helmCrown.scale(1.04, 1.0, 1.08);
  helmCrown.translate(0, 1.005, 0.0);
  parts.push(tagPartGeometry(helmCrown, sakuraPink, 0));

  const helmPearlBand = new THREE.BoxGeometry(0.28, 0.036, 0.25);
  helmPearlBand.translate(0, 0.935, -0.01);
  parts.push(tagPartGeometry(helmPearlBand, pearlWhite, 0));

  const visor = new THREE.BoxGeometry(0.245, 0.064, 0.105);
  visor.translate(0, 0.868, -0.132);
  parts.push(tagPartGeometry(visor, sparkleVisor, 0));

  const tiaraGem = new THREE.ConeGeometry(0.048, 0.085, 5);
  tiaraGem.translate(0, 1.045, -0.09);
  parts.push(tagPartGeometry(tiaraGem, tiaraGold, 0));

  // Cute Pink Helmet Ears + Twin Flowing Ponytails with Hot-Pink Hair Bows!
  for (const sideSign of [-1, 1]) {
    const helmEar = new THREE.ConeGeometry(0.052, 0.125, 4);
    helmEar.rotateZ(-sideSign * 0.24);
    helmEar.translate(sideSign * 0.125, 1.065, -0.01);
    parts.push(tagPartGeometry(helmEar, pearlWhite, 0));

    const hairBow = new THREE.BoxGeometry(0.078, 0.068, 0.052);
    hairBow.rotateZ(sideSign * 0.35);
    hairBow.translate(sideSign * 0.148, 0.845, 0.135);
    parts.push(tagPartGeometry(hairBow, deepRose, 0));

    const ponytailUpper = new THREE.ConeGeometry(0.056, 0.24, 6);
    ponytailUpper.rotateX(Math.PI - 0.36);
    ponytailUpper.rotateZ(sideSign * 0.16);
    ponytailUpper.translate(sideSign * 0.155, 0.745, 0.185);
    parts.push(tagPartGeometry(ponytailUpper, blondeHair, 0));
  }

  // --- TWO-HANDED WAND/HORN ARMS IN PINK SLEEVES & PEARL GLOVES (partId 4) ---
  const rUpperArm = new THREE.BoxGeometry(0.086, 0.17, 0.086);
  rUpperArm.rotateZ(0.32);
  rUpperArm.rotateX(0.48);
  rUpperArm.translate(0.21, 0.61, -0.05);
  parts.push(tagPartGeometry(rUpperArm, hotPinkOutfit, 4));

  const rForearm = new THREE.BoxGeometry(0.080, 0.18, 0.080);
  rForearm.rotateX(1.28);
  rForearm.rotateY(-0.08);
  rForearm.translate(0.255, 0.555, -0.165);
  parts.push(tagPartGeometry(rForearm, sakuraPink, 4));

  const rGlove = new THREE.BoxGeometry(0.088, 0.085, 0.088);
  rGlove.translate(0.255, 0.55, -0.245);
  parts.push(tagPartGeometry(rGlove, pearlWhite, 4));

  const lUpperArm = new THREE.BoxGeometry(0.084, 0.18, 0.084);
  lUpperArm.rotateX(0.82);
  lUpperArm.rotateZ(-0.55);
  lUpperArm.translate(-0.14, 0.60, -0.095);
  parts.push(tagPartGeometry(lUpperArm, hotPinkOutfit, 4));

  const lForearm = new THREE.BoxGeometry(0.078, 0.225, 0.078);
  lForearm.rotateX(1.38);
  lForearm.rotateZ(-0.95);
  lForearm.translate(0.075, 0.56, -0.285);
  parts.push(tagPartGeometry(lForearm, sakuraPink, 4));

  const lGlove = new THREE.BoxGeometry(0.086, 0.084, 0.086);
  lGlove.translate(0.235, 0.56, -0.405);
  parts.push(tagPartGeometry(lGlove, pearlWhite, 4));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Rival Boy Trooper in Blue & Green Outfit (Unicorn Skin Standard Enemy, facing +Z):
 * - Royal-Blue & Emerald-Green sporty varsity jacket/jersey, cargo shorts & sneakers
 *   (shader alternates Blue-dominant vs Green-dominant outfits across instances so both colors fill every wave!)
 * - Stylized boy face + sporty blue/green cap/helmet with forward brim & yellow goggles!
 */
/**
 * Archetype 0 (Unicorn) — Hooded Street Sprinter with Backwards Snapback & Blaster (facing +Z):
 * - Tilted spherical face (-0.22 rad) with clear sclera/pupils, brows & backwards cap so camera reads eyes clearly
 * - Hoodie drawstring tail (partId 3), sweatband arm (partId 4), & orange dart-blaster (partId 5)
 */
export function createBoyRunnerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const royalBlue = 0x1b6eff;
  const navyShorts = 0x1244b8;
  const kellyGreen = 0x1de874;
  const sneakerWhite = 0xf5f9ff;
  const boySkin = 0xffcba6;
  const boyHair = 0x4d301d;
  const blasterOrange = 0xff8c1a;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.098;

    const shortLeg = new THREE.CylinderGeometry(0.062, 0.056, 0.14, 7);
    shortLeg.translate(lx, 0.32, 0);
    parts.push(tagPartGeometry(shortLeg, navyShorts, partId));

    const calf = new THREE.CylinderGeometry(0.046, 0.040, 0.155, 7);
    calf.translate(lx, 0.16, 0.004);
    parts.push(tagPartGeometry(calf, boySkin, partId));

    const sneaker = new THREE.BoxGeometry(0.104, 0.070, 0.172);
    sneaker.translate(lx, 0.042, 0.032);
    parts.push(tagPartGeometry(sneaker, sneakerWhite, partId));

    const sole = new THREE.BoxGeometry(0.108, 0.024, 0.176);
    sole.translate(lx, 0.014, 0.032);
    parts.push(tagPartGeometry(sole, kellyGreen, partId));
  }

  const shortsHip = new THREE.CylinderGeometry(0.136, 0.128, 0.105, 8);
  shortsHip.scale(1.12, 1, 0.88);
  shortsHip.translate(0, 0.40, 0);
  parts.push(tagPartGeometry(shortsHip, navyShorts, 0));

  const hoodieBody = new THREE.CylinderGeometry(0.165, 0.136, 0.30, 8);
  hoodieBody.scale(1.12, 1, 0.90);
  hoodieBody.translate(0, 0.56, 0);
  parts.push(tagPartGeometry(hoodieBody, royalBlue, 0));

  const chestStripe = new THREE.BoxGeometry(0.28, 0.11, 0.195);
  chestStripe.translate(0, 0.585, 0.015);
  parts.push(tagPartGeometry(chestStripe, kellyGreen, 0));

  const backpack = new THREE.BoxGeometry(0.21, 0.22, 0.115);
  backpack.translate(0, 0.585, -0.145);
  parts.push(tagPartGeometry(backpack, navyShorts, 0));

  const hoodCollar = new THREE.CylinderGeometry(0.13, 0.145, 0.075, 8);
  hoodCollar.translate(0, 0.72, -0.025);
  parts.push(tagPartGeometry(hoodCollar, kellyGreen, 0));

  // Fluttering gym sash / hoodie strings tail (partId 3)
  const runnerSash = new THREE.BoxGeometry(0.11, 0.22, 0.034);
  runnerSash.rotateX(-0.36);
  runnerSash.translate(0, 0.49, -0.195);
  parts.push(tagPartGeometry(runnerSash, kellyGreen, 3));

  // Tilted spherical cartoon head looking slightly up toward overhead camera
  const head = new THREE.SphereGeometry(0.145, 10, 8);
  head.scale(1.06, 0.98, 1.04);
  head.rotateX(-0.22);
  head.translate(0, 0.845, 0.02);
  parts.push(tagPartGeometry(head, boySkin, 0));

  for (const sideSign of [-1, 1]) {
    const sclera = new THREE.BoxGeometry(0.044, 0.046, 0.026);
    sclera.rotateX(-0.22);
    sclera.translate(sideSign * 0.052, 0.86, 0.142);
    parts.push(tagPartGeometry(sclera, sneakerWhite, 0));

    const pupil = new THREE.BoxGeometry(0.024, 0.030, 0.022);
    pupil.rotateX(-0.22);
    pupil.translate(sideSign * 0.052, 0.862, 0.153);
    parts.push(tagPartGeometry(pupil, 0x101c30, 0));

    const brow = new THREE.BoxGeometry(0.050, 0.018, 0.026);
    brow.rotateZ(sideSign * -0.14);
    brow.rotateX(-0.22);
    brow.translate(sideSign * 0.052, 0.896, 0.144);
    parts.push(tagPartGeometry(brow, boyHair, 0));
  }

  const nose = new THREE.BoxGeometry(0.034, 0.024, 0.032);
  nose.rotateX(-0.22);
  nose.translate(0, 0.825, 0.156);
  parts.push(tagPartGeometry(nose, shadeHex(boySkin, 0.90), 0));

  const frontBangs = new THREE.BoxGeometry(0.21, 0.068, 0.085);
  frontBangs.rotateX(-0.22);
  frontBangs.translate(0, 0.935, 0.092);
  parts.push(tagPartGeometry(frontBangs, boyHair, 0));

  // Backwards snapback cap so brim NEVER hides his eyes
  const capDome = new THREE.SphereGeometry(0.146, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.56);
  capDome.rotateX(0.14);
  capDome.translate(0, 0.895, -0.005);
  parts.push(tagPartGeometry(capDome, royalBlue, 0));

  const backBrim = new THREE.BoxGeometry(0.22, 0.030, 0.155);
  backBrim.rotateX(0.16);
  backBrim.translate(0, 0.915, -0.155);
  parts.push(tagPartGeometry(backBrim, kellyGreen, 0));

  // Left arm + neon wrist sweatband (partId 4)
  const lArm = new THREE.CylinderGeometry(0.044, 0.038, 0.21, 6);
  lArm.rotateX(-0.62);
  lArm.rotateZ(0.26);
  lArm.translate(-0.185, 0.58, 0.06);
  parts.push(tagPartGeometry(lArm, royalBlue, 4));

  const sweatBand = new THREE.CylinderGeometry(0.044, 0.044, 0.065, 6);
  sweatBand.rotateX(-0.62);
  sweatBand.rotateZ(0.26);
  sweatBand.translate(-0.205, 0.515, 0.115);
  parts.push(tagPartGeometry(sweatBand, kellyGreen, 4));

  // Right arm + compact orange dart-blaster (partId 5)
  const rArm = new THREE.CylinderGeometry(0.044, 0.038, 0.21, 6);
  rArm.rotateX(-0.78);
  rArm.rotateZ(-0.20);
  rArm.translate(0.185, 0.58, 0.075);
  parts.push(tagPartGeometry(rArm, royalBlue, 5));

  const dartGun = new THREE.BoxGeometry(0.068, 0.092, 0.30);
  dartGun.translate(0.195, 0.525, 0.22);
  parts.push(tagPartGeometry(dartGun, blasterOrange, 5));

  const dartBarrel = new THREE.CylinderGeometry(0.028, 0.028, 0.09, 7);
  dartBarrel.rotateX(Math.PI / 2);
  dartBarrel.translate(0.195, 0.54, 0.38);
  parts.push(tagPartGeometry(dartBarrel, sneakerWhite, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Archetype 1 (Unicorn) — Varsity Baseball-Bat Brawler (facing +Z):
 * - Tilted spherical face with expressive cartoon eyes & brow; raised cap with yellow goggles above brim
 * - Varsity jersey, striped athletic calf socks, park buckler shield (partId 4) & baseball bat (partId 5)
 */
export function createBoyBrawlerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const royalBlue = 0x1a6dff;
  const navyShorts = 0x1244b8;
  const kellyGreen = 0x1de874;
  const sneakerWhite = 0xf5f9ff;
  const boySkin = 0xffcba6;
  const boyHair = 0x4a2f1d;
  const goggleGold = 0xffe047;
  const batWood = 0xe8a45c;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.104;

    const shortLeg = new THREE.BoxGeometry(0.118, 0.145, 0.128);
    shortLeg.translate(lx, 0.315, 0);
    parts.push(tagPartGeometry(shortLeg, navyShorts, partId));

    const calf = new THREE.CylinderGeometry(0.050, 0.044, 0.11, 7);
    calf.translate(lx, 0.195, 0.004);
    parts.push(tagPartGeometry(calf, boySkin, partId));

    const tubeSock = new THREE.CylinderGeometry(0.052, 0.046, 0.09, 7);
    tubeSock.translate(lx, 0.11, 0.004);
    parts.push(tagPartGeometry(tubeSock, sneakerWhite, partId));

    const sneaker = new THREE.BoxGeometry(0.112, 0.076, 0.178);
    sneaker.translate(lx, 0.042, 0.032);
    parts.push(tagPartGeometry(sneaker, sneakerWhite, partId));

    const sole = new THREE.BoxGeometry(0.116, 0.025, 0.182);
    sole.translate(lx, 0.015, 0.032);
    parts.push(tagPartGeometry(sole, kellyGreen, partId));
  }

  const shortsHip = new THREE.CylinderGeometry(0.148, 0.138, 0.11, 8);
  shortsHip.scale(1.12, 1, 0.88);
  shortsHip.translate(0, 0.40, 0);
  parts.push(tagPartGeometry(shortsHip, navyShorts, 0));

  const jerseyBody = new THREE.CylinderGeometry(0.182, 0.145, 0.315, 8);
  jerseyBody.scale(1.14, 1, 0.90);
  jerseyBody.translate(0, 0.565, 0);
  parts.push(tagPartGeometry(jerseyBody, royalBlue, 0));

  const greenChestVest = new THREE.BoxGeometry(0.305, 0.155, 0.195);
  greenChestVest.translate(0, 0.60, 0.016);
  parts.push(tagPartGeometry(greenChestVest, kellyGreen, 0));

  const collarStripe = new THREE.BoxGeometry(0.22, 0.044, 0.195);
  collarStripe.translate(0, 0.70, 0.01);
  parts.push(tagPartGeometry(collarStripe, sneakerWhite, 0));

  const varsityStar = new THREE.OctahedronGeometry(0.050, 0);
  varsityStar.translate(0, 0.60, 0.125);
  parts.push(tagPartGeometry(varsityStar, goggleGold, 0));

  for (const sideSign of [-1, 1]) {
    const sleeveCap = new THREE.BoxGeometry(0.115, 0.11, 0.135);
    sleeveCap.rotateZ(-sideSign * 0.22);
    sleeveCap.translate(sideSign * 0.195, 0.665, 0.01);
    parts.push(tagPartGeometry(sleeveCap, kellyGreen, 0));
  }

  // Varsity hip scarf flutter (partId 3)
  const hipScarf = new THREE.BoxGeometry(0.18, 0.20, 0.036);
  hipScarf.rotateX(-0.30);
  hipScarf.translate(0, 0.45, -0.185);
  parts.push(tagPartGeometry(hipScarf, kellyGreen, 3));

  // Tilted spherical cartoon head so eyes gleam cleanly at overhead camera angle
  const boyHead = new THREE.SphereGeometry(0.148, 10, 8);
  boyHead.scale(1.06, 0.98, 1.04);
  boyHead.rotateX(-0.22);
  boyHead.translate(0, 0.855, 0.018);
  parts.push(tagPartGeometry(boyHead, boySkin, 0));

  const sideburns = new THREE.BoxGeometry(0.24, 0.09, 0.13);
  sideburns.rotateX(-0.22);
  sideburns.translate(0, 0.88, -0.025);
  parts.push(tagPartGeometry(sideburns, boyHair, 0));

  for (const sideSign of [-1, 1]) {
    const sclera = new THREE.BoxGeometry(0.044, 0.046, 0.026);
    sclera.rotateX(-0.22);
    sclera.translate(sideSign * 0.052, 0.868, 0.145);
    parts.push(tagPartGeometry(sclera, sneakerWhite, 0));

    const eye = new THREE.BoxGeometry(0.025, 0.030, 0.024);
    eye.rotateX(-0.22);
    eye.translate(sideSign * 0.052, 0.868, 0.156);
    parts.push(tagPartGeometry(eye, 0x101c30, 0));

    const brow = new THREE.BoxGeometry(0.052, 0.018, 0.025);
    brow.rotateZ(sideSign * -0.16);
    brow.rotateX(-0.22);
    brow.translate(sideSign * 0.052, 0.904, 0.145);
    parts.push(tagPartGeometry(brow, boyHair, 0));
  }

  // Raised cap tilted backwards + yellow sports goggles resting high above forehead
  const capHelmet = new THREE.SphereGeometry(0.146, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.56);
  capHelmet.rotateX(-0.34);
  capHelmet.translate(0, 0.925, 0.004);
  parts.push(tagPartGeometry(capHelmet, royalBlue, 0));

  const capBrim = new THREE.BoxGeometry(0.22, 0.028, 0.125);
  capBrim.rotateX(-0.36);
  capBrim.translate(0, 0.962, 0.105);
  parts.push(tagPartGeometry(capBrim, kellyGreen, 0));

  const sportGoggles = new THREE.BoxGeometry(0.225, 0.052, 0.068);
  sportGoggles.rotateX(-0.24);
  sportGoggles.translate(0, 0.985, 0.11);
  parts.push(tagPartGeometry(sportGoggles, goggleGold, 0));

  // Left arm + Buckler Shield (partId 4)
  const lArm = new THREE.CylinderGeometry(0.046, 0.040, 0.21, 6);
  lArm.rotateX(-0.75);
  lArm.rotateZ(0.24);
  lArm.translate(-0.188, 0.58, 0.075);
  parts.push(tagPartGeometry(lArm, royalBlue, 4));

  const parkShield = new THREE.CylinderGeometry(0.135, 0.135, 0.042, 8);
  parkShield.rotateX(Math.PI / 2);
  parkShield.rotateY(-0.30);
  parkShield.translate(-0.215, 0.56, 0.165);
  parts.push(tagPartGeometry(parkShield, navyShorts, 4));

  const shieldHub = new THREE.OctahedronGeometry(0.045, 0);
  shieldHub.translate(-0.225, 0.56, 0.188);
  parts.push(tagPartGeometry(shieldHub, goggleGold, 4));

  // Right arm + Baseball Bat (partId 5)
  const rArm = new THREE.CylinderGeometry(0.046, 0.040, 0.21, 6);
  rArm.rotateX(-0.82);
  rArm.rotateZ(-0.20);
  rArm.translate(0.188, 0.58, 0.085);
  parts.push(tagPartGeometry(rArm, royalBlue, 5));

  const batGrip = new THREE.CylinderGeometry(0.022, 0.026, 0.15, 7);
  batGrip.rotateX(0.92);
  batGrip.translate(0.21, 0.54, 0.185);
  parts.push(tagPartGeometry(batGrip, 0xe8245a, 5));

  const batBarrel = new THREE.CylinderGeometry(0.048, 0.025, 0.34, 8);
  batBarrel.rotateX(0.92);
  batBarrel.translate(0.21, 0.65, 0.34);
  parts.push(tagPartGeometry(batBarrel, batWood, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

export function createBoyEnemySoldierGeometry(): THREE.BufferGeometry {
  return createBoyBrawlerGeometry();
}

/**
 * Archetype 2 (Unicorn) — Team Captain with Crown Visor, Pennant Cape & Toy Power-Sword (facing +Z):
 * - Broad varsity shoulder pads, chest star crest, fluttering cape & back pennant flag (partId 3)
 * - Star-crest shield (partId 4) & glowing cyan power-sword (partId 5)
 */
export function createBoyCaptainGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const royalBlue = 0x1a6dff;
  const navyShorts = 0x103da6;
  const kellyGreen = 0x1de874;
  const sneakerWhite = 0xf5f9ff;
  const boySkin = 0xffcba6;
  const boyHair = 0x4d301d;
  const goldTrim = 0xffe047;
  const swordCyan = 0x34f2ff;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.11;

    const thigh = new THREE.BoxGeometry(0.124, 0.155, 0.132);
    thigh.translate(lx, 0.31, 0);
    parts.push(tagPartGeometry(thigh, navyShorts, partId));

    const shinGuard = new THREE.CylinderGeometry(0.060, 0.048, 0.165, 7);
    shinGuard.translate(lx, 0.14, 0.006);
    parts.push(tagPartGeometry(shinGuard, royalBlue, partId));

    const kneeBuckle = new THREE.BoxGeometry(0.095, 0.055, 0.06);
    kneeBuckle.translate(lx, 0.215, 0.048);
    parts.push(tagPartGeometry(kneeBuckle, goldTrim, partId));

    const sneaker = new THREE.BoxGeometry(0.122, 0.078, 0.188);
    sneaker.translate(lx, 0.042, 0.036);
    parts.push(tagPartGeometry(sneaker, sneakerWhite, partId));
  }

  const hip = new THREE.CylinderGeometry(0.156, 0.145, 0.115, 8);
  hip.scale(1.14, 1, 0.88);
  hip.translate(0, 0.405, 0);
  parts.push(tagPartGeometry(hip, navyShorts, 0));

  const torso = new THREE.CylinderGeometry(0.205, 0.152, 0.33, 8);
  torso.scale(1.16, 1, 0.90);
  torso.translate(0, 0.575, 0);
  parts.push(tagPartGeometry(torso, royalBlue, 0));

  const chestPad = new THREE.BoxGeometry(0.34, 0.20, 0.205);
  chestPad.translate(0, 0.60, 0.02);
  parts.push(tagPartGeometry(chestPad, kellyGreen, 0));

  const chestStar = new THREE.OctahedronGeometry(0.066, 0);
  chestStar.translate(0, 0.61, 0.135);
  parts.push(tagPartGeometry(chestStar, goldTrim, 0));

  for (const sideSign of [-1, 1]) {
    const pad = new THREE.BoxGeometry(0.14, 0.135, 0.185);
    pad.rotateZ(-sideSign * 0.28);
    pad.translate(sideSign * 0.23, 0.70, 0.01);
    parts.push(tagPartGeometry(pad, kellyGreen, 0));

    const padTrim = new THREE.BoxGeometry(0.145, 0.04, 0.19);
    padTrim.rotateZ(-sideSign * 0.28);
    padTrim.translate(sideSign * 0.235, 0.755, 0.01);
    parts.push(tagPartGeometry(padTrim, goldTrim, 0));
  }

  // Hero Cape + Back Pennant Banner Pole (partId 3)
  const cape = new THREE.BoxGeometry(0.30, 0.37, 0.042);
  cape.rotateX(-0.24);
  cape.translate(0, 0.49, -0.19);
  parts.push(tagPartGeometry(cape, kellyGreen, 3));

  const pole = new THREE.CylinderGeometry(0.018, 0.018, 0.58, 6);
  pole.rotateX(-0.18);
  pole.translate(-0.11, 0.88, -0.19);
  parts.push(tagPartGeometry(pole, goldTrim, 3));

  const pennant = new THREE.ConeGeometry(0.11, 0.28, 4);
  pennant.rotateZ(Math.PI / 2);
  pennant.translate(-0.24, 1.08, -0.22);
  parts.push(tagPartGeometry(pennant, royalBlue, 3));

  // Tilted spherical cartoon head + spiky hair + golden crown headband
  const head = new THREE.SphereGeometry(0.152, 10, 8);
  head.scale(1.06, 0.98, 1.04);
  head.rotateX(-0.20);
  head.translate(0, 0.88, 0.016);
  parts.push(tagPartGeometry(head, boySkin, 0));

  for (const sideSign of [-1, 1]) {
    const sclera = new THREE.BoxGeometry(0.045, 0.046, 0.026);
    sclera.rotateX(-0.20);
    sclera.translate(sideSign * 0.054, 0.892, 0.148);
    parts.push(tagPartGeometry(sclera, sneakerWhite, 0));

    const eye = new THREE.BoxGeometry(0.026, 0.032, 0.024);
    eye.rotateX(-0.20);
    eye.translate(sideSign * 0.054, 0.892, 0.158);
    parts.push(tagPartGeometry(eye, 0x101c30, 0));

    const brow = new THREE.BoxGeometry(0.055, 0.020, 0.026);
    brow.rotateZ(sideSign * -0.22);
    brow.rotateX(-0.20);
    brow.translate(sideSign * 0.054, 0.928, 0.146);
    parts.push(tagPartGeometry(brow, boyHair, 0));
  }

  for (const sx of [-0.08, 0, 0.08]) {
    const spike = new THREE.ConeGeometry(0.055, 0.14, 5);
    spike.rotateX(-0.22);
    spike.translate(sx, 1.04, 0.02);
    parts.push(tagPartGeometry(spike, boyHair, 0));
  }

  const crownBand = new THREE.CylinderGeometry(0.162, 0.156, 0.068, 8);
  crownBand.rotateX(-0.20);
  crownBand.translate(0, 0.975, 0.014);
  parts.push(tagPartGeometry(crownBand, goldTrim, 0));

  // Left arm + Team Captain Star-Crest Shield (partId 4)
  const lArm = new THREE.CylinderGeometry(0.048, 0.042, 0.21, 6);
  lArm.rotateX(-0.78);
  lArm.translate(-0.205, 0.58, 0.08);
  parts.push(tagPartGeometry(lArm, royalBlue, 4));

  const shieldDisc = new THREE.CylinderGeometry(0.175, 0.175, 0.048, 8);
  shieldDisc.rotateX(Math.PI / 2);
  shieldDisc.rotateY(-0.24);
  shieldDisc.translate(-0.225, 0.56, 0.195);
  parts.push(tagPartGeometry(shieldDisc, royalBlue, 4));

  const shieldRim = new THREE.CylinderGeometry(0.125, 0.125, 0.054, 8);
  shieldRim.rotateX(Math.PI / 2);
  shieldRim.rotateY(-0.24);
  shieldRim.translate(-0.225, 0.56, 0.20);
  parts.push(tagPartGeometry(shieldRim, goldTrim, 4));

  // Right arm + Toy Power-Sword (partId 5)
  const rArm = new THREE.CylinderGeometry(0.048, 0.042, 0.21, 6);
  rArm.rotateX(-0.85);
  rArm.translate(0.21, 0.58, 0.085);
  parts.push(tagPartGeometry(rArm, royalBlue, 5));

  const crossguard = new THREE.BoxGeometry(0.145, 0.046, 0.046);
  crossguard.translate(0.22, 0.54, 0.195);
  parts.push(tagPartGeometry(crossguard, goldTrim, 5));

  const swordBlade = new THREE.BoxGeometry(0.052, 0.036, 0.42);
  swordBlade.rotateX(-0.24);
  swordBlade.translate(0.22, 0.60, 0.39);
  parts.push(tagPartGeometry(swordBlade, swordCyan, 5));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Heavy Varsity Boy Captain in Emerald-Green & Royal-Blue Sports Armor (Unicorn Skin Heavy Enemy, facing +Z):
 */
export function createHeavyBoyEnemyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const emeraldPad = 0x16cc64;
  const cobaltBlue = 0x1966f0;
  const darkNavy = 0x10348c;
  const whiteTrim = 0xf2f8ff;
  const boySkin = 0xffcba6;
  const sportGold = 0xffcf38;
  const blasterOrange = 0xff851b;

  for (const [sideSign, partId] of [
    [-1, 1],
    [1, 2],
  ] as const) {
    const lx = sideSign * 0.136;

    const thigh = new THREE.BoxGeometry(0.15, 0.185, 0.16);
    thigh.translate(lx, 0.31, 0);
    parts.push(tagPartGeometry(thigh, darkNavy, partId));

    const shinGuard = new THREE.CylinderGeometry(0.082, 0.072, 0.18, 7);
    shinGuard.translate(lx, 0.135, 0.008);
    parts.push(tagPartGeometry(shinGuard, emeraldPad, partId));

    const sneaker = new THREE.BoxGeometry(0.148, 0.086, 0.205);
    sneaker.translate(lx, 0.044, 0.04);
    parts.push(tagPartGeometry(sneaker, whiteTrim, partId));
  }

  const pelvis = new THREE.CylinderGeometry(0.20, 0.18, 0.13, 7);
  pelvis.scale(1.16, 1, 0.88);
  pelvis.translate(0, 0.41, 0);
  parts.push(tagPartGeometry(pelvis, cobaltBlue, 0));

  const jerseyTorso = new THREE.CylinderGeometry(0.255, 0.19, 0.37, 7);
  jerseyTorso.scale(1.22, 1, 0.92);
  jerseyTorso.translate(0, 0.59, 0);
  parts.push(tagPartGeometry(jerseyTorso, cobaltBlue, 0));

  const varsityChestPad = new THREE.BoxGeometry(0.41, 0.26, 0.22);
  varsityChestPad.translate(0, 0.605, 0.045);
  parts.push(tagPartGeometry(varsityChestPad, emeraldPad, 0));

  const chestStarBadge = new THREE.CylinderGeometry(0.072, 0.072, 0.048, 6);
  chestStarBadge.rotateX(Math.PI / 2);
  chestStarBadge.translate(0, 0.615, 0.162);
  parts.push(tagPartGeometry(chestStarBadge, sportGold, 0));

  for (const sideSign of [-1, 1]) {
    const shoulderPad = new THREE.BoxGeometry(0.21, 0.15, 0.23);
    shoulderPad.rotateZ(-sideSign * 0.18);
    shoulderPad.translate(sideSign * 0.305, 0.705, 0.02);
    parts.push(tagPartGeometry(shoulderPad, emeraldPad, 0));

    const stripe = new THREE.BoxGeometry(0.215, 0.04, 0.235);
    stripe.rotateZ(-sideSign * 0.18);
    stripe.translate(sideSign * 0.31, 0.775, 0.02);
    parts.push(tagPartGeometry(stripe, whiteTrim, 0));

    const arm = new THREE.BoxGeometry(0.125, 0.25, 0.125);
    arm.rotateX(-0.92);
    arm.rotateZ(-sideSign * 0.22);
    arm.translate(sideSign * 0.245, 0.56, 0.16);
    parts.push(tagPartGeometry(arm, cobaltBlue, 4));
  }

  const head = new THREE.CylinderGeometry(0.145, 0.135, 0.19, 8);
  head.translate(0, 0.865, 0.03);
  parts.push(tagPartGeometry(head, boySkin, 0));

  const skateHelm = new THREE.CylinderGeometry(0.168, 0.196, 0.18, 8);
  skateHelm.scale(1.06, 1.0, 1.10);
  skateHelm.translate(0, 0.945, 0.025);
  parts.push(tagPartGeometry(skateHelm, emeraldPad, 0));

  const helmStripe = new THREE.BoxGeometry(0.10, 0.06, 0.38);
  helmStripe.translate(0, 1.03, 0.03);
  parts.push(tagPartGeometry(helmStripe, cobaltBlue, 0));

  const helmBrim = new THREE.BoxGeometry(0.28, 0.04, 0.17);
  helmBrim.translate(0, 0.915, 0.175);
  parts.push(tagPartGeometry(helmBrim, cobaltBlue, 0));

  const goggles = new THREE.BoxGeometry(0.26, 0.058, 0.06);
  goggles.translate(0, 0.87, 0.175);
  parts.push(tagPartGeometry(goggles, sportGold, 0));

  // Twin-Tank Blue & Green Mega Soaker Cannon
  const soakerBody = new THREE.BoxGeometry(0.18, 0.14, 0.46);
  soakerBody.translate(0, 0.50, 0.33);
  parts.push(tagPartGeometry(soakerBody, cobaltBlue, 4));

  const waterTank = new THREE.CylinderGeometry(0.085, 0.085, 0.28, 8);
  waterTank.rotateX(Math.PI / 2);
  waterTank.translate(0, 0.61, 0.32);
  parts.push(tagPartGeometry(waterTank, emeraldPad, 4));

  for (const bx of [-0.045, 0.045]) {
    const nozzle = new THREE.CylinderGeometry(0.032, 0.032, 0.22, 7);
    nozzle.rotateX(Math.PI / 2);
    nozzle.translate(bx, 0.51, 0.62);
    parts.push(tagPartGeometry(nozzle, blasterOrange, 4));
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged, 'aPartId');
  return merged;
}

/**
 * Attaches a smooth front-to-tail `aAlpha` attribute to projectile geometries so tips blaze bright
 * at 100% opacity while long tails feather smoothly to transparent (`0.0`) in single-pass WebGL!
 */
function attachProjectileAlphaFade(
  geo: THREE.BufferGeometry,
  noseZ: number,
  tailZ: number
): void {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const alphas = new Float32Array(posAttr.count);
  const span = Math.max(0.01, tailZ - noseZ);
  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    // t = 0 at leading nose (-Z), t = 1 at trailing tail (+Z)
    const t = Math.max(0, Math.min(1, (z - noseZ) / span));
    // Smooth concave ramp: blazing solid nose/core feathering smoothly to alpha=0 tail!
    alphas[i] = Math.pow(1 - t, 1.55);
  }
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
}

function setUniformVertexRgb(
  geo: THREE.BufferGeometry,
  r: number,
  g: number,
  b: number
): void {
  const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
  const arr = colAttr.array as Float32Array;
  for (let k = 0; k < arr.length; k += 3) {
    arr[k] = r;
    arr[k + 1] = g;
    arr[k + 2] = b;
  }
}

/**
 * Girls vs. Boys Unicorn Lv1 Projectile:
 * Sleek elongated (~2.32m) starlight dart with 4-point swept nose flare and luminous golden-white
 * core tapering smoothly to an alpha=0 tail (tinted per-tier via AdditiveBlending instanceColor).
 */
export function createMagicStarBoltGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const noseZ = -1.36;
  const tailZ = 0.96;

  // Outer luminous starlight energy wake tapering cleanly to tail (+Z)
  const outerWake = new THREE.ConeGeometry(0.068, 1.92, 6, 4, true);
  outerWake.rotateX(Math.PI / 2);
  outerWake.scale(1.0, 0.58, 1.0);
  const outerTagged = tagPartGeometry(outerWake, 0xffffff, 0);
  setUniformVertexRgb(outerTagged, 0.86, 0.82, 0.88);
  parts.push(outerTagged);

  // Blazing golden-white inner starlight core needle
  const coreNeedle = new THREE.ConeGeometry(0.030, 1.72, 5, 3, true);
  coreNeedle.rotateX(Math.PI / 2);
  coreNeedle.translate(0, 0, -0.22);
  const coreTagged = tagPartGeometry(coreNeedle, 0xffffff, 0);
  setUniformVertexRgb(coreTagged, 1.88, 1.74, 1.46);
  parts.push(coreTagged);

  // Swept 4-point starlight cross-flare blades nestled behind nose
  const flareH = new THREE.ConeGeometry(0.115, 0.56, 4, 1, false);
  flareH.rotateY(Math.PI / 4);
  flareH.rotateX(Math.PI / 2);
  flareH.scale(1.05, 0.16, 1.0);
  flareH.translate(0, 0, -0.74);
  const flareHTagged = tagPartGeometry(flareH, 0xffffff, 0);
  setUniformVertexRgb(flareHTagged, 1.62, 1.48, 1.24);
  parts.push(flareHTagged);

  const flareV = new THREE.ConeGeometry(0.095, 0.50, 4, 1, false);
  flareV.rotateY(Math.PI / 4);
  flareV.rotateX(Math.PI / 2);
  flareV.scale(0.18, 1.0, 1.0);
  flareV.translate(0, 0, -0.76);
  const flareVTagged = tagPartGeometry(flareV, 0xffffff, 0);
  setUniformVertexRgb(flareVTagged, 1.62, 1.48, 1.24);
  parts.push(flareVTagged);

  // Razor crystalline leading spearhead tip (-Z)
  const tip = new THREE.ConeGeometry(0.062, 0.40, 4, 1, true);
  tip.rotateY(Math.PI / 4);
  tip.rotateX(-Math.PI / 2);
  tip.scale(1.05, 0.58, 1.0);
  tip.translate(0, 0, -1.16);
  const tipTagged = tagPartGeometry(tip, 0xffffff, 0);
  setUniformVertexRgb(tipTagged, 2.15, 2.04, 1.88);
  parts.push(tipTagged);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  merged.deleteAttribute('aPartId');
  attachProjectileAlphaFade(merged, noseZ, tailZ);
  return merged;
}

/**
 * Girls vs. Boys Unicorn Lv2–Lv5 Projectile:
 * Sleek elongated (~2.72m) swept star-lance with twin crescent wing-streamers and razor crystal nose
 * tapering smoothly to an alpha=0 tail (scaled & tinted per-tier including Lv4 rainbow & Lv5 1.65x star-wave).
 */
export function createUnicornArrowheadGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const noseZ = -1.56;
  const tailZ = 1.16;

  // Outer luminous swept energy lance wake
  const outerWake = new THREE.ConeGeometry(0.108, 2.16, 4, 4, true);
  outerWake.rotateY(Math.PI / 4);
  outerWake.rotateX(Math.PI / 2);
  outerWake.scale(1.12, 0.34, 1.0);
  outerWake.translate(0, 0, 0.08);
  const outerTagged = tagPartGeometry(outerWake, 0xffffff, 0);
  setUniformVertexRgb(outerTagged, 0.84, 0.84, 0.84);
  parts.push(outerTagged);

  // Twin sleek swept starlight crescent wing-streamers
  for (const sideSign of [-1, 1]) {
    const wing = new THREE.ConeGeometry(0.052, 1.32, 4, 3, true);
    wing.rotateY(Math.PI / 4);
    wing.rotateX(Math.PI / 2);
    wing.scale(0.88, 0.24, 1.0);
    wing.rotateY(-sideSign * 0.10);
    wing.translate(sideSign * 0.115, 0.005, -0.26);
    const wingTagged = tagPartGeometry(wing, 0xffffff, 0);
    setUniformVertexRgb(wingTagged, 0.96, 0.92, 0.98);
    parts.push(wingTagged);
  }

  // Blazing inner starlight laser spine
  const innerSpine = new THREE.ConeGeometry(0.042, 2.18, 5, 4, true);
  innerSpine.rotateX(Math.PI / 2);
  innerSpine.scale(1.0, 0.62, 1.0);
  innerSpine.translate(0, 0, -0.17);
  const spineTagged = tagPartGeometry(innerSpine, 0xffffff, 0);
  setUniformVertexRgb(spineTagged, 1.82, 1.78, 1.74);
  parts.push(spineTagged);

  // Razor diamond star-spearhead nose (-Z)
  const arrowNose = new THREE.ConeGeometry(0.105, 0.56, 4, 1, true);
  arrowNose.rotateY(Math.PI / 4);
  arrowNose.rotateX(-Math.PI / 2);
  arrowNose.scale(1.12, 0.36, 1.0);
  arrowNose.translate(0, 0, -1.28);
  const noseTagged = tagPartGeometry(arrowNose, 0xffffff, 0);
  setUniformVertexRgb(noseTagged, 2.18, 2.12, 2.04);
  parts.push(noseTagged);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  merged.deleteAttribute('aPartId');
  attachProjectileAlphaFade(merged, noseZ, tailZ);
  return merged;
}

/**
 * Tactical Skin Lv1 Projectile:
 * Razor-sharp elongated (~2.34m) electric energy tracer dart with incandescent white core and
 * smooth alpha=0 tail feathering (tinted per-tier via AdditiveBlending instanceColor).
 */
export function createTracerBoltGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const noseZ = -1.36;
  const tailZ = 0.98;

  // Sleek outer luminous plasma wake tapering to tail (+Z)
  const outerWake = new THREE.ConeGeometry(0.066, 1.94, 6, 4, true);
  outerWake.rotateX(Math.PI / 2);
  outerWake.scale(1.0, 0.56, 1.0);
  outerWake.translate(0, 0, 0.01);
  const outerTagged = tagPartGeometry(outerWake, 0xffffff, 0);
  setUniformVertexRgb(outerTagged, 0.84, 0.84, 0.84);
  parts.push(outerTagged);

  // Razor white-hot inner laser needle
  const coreTail = new THREE.ConeGeometry(0.030, 1.74, 5, 3, true);
  coreTail.rotateX(Math.PI / 2);
  coreTail.translate(0, 0, -0.21);
  const coreTagged = tagPartGeometry(coreTail, 0xffffff, 0);
  setUniformVertexRgb(coreTagged, 1.82, 1.82, 1.82);
  parts.push(coreTagged);

  // Crisp pure-white leading spearhead tip (-Z)
  const head = new THREE.ConeGeometry(0.064, 0.40, 6, 1, true);
  head.rotateX(-Math.PI / 2);
  head.scale(1.0, 0.56, 1.0);
  head.translate(0, 0, -1.16);
  const headTagged = tagPartGeometry(head, 0xffffff, 0);
  setUniformVertexRgb(headTagged, 2.15, 2.15, 2.15);
  parts.push(headTagged);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  merged.deleteAttribute('aPartId');
  attachProjectileAlphaFade(merged, noseZ, tailZ);
  return merged;
}

/**
 * Tactical Skin Lv2–Lv5 Projectile:
 * Razor-sharp elongated (~2.74m) swept plasma energy dart with twin slim delta fins and white-hot
 * laser spine tapering smoothly to an alpha=0 tail (scales cleanly across Lv2..Lv5 including 1.65x Lv5 pierce crescent).
 */
export function createTacticalArrowheadGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const noseZ = -1.58;
  const tailZ = 1.16;

  // Sleek outer swept plasma diamond wake
  const wingCone = new THREE.ConeGeometry(0.106, 2.18, 4, 4, true);
  wingCone.rotateY(Math.PI / 4);
  wingCone.rotateX(Math.PI / 2);
  wingCone.scale(1.10, 0.32, 1.0);
  wingCone.translate(0, 0, 0.07);
  const wingTagged = tagPartGeometry(wingCone, 0xffffff, 0);
  setUniformVertexRgb(wingTagged, 0.84, 0.84, 0.84);
  parts.push(wingTagged);

  // Twin narrow swept delta wing-fins
  for (const sideSign of [-1, 1]) {
    const fin = new THREE.ConeGeometry(0.048, 1.24, 4, 3, true);
    fin.rotateY(Math.PI / 4);
    fin.rotateX(Math.PI / 2);
    fin.scale(0.84, 0.24, 1.0);
    fin.rotateY(-sideSign * 0.09);
    fin.translate(sideSign * 0.112, 0, -0.32);
    const finTagged = tagPartGeometry(fin, 0xffffff, 0);
    setUniformVertexRgb(finTagged, 0.94, 0.94, 0.94);
    parts.push(finTagged);
  }

  // Blazing white-hot inner laser core needle
  const innerCore = new THREE.ConeGeometry(0.040, 2.22, 5, 4, true);
  innerCore.rotateX(Math.PI / 2);
  innerCore.scale(1.0, 0.58, 1.0);
  innerCore.translate(0, 0, -0.17);
  const coreTagged = tagPartGeometry(innerCore, 0xffffff, 0);
  setUniformVertexRgb(coreTagged, 1.85, 1.85, 1.85);
  parts.push(coreTagged);

  // Razor pure-white spearhead nose (-Z)
  const tip = new THREE.ConeGeometry(0.104, 0.56, 4, 1, true);
  tip.rotateY(Math.PI / 4);
  tip.rotateX(-Math.PI / 2);
  tip.scale(1.10, 0.34, 1.0);
  tip.translate(0, 0, -1.30);
  const tipTagged = tagPartGeometry(tip, 0xffffff, 0);
  setUniformVertexRgb(tipTagged, 2.20, 2.20, 2.20);
  parts.push(tipTagged);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  merged.deleteAttribute('aPartId');
  attachProjectileAlphaFade(merged, noseZ, tailZ);
  return merged;
}

/**
 * Stylized 3D Popping Tire Debris Geometry (dark rubber torus tread + brushed titanium wheel hub)
 * launched in gravity arcs whenever a tire/barricade pedestal is destroyed!
 */
export function createPoppingTireGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const rubberTread = new THREE.TorusGeometry(0.36, 0.16, 7, 12);
  parts.push(tagPartGeometry(rubberTread, 0x1e2632, 0));

  const rim = new THREE.CylinderGeometry(0.22, 0.22, 0.18, 8);
  rim.rotateX(Math.PI / 2);
  parts.push(tagPartGeometry(rim, 0x8ea6c2, 0));

  const hubCap = new THREE.CylinderGeometry(0.09, 0.09, 0.22, 6);
  hubCap.rotateX(Math.PI / 2);
  parts.push(tagPartGeometry(hubCap, 0xffb830, 0));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged);
  merged.deleteAttribute('aPartId');
  return merged;
}

/**
 * Crisp Chunky Spinning 3D Gold Coin Geometry for magnetized coins arcing into the HUD counter.
 */
export function createSpinningCoinGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const disc = new THREE.CylinderGeometry(0.27, 0.27, 0.085, 12);
  disc.rotateX(Math.PI / 2);
  parts.push(tagPartGeometry(disc, 0xffca28, 0));

  const rim = new THREE.TorusGeometry(0.25, 0.044, 6, 12);
  parts.push(tagPartGeometry(rim, 0xfff199, 0));

  const centerStar = new THREE.OctahedronGeometry(0.115, 0);
  centerStar.scale(1.0, 1.0, 0.55);
  parts.push(tagPartGeometry(centerStar, 0x28f8dc, 0));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged);
  merged.deleteAttribute('aPartId');
  return merged;
}

/**
 * Faceted Octagonal Gold Tech Credit Bullion with glowing teal/gold core chevron!
 */
export function createGoldCoinPickupGroup(): THREE.Group {
  const group = new THREE.Group();

  const goldFaceMat = new THREE.MeshStandardMaterial({
    color: 0xffc928,
    emissive: 0x7a4e00,
    roughness: 0.24,
    metalness: 0.42,
  });
  const tealCoreMat = new THREE.MeshBasicMaterial({
    color: 0x28f8dc,
  });
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x0d121a,
    side: THREE.BackSide,
  });

  const octGeo = new THREE.CylinderGeometry(0.60, 0.60, 0.22, 8);
  octGeo.rotateX(Math.PI / 2);
  group.add(new THREE.Mesh(octGeo, goldFaceMat));

  const outlineGeo = new THREE.CylinderGeometry(0.66, 0.66, 0.28, 8);
  outlineGeo.rotateX(Math.PI / 2);
  group.add(new THREE.Mesh(outlineGeo, outlineMat));

  const innerHex = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 6);
  innerHex.rotateX(Math.PI / 2);
  group.add(new THREE.Mesh(innerHex, tealCoreMat));

  return group;
}

/**
 * Faceted Vanguard Stealth-Helm +1 Recruit Token atop Reinforcement Ordnance Pods!
 */
export function createRecruitPickupGroup(): THREE.Group {
  const group = new THREE.Group();

  const helmMat = new THREE.MeshStandardMaterial({
    color: 0x244266,
    emissive: 0x0b223d,
    roughness: 0.28,
    metalness: 0.36,
  });
  const crestMat = new THREE.MeshStandardMaterial({
    color: 0x7ea2c7,
    roughness: 0.28,
    metalness: 0.42,
  });
  const visorMat = new THREE.MeshBasicMaterial({ color: 0x28f8dc });
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x090e16,
    side: THREE.BackSide,
  });

  const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.46, 0.44, 6), helmMat);
  shell.position.y = 0.08;
  group.add(shell);

  const shellOutline = new THREE.Mesh(
    new THREE.CylinderGeometry(0.41, 0.51, 0.50, 6),
    outlineMat
  );
  shellOutline.position.y = 0.08;
  group.add(shellOutline);

  const crest = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 0.52), crestMat);
  crest.position.set(0, 0.34, 0);
  group.add(crest);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.14, 0.22), visorMat);
  visor.position.set(0, 0.08, 0.32);
  group.add(visor);

  return group;
}

/**
 * Pink Helmet + Cute Unicorn Ears & Tiara +1 Girl Recruit Token (Unicorn Skin)!
 */
export function createPinkGirlRecruitPickupGroup(): THREE.Group {
  const group = new THREE.Group();

  const pinkHelmMat = new THREE.MeshStandardMaterial({
    color: 0xff3399,
    emissive: 0x6b0b3b,
    roughness: 0.26,
    metalness: 0.22,
  });
  const pearlMat = new THREE.MeshStandardMaterial({
    color: 0xfff5fb,
    roughness: 0.24,
    metalness: 0.2,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xffcf38,
    emissive: 0x5c3c00,
    roughness: 0.25,
    metalness: 0.48,
  });
  const visorMat = new THREE.MeshBasicMaterial({ color: 0x72f8e8 });
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x1c0614,
    side: THREE.BackSide,
  });

  const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.46, 0.44, 8), pinkHelmMat);
  shell.position.y = 0.08;
  group.add(shell);

  const shellOutline = new THREE.Mesh(
    new THREE.CylinderGeometry(0.41, 0.51, 0.50, 8),
    outlineMat
  );
  shellOutline.position.y = 0.08;
  group.add(shellOutline);

  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.28, 4), pearlMat);
    ear.rotation.z = -s * 0.22;
    ear.position.set(s * 0.26, 0.40, 0);
    group.add(ear);
  }

  const tiara = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.24, 5), goldMat);
  tiara.position.set(0, 0.42, 0.16);
  group.add(tiara);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.14, 0.22), visorMat);
  visor.position.set(0, 0.08, 0.32);
  group.add(visor);

  return group;
}

export function createPadlockMesh(): THREE.Group {
  const group = new THREE.Group();

  const casingMat = new THREE.MeshStandardMaterial({
    color: 0xffa428,
    metalness: 0.45,
    roughness: 0.28,
  });
  const gunmetalMat = new THREE.MeshStandardMaterial({
    color: 0x283649,
    metalness: 0.48,
    roughness: 0.32,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xd6e8f8,
    metalness: 0.50,
    roughness: 0.2,
  });
  const ledMat = new THREE.MeshBasicMaterial({
    color: 0xff2858,
  });

  const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.54, 0.26), gunmetalMat);
  const facePlate = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.42, 0.28), casingMat);
  group.add(bumper, facePlate);

  const shackle = new THREE.Mesh(
    new THREE.TorusGeometry(0.2, 0.062, 8, 12, Math.PI),
    chromeMat
  );
  shackle.position.set(0, 0.26, 0);
  group.add(shackle);

  const led = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 0), ledMat);
  led.position.set(0, 0.11, 0.16);
  group.add(led);

  return group;
}

/**
 * High-contrast hazard-red & amber explosive fuel barrel planted inside waves & Split Causeway lanes:
 * - Sits cleanly at ground `y = 0` (`height = 1.18m`, `radius = 0.48m`) with chunky steel guard rims
 * - Bright warning yellow hazard band + 4 raised diamond warning plates so players spot and shoot it fast!
 */
export function createWaveExplosiveBarrelGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const dangerRed = 0xf6264a;
  const darkRed = 0xb81634;
  const rimSteel = 0x2a364c;
  const silverCap = 0xd2e4f8;
  const hazardYellow = 0xffc828;

  const core = new THREE.CylinderGeometry(0.45, 0.46, 1.14, 12);
  core.translate(0, 0.57, 0);
  parts.push(tagPartGeometry(core, dangerRed, 0));

  for (const [ry, rad, h, col] of [
    [0.08, 0.485, 0.14, rimSteel],
    [0.37, 0.482, 0.08, darkRed],
    [0.57, 0.478, 0.22, hazardYellow],
    [0.77, 0.482, 0.08, darkRed],
    [1.06, 0.485, 0.14, rimSteel],
  ] as const) {
    const ring = new THREE.CylinderGeometry(rad, rad, h, 12);
    ring.translate(0, ry, 0);
    parts.push(tagPartGeometry(ring, col, 0));
  }

  for (const ang of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const badge = new THREE.OctahedronGeometry(0.165, 0);
    badge.scale(1.0, 1.0, 0.34);
    badge.rotateY(ang);
    badge.translate(Math.sin(ang) * 0.45, 0.57, Math.cos(ang) * 0.45);
    parts.push(tagPartGeometry(badge, hazardYellow, 0));
  }

  const topLid = new THREE.CylinderGeometry(0.41, 0.41, 0.04, 12);
  topLid.translate(0, 1.14, 0);
  parts.push(tagPartGeometry(topLid, darkRed, 0));

  const valveCap = new THREE.CylinderGeometry(0.11, 0.11, 0.09, 8);
  valveCap.translate(0.16, 1.18, 0.12);
  parts.push(tagPartGeometry(valveCap, silverCap, 0));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  attachWeldedOutlineNormals(merged);
  return merged;
}
