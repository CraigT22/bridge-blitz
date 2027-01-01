import * as THREE from 'three';
import type { BulletPool, ParticlePool, RagdollPool } from '../core/ObjectPool';
import type { EnemyArchetypeId, SkinThemeId, WeaponTierId } from '../core/types';
import {
  COMMANDO_MODEL_SCALE,
  MAX_VISUAL_SOLDIERS,
  MAX_WEAPON_OVERCHARGE,
} from '../math/weaponMath';
import {
  createBoyCaptainGeometry,
  createBoyEnemySoldierGeometry,
  createBoyRunnerGeometry,
  createEnemySoldierGeometry,
  createHeavyBoyEnemyGeometry,
  createHeavyEnemyGeometry,
  createMagicStarBoltGeometry,
  createPinkGirlSoldierGeometry,
  createPlayerSoldierGeometry,
  createTacticalArrowheadGeometry,
  createTacticalScoutGeometry,
  createTacticalVanguardGeometry,
  createTracerBoltGeometry,
  createUnicornArrowheadGeometry,
  createWaveExplosiveBarrelGeometry,
} from './ProceduralGeometries';
import {
  createEquippedWeaponGeometry,
  EQUIPPED_GUN_PIVOT_X,
  EQUIPPED_GUN_PIVOT_Y,
} from './WeaponRigFactory';

const MAX_ENEMY_INSTANCES = 2600;
const MAX_ENEMY_PER_ARCHETYPE = 1200;
const MAX_HEAVY_ENEMY_INSTANCES = 360;
const MAX_WAVE_BARRELS = 36;
const MAX_RAGDOLL_INSTANCES = 96;
const MAX_SHADOW_DISCS =
  MAX_VISUAL_SOLDIERS + MAX_ENEMY_INSTANCES + MAX_HEAVY_ENEMY_INSTANCES + MAX_WAVE_BARRELS;

const ENEMY_MODEL_SCALE = 1.62;
const HEAVY_ENEMY_SCALE = 2.10;

// Module-scoped reusable scratch primitives — strictly zero per-frame allocations!
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _color = new THREE.Color();
const _colorAlt = new THREE.Color();

// Pre-allocated saturated weapon tier projectile colors (zero per-frame allocations)
const TAC_LV1_COLOR = new THREE.Color(0x2ef8ff);
const TAC_LV2_COLOR = new THREE.Color(0x28b8ff);
const TAC_LV3_COLOR = new THREE.Color(0xffb830);
const TAC_LV4_COLOR = new THREE.Color(0xff4838);
const TAC_LV5_COLOR = new THREE.Color(0x5affff);

const UNI_LV1_COLOR = new THREE.Color(0xff5cd6);
const UNI_LV2_COLOR = new THREE.Color(0xd25cff);
const UNI_LV3_GOLD = new THREE.Color(0xffd84a);
const UNI_LV3_ROSE = new THREE.Color(0xff72be);
const UNI_LV5_MAGENTA = new THREE.Color(0xf438ff);
const UNI_LV5_GOLD = new THREE.Color(0xffd84a);

// Pre-allocated Overcharge MK-II / MK-III / MK-IV spear colors (zero per-frame allocations)
const TAC_OC2_CYAN_GOLD = new THREE.Color(0x7cf8ff);
const TAC_OC2_GOLD = new THREE.Color(0xffe066);
const UNI_OC2_ROSE = new THREE.Color(0xff7ed4);
const UNI_OC2_GOLD = new THREE.Color(0xffe27a);
const OC3_SOLAR_GOLD = new THREE.Color(0xffd23a);
const OC3_MOLTEN_CORE = new THREE.Color(0xfff4a8);
const OC4_PRISM_GOLD = new THREE.Color(0xffe666);

export const VOLLEY_DIM_START_EMITTERS = 18;
export const VOLLEY_DIM_MAX_EMITTERS = 40;
export const VOLLEY_MIN_INTENSITY = 0.44;
export const VOLLEY_MIN_WIDTH_SCALE = 0.62;

export interface VolleyVisualFactors {
  intensity: number;
  widthScale: number;
}

function computeVolleyFadeT(activeEmitterCount: number): number {
  if (
    typeof activeEmitterCount !== 'number' ||
    Number.isNaN(activeEmitterCount) ||
    activeEmitterCount <= VOLLEY_DIM_START_EMITTERS
  ) {
    return 0;
  }
  if (activeEmitterCount >= VOLLEY_DIM_MAX_EMITTERS) {
    return 1;
  }
  const u =
    (activeEmitterCount - VOLLEY_DIM_START_EMITTERS) /
    (VOLLEY_DIM_MAX_EMITTERS - VOLLEY_DIM_START_EMITTERS);
  const smooth = u * u * (3 - 2 * u);
  return 0.35 * u + 0.65 * smooth;
}

/**
 * Monotonic non-increasing visual attenuation for dense squads (> 18 visual emitters):
 * - `<= 18` emitters (and `NaN` / negative): `{ intensity: 1.0, widthScale: 1.0 }`
 * - `18 < emitters < 40`: smooth strictly-decreasing blend `0.35*u + 0.65*smoothstep(u)`
 * - `>= 40` emitters (and `+Infinity` / huge values): `{ intensity: 0.44, widthScale: 0.62 }`
 */
export function computeVolleyVisualFactors(activeEmitterCount: number): VolleyVisualFactors {
  const t = computeVolleyFadeT(activeEmitterCount);
  return {
    intensity: (1.0 - t) + VOLLEY_MIN_INTENSITY * t,
    widthScale: (1.0 - t) + VOLLEY_MIN_WIDTH_SCALE * t,
  };
}

function createContactShadowTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([6, 9, 14, 210]);
    const tex = new THREE.DataTexture(data, 1, 1);
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 3, 32, 32, 30);
  grad.addColorStop(0, 'rgba(6, 9, 14, 0.82)');
  grad.addColorStop(0.55, 'rgba(6, 9, 14, 0.42)');
  grad.addColorStop(1, 'rgba(6, 9, 14, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

interface CommandoUniforms {
  uStrideTime: { value: number };
  uStrideAmp: { value: number };
  uRecoilKick: { value: number };
  uLegStrafeYaw?: { value: number };
  uUnicornSkin?: { value: number };
  uGoldGlow?: { value: number };
}

function buildCommandoStrideSnippet(
  enablePerInstanceStride: boolean,
  enableSplitBodyStrafe: boolean,
  enableEnemyArmSwing = false
): string {
  const ampExpr = enablePerInstanceStride ? '(uStrideAmp * aStrideScale)' : 'uStrideAmp';
  const strafeBlock = enableSplitBodyStrafe
    ? /* glsl */ `
    if (abs(uLegStrafeYaw) > 0.002 && aPartId > 0.5 && aPartId < 3.5) {
      float legYaw = aPartId < 2.5 ? uLegStrafeYaw : uLegStrafeYaw * 0.45;
      float cy = cos(legYaw);
      float sy = sin(legYaw);
      float rx = transformed.x * cy + transformed.z * sy;
      float rz = -transformed.x * sy + transformed.z * cy;
      transformed.x = rx;
      transformed.z = rz;
    }
    `
    : '';
  const armBlock = enableEnemyArmSwing
    ? /* glsl */ `
    } else if (aPartId > 3.5 && aPartId < 4.5) {
      limbAngle = -strideVal * 0.65;
      pivotY = 0.66;
    } else if (aPartId > 4.5) {
      limbAngle = strideVal * 0.72;
      pivotY = 0.66;
    `
    : /* glsl */ `
    } else if (aPartId > 3.5) {
      limbAngle = uRecoilKick * 0.08;
      pivotY = 0.58;
      transformed.z += uRecoilKick * 0.055;
      transformed.y += uRecoilKick * 0.015;
    `;
  const phaseExpr = enablePerInstanceStride
    ? 'aStridePhase'
    : 'uStrideTime + float(gl_InstanceID) * 0.92';
  return /* glsl */ `
  {
    float phase = ${phaseExpr};
    float sRaw = sin(phase);
    float effStrideAmp = ${ampExpr};
    float strideVal = sRaw * effStrideAmp;
    float limbAngle = 0.0;
    float bootLift = 0.0;
    float pivotY = 0.38;
    if (aPartId > 0.5 && aPartId < 1.5) {
      limbAngle = strideVal;
      bootLift = max(0.0, sRaw) * effStrideAmp * 0.065;
    } else if (aPartId > 1.5 && aPartId < 2.5) {
      limbAngle = -strideVal;
      bootLift = max(0.0, -sRaw) * effStrideAmp * 0.065;
    } else if (aPartId > 2.5 && aPartId < 3.5) {
      limbAngle = -strideVal * 0.28;
      pivotY = 0.45;
    ${armBlock}
    }
    if (abs(limbAngle) > 0.001) {
      float c = cos(limbAngle);
      float s = sin(limbAngle);
      vec3 rel = transformed - vec3(0.0, pivotY, 0.0);
      transformed.y = pivotY + rel.y * c - rel.z * s + bootLift;
      transformed.z = rel.y * s + rel.z * c;
    }
    ${strafeBlock}
  }
  `;
}

/**
 * Injects single-pass GPU vertex animation (`aPartId`) with decoupled upper/lower body strafe yaw
 * (`uLegStrafeYaw`), crisp 1-2 frame solid-white hit-flash (`aHitFlash`), per-instance stride gating
 * and persistent `aStridePhase` (eliminating limb snaps when front enemies die),
 * and curated palette + Golden Runner shader tinting!
 */
function applyCommandoShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: CommandoUniforms,
  cacheKey: string,
  enableHitFlash = false,
  enablePerInstanceStride = false,
  enablePaletteTint = false,
  enableSplitBodyStrafe = false,
  enableEnemyArmSwing = false
): void {
  const ampExpr = enablePerInstanceStride ? '(uStrideAmp * aStrideScale)' : 'uStrideAmp';
  const phaseExpr = enablePerInstanceStride
    ? 'aStridePhase'
    : 'uStrideTime + float(gl_InstanceID) * 0.92';
  const strideSnippet = buildCommandoStrideSnippet(
    enablePerInstanceStride,
    enableSplitBodyStrafe,
    enableEnemyArmSwing
  );
  const normalStrafeBlock = enableSplitBodyStrafe
    ? /* glsl */ `
          if (abs(uLegStrafeYaw) > 0.002 && aPartId > 0.5 && aPartId < 3.5) {
            float legYawN = aPartId < 2.5 ? uLegStrafeYaw : uLegStrafeYaw * 0.45;
            float cyn = cos(legYawN);
            float syn = sin(legYawN);
            float nx = objectNormal.x * cyn + objectNormal.z * syn;
            float nz = -objectNormal.x * syn + objectNormal.z * cyn;
            objectNormal.x = nx;
            objectNormal.z = nz;
          }
    `
    : '';
  const normalArmBlock = enableEnemyArmSwing
    ? /* glsl */ `
          } else if (aPartId > 3.5 && aPartId < 4.5) {
            nAngle = -strideVal * 0.65;
          } else if (aPartId > 4.5) {
            nAngle = strideVal * 0.72;
    `
    : /* glsl */ `
          } else if (aPartId > 3.5) {
            nAngle = uRecoilKick * 0.09;
    `;
  const hasSkinUniform = Boolean(uniforms.uUnicornSkin);
  const hasGoldGlowUniform = Boolean(uniforms.uGoldGlow);

  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStrideTime = uniforms.uStrideTime;
    shader.uniforms.uStrideAmp = uniforms.uStrideAmp;
    shader.uniforms.uRecoilKick = uniforms.uRecoilKick;
    if (enableSplitBodyStrafe && uniforms.uLegStrafeYaw) {
      shader.uniforms.uLegStrafeYaw = uniforms.uLegStrafeYaw;
    }
    if (uniforms.uUnicornSkin) {
      shader.uniforms.uUnicornSkin = uniforms.uUnicornSkin;
    }
    if (uniforms.uGoldGlow) {
      shader.uniforms.uGoldGlow = uniforms.uGoldGlow;
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aPartId;
        ${enableHitFlash ? 'attribute float aHitFlash;\nvarying float vHitFlash;' : ''}
        ${enablePerInstanceStride ? 'attribute float aStrideScale;\nattribute float aStridePhase;' : ''}
        ${enablePaletteTint ? 'attribute float aPaletteId;\nvarying float vPaletteId;\nvarying float vLocalY;' : ''}
        varying vec3 vToonWorldNormal;
        uniform float uStrideTime;
        uniform float uStrideAmp;
        uniform float uRecoilKick;
        ${enableSplitBodyStrafe ? 'uniform float uLegStrafeYaw;' : ''}
        `
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        #include <beginnormal_vertex>
        {
          float phase = ${phaseExpr};
          float strideVal = sin(phase) * ${ampExpr};
          float nAngle = 0.0;
          if (aPartId > 0.5 && aPartId < 1.5) {
            nAngle = strideVal;
          } else if (aPartId > 1.5 && aPartId < 2.5) {
            nAngle = -strideVal;
          } else if (aPartId > 2.5 && aPartId < 3.5) {
            nAngle = -strideVal * 0.28;
          ${normalArmBlock}
          }
          if (abs(nAngle) > 0.001) {
            float cn = cos(nAngle);
            float sn = sin(nAngle);
            float ny = objectNormal.y * cn - objectNormal.z * sn;
            float nz = objectNormal.y * sn + objectNormal.z * cn;
            objectNormal.y = ny;
            objectNormal.z = nz;
          }
          ${normalStrafeBlock}
        }
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        ${enableHitFlash ? 'vHitFlash = aHitFlash;' : ''}
        ${enablePaletteTint ? 'vPaletteId = aPaletteId;\nvLocalY = position.y;' : ''}
        ${strideSnippet}
        {
          vec3 wn = mat3(modelMatrix) * objectNormal;
          #ifdef USE_INSTANCING
            wn = mat3(instanceMatrix) * objectNormal;
          #endif
          vToonWorldNormal = wn / max(0.0001, length(wn));
        }
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${enableHitFlash ? 'varying float vHitFlash;' : ''}
        ${enablePaletteTint ? 'varying float vPaletteId;\nvarying float vLocalY;' : ''}
        ${hasSkinUniform ? 'uniform float uUnicornSkin;' : ''}
        ${hasGoldGlowUniform ? 'uniform float uGoldGlow;' : ''}
        varying vec3 vToonWorldNormal;
        `
      )
      .replace(
        '#include <dithering_fragment>',
        /* glsl */ `
        #include <dithering_fragment>
        ${
          enablePaletteTint
            ? `
        if (vPaletteId > 3.5) {
          float lumG = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
          if (max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)) > 0.16) {
            vec3 goldTone = vec3(1.18, 0.88, 0.15) * (0.64 + 0.58 * lumG);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, goldTone, 0.92);
          }
        } else if (${hasSkinUniform ? 'uUnicornSkin > 0.5' : 'false'}) {
          bool isOutfitChroma = max(gl_FragColor.g, gl_FragColor.b) > gl_FragColor.r * 1.28 && (gl_FragColor.g + gl_FragColor.b) > 0.40;
          if (isOutfitChroma) {
            if (vPaletteId > 0.5 && vPaletteId < 1.5) {
              gl_FragColor.rgb = vec3(gl_FragColor.r, gl_FragColor.b * 0.92, gl_FragColor.g * 1.04);
            } else if (vPaletteId > 1.5 && vPaletteId < 2.5) {
              float m = max(gl_FragColor.g, gl_FragColor.b);
              gl_FragColor.rgb = gl_FragColor.b > gl_FragColor.g
                ? vec3(m * 1.02, m * 0.36, m * 0.22)
                : vec3(m * 1.05, m * 0.78, m * 0.18);
            } else if (vPaletteId > 2.5) {
              float m = max(gl_FragColor.g, gl_FragColor.b);
              gl_FragColor.rgb = gl_FragColor.b > gl_FragColor.g
                ? vec3(m * 0.52, m * 0.28, m * 1.02)
                : vec3(m * 0.18, m * 0.90, m * 0.96);
            }
          }
        } else {
          // Keep Tactical enemies strictly within the unmistakable warm Crimson/Scarlet/Vermilion hostile spectrum
          bool isCrimsonAccent = gl_FragColor.r > max(gl_FragColor.g, gl_FragColor.b) * 1.32 && gl_FragColor.r > 0.28;
          if (isCrimsonAccent) {
            float lumT = gl_FragColor.r;
            if (vPaletteId > 0.5 && vPaletteId < 1.5) {
              // Fiery Scarlet-Orange striker
              gl_FragColor.rgb = vec3(lumT * 1.06, lumT * 0.30, lumT * 0.14);
            } else if (vPaletteId > 1.5 && vPaletteId < 2.5) {
              // Deep Imperial Ruby raider
              gl_FragColor.rgb = vec3(lumT * 0.92, lumT * 0.12, lumT * 0.22);
            } else if (vPaletteId > 2.5) {
              // Vivid Coral-Crimson vanguard
              gl_FragColor.rgb = vec3(lumT * 1.04, lumT * 0.22, lumT * 0.28);
            }
          }
        }
        `
            : ''
        }
        {
          vec3 wn = vToonWorldNormal / max(0.0001, length(vToonWorldNormal));
          float topBand = smoothstep(-0.24, 0.38, wn.y * 0.74 - wn.z * 0.36 - wn.x * 0.24);
          gl_FragColor.rgb *= mix(0.90, 1.18, topBand);
          float skyRim = smoothstep(0.36, 0.92, wn.y);
          float edgeRim = pow(max(0.0001, 1.0 - abs(wn.z)), 2.2) * 0.45;
          ${
            hasSkinUniform
              ? `
          float rimPow = uUnicornSkin > 0.5 ? 0.16 : 0.24;
          vec3 rimHue = uUnicornSkin > 0.5 ? vec3(0.45, 0.65, 0.95) : vec3(1.0, 0.46, 0.36);
          gl_FragColor.rgb += rimHue * (skyRim + edgeRim) * rimPow;
          `
              : `
          gl_FragColor.rgb += vec3(0.28, 0.58, 0.95) * (skyRim * 0.24 + edgeRim * 0.22);
          `
          }
        }
        ${
          hasGoldGlowUniform
            ? `
        if (uGoldGlow > 0.01) {
          vec3 goldTint = gl_FragColor.rgb * vec3(1.18, 1.08, 0.78) + vec3(0.28, 0.22, 0.04);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, goldTint, clamp(uGoldGlow * 0.42, 0.0, 0.44));
        }
        `
            : ''
        }
        ${
          enableHitFlash
            ? `
        if (vHitFlash > 0.05) {
          float flashMask = smoothstep(0.08, 0.35, vHitFlash);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.88, 0.62), clamp(flashMask * 0.56, 0.0, 0.56));
        }
        `
            : ''
        }
        `
      );
  };
}

/**
 * Single-pass BackSide inverted-hull cel-outline shader extruding along position-welded
 * `aOutlineNormal` so every sharp corner & smooth dome has a 100% watertight cartoon ink outline!
 */
function createCommandoCelOutlineMaterial(
  uniforms: CommandoUniforms,
  outlineThickness: number,
  cacheKey: string,
  enablePerInstanceStride = false,
  enableSplitBodyStrafe = false,
  enableEnemyArmSwing = false
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x0b1018,
    side: THREE.BackSide,
  });
  const thickStr = outlineThickness.toFixed(4);
  const strideSnippet = buildCommandoStrideSnippet(
    enablePerInstanceStride,
    enableSplitBodyStrafe,
    enableEnemyArmSwing
  );
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStrideTime = uniforms.uStrideTime;
    shader.uniforms.uStrideAmp = uniforms.uStrideAmp;
    shader.uniforms.uRecoilKick = uniforms.uRecoilKick;
    if (enableSplitBodyStrafe && uniforms.uLegStrafeYaw) {
      shader.uniforms.uLegStrafeYaw = uniforms.uLegStrafeYaw;
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aPartId;
        attribute vec3 aOutlineNormal;
        ${enablePerInstanceStride ? 'attribute float aStrideScale;\nattribute float aStridePhase;' : ''}
        uniform float uStrideTime;
        uniform float uStrideAmp;
        uniform float uRecoilKick;
        ${enableSplitBodyStrafe ? 'uniform float uLegStrafeYaw;' : ''}
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        {
          vec3 safeNorm = aOutlineNormal / max(0.0001, length(aOutlineNormal));
          transformed += safeNorm * ${thickStr};
        }
        ${strideSnippet}
        `
      );
  };
  return mat;
}

interface WeaponBarrelSpinUniforms {
  uBarrelSpin: { value: number };
  uRecoilKick: { value: number };
}

function applyEquippedWeaponShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: WeaponBarrelSpinUniforms,
  cacheKey: string
): void {
  const cx = EQUIPPED_GUN_PIVOT_X.toFixed(4);
  const cy = (EQUIPPED_GUN_PIVOT_Y - 0.02).toFixed(4);

  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBarrelSpin = uniforms.uBarrelSpin;
    shader.uniforms.uRecoilKick = uniforms.uRecoilKick;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aSpinPart;
        uniform float uBarrelSpin;
        uniform float uRecoilKick;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        {
          if (aSpinPart > 0.5) {
            float ang = uBarrelSpin + float(gl_InstanceID) * 0.55;
            float cs = cos(ang);
            float sn = sin(ang);
            vec2 relXY = transformed.xy - vec2(${cx}, ${cy});
            transformed.x = ${cx} + relXY.x * cs - relXY.y * sn;
            transformed.y = ${cy} + relXY.x * sn + relXY.y * cs;
          }
          transformed.z += uRecoilKick * 0.062;
          transformed.y += uRecoilKick * 0.018;
        }
        `
      );
  };
}

function createEquippedWeaponOutlineMaterial(
  uniforms: WeaponBarrelSpinUniforms,
  outlineThickness: number,
  cacheKey: string
): THREE.MeshBasicMaterial {
  const cx = EQUIPPED_GUN_PIVOT_X.toFixed(4);
  const cy = (EQUIPPED_GUN_PIVOT_Y - 0.02).toFixed(4);
  const thickStr = outlineThickness.toFixed(4);

  const mat = new THREE.MeshBasicMaterial({
    color: 0x0b1018,
    side: THREE.BackSide,
  });
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBarrelSpin = uniforms.uBarrelSpin;
    shader.uniforms.uRecoilKick = uniforms.uRecoilKick;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aSpinPart;
        attribute vec3 aOutlineNormal;
        uniform float uBarrelSpin;
        uniform float uRecoilKick;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        {
          vec3 safeNorm = aOutlineNormal / max(0.0001, length(aOutlineNormal));
          transformed += safeNorm * ${thickStr};
          if (aSpinPart > 0.5) {
            float ang = uBarrelSpin + float(gl_InstanceID) * 0.55;
            float cs = cos(ang);
            float sn = sin(ang);
            vec2 relXY = transformed.xy - vec2(${cx}, ${cy});
            transformed.x = ${cx} + relXY.x * cs - relXY.y * sn;
            transformed.y = ${cy} + relXY.x * sn + relXY.y * cs;
          }
          transformed.z += uRecoilKick * 0.062;
          transformed.y += uRecoilKick * 0.018;
        }
        `
      );
  };
  return mat;
}

function desaturateGeometryToAshGrey(geo: THREE.BufferGeometry): void {
  const cAttr = geo.attributes.color as THREE.BufferAttribute | undefined;
  if (!cAttr) {
    return;
  }
  for (let i = 0; i < cAttr.count; i++) {
    const r = cAttr.getX(i);
    const g = cAttr.getY(i);
    const b = cAttr.getZ(i);
    const lum = Math.max(0, Math.min(1, 0.299 * r + 0.587 * g + 0.114 * b));
    // Pure 0% RGB chroma mapped to clean mid-dark matte ash grey (linear [0.16..0.44])
    const ash = 0.16 + lum * 0.28;
    cAttr.setXYZ(i, ash, ash, ash);
  }
  cAttr.needsUpdate = true;
}

function createStaticCelOutlineMaterial(
  outlineThickness: number,
  cacheKey: string
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x0b1018,
    side: THREE.BackSide,
  });
  const thickStr = outlineThickness.toFixed(4);
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute vec3 aOutlineNormal;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        {
          vec3 safeNorm = aOutlineNormal / max(0.0001, length(aOutlineNormal));
          transformed += safeNorm * ${thickStr};
        }
        `
      );
  };
  return mat;
}

interface ProjectileUniforms {
  uVolleyIntensity: { value: number };
}

function createTaperedProjectileMaterial(
  cacheKey: string,
  uniforms: ProjectileUniforms
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    opacity: 0.90,
    blending: THREE.NormalBlending,
    toneMapped: false,
    depthWrite: false,
  });
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uVolleyIntensity = uniforms.uVolleyIntensity;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAlpha;
        varying float vAlpha;
        varying float vCoreHot;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAlpha = aAlpha;
        #if defined( USE_COLOR )
          vCoreHot = clamp((color.r + color.g + color.b) * 0.3333 - 1.0, 0.0, 1.0);
        #else
          vCoreHot = 0.0;
        #endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uVolleyIntensity;
        varying float vAlpha;
        varying float vCoreHot;`
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float volleyGain = clamp(uVolleyIntensity, 0.25, 1.25);
        float alphaFade = clamp(vAlpha, 0.0, 1.0);
        gl_FragColor.rgb = gl_FragColor.rgb * volleyGain + vec3(vCoreHot * 0.42 * alphaFade * volleyGain);
        gl_FragColor.a *= alphaFade * volleyGain;`
      );
  };
  return mat;
}

export class InstancedBatchRenderer {
  public readonly playerMesh: THREE.InstancedMesh;
  public readonly playerOutlineMesh: THREE.InstancedMesh;
  public readonly enemyScoutMesh: THREE.InstancedMesh;
  public readonly enemyScoutOutlineMesh: THREE.InstancedMesh;
  public readonly enemyMesh: THREE.InstancedMesh;
  public readonly enemyOutlineMesh: THREE.InstancedMesh;
  public readonly enemyCaptainMesh: THREE.InstancedMesh;
  public readonly enemyCaptainOutlineMesh: THREE.InstancedMesh;
  public readonly heavyEnemyMesh: THREE.InstancedMesh;
  public readonly heavyEnemyOutlineMesh: THREE.InstancedMesh;
  public readonly waveBarrelMesh: THREE.InstancedMesh;
  public readonly waveBarrelOutlineMesh: THREE.InstancedMesh;
  public readonly waveBarrelGlowMesh: THREE.InstancedMesh;
  public readonly squadWeaponMeshes: Readonly<Record<WeaponTierId, THREE.InstancedMesh>>;
  public readonly squadWeaponOutlineMeshes: Readonly<Record<WeaponTierId, THREE.InstancedMesh>>;
  public readonly playerRagdollMesh: THREE.InstancedMesh;
  public readonly playerRagdollOutlineMesh: THREE.InstancedMesh;
  public readonly enemyRagdollMesh: THREE.InstancedMesh;
  public readonly enemyRagdollOutlineMesh: THREE.InstancedMesh;
  /** Tier-1 slender glowing streaks (Unicorn ROYGBIV / Tactical peach-orange) */
  public readonly bulletMesh: THREE.InstancedMesh;
  /** Tier-2..5 wider brighter swept arrowheads (Unicorn ROYGBIV / Tactical white-yellow) */
  public readonly bulletArrowheadMesh: THREE.InstancedMesh;
  public readonly particleMesh: THREE.InstancedMesh;

  private readonly playerGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly weaponGeos: Record<SkinThemeId, Record<WeaponTierId, THREE.BufferGeometry>>;
  private readonly enemyArchetypeGeos: readonly Record<SkinThemeId, THREE.BufferGeometry>[];
  private readonly enemyArchetypeMeshes: readonly THREE.InstancedMesh[];
  private readonly enemyArchetypeOutlines: readonly THREE.InstancedMesh[];
  private readonly enemyArchetypeHitFlash: readonly THREE.InstancedBufferAttribute[];
  private readonly enemyArchetypeStrideScale: readonly THREE.InstancedBufferAttribute[];
  private readonly enemyArchetypeStridePhase: readonly THREE.InstancedBufferAttribute[];
  private readonly enemyArchetypePalette: readonly THREE.InstancedBufferAttribute[];
  private readonly heavyGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly ragdollPlayerGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly ragdollEnemyGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly bulletStreakGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly bulletArrowheadGeos: Record<SkinThemeId, THREE.BufferGeometry>;
  private readonly bulletMat: THREE.MeshBasicMaterial;
  private readonly bulletCapacity: number;
  private readonly bulletUniforms: ProjectileUniforms = {
    uVolleyIntensity: { value: 1.0 },
  };
  private lastVolleyWidthScale = 1.0;
  private activeSkinTheme: SkinThemeId = 'TACTICAL';

  private readonly heavyHitFlashAttr: THREE.InstancedBufferAttribute;
  private readonly heavyStrideScaleAttr: THREE.InstancedBufferAttribute;
  private readonly heavyStridePhaseAttr: THREE.InstancedBufferAttribute;

  private readonly playerUniforms: CommandoUniforms = {
    uStrideTime: { value: 0 },
    uStrideAmp: { value: 0 },
    uRecoilKick: { value: 0 },
    uLegStrafeYaw: { value: 0 },
    uGoldGlow: { value: 0 },
  };
  private readonly enemyUniforms: CommandoUniforms = {
    uStrideTime: { value: 0 },
    uStrideAmp: { value: 0.68 },
    uRecoilKick: { value: 0 },
    uUnicornSkin: { value: 0 },
  };
  private readonly weaponUniforms: WeaponBarrelSpinUniforms = {
    uBarrelSpin: { value: 0 },
    uRecoilKick: { value: 0 },
  };

  private readonly shadowDiscMesh: THREE.InstancedMesh;
  private shadowDiscCursor = 0;

  public get volleyIntensity(): number {
    return this.bulletUniforms.uVolleyIntensity.value;
  }

  public get volleyWidthScale(): number {
    return this.lastVolleyWidthScale;
  }

  public setSquadGoldGlow(intensity: number): void {
    if (this.playerUniforms.uGoldGlow) {
      this.playerUniforms.uGoldGlow.value = Math.max(0, Math.min(1, intensity));
    }
  }

  constructor(
    scene: THREE.Scene,
    bulletCapacity: number,
    particleCapacity: number
  ) {
    this.bulletCapacity = bulletCapacity;
    // 1. Player Elite Commando / Pink Magical Squad Girl InstancedMesh + Split-Body Strafe & Welded Cel-Outline Pass
    this.playerGeos = {
      TACTICAL: createPlayerSoldierGeometry(),
      UNICORN: createPinkGirlSoldierGeometry(),
    };
    const playerGeo = this.playerGeos.TACTICAL;
    const playerMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.40,
      metalness: 0.14,
    });
    applyCommandoShader(
      playerMat,
      this.playerUniforms,
      'commando-player-v87',
      false,
      false,
      false,
      true
    );

    this.playerMesh = new THREE.InstancedMesh(playerGeo, playerMat, MAX_VISUAL_SOLDIERS);
    this.playerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.playerMesh.frustumCulled = false;
    this.playerMesh.count = 0;
    scene.add(this.playerMesh);

    const playerOutlineMat = createCommandoCelOutlineMaterial(
      this.playerUniforms,
      0.019,
      'commando-player-outline-v81',
      false,
      true
    );
    this.playerOutlineMesh = new THREE.InstancedMesh(
      playerGeo,
      playerOutlineMat,
      MAX_VISUAL_SOLDIERS
    );
    this.playerOutlineMesh.instanceMatrix = this.playerMesh.instanceMatrix;
    this.playerOutlineMesh.frustumCulled = false;
    this.playerOutlineMesh.count = 0;
    scene.add(this.playerOutlineMesh);

    // 2. Live Swappable 3D Squad Weapon / Unicorn Magic Horn & Wand Batches + Cel-Outline Pass (Tiers 1..5)
    const weaponMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.34,
    });
    applyEquippedWeaponShader(weaponMat, this.weaponUniforms, 'commando-weapon-v71');
    const weaponOutlineMat = createEquippedWeaponOutlineMaterial(
      this.weaponUniforms,
      0.014,
      'commando-weapon-outline-v81'
    );

    this.weaponGeos = {
      TACTICAL: {
        1: createEquippedWeaponGeometry(1, 'TACTICAL'),
        2: createEquippedWeaponGeometry(2, 'TACTICAL'),
        3: createEquippedWeaponGeometry(3, 'TACTICAL'),
        4: createEquippedWeaponGeometry(4, 'TACTICAL'),
        5: createEquippedWeaponGeometry(5, 'TACTICAL'),
      },
      UNICORN: {
        1: createEquippedWeaponGeometry(1, 'UNICORN'),
        2: createEquippedWeaponGeometry(2, 'UNICORN'),
        3: createEquippedWeaponGeometry(3, 'UNICORN'),
        4: createEquippedWeaponGeometry(4, 'UNICORN'),
        5: createEquippedWeaponGeometry(5, 'UNICORN'),
      },
    };

    const wMeshes = {} as Record<WeaponTierId, THREE.InstancedMesh>;
    const wOutlines = {} as Record<WeaponTierId, THREE.InstancedMesh>;
    for (const tier of [1, 2, 3, 4, 5] as const) {
      const wGeo = this.weaponGeos.TACTICAL[tier];
      const wMesh = new THREE.InstancedMesh(wGeo, weaponMat, MAX_VISUAL_SOLDIERS);
      wMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      wMesh.frustumCulled = false;
      wMesh.count = 0;
      wMesh.visible = tier === 1;
      scene.add(wMesh);
      wMeshes[tier] = wMesh;

      const wOut = new THREE.InstancedMesh(wGeo, weaponOutlineMat, MAX_VISUAL_SOLDIERS);
      wOut.instanceMatrix = wMesh.instanceMatrix;
      wOut.frustumCulled = false;
      wOut.count = 0;
      wOut.visible = tier === 1;
      scene.add(wOut);
      wOutlines[tier] = wOut;
    }
    this.squadWeaponMeshes = wMeshes;
    this.squadWeaponOutlineMeshes = wOutlines;

    // 3. Three Distinct Enemy Archetypes (0: Scout/Runner, 1: Trooper/Brawler, 2: Vanguard/Captain)
    this.enemyArchetypeGeos = [
      { TACTICAL: createTacticalScoutGeometry(), UNICORN: createBoyRunnerGeometry() },
      { TACTICAL: createEnemySoldierGeometry(), UNICORN: createBoyEnemySoldierGeometry() },
      { TACTICAL: createTacticalVanguardGeometry(), UNICORN: createBoyCaptainGeometry() },
    ];
    const enemyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.40,
      metalness: 0.18,
    });
    applyCommandoShader(
      enemyMat,
      this.enemyUniforms,
      'commando-enemy-v86',
      true,
      true,
      true,
      false,
      true
    );

    const enemyOutlineMat = createCommandoCelOutlineMaterial(
      this.enemyUniforms,
      0.019,
      'commando-enemy-outline-v86',
      true,
      false,
      true
    );

    const eMeshes: THREE.InstancedMesh[] = [];
    const eOutlines: THREE.InstancedMesh[] = [];
    const eHitFlashes: THREE.InstancedBufferAttribute[] = [];
    const eStrides: THREE.InstancedBufferAttribute[] = [];
    const eStridePhases: THREE.InstancedBufferAttribute[] = [];
    const ePalettes: THREE.InstancedBufferAttribute[] = [];

    for (let arch = 0; arch < 3; arch++) {
      const hitAttr = new THREE.InstancedBufferAttribute(
        new Float32Array(MAX_ENEMY_PER_ARCHETYPE),
        1
      );
      hitAttr.setUsage(THREE.DynamicDrawUsage);

      const strideArr = new Float32Array(MAX_ENEMY_PER_ARCHETYPE);
      strideArr.fill(1);
      const strideAttr = new THREE.InstancedBufferAttribute(strideArr, 1);
      strideAttr.setUsage(THREE.DynamicDrawUsage);

      const stridePhaseAttr = new THREE.InstancedBufferAttribute(
        new Float32Array(MAX_ENEMY_PER_ARCHETYPE),
        1
      );
      stridePhaseAttr.setUsage(THREE.DynamicDrawUsage);

      const paletteAttr = new THREE.InstancedBufferAttribute(
        new Float32Array(MAX_ENEMY_PER_ARCHETYPE),
        1
      );
      paletteAttr.setUsage(THREE.DynamicDrawUsage);

      const geos = this.enemyArchetypeGeos[arch];
      for (const g of [geos.TACTICAL, geos.UNICORN]) {
        g.setAttribute('aHitFlash', hitAttr);
        g.setAttribute('aStrideScale', strideAttr);
        g.setAttribute('aStridePhase', stridePhaseAttr);
        g.setAttribute('aPaletteId', paletteAttr);
      }

      const mesh = new THREE.InstancedMesh(geos.TACTICAL, enemyMat, MAX_ENEMY_PER_ARCHETYPE);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      scene.add(mesh);

      const outlineMesh = new THREE.InstancedMesh(
        geos.TACTICAL,
        enemyOutlineMat,
        MAX_ENEMY_PER_ARCHETYPE
      );
      outlineMesh.instanceMatrix = mesh.instanceMatrix;
      outlineMesh.frustumCulled = false;
      outlineMesh.count = 0;
      scene.add(outlineMesh);

      eMeshes.push(mesh);
      eOutlines.push(outlineMesh);
      eHitFlashes.push(hitAttr);
      eStrides.push(strideAttr);
      eStridePhases.push(stridePhaseAttr);
      ePalettes.push(paletteAttr);
    }

    this.enemyArchetypeMeshes = eMeshes;
    this.enemyArchetypeOutlines = eOutlines;
    this.enemyArchetypeHitFlash = eHitFlashes;
    this.enemyArchetypeStrideScale = eStrides;
    this.enemyArchetypeStridePhase = eStridePhases;
    this.enemyArchetypePalette = ePalettes;
    this.enemyScoutMesh = eMeshes[0];
    this.enemyScoutOutlineMesh = eOutlines[0];
    this.enemyMesh = eMeshes[1];
    this.enemyOutlineMesh = eOutlines[1];
    this.enemyCaptainMesh = eMeshes[2];
    this.enemyCaptainOutlineMesh = eOutlines[2];

    // 3b. In-Wave & Causeway Explosive Fuel Barrels + Ground Danger Rings
    const barrelGeo = createWaveExplosiveBarrelGeometry();
    const barrelMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.34,
      metalness: 0.28,
    });
    this.waveBarrelMesh = new THREE.InstancedMesh(barrelGeo, barrelMat, MAX_WAVE_BARRELS);
    this.waveBarrelMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.waveBarrelMesh.frustumCulled = false;
    this.waveBarrelMesh.count = 0;
    scene.add(this.waveBarrelMesh);

    const barrelOutlineMat = createStaticCelOutlineMaterial(0.022, 'wave-barrel-outline-v86');
    this.waveBarrelOutlineMesh = new THREE.InstancedMesh(
      barrelGeo,
      barrelOutlineMat,
      MAX_WAVE_BARRELS
    );
    this.waveBarrelOutlineMesh.instanceMatrix = this.waveBarrelMesh.instanceMatrix;
    this.waveBarrelOutlineMesh.frustumCulled = false;
    this.waveBarrelOutlineMesh.count = 0;
    scene.add(this.waveBarrelOutlineMesh);

    const barrelGlowGeo = new THREE.RingGeometry(0.64, 0.90, 20);
    barrelGlowGeo.rotateX(-Math.PI / 2);
    const barrelGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff5a22,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.waveBarrelGlowMesh = new THREE.InstancedMesh(
      barrelGlowGeo,
      barrelGlowMat,
      MAX_WAVE_BARRELS
    );
    this.waveBarrelGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.waveBarrelGlowMesh.frustumCulled = false;
    this.waveBarrelGlowMesh.count = 0;
    scene.add(this.waveBarrelGlowMesh);

    // 4. Heavy Armored Juggernauts / Varsity Blue & Green Boy Captains
    this.heavyGeos = {
      TACTICAL: createHeavyEnemyGeometry(),
      UNICORN: createHeavyBoyEnemyGeometry(),
    };
    this.heavyHitFlashAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(MAX_HEAVY_ENEMY_INSTANCES),
      1
    );
    this.heavyHitFlashAttr.setUsage(THREE.DynamicDrawUsage);

    const heavyStrideInitial = new Float32Array(MAX_HEAVY_ENEMY_INSTANCES);
    heavyStrideInitial.fill(1);
    this.heavyStrideScaleAttr = new THREE.InstancedBufferAttribute(heavyStrideInitial, 1);
    this.heavyStrideScaleAttr.setUsage(THREE.DynamicDrawUsage);

    this.heavyStridePhaseAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(MAX_HEAVY_ENEMY_INSTANCES),
      1
    );
    this.heavyStridePhaseAttr.setUsage(THREE.DynamicDrawUsage);

    for (const hg of [this.heavyGeos.TACTICAL, this.heavyGeos.UNICORN]) {
      hg.setAttribute('aHitFlash', this.heavyHitFlashAttr);
      hg.setAttribute('aStrideScale', this.heavyStrideScaleAttr);
      hg.setAttribute('aStridePhase', this.heavyStridePhaseAttr);
    }

    const heavyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.24,
    });
    applyCommandoShader(heavyMat, this.enemyUniforms, 'commando-heavy-v71', true, true);

    const heavyGeo = this.heavyGeos.TACTICAL;
    this.heavyEnemyMesh = new THREE.InstancedMesh(
      heavyGeo,
      heavyMat,
      MAX_HEAVY_ENEMY_INSTANCES
    );
    this.heavyEnemyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.heavyEnemyMesh.frustumCulled = false;
    this.heavyEnemyMesh.count = 0;
    scene.add(this.heavyEnemyMesh);

    const heavyOutlineMat = createCommandoCelOutlineMaterial(
      this.enemyUniforms,
      0.021,
      'commando-heavy-outline-v81',
      true
    );
    this.heavyEnemyOutlineMesh = new THREE.InstancedMesh(
      heavyGeo,
      heavyOutlineMat,
      MAX_HEAVY_ENEMY_INSTANCES
    );
    this.heavyEnemyOutlineMesh.instanceMatrix = this.heavyEnemyMesh.instanceMatrix;
    this.heavyEnemyOutlineMesh.frustumCulled = false;
    this.heavyEnemyOutlineMesh.count = 0;
    scene.add(this.heavyEnemyOutlineMesh);

    // 5. Pooled Flying Knockback Ragdoll InstancedMeshes
    this.ragdollPlayerGeos = {
      TACTICAL: createPlayerSoldierGeometry(),
      UNICORN: createPinkGirlSoldierGeometry(),
    };
    const ragdollPlayerMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.44,
      metalness: 0.16,
    });
    const ragdollOutlineMat = createStaticCelOutlineMaterial(
      0.020,
      'ragdoll-outline-v81'
    );
    this.playerRagdollMesh = new THREE.InstancedMesh(
      this.ragdollPlayerGeos.TACTICAL,
      ragdollPlayerMat,
      MAX_RAGDOLL_INSTANCES
    );
    this.playerRagdollMesh.name = 'playerRagdollMesh';
    this.playerRagdollMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.playerRagdollMesh.frustumCulled = false;
    this.playerRagdollMesh.count = 0;
    scene.add(this.playerRagdollMesh);

    this.playerRagdollOutlineMesh = new THREE.InstancedMesh(
      this.ragdollPlayerGeos.TACTICAL,
      ragdollOutlineMat,
      MAX_RAGDOLL_INSTANCES
    );
    this.playerRagdollOutlineMesh.name = 'playerRagdollOutlineMesh';
    this.playerRagdollOutlineMesh.instanceMatrix = this.playerRagdollMesh.instanceMatrix;
    this.playerRagdollOutlineMesh.frustumCulled = false;
    this.playerRagdollOutlineMesh.count = 0;
    scene.add(this.playerRagdollOutlineMesh);

    const ragEnemyTac = createEnemySoldierGeometry();
    desaturateGeometryToAshGrey(ragEnemyTac);
    const ragEnemyUni = createBoyEnemySoldierGeometry();
    desaturateGeometryToAshGrey(ragEnemyUni);
    this.ragdollEnemyGeos = {
      TACTICAL: ragEnemyTac,
      UNICORN: ragEnemyUni,
    };
    const ragdollEnemyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.enemyRagdollMesh = new THREE.InstancedMesh(
      this.ragdollEnemyGeos.TACTICAL,
      ragdollEnemyMat,
      MAX_RAGDOLL_INSTANCES
    );
    this.enemyRagdollMesh.name = 'enemyRagdollMesh';
    this.enemyRagdollMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.enemyRagdollMesh.frustumCulled = false;
    this.enemyRagdollMesh.count = 0;
    scene.add(this.enemyRagdollMesh);

    this.enemyRagdollOutlineMesh = new THREE.InstancedMesh(
      this.ragdollEnemyGeos.TACTICAL,
      ragdollOutlineMat,
      MAX_RAGDOLL_INSTANCES
    );
    this.enemyRagdollOutlineMesh.name = 'enemyRagdollOutlineMesh';
    this.enemyRagdollOutlineMesh.instanceMatrix = this.enemyRagdollMesh.instanceMatrix;
    this.enemyRagdollOutlineMesh.frustumCulled = false;
    this.enemyRagdollOutlineMesh.count = 0;
    scene.add(this.enemyRagdollOutlineMesh);

    // 6. Soft AO Contact-Shadow Discs under all active troopers
    const discGeo = new THREE.PlaneGeometry(0.95, 0.95);
    discGeo.rotateX(-Math.PI / 2);
    const discMat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
    });
    this.shadowDiscMesh = new THREE.InstancedMesh(discGeo, discMat, MAX_SHADOW_DISCS);
    this.shadowDiscMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowDiscMesh.frustumCulled = false;
    this.shadowDiscMesh.count = 0;
    scene.add(this.shadowDiscMesh);

    // 7. Tiered Alpha-Tapered Projectile InstancedMeshes:
    //    - Lv1: Slender glowing ROYGBIV streaks (Unicorn) / cyan streaks (Tactical) with white tips
    //    - Lv2..Lv5 & Overcharge MK-II..IV: Swept arrowheads & golden/prismatic Overcharge spears
    this.bulletStreakGeos = {
      TACTICAL: createTracerBoltGeometry(),
      UNICORN: createMagicStarBoltGeometry(),
    };
    this.bulletArrowheadGeos = {
      TACTICAL: createTacticalArrowheadGeometry(),
      UNICORN: createUnicornArrowheadGeometry(),
    };
    this.bulletMat = createTaperedProjectileMaterial(
      'tapered-projectile-v93',
      this.bulletUniforms
    );
    this.bulletMesh = new THREE.InstancedMesh(
      this.bulletStreakGeos.TACTICAL,
      this.bulletMat,
      bulletCapacity
    );
    this.bulletMesh.name = 'bulletMesh';
    this.bulletMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bulletMesh.frustumCulled = false;
    this.bulletMesh.count = 0;
    for (let i = 0; i < bulletCapacity; i++) {
      this.bulletMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }
    scene.add(this.bulletMesh);

    this.bulletArrowheadMesh = new THREE.InstancedMesh(
      this.bulletArrowheadGeos.TACTICAL,
      this.bulletMat,
      bulletCapacity
    );
    this.bulletArrowheadMesh.name = 'bulletArrowheadMesh';
    this.bulletArrowheadMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bulletArrowheadMesh.frustumCulled = false;
    this.bulletArrowheadMesh.count = 0;
    for (let i = 0; i < bulletCapacity; i++) {
      this.bulletArrowheadMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }
    scene.add(this.bulletArrowheadMesh);

    // 8. Shrapnel, Brass Casings & Gold Confetti Particle InstancedMesh
    const particleGeo = new THREE.DodecahedronGeometry(0.58, 0);
    const particleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.36,
      metalness: 0.32,
    });
    this.particleMesh = new THREE.InstancedMesh(particleGeo, particleMat, particleCapacity);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    for (let i = 0; i < particleCapacity; i++) {
      this.particleMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }
    scene.add(this.particleMesh);

    // Disable heavy black BackSide inverted-hull passes on dense units in favor of clean
    // single-pass stylized PBR + Fresnel rim shading (halves character draw calls & removes dark clumping)
    this.playerOutlineMesh.visible = false;
    for (const tier of [1, 2, 3, 4, 5] as const) {
      this.squadWeaponOutlineMeshes[tier].visible = false;
    }
    for (let arch = 0; arch < 3; arch++) {
      this.enemyArchetypeOutlines[arch].visible = false;
    }
    this.heavyEnemyOutlineMesh.visible = false;
    this.waveBarrelOutlineMesh.visible = false;
    this.playerRagdollOutlineMesh.visible = false;
    this.enemyRagdollOutlineMesh.visible = false;
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.activeSkinTheme === theme) {
      return;
    }
    this.activeSkinTheme = theme;
    this.enemyUniforms.uUnicornSkin!.value = theme === 'UNICORN' ? 1.0 : 0.0;

    this.playerMesh.geometry = this.playerGeos[theme];
    this.playerOutlineMesh.geometry = this.playerGeos[theme];

    for (const tier of [1, 2, 3, 4, 5] as const) {
      const wg = this.weaponGeos[theme][tier];
      this.squadWeaponMeshes[tier].geometry = wg;
      this.squadWeaponOutlineMeshes[tier].geometry = wg;
    }

    for (let arch = 0; arch < 3; arch++) {
      const geo = this.enemyArchetypeGeos[arch][theme];
      this.enemyArchetypeMeshes[arch].geometry = geo;
      this.enemyArchetypeOutlines[arch].geometry = geo;
    }

    this.heavyEnemyMesh.geometry = this.heavyGeos[theme];
    this.heavyEnemyOutlineMesh.geometry = this.heavyGeos[theme];

    this.playerRagdollMesh.geometry = this.ragdollPlayerGeos[theme];
    this.playerRagdollOutlineMesh.geometry = this.ragdollPlayerGeos[theme];
    this.enemyRagdollMesh.geometry = this.ragdollEnemyGeos[theme];
    this.enemyRagdollOutlineMesh.geometry = this.ragdollEnemyGeos[theme];

    this.bulletMesh.geometry = this.bulletStreakGeos[theme];
    this.bulletArrowheadMesh.geometry = this.bulletArrowheadGeos[theme];
    this.bulletMat.needsUpdate = true;
  }

  public syncPlayerSoldiers(
    count: number,
    worldX: Float32Array,
    worldZ: Float32Array,
    marchPhase: number,
    isMoving: boolean,
    equippedTier: WeaponTierId,
    steerBankAngle = 0,
    recoilKick = 0,
    barrelSpinAngle = 0,
    facingYaw = 0,
    celebrateHop = 0,
    legStrafeYaw = 0,
    strafeSpeed = 0
  ): void {
    const safeCount = Math.min(count, MAX_VISUAL_SOLDIERS);
    this.playerMesh.count = safeCount;
    this.playerOutlineMesh.count = safeCount;
    this.shadowDiscCursor = 0;

    this.playerUniforms.uStrideTime.value = marchPhase * 12.2;
    const strafeAmp = Math.min(0.76, strafeSpeed * 0.095);
    this.playerUniforms.uStrideAmp.value = isMoving
      ? Math.max(0.66, strafeAmp)
      : Math.max(0.035, strafeAmp);
    this.playerUniforms.uRecoilKick.value = recoilKick;
    this.playerUniforms.uLegStrafeYaw!.value = legStrafeYaw;

    this.weaponUniforms.uBarrelSpin.value = barrelSpinAngle;
    this.weaponUniforms.uRecoilKick.value = recoilKick;

    this.enemyUniforms.uStrideTime.value = marchPhase * 10.6;

    const activeWeaponMesh = this.squadWeaponMeshes[equippedTier];
    for (const tier of [1, 2, 3, 4, 5] as const) {
      const m = this.squadWeaponMeshes[tier];
      const mOut = this.squadWeaponOutlineMeshes[tier];
      if (tier === equippedTier) {
        m.visible = safeCount > 0;
        m.count = safeCount;
        mOut.visible = false;
        mOut.count = safeCount;
      } else {
        m.visible = false;
        m.count = 0;
        mOut.visible = false;
        mOut.count = 0;
      }
    }

    const hopY = Math.sin(celebrateHop * Math.PI) * 0.36;
    const s = COMMANDO_MODEL_SCALE * (1 + Math.sin(celebrateHop * Math.PI) * 0.09);

    for (let i = 0; i < safeCount; i++) {
      const wx = worldX[i];
      const wz = worldZ[i];
      const bobPhase = marchPhase * 12.2 + i * 0.92;
      const strideActive = isMoving || strafeSpeed > 0.35;
      const bobY =
        (strideActive
          ? Math.abs(Math.sin(bobPhase)) * 0.072
          : Math.sin(marchPhase * 2.4 + i * 0.7) * 0.016) + hopY;
      const swayZ = strideActive ? Math.sin(bobPhase) * 0.032 : 0;

      // v8.0 Split-Body Strafe Animation:
      // Torsos, heads, and weapons stay strictly locked straight ahead down the lane (facingYaw = 0),
      // while GPU shader `uLegStrafeYaw` turns & strides legs diagonally into the strafe direction!
      const yawLocked = facingYaw;

      _pos.set(wx, bobY, wz);
      _euler.set(
        strideActive ? -0.06 : -0.03,
        yawLocked,
        swayZ - steerBankAngle * 0.35
      );
      _quat.setFromEuler(_euler);
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);
      this.playerMesh.setMatrixAt(i, _mat4);

      _pos.set(wx, bobY, wz);
      _euler.set(
        strideActive ? -0.03 : -0.015,
        yawLocked,
        swayZ * 0.35 - steerBankAngle * 0.25
      );
      _quat.setFromEuler(_euler);
      _mat4.compose(_pos, _quat, _scale);
      activeWeaponMesh.setMatrixAt(i, _mat4);

      const shadowScale = Math.max(0.84, 1.38 - bobY * 0.85);
      _pos.set(wx + 0.11 * shadowScale, 0.022, wz + 0.17 * shadowScale);
      _quat.identity();
      _scale.set(shadowScale, 1, shadowScale * 1.20);
      _mat4.compose(_pos, _quat, _scale);
      this.shadowDiscMesh.setMatrixAt(this.shadowDiscCursor++, _mat4);
    }

    this.playerMesh.instanceMatrix.needsUpdate = true;
    activeWeaponMesh.instanceMatrix.needsUpdate = true;
  }

  public beginEnemyFrame(): void {
    for (let arch = 0; arch < 3; arch++) {
      this.enemyArchetypeMeshes[arch].count = 0;
      this.enemyArchetypeOutlines[arch].count = 0;
    }
    this.heavyEnemyMesh.count = 0;
    this.heavyEnemyOutlineMesh.count = 0;
    this.waveBarrelMesh.count = 0;
    this.waveBarrelOutlineMesh.count = 0;
    this.waveBarrelGlowMesh.count = 0;
  }

  public pushEnemySoldier(
    x: number,
    z: number,
    phase: number,
    hitFlash: number,
    isMarching = true,
    isVanguard = false,
    archetype: EnemyArchetypeId = 1,
    paletteId = 0,
    scaleFactor = 1.0
  ): void {
    const slot = archetype === 0 ? 0 : archetype === 2 ? 2 : 1;
    const mesh = this.enemyArchetypeMeshes[slot];
    const idx = mesh.count;
    if (idx >= MAX_ENEMY_PER_ARCHETYPE) {
      return;
    }
    mesh.count = idx + 1;
    this.enemyArchetypeOutlines[slot].count = idx + 1;

    const bob = isMarching ? Math.abs(Math.sin(phase)) * 0.068 : 0;
    const roll = isMarching ? Math.sin(phase) * 0.052 : 0;
    const baseScale = ENEMY_MODEL_SCALE * scaleFactor * (isVanguard ? 1.02 : 0.98);
    // Expressive hit-flinch squash-and-stretch + knockback pitch stagger
    const sx = baseScale * (1 + hitFlash * 0.14);
    const sy = baseScale * (1 - hitFlash * 0.11);
    const sz = baseScale * (1 + hitFlash * 0.10);

    _pos.set(x, bob, z);
    _euler.set((isMarching ? 0.09 : 0.03) - hitFlash * 0.18, 0, roll);
    _quat.setFromEuler(_euler);
    _scale.set(sx, sy, sz);
    _mat4.compose(_pos, _quat, _scale);
    mesh.setMatrixAt(idx, _mat4);
    this.enemyArchetypeHitFlash[slot].setX(idx, hitFlash);
    this.enemyArchetypeStrideScale[slot].setX(idx, isMarching ? 1.0 : 0.04);
    this.enemyArchetypeStridePhase[slot].setX(idx, phase);
    this.enemyArchetypePalette[slot].setX(idx, paletteId);

    if (this.shadowDiscCursor < MAX_SHADOW_DISCS) {
      const shadowScale = 1.32 * scaleFactor - bob * 0.9;
      _pos.set(x + 0.11 * shadowScale, 0.022, z + 0.17 * shadowScale);
      _quat.identity();
      _scale.set(shadowScale, 1, shadowScale * 1.18);
      _mat4.compose(_pos, _quat, _scale);
      this.shadowDiscMesh.setMatrixAt(this.shadowDiscCursor++, _mat4);
    }
  }

  public pushWaveBarrel(
    x: number,
    z: number,
    pulsePhase: number,
    hitFlash: number,
    hpRatio: number
  ): void {
    const idx = this.waveBarrelMesh.count;
    if (idx >= MAX_WAVE_BARRELS) {
      return;
    }
    this.waveBarrelMesh.count = idx + 1;
    this.waveBarrelOutlineMesh.count = idx + 1;
    this.waveBarrelGlowMesh.count = idx + 1;

    const bob = hitFlash * 0.05;
    const tilt = Math.sin(pulsePhase * 7.5) * hitFlash * 0.10;
    const bScale = 1.06 + hitFlash * 0.12;
    _pos.set(x, bob, z);
    _euler.set(0, Math.sin(pulsePhase * 0.6) * 0.12, tilt);
    _quat.setFromEuler(_euler);
    _scale.set(bScale, bScale * (1 - hitFlash * 0.08), bScale);
    _mat4.compose(_pos, _quat, _scale);
    this.waveBarrelMesh.setMatrixAt(idx, _mat4);

    const ringScale = 1.0 + 0.18 * Math.sin(pulsePhase * 5.0) + (1 - hpRatio) * 0.24;
    _pos.set(x, 0.035, z);
    _quat.identity();
    _scale.set(ringScale, 1, ringScale);
    _mat4.compose(_pos, _quat, _scale);
    this.waveBarrelGlowMesh.setMatrixAt(idx, _mat4);

    if (this.shadowDiscCursor < MAX_SHADOW_DISCS) {
      _pos.set(x + 0.16, 0.022, z + 0.24);
      _quat.identity();
      _scale.set(1.55, 1, 1.84);
      _mat4.compose(_pos, _quat, _scale);
      this.shadowDiscMesh.setMatrixAt(this.shadowDiscCursor++, _mat4);
    }
  }

  public pushHeavyEnemySoldier(
    x: number,
    z: number,
    phase: number,
    hitFlash: number,
    isMarching = true
  ): void {
    const idx = this.heavyEnemyMesh.count;
    if (idx >= MAX_HEAVY_ENEMY_INSTANCES) {
      return;
    }
    this.heavyEnemyMesh.count = idx + 1;
    this.heavyEnemyOutlineMesh.count = idx + 1;

    const bob = isMarching ? Math.abs(Math.sin(phase * 0.85)) * 0.058 : 0;
    const roll = isMarching ? Math.sin(phase * 0.85) * 0.042 : 0;
    const scalePop = HEAVY_ENEMY_SCALE * (1 + hitFlash * 0.10);

    _pos.set(x, bob, z);
    _euler.set(isMarching ? 0.09 : 0.03, 0, roll);
    _quat.setFromEuler(_euler);
    _scale.set(scalePop, scalePop, scalePop);
    _mat4.compose(_pos, _quat, _scale);
    this.heavyEnemyMesh.setMatrixAt(idx, _mat4);
    this.heavyHitFlashAttr.setX(idx, hitFlash);
    this.heavyStrideScaleAttr.setX(idx, isMarching ? 1.0 : 0.04);
    this.heavyStridePhaseAttr.setX(idx, phase * 0.85);

    if (this.shadowDiscCursor < MAX_SHADOW_DISCS) {
      const shadowScale = 1.82 - bob * 0.9;
      _pos.set(x + 0.12 * shadowScale, 0.022, z + 0.19 * shadowScale);
      _quat.identity();
      _scale.set(shadowScale, 1, shadowScale * 1.22);
      _mat4.compose(_pos, _quat, _scale);
      this.shadowDiscMesh.setMatrixAt(this.shadowDiscCursor++, _mat4);
    }
  }

  public finishEnemyFrame(): void {
    for (let arch = 0; arch < 3; arch++) {
      const archMesh = this.enemyArchetypeMeshes[arch];
      if (archMesh.count > 0) {
        archMesh.instanceMatrix.needsUpdate = true;
        this.enemyArchetypeHitFlash[arch].needsUpdate = true;
        this.enemyArchetypeStrideScale[arch].needsUpdate = true;
        this.enemyArchetypeStridePhase[arch].needsUpdate = true;
        this.enemyArchetypePalette[arch].needsUpdate = true;
      }
    }
    if (this.heavyEnemyMesh.count > 0) {
      this.heavyEnemyMesh.instanceMatrix.needsUpdate = true;
      this.heavyHitFlashAttr.needsUpdate = true;
      this.heavyStrideScaleAttr.needsUpdate = true;
      this.heavyStridePhaseAttr.needsUpdate = true;
    }
    if (this.waveBarrelMesh.count > 0) {
      this.waveBarrelMesh.instanceMatrix.needsUpdate = true;
      this.waveBarrelGlowMesh.instanceMatrix.needsUpdate = true;
    }
    this.shadowDiscMesh.count = this.shadowDiscCursor;
    if (this.shadowDiscCursor > 0) {
      this.shadowDiscMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public syncRagdolls(pool: RagdollPool, alpha = 1): void {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    let pCount = 0;
    let eCount = 0;
    const n = pool.activeCount;

    for (let i = 0; i < n; i++) {
      const rawMaxAge = pool.maxAge[i];
      const maxAge = Number.isFinite(rawMaxAge) && rawMaxAge > 0.0001 ? rawMaxAge : 0.0001;
      const lifeLeft = 1 - pool.age[i] / maxAge;
      const baseScale = pool.isEnemy[i] === 1 ? ENEMY_MODEL_SCALE : COMMANDO_MODEL_SCALE;
      const s = baseScale * (lifeLeft < 0.3 ? Math.max(0.05, lifeLeft / 0.3) : 1.0);

      const ix = pool.prevX[i] + (pool.x[i] - pool.prevX[i]) * a;
      const iy = pool.prevY[i] + (pool.y[i] - pool.prevY[i]) * a;
      const iz = pool.prevZ[i] + (pool.z[i] - pool.prevZ[i]) * a;
      const irx = pool.prevRx[i] + (pool.rx[i] - pool.prevRx[i]) * a;
      const iry = pool.prevRy[i] + (pool.ry[i] - pool.prevRy[i]) * a;
      const irz = pool.prevRz[i] + (pool.rz[i] - pool.prevRz[i]) * a;

      _pos.set(ix, iy, iz);
      _euler.set(irx, iry, irz);
      _quat.setFromEuler(_euler);
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);

      if (pool.isEnemy[i] === 1) {
        if (eCount < MAX_RAGDOLL_INSTANCES) {
          this.enemyRagdollMesh.setMatrixAt(eCount++, _mat4);
        }
      } else if (pCount < MAX_RAGDOLL_INSTANCES) {
        this.playerRagdollMesh.setMatrixAt(pCount++, _mat4);
      }
    }

    this.playerRagdollMesh.count = pCount;
    this.playerRagdollOutlineMesh.count = pCount;
    this.enemyRagdollMesh.count = eCount;
    this.enemyRagdollOutlineMesh.count = eCount;
    if (pCount > 0) {
      this.playerRagdollMesh.instanceMatrix.needsUpdate = true;
    }
    if (eCount > 0) {
      this.enemyRagdollMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public syncBullets(pool: BulletPool, activeEmitterCount = 1, alpha = 1): void {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    // Smoothly attenuate dense late-game volleys (> 18 emitters) so frontliners & HP labels stay crisp
    const fadeT = computeVolleyFadeT(activeEmitterCount);
    const volleyIntensity = (1.0 - fadeT) + VOLLEY_MIN_INTENSITY * fadeT;
    const widthScale = (1.0 - fadeT) + VOLLEY_MIN_WIDTH_SCALE * fadeT;
    this.bulletUniforms.uVolleyIntensity.value = volleyIntensity;
    this.lastVolleyWidthScale = widthScale;

    const n = pool.activeCount;
    const visualCount = Math.min(n, 140);
    const isUnicorn = this.activeSkinTheme === 'UNICORN';
    let streakCount = 0;
    let arrowCount = 0;

    for (let k = 0; k < visualCount; k++) {
      const i = visualCount < n ? Math.floor((k * n) / visualCount) : k;
      const tier = pool.weaponTier[i];
      const rawOvercharge = pool.overchargeRank[i];
      const overcharge =
        rawOvercharge > 0 ? Math.min(MAX_WEAPON_OVERCHARGE, rawOvercharge) : 0;
      const px = pool.prevX[i] + (pool.x[i] - pool.prevX[i]) * a;
      const py = pool.prevY[i] + (pool.y[i] - pool.prevY[i]) * a;
      const pz = pool.prevZ[i] + (pool.z[i] - pool.prevZ[i]) * a;
      _pos.set(px, py, pz);
      // Parallel straight-ahead along -Z (yaw = 0 when vx = 0, vz < 0)
      const yaw = Math.atan2(pool.vx[i], pool.vz[i]);
      _euler.set(0, yaw + Math.PI, 0);
      _quat.setFromEuler(_euler);
      const s = pool.scale[i];

      if (tier <= 1 && overcharge === 0) {
        if (streakCount >= this.bulletCapacity) {
          continue;
        }
        // Lv1: Razor-sharp elongated streak / starlight dart
        if (isUnicorn) {
          _scale.set(s * 0.84 * widthScale, s * 0.84 * widthScale, s * 0.98);
          _color.copy(UNI_LV1_COLOR);
        } else {
          _scale.set(s * 0.80 * widthScale, s * 0.80 * widthScale, s * 0.98);
          _color.copy(TAC_LV1_COLOR);
        }
        _mat4.compose(_pos, _quat, _scale);
        this.bulletMesh.setMatrixAt(streakCount, _mat4);
        this.bulletMesh.setColorAt(streakCount, _color);
        streakCount++;
      } else {
        if (arrowCount >= this.bulletCapacity) {
          continue;
        }
        if (overcharge >= 1) {
          // Overcharge MK-II / MK-III / MK-IV: sharper, elongated golden & prismatic HDR spear bolts
          if (overcharge === 1) {
            _scale.set(s * 1.12 * widthScale, s * 0.96 * widthScale, s * 1.48);
            const shimmer =
              0.5 + 0.5 * Math.sin(px * 1.10 - pz * 0.25 + pool.age[i] * 9.0 + i * 0.45);
            if (isUnicorn) {
              _colorAlt.copy(UNI_OC2_ROSE).lerp(UNI_OC2_GOLD, 0.48 + shimmer * 0.40);
            } else {
              _colorAlt.copy(TAC_OC2_CYAN_GOLD).lerp(TAC_OC2_GOLD, 0.55 + shimmer * 0.35);
            }
            _color.setRGB(_colorAlt.r * 1.18, _colorAlt.g * 1.18, _colorAlt.b * 1.18);
          } else if (overcharge === 2) {
            _scale.set(s * 1.18 * widthScale, s * 1.00 * widthScale, s * 1.64);
            const pulse =
              0.5 + 0.5 * Math.sin(px * 1.25 - pz * 0.30 + pool.age[i] * 11.0 + i * 0.55);
            _colorAlt.copy(OC3_SOLAR_GOLD).lerp(OC3_MOLTEN_CORE, 0.22 + pulse * 0.48);
            _color.setRGB(_colorAlt.r * 1.28, _colorAlt.g * 1.28, _colorAlt.b * 1.28);
          } else {
            _scale.set(s * 1.24 * widthScale, s * 1.04 * widthScale, s * 1.80);
            const hue = (((px * 0.22 - pz * 0.05 + pool.age[i] * 2.4 + i * 0.19) % 1) + 1) % 1;
            _colorAlt.setHSL(hue, 1.0, 0.58, THREE.SRGBColorSpace);
            _colorAlt.lerp(OC4_PRISM_GOLD, 0.28);
            _color.setRGB(_colorAlt.r * 1.36, _colorAlt.g * 1.36, _colorAlt.b * 1.36);
          }
        } else if (isUnicorn) {
          // Lv2–Lv5 Unicorn: Distinct tier-escalating saturated colors and visual silhouettes
          if (tier === 2) {
            // Lv2: Radiant violet-magenta horn bolt
            _scale.set(s * 0.88 * widthScale, s * 0.86 * widthScale, s * 0.98);
            _color.copy(UNI_LV2_COLOR);
          } else if (tier === 3) {
            // Lv3: Shimmering golden-rose wing lance
            _scale.set(s * 1.00 * widthScale, s * 0.92 * widthScale, s * 1.08);
            const shimmer = 0.5 + 0.5 * Math.sin(px * 0.95 - pz * 0.22 + pool.age[i] * 7.5);
            _color.copy(UNI_LV3_GOLD).lerp(UNI_LV3_ROSE, shimmer * 0.34);
          } else if (tier === 4) {
            // Lv4: Vivid cycling ROYGBIV prism laser (sleek long rotary needle, stable across swap-remove)
            _scale.set(s * 0.78 * widthScale, s * 0.82 * widthScale, s * 1.24);
            const hue = (((px * 0.22 - pz * 0.045 + pool.age[i] * 1.65) % 1) + 1) % 1;
            _color.setHSL(hue, 1.0, 0.54, THREE.SRGBColorSpace);
          } else {
            // Lv5: Wide royal iridescent magenta-gold piercing star-wave
            _scale.set(s * 1.28 * widthScale, s * 0.98 * widthScale, s * 1.12);
            const irid = 0.5 + 0.5 * Math.sin(px * 1.15 - pz * 0.28 + pool.age[i] * 9.0);
            _colorAlt.copy(UNI_LV5_MAGENTA).lerp(UNI_LV5_GOLD, irid * 0.58);
            _color.setRGB(_colorAlt.r * 1.02, _colorAlt.g * 1.02, _colorAlt.b * 1.02);
          }
        } else {
          // Lv2–Lv5 Tactical: Distinct tier-escalating saturated colors and visual silhouettes
          if (tier === 2) {
            // Lv2: Hyper-sky blue twin-crisp SMG dart
            _scale.set(s * 0.84 * widthScale, s * 0.82 * widthScale, s * 0.96);
            _color.copy(TAC_LV2_COLOR);
          } else if (tier === 3) {
            // Lv3: Blazing amber-gold assault lance
            _scale.set(s * 0.98 * widthScale, s * 0.92 * widthScale, s * 1.06);
            _color.copy(TAC_LV3_COLOR);
          } else if (tier === 4) {
            // Lv4: Roaring crimson-orange rotary laser (sleek long needle!)
            _scale.set(s * 0.76 * widthScale, s * 0.80 * widthScale, s * 1.28);
            _color.copy(TAC_LV4_COLOR);
          } else {
            // Lv5: Wide blazing turquoise-cyan piercing plasma crescent
            _scale.set(s * 1.28 * widthScale, s * 0.98 * widthScale, s * 1.12);
            _color.setRGB(
              TAC_LV5_COLOR.r * 1.02,
              TAC_LV5_COLOR.g * 1.02,
              TAC_LV5_COLOR.b * 1.02
            );
          }
        }
        _mat4.compose(_pos, _quat, _scale);
        this.bulletArrowheadMesh.setMatrixAt(arrowCount, _mat4);
        this.bulletArrowheadMesh.setColorAt(arrowCount, _color);
        arrowCount++;
      }
    }

    this.bulletMesh.count = streakCount;
    this.bulletArrowheadMesh.count = arrowCount;
    if (streakCount > 0) {
      this.bulletMesh.instanceMatrix.needsUpdate = true;
      if (this.bulletMesh.instanceColor) {
        this.bulletMesh.instanceColor.needsUpdate = true;
      }
    }
    if (arrowCount > 0) {
      this.bulletArrowheadMesh.instanceMatrix.needsUpdate = true;
      if (this.bulletArrowheadMesh.instanceColor) {
        this.bulletArrowheadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public syncParticles(pool: ParticlePool, alpha = 1): void {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    const n = pool.activeCount;
    this.particleMesh.count = n;
    for (let i = 0; i < n; i++) {
      const lifeRatio = 1 - pool.age[i] / pool.maxAge[i];
      const s = Math.max(0.01, pool.baseScale[i] * lifeRatio);
      const ix = pool.prevX[i] + (pool.x[i] - pool.prevX[i]) * a;
      const iy = pool.prevY[i] + (pool.y[i] - pool.prevY[i]) * a;
      const iz = pool.prevZ[i] + (pool.z[i] - pool.prevZ[i]) * a;
      _pos.set(ix, iy, iz);
      const rot = pool.age[i] * pool.spin[i];
      _euler.set(rot, rot * 0.7, rot * 0.35);
      _quat.setFromEuler(_euler);
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);
      this.particleMesh.setMatrixAt(i, _mat4);

      const r = pool.colorR[i];
      const g = pool.colorG[i];
      const b = pool.colorB[i];
      const hdr = r + g + b > 1.35 ? 1.45 : 1.0;
      _color.setRGB(r * hdr, g * hdr, b * hdr);
      this.particleMesh.setColorAt(i, _color);
    }
    if (n > 0) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }
  }
}
