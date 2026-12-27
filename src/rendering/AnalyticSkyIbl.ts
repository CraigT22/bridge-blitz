import * as THREE from 'three';
import type { SkinThemeId } from '../core/types';
import type { BiomeVisualPalette } from './ProceduralTextures';

export interface AnalyticSkyIblUniforms {
  readonly uIblZenith: { value: THREE.Color };
  readonly uIblBand: { value: THREE.Color };
  readonly uIblHorizon: { value: THREE.Color };
  readonly uIblCelestial: { value: THREE.Color };
  readonly uIblGround: { value: THREE.Color };
  readonly uIblStudioAccent: { value: THREE.Color };
  readonly uIblStrength: { value: number };
  readonly uIblStudioMode: { value: number };
  readonly uIblUnicornSheen: { value: number };
}

/**
 * Singleton shared uniforms for zero-FBO Analytic Sky-Hemisphere IBL.
 * Updated in-place on biome/skin/Armory transitions (zero allocations, zero PMREMGenerator,
 * zero HalfFloat FBOs — 100% Pixel 10 XL / Android WebView safe).
 */
export const SHARED_SKY_IBL_UNIFORMS: AnalyticSkyIblUniforms = {
  uIblZenith: { value: new THREE.Color(0x060c1d) },
  uIblBand: { value: new THREE.Color(0x184467) },
  uIblHorizon: { value: new THREE.Color(0x256586) },
  uIblCelestial: { value: new THREE.Color(0x6ad4f8) },
  uIblGround: { value: new THREE.Color(0x112034) },
  uIblStudioAccent: { value: new THREE.Color(0x28f2d4) },
  uIblStrength: { value: 1.0 },
  uIblStudioMode: { value: 0.0 },
  uIblUnicornSheen: { value: 0.0 },
};

export function updateSharedSkyIbl(
  palette: BiomeVisualPalette,
  skinTheme: SkinThemeId,
  isArmory: boolean
): void {
  SHARED_SKY_IBL_UNIFORMS.uIblZenith.value.setHex(palette.skyZenithHex);
  SHARED_SKY_IBL_UNIFORMS.uIblBand.value.setHex(palette.skyBandHex);
  SHARED_SKY_IBL_UNIFORMS.uIblHorizon.value.setHex(palette.skyHorizonHex);
  SHARED_SKY_IBL_UNIFORMS.uIblCelestial.value.setHex(palette.skyCelestialHex);
  SHARED_SKY_IBL_UNIFORMS.uIblGround.value.setHex(palette.hemiGroundHex);
  SHARED_SKY_IBL_UNIFORMS.uIblStudioAccent.value.setHex(palette.armoryAccentHex);
  SHARED_SKY_IBL_UNIFORMS.uIblStudioMode.value = isArmory ? 1.0 : 0.0;
  SHARED_SKY_IBL_UNIFORMS.uIblUnicornSheen.value = skinTheme === 'UNICORN' ? 1.0 : 0.0;
  SHARED_SKY_IBL_UNIFORMS.uIblStrength.value = skinTheme === 'UNICORN' ? 0.92 : 1.08;
}

export interface AnalyticIblOptions {
  /** Multiplier for indirect sky specular & diffuse bounce (default 1.0). */
  strength?: number;
  /** Enables theme-adaptive wet-puddle / pearlescent sheen modulation for the bridge deck. */
  isDeck?: boolean;
  /** Forces studio softbox reflections (used on Armory pedestals/apron). */
  forceStudio?: boolean;
}

/**
 * Injects zero-FBO analytic sky-hemisphere + celestial lobe + Armory studio softbox IBL
 * directly into Three.js's `#include <lights_fragment_maps>` hook so GGX roughness,
 * metalness F0, normalMap perturbation, and ACES Filmic tone mapping all work physically.
 * Strictly GLSL ES 3.00 / PowerVR safe (all pow() bases >= 0.0001).
 */
export function injectAnalyticSkyIblIntoShader(
  shader: THREE.WebGLProgramParametersWithUniforms,
  options: AnalyticIblOptions = {}
): void {
  const strengthStr = (options.strength ?? 1.0).toFixed(3);
  const isDeck = Boolean(options.isDeck);
  const forceStudio = Boolean(options.forceStudio);

  shader.uniforms.uIblZenith = SHARED_SKY_IBL_UNIFORMS.uIblZenith;
  shader.uniforms.uIblBand = SHARED_SKY_IBL_UNIFORMS.uIblBand;
  shader.uniforms.uIblHorizon = SHARED_SKY_IBL_UNIFORMS.uIblHorizon;
  shader.uniforms.uIblCelestial = SHARED_SKY_IBL_UNIFORMS.uIblCelestial;
  shader.uniforms.uIblGround = SHARED_SKY_IBL_UNIFORMS.uIblGround;
  shader.uniforms.uIblStudioAccent = SHARED_SKY_IBL_UNIFORMS.uIblStudioAccent;
  shader.uniforms.uIblStrength = SHARED_SKY_IBL_UNIFORMS.uIblStrength;
  shader.uniforms.uIblStudioMode = SHARED_SKY_IBL_UNIFORMS.uIblStudioMode;
  shader.uniforms.uIblUnicornSheen = SHARED_SKY_IBL_UNIFORMS.uIblUnicornSheen;

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      /* glsl */ `
      #include <common>
      uniform vec3 uIblZenith;
      uniform vec3 uIblBand;
      uniform vec3 uIblHorizon;
      uniform vec3 uIblCelestial;
      uniform vec3 uIblGround;
      uniform vec3 uIblStudioAccent;
      uniform float uIblStrength;
      uniform float uIblStudioMode;
      uniform float uIblUnicornSheen;

      vec3 evalAnalyticSkyEnv(vec3 dir, float rough) {
        float y = dir.y;
        // Broaden horizon band as roughness rises (cheap analytic prefilter approximation)
        float spread = 0.14 + rough * 0.55;
        float upT = smoothstep(-0.08, spread, y);
        float zenT = smoothstep(0.18, 0.85, y);
        vec3 skyGrad = mix(uIblHorizon, uIblBand, upT);
        skyGrad = mix(skyGrad, uIblZenith, zenT);
        float gndT = smoothstep(0.06, -0.35 - rough * 0.25, y);
        vec3 envCol = mix(skyGrad, uIblGround * 1.15, gndT);

        // Celestial evening sun/moon specular lobe matching sky dome moonDir (-0.24, 0.088, -0.966)
        vec3 celDir = normalize(vec3(-0.24, 0.14, -0.96));
        float celCos = max(0.0001, dot(dir, celDir));
        float lobeExp = mix(42.0, 3.2, clamp(rough * rough, 0.0, 1.0));
        float lobeEnergy = mix(1.85, 0.26, rough);
        envCol += uIblCelestial * pow(celCos, lobeExp) * lobeEnergy;
        envCol += uIblHorizon * pow(celCos, 4.0) * 0.24;

        // Opposite-flank subtle rim fill bounce
        vec3 rimDir = normalize(vec3(0.52, 0.22, 0.82));
        float rimCos = max(0.0001, dot(dir, rimDir));
        envCol += mix(uIblBand, uIblCelestial, 0.35) * pow(rimCos, mix(14.0, 2.5, rough)) * 0.22;

        return envCol;
      }

      vec3 evalAnalyticStudioEnv(vec3 dir, float rough) {
        // Overhead crisp studio softbox + cool/warm rim strips for Armory turntable showcase
        float y = dir.y;
        vec3 base = mix(vec3(0.05, 0.06, 0.10), vec3(0.24, 0.28, 0.36), smoothstep(-0.2, 0.85, y));
        vec3 keyBoxDir = normalize(vec3(-0.25, 0.78, 0.56));
        float keyCos = max(0.0001, dot(dir, keyBoxDir));
        float keyExp = mix(36.0, 3.5, clamp(rough * rough, 0.0, 1.0));
        base += vec3(1.15, 1.12, 1.06) * pow(keyCos, keyExp) * mix(1.45, 0.32, rough);

        vec3 backRimDir = normalize(vec3(0.35, 0.32, -0.88));
        float backCos = max(0.0001, dot(dir, backRimDir));
        base += uIblStudioAccent * pow(backCos, mix(24.0, 3.0, rough)) * mix(0.95, 0.24, rough);

        // Horizontal studio wall light strip reflection
        float ringBand = exp(-y * y * mix(22.0, 3.5, rough));
        base += mix(vec3(0.35, 0.42, 0.56), uIblStudioAccent, 0.55) * ringBand * 0.34;
        return base;
      }
      `
    )
    .replace(
      '#include <lights_fragment_maps>',
      /* glsl */ `
      #include <lights_fragment_maps>
      {
        vec3 iblWorldN = inverseTransformDirection( geometryNormal, viewMatrix );
        vec3 iblWorldV = inverseTransformDirection( geometryViewDir, viewMatrix );
        vec3 iblRefl = reflect( -iblWorldV, iblWorldN );
        float iblRough = clamp( material.roughness, 0.06, 0.98 );
        float studioMix = ${forceStudio ? '1.0' : 'uIblStudioMode'};
        vec3 envSpec = mix(
          evalAnalyticSkyEnv( iblRefl, iblRough ),
          evalAnalyticStudioEnv( iblRefl, iblRough ),
          studioMix
        );
        vec3 envDiff = mix(
          evalAnalyticSkyEnv( iblWorldN, 0.92 ),
          evalAnalyticStudioEnv( iblWorldN, 0.92 ),
          studioMix
        );
        float iblGain = uIblStrength * ${strengthStr};
        ${
          isDeck
            ? /* glsl */ `
        // Theme-adaptive deck reflection sheen:
        // Tactical: crisp wet-puddle sky reflections in smooth pockets (low roughness)
        // Unicorn: cleaner pearlescent starlight sheen with subtle pastel sky tint
        float wetness = 1.0 - smoothstep( 0.12, 0.58, iblRough );
        float tacticalBoost = mix( 0.55, 1.48, wetness );
        float unicornBoost = mix( 0.52, 1.05, wetness );
        vec3 unicornPearl = mix( envSpec, mix( envSpec, uIblHorizon * 1.15 + vec3(0.10, 0.08, 0.14), 0.38 ), wetness );
        envSpec = mix( envSpec * tacticalBoost, unicornPearl * unicornBoost, uIblUnicornSheen );
        `
            : ''
        }
        radiance += envSpec * iblGain;
        iblIrradiance += envDiff * ( iblGain * 0.28 );
      }
      `
    );
}

/**
 * Attaches zero-FBO analytic sky/studio IBL to a standalone MeshStandardMaterial.
 */
export function applyAnalyticSkyIbl(
  mat: THREE.MeshStandardMaterial,
  cacheKey: string,
  options: AnalyticIblOptions = {}
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    injectAnalyticSkyIblIntoShader(shader, options);
  };
}
