import * as THREE from 'three';
import type { BoardLayout, GraphicsQuality, SkinThemeId, SplitLaneCount } from '../core/types';
import {
  SPLIT_2LANE_DIVIDER_X,
  SPLIT_LEFT_DIVIDER_X,
  SPLIT_RIGHT_DIVIDER_X,
} from '../math/formationMath';
import { applyAnalyticSkyIbl } from './AnalyticSkyIbl';
import {
  createProceduralSurfaceTextures,
  getBiomeIndex,
  getBiomeVisualPalette,
  getSharedStripShadowTexture,
  setRawShaderColorHex,
  type RoadwayTextures,
} from './ProceduralTextures';

const WATER_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCamPos;
  uniform vec3 uDeepCol;
  uniform vec3 uSeaCol;
  uniform vec3 uSkyCol;
  uniform vec3 uZenithCol;
  uniform vec3 uBandCol;
  uniform vec3 uHorizonCol;
  uniform vec3 uFlareCol;
  uniform vec3 uSpecCol;
  uniform vec3 uFogCol;
  uniform vec3 uSssCol;
  uniform vec3 uLampCol;
  uniform vec3 uBeaconCol;
  uniform float uTerminusZ;
  uniform float uQualityMed;
  varying vec3 vWorldPos;

  vec3 safeNormalize(vec3 v) {
    return v / max(0.0001, length(v));
  }

  void main() {
    vec2 p = vWorldPos.xz;
    float dist = length(uCamPos.xz - p);
    float swellDetailFade = 1.0 - smoothstep(55.0, 210.0, dist);
    float nearFade = 1.0 - smoothstep(26.0, 135.0, dist);
    float foamFade = 1.0 - smoothstep(22.0, 112.0, dist);
    float farGradSoften = 1.0 - smoothstep(110.0, 290.0, dist) * 0.65;

    // Gentle low-frequency domain warp breaks periodic straight lines & Cartesian lattice symmetry
    vec2 warp = vec2(
      sin(p.y * 0.053 + p.x * 0.029 + uTime * 0.41) + 0.55 * sin(p.y * 0.097 - p.x * 0.061 - uTime * 0.33),
      cos(p.x * 0.047 - p.y * 0.031 + uTime * 0.37) + 0.55 * cos(p.x * 0.089 + p.y * 0.057 - uTime * 0.29)
    );
    vec2 pw = p + warp * 2.1;
    vec2 pf = pw + warp.yx * 1.15;

    // 4 incommensurate, non-orthogonal swell vectors (17°, 52°, 83°, 128°; zero orthogonal pairs)
    vec2 k1 = vec2(0.085, 0.026);
    vec2 k2 = vec2(0.081, 0.103);
    vec2 k3 = vec2(0.024, 0.195);
    vec2 k4 = vec2(-0.172, 0.220);

    float ph1 = dot(pw, k1) + uTime * 1.13;
    float ph2 = dot(pw, k2) - uTime * 0.89 + 1.1;
    float ph3 = dot(pw, k3) + uTime * 1.67 + 2.4;
    float ph4 = dot(pw, k4) - uTime * 1.39 + 3.8;

    float waveElev =
      sin(ph1) * 0.26 +
      sin(ph2) * 0.20 +
      sin(ph3) * 0.12 * swellDetailFade +
      sin(ph4) * 0.07 * nearFade;

    // Primary shimmer ripple vectors (r3/r4 harmonics skipped cleanly in MED quality)
    vec2 r1 = vec2(0.340, 0.117);
    vec2 r2 = vec2(0.288, 0.396);
    float rp1 = dot(pf, r1) + uTime * 1.95;
    float rp2 = dot(pf, r2) - uTime * 1.47 + 1.3;

    // Multi-directional analytic wave derivatives (slightly calmer for cleaner evening reflections)
    vec2 grad =
      (k1 * (cos(ph1) * 0.96) + k2 * (cos(ph2) * 0.66)) * farGradSoften +
      k3 * (cos(ph3) * 0.36 * swellDetailFade) +
      k4 * (cos(ph4) * 0.20 * nearFade) +
      r1 * (cos(rp1) * 0.20 * nearFade) +
      r2 * (cos(rp2) * 0.14 * nearFade);

    float chop = sin(rp1) * 0.34 + sin(rp2) * 0.28;
    if (uQualityMed < 0.5) {
      vec2 r3 = vec2(0.093, 0.663);
      vec2 r4 = vec2(-0.523, 0.720);
      float rp3 = dot(pf, r3) + uTime * 2.31 + 2.7;
      float rp4 = dot(pf, r4) - uTime * 1.73 + 4.1;
      grad +=
        r3 * (cos(rp3) * 0.08 * foamFade) +
        r4 * (cos(rp4) * 0.05 * foamFade);
      chop += sin(rp3) * 0.22 + sin(rp4) * 0.16;
    }

    vec3 N = safeNormalize(vec3(-grad.x, 1.0, -grad.y));
    vec3 V = safeNormalize(uCamPos - vWorldPos);
    vec3 R = reflect(-V, N);
    float ry = max(0.0, R.y);

    // Schlick Fresnel sky mirror reflection (strictly positive pow base for mobile GLSL ES)
    float NoV = clamp(dot(N, V), 0.02, 0.9999);
    float fresnel = pow(max(0.0001, 1.0 - NoV), 3.6);

    // Analytic sky dome mirror: horizon -> band -> zenith (+ aurora ribbon & blockade flare in HD)
    vec3 skyMirror = mix(uHorizonCol, uBandCol, smoothstep(0.0, 0.19, ry));
    skyMirror = mix(skyMirror, uZenithCol, smoothstep(0.16, 0.68, ry));
    skyMirror = mix(skyMirror, uSkyCol, 0.24);

    if (uQualityMed < 0.5) {
      // Reflected right-horizon flare & soft aurora ribbon dancing on the bay
      vec3 siegeDir = safeNormalize(vec3(0.52, 0.06, -0.85));
      float siegeCos = max(0.0001, dot(R, siegeDir));
      skyMirror += uFlareCol * pow(max(0.0001, siegeCos), 7.5) * 0.34;

      float auroraWave = sin(R.x * 5.2 + R.z * 2.4 + uTime * 0.25) * 0.055;
      float auroraDist = abs(ry - (0.20 + auroraWave));
      float auroraRefl = exp(-auroraDist * auroraDist * 85.0) * smoothstep(0.03, 0.14, ry) * smoothstep(-0.2, 0.7, -R.z);
      skyMirror += mix(uFlareCol, uSpecCol, 0.45) * auroraRefl * 0.26;
    }

    float crestMix = smoothstep(-0.38, 0.42, waveElev);
    vec3 col = mix(uDeepCol, uSeaCol, crestMix);

    // Celestial direction drives specular glitter in both HD/MED and wave-crest SSS in HD
    vec3 celestialDir = safeNormalize(vec3(-0.26, 0.18, -0.94));
    if (uQualityMed < 0.5) {
      // Thin-crest backlit subsurface scattering glow aligned to celestial direction
      float sssForward = pow(max(0.0001, dot(V, -celestialDir) * 0.5 + 0.5), 2.4);
      float crestSss = smoothstep(0.08, 0.50, waveElev) * sssForward * swellDetailFade;
      col += uSssCol * crestSss * 0.24;
    }

    // Blend mirrored evening sky over ocean body via Fresnel
    col = mix(col, skyMirror, clamp(fresnel * 0.84 + 0.10, 0.0, 0.92));

    // Celestial specular glitter path aligned with sky moon/sun across the bay
    vec3 H = safeNormalize(celestialDir + V);
    float NoH = max(0.0001, dot(N, H));
    float specTight = pow(max(0.0001, NoH), 104.0);
    float specBroad = pow(max(0.0001, NoH), 16.0);
    col += uSpecCol * specTight * 1.55;
    col += mix(uHorizonCol, uSpecCol, 0.50) * specBroad * 0.40;

    // Periodic analytic reflections of viaduct streetlamps (worldZ == 20 mod 40) & tower beacons (worldZ == 40 mod 80)
    // Cleanly masked off behind uTerminusZ so open ocean behind Boss never reflects phantom bridge lights!
    float hasBridge = smoothstep(uTerminusZ - 2.5, uTerminusZ + 3.5, p.y);
    if (uQualityMed < 0.5) {
      float reflFade = (1.0 - smoothstep(32.0, 175.0, dist)) * hasBridge;
      if (reflFade > 0.005) {
        vec2 pr = p + N.xz * 7.8;
        float flankLampX = abs(abs(pr.x) - 8.4);
        float lampDz = abs(mod(pr.y, 40.0) - 20.0);
        float lampColRefl = exp(-flankLampX * flankLampX * 0.10) * exp(-lampDz * lampDz * 0.028);
        float rippleSpark = 0.62 + 0.38 * smoothstep(-0.15, 0.45, sin(rp1) + cos(rp2) * 0.7);
        col += uLampCol * lampColRefl * rippleSpark * reflFade * 0.46;

        float flankTowerX = abs(abs(pr.x) - 10.2);
        float towerDz = abs(mod(pr.y, 80.0) - 40.0);
        float beaconColRefl = exp(-flankTowerX * flankTowerX * 0.055) * exp(-towerDz * towerDz * 0.012);
        col += uBeaconCol * beaconColRefl * rippleSpark * reflFade * 0.34;
      }
    }

    // Organic summed whitecap foam ribbons riding warped swell crests (zero sin*cos grid product)
    float whitecap = smoothstep(0.38, 0.64, waveElev + chop * 0.18) * foamFade;
    vec3 foamCol = mix(vec3(0.88, 0.92, 0.96), uSpecCol, 0.38);
    col = mix(col, foamCol, whitecap * 0.22);

    // Viaduct shadow band directly beneath widened roadway (masked off past finite campaign terminus!)
    float underBridge = (1.0 - smoothstep(6.5, 12.2, abs(p.x))) * hasBridge;
    col *= (1.0 - underBridge * 0.48);

    // Distance atmospheric horizon blend synchronized with active biome fog
    float dNorm = dist * 0.0044;
    float fogFactor = 1.0 - exp(-(dNorm * dNorm));
    col = mix(col, uFogCol, clamp(fogFactor, 0.0, 0.94));

    // Soft highlight shoulder ONLY on excess > 1.0 (keeps calibrated biome water hues exact)
    vec3 excess = max(col - vec3(1.0), vec3(0.0));
    col = min(col, vec3(1.0)) + excess / (vec3(1.0) + excess * 1.45);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const VOLUMETRIC_CONE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vHeightFrac;

  void main() {
    // Cone geometry spans y in [-1.0, 0.0] in local unit height -> vHeightFrac = 0 at apex, 1 at base
    vHeightFrac = clamp(-position.y, 0.0, 1.0);
    mat4 instMat = modelMatrix;
    #ifdef USE_INSTANCING
      instMat = modelMatrix * instanceMatrix;
    #endif
    vec4 mvPos = viewMatrix * instMat * vec4(position, 1.0);
    vViewPos = mvPos.xyz;
    vec3 wn = mat3(instMat) * normal;
    vec3 vn = mat3(viewMatrix) * wn;
    vViewNormal = vn / max(0.0001, length(vn));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VOLUMETRIC_CONE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uConeColor;
  uniform float uOpacity;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vHeightFrac;

  void main() {
    vec3 rawV = -vViewPos;
    vec3 V = rawV / max(0.0001, length(rawV));
    vec3 N = vViewNormal / max(0.0001, length(vViewNormal));
    float edgeSoft = pow(max(0.0001, abs(dot(N, V))), 2.2);
    // Smooth top entry + soft fade before reaching troop/gate height (~y=1.6m)
    float verticalFade = smoothstep(0.0, 0.18, vHeightFrac) * pow(max(0.0001, 1.0 - vHeightFrac), 1.45);
    // Dissolve smoothly near the camera so foreground cones never wash out outer-lane gates
    float viewDist = length(vViewPos);
    float nearClear = smoothstep(5.5, 14.5, viewDist);
    float farFade = 1.0 - smoothstep(105.0, 215.0, viewDist);
    float alpha = edgeSoft * verticalFade * nearClear * farFade * uOpacity;
    if (alpha < 0.002) discard;
    gl_FragColor = vec4(uConeColor * (1.25 - vHeightFrac * 0.35), alpha);
  }
`;

const BEACON_HALO_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  varying float vDistFade;

  void main() {
    vUv = uv;
    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #else
      vTint = vec3(1.0);
    #endif
    mat4 instMat = modelMatrix;
    #ifdef USE_INSTANCING
      instMat = modelMatrix * instanceMatrix;
    #endif
    vec3 worldCenter = (instMat * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float sx = length(vec3(instMat[0].x, instMat[0].y, instMat[0].z));
    float sy = length(vec3(instMat[1].x, instMat[1].y, instMat[1].z));
    // View-aligned billboard right/up extracted directly from viewMatrix (zero CPU billboarding!)
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = worldCenter + camRight * (position.x * sx) + camUp * (position.y * sy);
    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    float dist = length(mvPos.xyz);
    vDistFade = smoothstep(3.0, 8.0, dist) * (1.0 - smoothstep(140.0, 260.0, dist));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BEACON_HALO_FRAGMENT_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  varying float vDistFade;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 14.0);
    float glow = pow(max(0.0001, 1.0 - r), 2.4) * 0.55;
    float crossStreak = exp(-abs(p.y) * 16.0) * exp(-abs(p.x) * 3.0) * 0.32;
    float alpha = (core + glow + crossStreak) * vDistFade * 0.72;
    vec3 col = mix(vTint, vec3(1.0), core * 0.55);
    gl_FragColor = vec4(col, alpha);
  }
`;

const CHUNK_LENGTH = 40;
const CHUNK_COUNT = 10; // 5 seamless 80m cable-stayed naval viaduct spans!
const MAX_VOLUMETRIC_CONES = 28;
const MAX_BEACON_HALOS = 44;

const _vPos = new THREE.Vector3();
const _vQuat = new THREE.Quaternion();
const _vEuler = new THREE.Euler();
const _vScale = new THREE.Vector3();
const _vMat4 = new THREE.Matrix4();
const _vColor = new THREE.Color();

/**
 * Exact catenary height for each half of an 80m viaduct span:
 * - phase 0: descends from tower saddle (17.4m at localZ=0) to mid-span trough (3.65m at localZ=-40)
 * - phase 1: ascends symmetrically from mid-span trough (3.65m at localZ=0) to next tower saddle (17.4m at localZ=-40)
 */
function sampleCatenaryY(spanPhase: 0 | 1, localZ: number): number {
  const u = Math.max(0, Math.min(1, -localZ / CHUNK_LENGTH));
  const sag = spanPhase === 0 ? 1 - u : u;
  return 4.2 + 27.6 * sag * sag;
}

function createCatenaryCableGeometry(spanPhase: 0 | 1, sideX: number): THREE.TubeGeometry {
  const pts: THREE.Vector3[] = [];
  const steps = 16;
  for (let s = 0; s <= steps; s++) {
    const lz = -(s / steps) * CHUNK_LENGTH;
    pts.push(new THREE.Vector3(sideX, sampleCatenaryY(spanPhase, lz), lz));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 20, 0.17, 8, false);
}

export class BridgeEnvironment {
  public readonly root = new THREE.Group();
  public readonly textures: RoadwayTextures;
  private readonly deckMat: THREE.MeshStandardMaterial;
  private readonly concreteBarrierMat: THREE.MeshStandardMaterial;
  private readonly curbMat: THREE.MeshStandardMaterial;
  private readonly gunmetalMat: THREE.MeshStandardMaterial;
  private readonly towerMat: THREE.MeshStandardMaterial;
  private readonly lampGlowMat: THREE.MeshStandardMaterial;
  private readonly beaconGlowMat: THREE.MeshStandardMaterial;
  private readonly leftConduitMat: THREE.MeshBasicMaterial;
  private readonly rightConduitMat: THREE.MeshBasicMaterial;
  private readonly waterMesh: THREE.Mesh;
  private readonly waterUniforms: {
    uTime: { value: number };
    uCamPos: { value: THREE.Vector3 };
    uDeepCol: { value: THREE.Color };
    uSeaCol: { value: THREE.Color };
    uSkyCol: { value: THREE.Color };
    uZenithCol: { value: THREE.Color };
    uBandCol: { value: THREE.Color };
    uHorizonCol: { value: THREE.Color };
    uFlareCol: { value: THREE.Color };
    uSpecCol: { value: THREE.Color };
    uFogCol: { value: THREE.Color };
    uSssCol: { value: THREE.Color };
    uLampCol: { value: THREE.Color };
    uBeaconCol: { value: THREE.Color };
    uTerminusZ: { value: number };
    uQualityMed: { value: number };
  };
  private readonly volumetricConeMesh: THREE.InstancedMesh;
  private readonly volumetricConeUniforms: {
    uConeColor: { value: THREE.Color };
    uOpacity: { value: number };
  };
  private readonly beaconHaloMesh: THREE.InstancedMesh;
  private readonly lampHaloColor = new THREE.Color(0x74f8ff);
  private readonly beaconHaloColor = new THREE.Color(0xffa438);
  private volumetricDirty = true;
  private readonly chunks: THREE.Group[] = [];
  private readonly bossPlatform: THREE.Group;
  private readonly endBulkheadGroup = new THREE.Group();
  private readonly splitDividerGroup: THREE.Group;
  private readonly leftDividerWall: THREE.Group;
  private readonly rightDividerWall: THREE.Group;
  private dividerRetracted = false;
  private dividerCurrentY = 0;
  private finiteTerminusZ: number | null = null;
  private readonly atmospherePoints: THREE.Points;
  private readonly moteUniforms: {
    uTime: { value: number };
    uSquadZ: { value: number };
    uWeatherMode: { value: number };
    uColorA: { value: THREE.Color };
    uColorB: { value: THREE.Color };
    uColorC: { value: THREE.Color };
  };
  private readonly moteCount = 220;
  private graphicsQuality: GraphicsQuality = 'hd';
  private activeSkinTheme: SkinThemeId | null = null;
  private activeBiomeIndex = -1;

  constructor() {
    this.textures = createProceduralSurfaceTextures();

    // 1. Per-Pixel Analytic Sky/Aurora/Lamp Mirror Ocean Water + Wave-Crest SSS (zero FBOs!)
    this.waterUniforms = {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3(0, 9, 14) },
      uDeepCol: { value: new THREE.Color() },
      uSeaCol: { value: new THREE.Color() },
      uSkyCol: { value: new THREE.Color() },
      uZenithCol: { value: new THREE.Color() },
      uBandCol: { value: new THREE.Color() },
      uHorizonCol: { value: new THREE.Color() },
      uFlareCol: { value: new THREE.Color() },
      uSpecCol: { value: new THREE.Color() },
      uFogCol: { value: new THREE.Color() },
      uSssCol: { value: new THREE.Color() },
      uLampCol: { value: new THREE.Color() },
      uBeaconCol: { value: new THREE.Color() },
      uTerminusZ: { value: -1e6 },
      uQualityMed: { value: 0.0 },
    };
    const waterGeo = new THREE.PlaneGeometry(520, 620, 24, 32);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      uniforms: this.waterUniforms,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.name = 'waterMesh';
    this.waterMesh.position.set(0, -4.6, -210);
    this.root.add(this.waterMesh);

    // Shared PBR Viaduct Materials with Sobel Normal Maps, Calibrated Roughness Maps & Zero-FBO Analytic Sky IBL
    this.deckMat = new THREE.MeshStandardMaterial({
      map: this.textures.albedo,
      normalMap: this.textures.normal,
      normalScale: new THREE.Vector2(0.48, 0.48),
      roughnessMap: this.textures.roughness,
      roughness: 1.0,
      metalness: 0.34,
    });
    applyAnalyticSkyIbl(this.deckMat, 'viaduct-deck-ibl-v1', {
      strength: 1.05,
      isDeck: true,
    });

    this.concreteBarrierMat = new THREE.MeshStandardMaterial({
      color: 0x38485c,
      normalMap: this.textures.concreteNormal,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughnessMap: this.textures.concreteRoughness,
      roughness: 0.92,
      metalness: 0.14,
    });
    applyAnalyticSkyIbl(this.concreteBarrierMat, 'viaduct-concrete-ibl-v1', { strength: 0.45 });

    this.curbMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazardCurb,
      normalMap: this.textures.hazardCurbNormal,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughnessMap: this.textures.hazardCurbRoughness,
      roughness: 0.88,
      metalness: 0.24,
    });
    applyAnalyticSkyIbl(this.curbMat, 'viaduct-curb-ibl-v1', { strength: 0.65 });

    this.gunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x485c74,
      normalMap: this.textures.steelPlateNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: this.textures.steelPlateRoughness,
      roughness: 0.86,
      metalness: 0.62,
    });
    applyAnalyticSkyIbl(this.gunmetalMat, 'viaduct-steel-ibl-v1', { strength: 0.95 });

    const cableSteelMat = new THREE.MeshStandardMaterial({
      color: 0x7a96b2,
      roughness: 0.24,
      metalness: 0.72,
    });
    applyAnalyticSkyIbl(cableSteelMat, 'viaduct-cable-ibl-v1', { strength: 1.0 });

    // Obsidian-Titanium Naval Truss Towers (tinted dynamically per skin & biome)
    this.towerMat = new THREE.MeshStandardMaterial({
      color: 0x243447,
      normalMap: this.textures.steelPlateNormal,
      normalScale: new THREE.Vector2(0.50, 0.50),
      roughnessMap: this.textures.steelPlateRoughness,
      roughness: 0.88,
      metalness: 0.58,
    });
    applyAnalyticSkyIbl(this.towerMat, 'viaduct-steel-ibl-v1', { strength: 0.95 });

    // Viaduct Arc-LED Floodlights (skin & biome reactive)
    this.lampGlowMat = new THREE.MeshStandardMaterial({
      color: 0x74f8ff,
      emissive: 0x1ad8ff,
      emissiveIntensity: 2.3,
      roughness: 0.18,
    });

    // High-Visibility Viaduct & Tower Warning Beacons (skin & biome reactive)
    this.beaconGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffa438,
      emissive: 0xff6218,
      emissiveIntensity: 2.6,
      roughness: 0.2,
    });

    this.leftConduitMat = new THREE.MeshBasicMaterial({ color: 0x24f2d2 });
    this.rightConduitMat = new THREE.MeshBasicMaterial({ color: 0xff3b6b });

    // Shared catenary cable geometries for phase 0 & phase 1 (+25% wider viaduct span!)
    const catenaryGeos: Record<0 | 1, [THREE.TubeGeometry, THREE.TubeGeometry]> = {
      0: [createCatenaryCableGeometry(0, -7.30), createCatenaryCableGeometry(0, 7.30)],
      1: [createCatenaryCableGeometry(1, -7.30), createCatenaryCableGeometry(1, 7.30)],
    };

    // 2. Modular Recycling 80m-Paired Naval Viaduct Chunks
    for (let i = 0; i < CHUNK_COUNT; i++) {
      const spanPhase: 0 | 1 = (i % 2) as 0 | 1;
      const chunk = this.createBridgeChunk(
        spanPhase,
        catenaryGeos[spanPhase],
        this.deckMat,
        this.concreteBarrierMat,
        this.curbMat,
        this.gunmetalMat,
        cableSteelMat,
        this.towerMat,
        this.lampGlowMat,
        this.beaconGlowMat
      );
      chunk.position.z = 40 - i * CHUNK_LENGTH;
      this.chunks.push(chunk);
      this.root.add(chunk);
    }

    // 3. Widened Armored Boss Bastion Platform
    this.bossPlatform = this.createBossPlatform(
      this.deckMat,
      this.concreteBarrierMat,
      this.curbMat,
      this.gunmetalMat,
      this.towerMat,
      this.lampGlowMat,
      this.beaconGlowMat
    );
    this.root.add(this.bossPlatform);

    // 3.2 Instanced Forward Volumetric Streetlamp/Floodlight Cones + Beacon Billboard Halos (2 draw calls total!)
    const coneGeo = new THREE.ConeGeometry(1.0, 1.0, 16, 1, true);
    coneGeo.translate(0, -0.5, 0); // Apex at y=0, base at y=-1.0
    this.volumetricConeUniforms = {
      uConeColor: { value: new THREE.Color(0x1ad8ff) },
      uOpacity: { value: 0.11 },
    };
    const coneMat = new THREE.ShaderMaterial({
      vertexShader: VOLUMETRIC_CONE_VERTEX_SHADER,
      fragmentShader: VOLUMETRIC_CONE_FRAGMENT_SHADER,
      uniforms: this.volumetricConeUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
    });
    this.volumetricConeMesh = new THREE.InstancedMesh(coneGeo, coneMat, MAX_VOLUMETRIC_CONES);
    this.volumetricConeMesh.name = 'volumetricConeMesh';
    this.volumetricConeMesh.frustumCulled = false;
    this.volumetricConeMesh.count = 0;
    this.root.add(this.volumetricConeMesh);

    const haloGeo = new THREE.PlaneGeometry(1.0, 1.0);
    const haloMat = new THREE.ShaderMaterial({
      vertexShader: BEACON_HALO_VERTEX_SHADER,
      fragmentShader: BEACON_HALO_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beaconHaloMesh = new THREE.InstancedMesh(haloGeo, haloMat, MAX_BEACON_HALOS);
    this.beaconHaloMesh.frustumCulled = false;
    this.beaconHaloMesh.count = 0;
    for (let i = 0; i < MAX_BEACON_HALOS; i++) {
      this.beaconHaloMesh.setColorAt(i, _vColor.setRGB(1, 1, 1));
    }
    this.root.add(this.beaconHaloMesh);

    // 3.5 Sculpted Split-Causeway Armored Naval Bulkhead Wall (2-lane & 3-lane dynamic switchable)
    const splitWalls = this.createSplitDividerWall(
      this.concreteBarrierMat,
      this.curbMat,
      this.gunmetalMat,
      this.beaconGlowMat
    );
    this.splitDividerGroup = splitWalls.group;
    this.splitDividerGroup.name = 'splitDividerGroup';
    this.leftDividerWall = splitWalls.leftWall;
    this.leftDividerWall.name = 'splitLeftDividerWall';
    this.rightDividerWall = splitWalls.rightWall;
    this.rightDividerWall.name = 'splitRightDividerWall';
    this.splitDividerGroup.visible = false;
    this.root.add(this.splitDividerGroup);

    // 4. Biome-Matched GPU Weather Particles (Storm Rain SDF / Rising Embers / Arctic Snow / Starlight Sparkles)
    this.moteUniforms = {
      uTime: { value: 0 },
      uSquadZ: { value: 0 },
      uWeatherMode: { value: 0 },
      uColorA: { value: new THREE.Color(0x5ef8e0) },
      uColorB: { value: new THREE.Color(0xffb44c) },
      uColorC: { value: new THREE.Color(0xaed8ff) },
    };
    const dummyPositions = new Float32Array(this.moteCount * 3);
    const moteSeeds = new Float32Array(this.moteCount * 4);
    for (let i = 0; i < this.moteCount; i++) {
      const px = ((i * 37) % 36) - 18;
      const py = 0.4 + ((i * 19) % 13) * 0.78;
      const pz = -((i * 29) % 140) + 15;
      const colSlot = i % 3 === 0 ? 0.0 : i % 5 === 0 ? 1.0 : 2.0;
      const phaseFrac = ((i * 13) % 10) * 0.08;
      moteSeeds[i * 4] = px;
      moteSeeds[i * 4 + 1] = py;
      moteSeeds[i * 4 + 2] = pz;
      moteSeeds[i * 4 + 3] = colSlot + phaseFrac;
    }

    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(dummyPositions, 3));
    moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(moteSeeds, 4));
    const moteMat = new THREE.ShaderMaterial({
      uniforms: this.moteUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSquadZ;
        uniform float uWeatherMode;
        attribute vec4 aSeed;
        varying float vColorIdx;
        varying float vPhase;
        void main() {
          float phase = fract(aSeed.w);
          float mx;
          float my;
          float basePtSize = 15.0 + phase * 10.0;
          if (uWeatherMode < 0.5) {
            // Mode 0: Midnight Storm slanted falling rain streaks
            float fallSpeed = 13.5 + phase * 5.0;
            mx = mod(aSeed.x + uTime * 2.4 + 18.0, 36.0) - 18.0;
            my = 0.4 + mod(aSeed.y - uTime * fallSpeed, 11.2);
            basePtSize = 18.0 + phase * 8.0;
          } else if (uWeatherMode < 1.5) {
            // Mode 1: Rising sunset / volcanic embers with warm turbulent drift
            float riseSpeed = 1.65 + phase * 1.4;
            mx = mod(aSeed.x + sin(uTime * 1.4 + aSeed.z * 0.35) * 1.8 + uTime * 1.1 + 18.0, 36.0) - 18.0;
            my = 0.3 + mod(aSeed.y + uTime * riseSpeed, 10.4);
            basePtSize = 13.0 + phase * 9.0;
          } else if (uWeatherMode < 2.5) {
            // Mode 2: Drifting Arctic / Mint Aurora snow flurries
            float snowSpeed = 2.1 + phase * 1.2;
            mx = mod(aSeed.x + sin(uTime * 1.2 + aSeed.y) * 1.6 + uTime * 1.4 + 18.0, 36.0) - 18.0;
            my = 0.4 + mod(aSeed.y - uTime * snowSpeed, 10.6);
            basePtSize = 14.0 + phase * 10.0;
          } else {
            // Mode 3: Floating Starlight / Plasma twilight sparkles
            float speedX = 0.85 + floor(mod(aSeed.w * 20.0, 4.0)) * 0.22;
            mx = mod(aSeed.x + uTime * speedX + 18.0, 36.0) - 18.0;
            my = 0.4 + mod(aSeed.y + sin(uTime * 1.6 + aSeed.z) * 0.55 + 9.2, 9.2);
          }
          float mz = uSquadZ - 125.0 + mod((aSeed.z - (uSquadZ - 125.0)), 145.0);
          vec4 mvPosition = modelViewMatrix * vec4(mx, my, mz, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp(basePtSize * (18.0 / max(4.0, -mvPosition.z)), 2.0, 18.0);
          vColorIdx = floor(aSeed.w + 0.01);
          vPhase = phase;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uWeatherMode;
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        uniform vec3 uColorC;
        varying float vColorIdx;
        varying float vPhase;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          vec3 col = vColorIdx < 0.5 ? uColorA : (vColorIdx < 1.5 ? uColorB : uColorC);
          float alpha = 0.0;
          if (uWeatherMode < 0.5) {
            // Crisp slanted raindrop line SDF inside point sprite
            vec2 rawDir = vec2(0.22, 1.0);
            vec2 dir = rawDir / max(0.0001, length(rawDir));
            float proj = clamp(dot(c, dir), -0.44, 0.44);
            vec2 closest = dir * proj;
            float distLine = length(c - closest);
            float endTaper = 1.0 - smoothstep(0.24, 0.46, abs(proj));
            alpha = smoothstep(0.085, 0.015, distLine) * endTaper * 0.42;
            col = mix(vec3(0.75, 0.90, 1.0), col, 0.45);
          } else if (uWeatherMode < 1.5) {
            // Glowing embers with hot flicker core
            float r = length(c) * 2.0;
            if (r > 1.0) discard;
            float flicker = 0.72 + 0.28 * sin(uTime * 7.5 + vPhase * 42.0);
            alpha = pow(max(0.0001, 1.0 - r), 1.9) * 0.85 * flicker;
            col = mix(col, vec3(1.0, 0.95, 0.72), smoothstep(0.45, 0.0, r) * 0.55);
          } else if (uWeatherMode < 2.5) {
            // Soft winter snow crystals
            float r = length(c) * 2.0;
            if (r > 1.0) discard;
            alpha = pow(max(0.0001, 1.0 - r), 1.45) * 0.68;
            col = mix(vec3(0.92, 0.98, 1.0), col, 0.32);
          } else {
            // Twinkling 4-point starlight sparkles
            float r = length(c) * 2.0;
            if (r > 1.0) discard;
            float cross = exp(-abs(c.x) * 14.0) * exp(-abs(c.y) * 3.8) + exp(-abs(c.y) * 14.0) * exp(-abs(c.x) * 3.8);
            float core = pow(max(0.0001, 1.0 - r), 2.1);
            float twinkle = 0.68 + 0.32 * sin(uTime * 4.2 + vPhase * 52.0);
            alpha = clamp((core * 0.75 + cross * 0.42), 0.0, 1.0) * 0.82 * twinkle;
            col = mix(col, vec3(1.0), core * 0.40);
          }
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    moteGeo.setDrawRange(0, this.moteCount);
    this.atmospherePoints = new THREE.Points(moteGeo, moteMat);
    this.atmospherePoints.name = 'atmospherePoints';
    this.atmospherePoints.frustumCulled = false;
    this.root.add(this.atmospherePoints);

    // Initialize default Tactical Ops Biome 0 theme & HD quality so bridge, ocean & motes start 100% cohesive
    this.setGraphicsQuality('hd');
    this.setVisualTheme('TACTICAL', 1);
  }

  private createBridgeChunk(
    spanPhase: 0 | 1,
    catenaryPair: [THREE.TubeGeometry, THREE.TubeGeometry],
    deckMat: THREE.Material,
    concreteBarrierMat: THREE.Material,
    curbMat: THREE.Material,
    gunmetalMat: THREE.Material,
    cableSteelMat: THREE.Material,
    towerMat: THREE.Material,
    lampGlowMat: THREE.Material,
    beaconGlowMat: THREE.Material
  ): THREE.Group {
    const group = new THREE.Group();

    // +25% Widened Asphalt Roadway Deck (14.2m wide => [-7.1, +7.1]) + Underside Steel Box Girder
    const deck = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.55, CHUNK_LENGTH), deckMat);
    deck.position.set(0, -0.275, -CHUNK_LENGTH / 2);
    group.add(deck);

    const underGirder = new THREE.Mesh(
      new THREE.BoxGeometry(15.0, 1.05, CHUNK_LENGTH),
      gunmetalMat
    );
    underGirder.position.set(0, -1.05, -CHUNK_LENGTH / 2);
    group.add(underGirder);

    // True Sweeping Parabolic Main Suspension Cables (Left & Right)
    const mainCableL = new THREE.Mesh(catenaryPair[0], cableSteelMat);
    const mainCableR = new THREE.Mesh(catenaryPair[1], cableSteelMat);
    group.add(mainCableL, mainCableR);

    // Hazard Curbs, Concrete K-Rail Jersey Barriers, Steel Guardrails, Suspender Ropes & Streetlamps
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const sign = sideIdx === 0 ? -1 : 1;

      // Diagonal Yellow/Black Hazard Curb Strip (inner face at +-6.24, well outside +-5.62 safe shooter limit!)
      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.18, CHUNK_LENGTH), curbMat);
      curb.position.set(sign * 6.42, 0.09, -CHUNK_LENGTH / 2);
      group.add(curb);

      // Sloped Concrete Jersey Barrier Wall
      const kRailBase = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.52, CHUNK_LENGTH),
        concreteBarrierMat
      );
      kRailBase.position.set(sign * 6.78, 0.26, -CHUNK_LENGTH / 2);
      group.add(kRailBase);

      const topSteelRail = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.12, CHUNK_LENGTH),
        gunmetalMat
      );
      topSteelRail.position.set(sign * 6.86, 0.88, -CHUNK_LENGTH / 2);
      group.add(topSteelRail);

      for (let pz = -3; pz >= -CHUNK_LENGTH + 2; pz -= 5) {
        const stanchion = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.45, 0.14), gunmetalMat);
        stanchion.position.set(sign * 6.86, 0.68, pz);
        group.add(stanchion);
      }

      // Twin Vertical Steel Suspender Ropes hanging accurately from the Main Catenary Curve!
      for (let cz = -4; cz >= -CHUNK_LENGTH + 3; cz -= 8) {
        const catY = sampleCatenaryY(spanPhase, cz);
        const ropeH = Math.max(1.0, catY - 0.5);
        const rope = new THREE.Mesh(
          new THREE.CylinderGeometry(0.032, 0.032, ropeH, 6),
          cableSteelMat
        );
        rope.position.set(sign * 7.30, 0.5 + ropeH * 0.5, cz);
        group.add(rope);

        const clamp = new THREE.Mesh(
          new THREE.CylinderGeometry(0.22, 0.22, 0.24, 8),
          gunmetalMat
        );
        clamp.rotation.x = Math.PI / 2;
        clamp.position.set(sign * 7.30, catY, cz);
        group.add(clamp);
      }

      // Tactical Overhead Highway Streetlamp Pole (one per 40m span on each side)
      const lampZ = -20;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 6.2, 8), gunmetalMat);
      pole.position.set(sign * 6.96, 3.1, lampZ);
      group.add(pole);

      const mastArm = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.1, 0.12), gunmetalMat);
      mastArm.position.set(sign * 6.28, 6.12, lampZ);
      mastArm.rotation.z = -sign * 0.12;
      group.add(mastArm);

      const lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.24), lampGlowMat);
      lampHead.position.set(sign * 5.65, 6.0, lampZ);
      group.add(lampHead);
    }

    // Iconic Riveted Steel Suspension Tower + X-Trusses + Concrete Sea Pier at localZ = 0 of Phase 0
    if (spanPhase === 0) {
      // Concrete sea caisson pier beneath tower
      const pier = new THREE.Mesh(
        new THREE.BoxGeometry(18.2, 4.2, 3.4),
        concreteBarrierMat
      );
      pier.position.set(0, -3.4, 0);
      group.add(pier);

      for (const sign of [-1, 1]) {
        // Towering Industrial Suspension Legs (raised portal clearance >= 26.2m above 35° v8.0 camera!)
        const lowerLeg = new THREE.Mesh(new THREE.BoxGeometry(1.55, 25.0, 1.75), towerMat);
        lowerLeg.position.set(sign * 7.30, 11.0, 0);
        group.add(lowerLeg);

        const upperLeg = new THREE.Mesh(new THREE.BoxGeometry(1.22, 10.6, 1.4), towerMat);
        upperLeg.position.set(sign * 7.30, 28.4, 0);
        group.add(upperLeg);

        // Steel Cable Saddle & Aviation Warning Beacon on Peak
        const saddle = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.55, 1.65), gunmetalMat);
        saddle.position.set(sign * 7.30, 33.8, 0);
        group.add(saddle);

        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), beaconGlowMat);
        beacon.position.set(sign * 7.30, 34.3, 0);
        group.add(beacon);
      }

      // Portal Crossbeams + Diagonal Steel X-Bracing Trusses (raised >= 26.2m so 35° elevated camera never clips!)
      for (const beamY of [26.2, 29.5, 32.8]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(16.0, 0.90, 1.12), towerMat);
        beam.position.set(0, beamY, 0);
        group.add(beam);
      }

      for (const bayMidY of [27.85, 31.15]) {
        for (const diagSign of [-1, 1]) {
          const strut = new THREE.Mesh(new THREE.BoxGeometry(14.0, 0.26, 0.34), gunmetalMat);
          strut.position.set(0, bayMidY, 0);
          strut.rotation.z = diagSign * 0.24;
          group.add(strut);
        }
      }

      // Soft directional evening shadow bands cast back-right (+X, +Z) across deck from suspension tower legs
      const towerShadowMat = new THREE.MeshBasicMaterial({
        map: getSharedStripShadowTexture(),
        transparent: true,
        opacity: 0.30,
        depthWrite: false,
      });
      const leftTowerShadow = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 2.35), towerShadowMat);
      leftTowerShadow.rotation.x = -Math.PI / 2;
      leftTowerShadow.rotation.z = -0.38;
      leftTowerShadow.position.set(-1.95, 0.014, 2.45);
      group.add(leftTowerShadow);

      const rightTowerShadow = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.15), towerShadowMat);
      rightTowerShadow.rotation.x = -Math.PI / 2;
      rightTowerShadow.rotation.z = -0.38;
      rightTowerShadow.position.set(5.45, 0.014, 1.35);
      group.add(rightTowerShadow);
    }

    return group;
  }

  private createBossPlatform(
    deckMat: THREE.Material,
    concreteBarrierMat: THREE.Material,
    curbMat: THREE.Material,
    gunmetalMat: THREE.Material,
    towerMat: THREE.Material,
    lampGlowMat: THREE.Material,
    beaconGlowMat: THREE.Material
  ): THREE.Group {
    const group = new THREE.Group();

    // Seamless 20m approach deck (localZ +22..+2 => world bossStartZ+30..bossStartZ+10)
    // Guarantees zero roadway gap regardless of stage trackLength modulo 40m!
    const approachDeck = new THREE.Mesh(new THREE.BoxGeometry(14.26, 0.84, 20), deckMat);
    approachDeck.position.set(0, -0.39, 12);
    group.add(approachDeck);

    const approachGirder = new THREE.Mesh(new THREE.BoxGeometry(15.04, 1.05, 20), gunmetalMat);
    approachGirder.position.set(0, -1.04, 12);
    group.add(approachGirder);

    for (const sign of [-1, 1]) {
      const approachCurb = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.2, 20), curbMat);
      approachCurb.position.set(sign * 6.42, 0.11, 12);
      group.add(approachCurb);

      const approachWall = new THREE.Mesh(
        new THREE.BoxGeometry(0.48, 0.54, 20),
        concreteBarrierMat
      );
      approachWall.position.set(sign * 6.78, 0.28, 12);
      group.add(approachWall);

      // Tapered wing transition walls linking widened K-rail (6.78) to bastion wall (8.90)
      const wingWall = new THREE.Mesh(
        new THREE.BoxGeometry(2.65, 0.85, 0.72),
        concreteBarrierMat
      );
      wingWall.position.set(sign * 7.72, 0.42, 2.0);
      group.add(wingWall);
    }

    // Widened 28m Armored Boss Bastion Pad (localZ +2..-26 => world bossStartZ+10..bossStartZ-18)
    const pad = new THREE.Mesh(new THREE.BoxGeometry(18.6, 0.84, 28), deckMat);
    pad.position.set(0, -0.39, -12);
    group.add(pad);

    const padGirder = new THREE.Mesh(new THREE.BoxGeometry(19.0, 1.15, 28), gunmetalMat);
    padGirder.position.set(0, -1.08, -12);
    group.add(padGirder);

    for (const sign of [-1, 1]) {
      const blastWall = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 0.85, 28),
        concreteBarrierMat
      );
      blastWall.position.set(sign * 8.90, 0.42, -12);
      group.add(blastWall);

      const hazardStrip = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.24, 28), curbMat);
      hazardStrip.position.set(sign * 8.35, 0.12, -12);
      group.add(hazardStrip);

      // Heavy Armored Bastion Pylons + Floodlights
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.55, 10.5, 1.65), towerMat);
      pylon.position.set(sign * 8.85, 5.0, -24.6);
      group.add(pylon);

      const floodBox = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.55, 0.45), gunmetalMat);
      floodBox.position.set(sign * 8.50, 9.4, -23.8);
      floodBox.rotation.x = 0.35;
      group.add(floodBox);

      const floodLens = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.38), lampGlowMat);
      floodLens.position.set(sign * 8.50, 9.32, -23.55);
      floodLens.rotation.x = 0.35;
      group.add(floodLens);
    }

    // Campaign Terminus Bulkhead overlooking open ocean behind the Boss!
    const rearWall = new THREE.Mesh(
      new THREE.BoxGeometry(18.6, 1.05, 0.85),
      concreteBarrierMat
    );
    rearWall.position.set(0, 0.52, -25.6);
    this.endBulkheadGroup.add(rearWall);

    const rearHazard = new THREE.Mesh(new THREE.BoxGeometry(17.2, 0.28, 0.48), curbMat);
    rearHazard.position.set(0, 0.14, -25.02);
    this.endBulkheadGroup.add(rearHazard);

    const rearRail = new THREE.Mesh(new THREE.BoxGeometry(18.0, 0.16, 0.22), gunmetalMat);
    rearRail.position.set(0, 1.16, -25.6);
    this.endBulkheadGroup.add(rearRail);

    for (const bx of [-5.4, 0, 5.4]) {
      const beaconPedestal = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.22, 0.28, 8),
        gunmetalMat
      );
      beaconPedestal.position.set(bx, 1.32, -25.6);
      this.endBulkheadGroup.add(beaconPedestal);

      const beaconDome = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), beaconGlowMat);
      beaconDome.position.set(bx, 1.5, -25.6);
      this.endBulkheadGroup.add(beaconDome);
    }

    group.add(this.endBulkheadGroup);

    // Overhead Bastion Gantry Arch behind Boss (localZ -23.6 => world bossStartZ - 21.6)
    for (const sign of [-1, 1]) {
      const bastionPillar = new THREE.Mesh(new THREE.BoxGeometry(1.05, 11.4, 1.15), towerMat);
      bastionPillar.position.set(sign * 8.55, 5.7, -23.6);
      group.add(bastionPillar);

      const archBeacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), beaconGlowMat);
      archBeacon.position.set(sign * 8.55, 11.75, -23.6);
      group.add(archBeacon);
    }
    const bastionBeam = new THREE.Mesh(new THREE.BoxGeometry(18.2, 1.05, 1.25), towerMat);
    bastionBeam.position.set(0, 11.2, -23.6);
    group.add(bastionBeam);

    // Crisp Boss Arena Perimeter Threshold & Flank Hazard Strips
    const thresholdBar = new THREE.Mesh(new THREE.BoxGeometry(12.8, 0.04, 0.42), curbMat);
    thresholdBar.position.set(0, 0.03, 1.6);
    group.add(thresholdBar);
    for (const sign of [-1, 1]) {
      const sideStrip = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.04, 26.8), curbMat);
      sideStrip.position.set(sign * 6.38, 0.03, -11.6);
      group.add(sideStrip);
    }

    return group;
  }

  private createSplitDividerWall(
    concreteBarrierMat: THREE.Material,
    curbMat: THREE.Material,
    gunmetalMat: THREE.Material,
    beaconGlowMat: THREE.Material
  ): { group: THREE.Group; leftWall: THREE.Group; rightWall: THREE.Group } {
    const group = new THREE.Group();
    const len = 96;

    const armorWallMat = new THREE.MeshStandardMaterial({
      color: 0x222933,
      normalMap: this.textures.steelPlateNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: this.textures.steelPlateRoughness,
      roughness: 0.88,
      metalness: 0.52,
    });
    applyAnalyticSkyIbl(armorWallMat, 'viaduct-steel-ibl-v1', { strength: 0.88 });

    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x090d14,
      side: THREE.BackSide,
    });
    const goldVaultConduitMat = new THREE.MeshBasicMaterial({
      color: 0xffcf48,
    });

    const shadowGeo = new THREE.PlaneGeometry(len + 0.6, 1.18);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: getSharedStripShadowTexture(),
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    const baseFootGeo = new THREE.BoxGeometry(0.36, 0.28, len);
    const hazardEdgeGeo = new THREE.BoxGeometry(0.06, 0.12, len);
    const wallPanelGeo = new THREE.BoxGeometry(0.20, 1.48, len);
    const wallOutlineGeo = new THREE.BoxGeometry(0.25, 1.54, len + 0.08);
    const conduitGeo = new THREE.BoxGeometry(0.025, 0.09, len - 0.6);
    const topCapGeo = new THREE.BoxGeometry(0.26, 0.10, len + 0.1);
    const ribGeo = new THREE.BoxGeometry(0.28, 1.42, 0.14);
    const noseProwGeo = new THREE.CylinderGeometry(0.16, 0.23, 1.56, 6);
    const noseOutlineGeo = new THREE.CylinderGeometry(0.20, 0.27, 1.62, 6);
    const noseHazardGeo = new THREE.BoxGeometry(0.32, 0.46, 0.10);
    const prowBeaconGeo = new THREE.OctahedronGeometry(0.14, 0);

    const buildWall = (
      x: number,
      outerConduitMat: THREE.Material,
      innerConduitMat: THREE.Material
    ): THREE.Group => {
      const wallGroup = new THREE.Group();
      wallGroup.position.set(x, 0, 0);

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.rotation.x = -Math.PI / 2;
      shadow.rotation.z = Math.PI / 2;
      shadow.position.set(0.14, 0.022, -len / 2);
      wallGroup.add(shadow);

      const baseFoot = new THREE.Mesh(baseFootGeo, concreteBarrierMat);
      baseFoot.position.set(0, 0.14, -len / 2);
      wallGroup.add(baseFoot);

      for (const sign of [-1, 1] as const) {
        const hazardEdge = new THREE.Mesh(hazardEdgeGeo, curbMat);
        hazardEdge.position.set(sign * 0.20, 0.07, -len / 2);
        wallGroup.add(hazardEdge);
      }

      // Sleek 1.56m dark ballistic steel channel wall: channels center horde cleanly without hiding either side vault!
      const wallPanel = new THREE.Mesh(wallPanelGeo, armorWallMat);
      wallPanel.position.set(0, 0.80, -len / 2);
      wallGroup.add(wallPanel);

      const wallOutline = new THREE.Mesh(wallOutlineGeo, outlineMat);
      wallOutline.position.set(0, 0.80, -len / 2);
      wallGroup.add(wallOutline);

      const isLeftWall = x < 0;
      const outerConduit = new THREE.Mesh(conduitGeo, outerConduitMat);
      outerConduit.position.set(isLeftWall ? -0.115 : 0.115, 1.18, -len / 2);
      const innerConduit = new THREE.Mesh(conduitGeo, innerConduitMat);
      innerConduit.position.set(isLeftWall ? 0.115 : -0.115, 1.18, -len / 2);
      wallGroup.add(outerConduit, innerConduit);

      const topCap = new THREE.Mesh(topCapGeo, gunmetalMat);
      topCap.position.set(0, 1.56, -len / 2);
      wallGroup.add(topCap);

      for (let zOff = -1.4; zOff >= -len + 2; zOff -= 8.0) {
        const rib = new THREE.Mesh(ribGeo, gunmetalMat);
        rib.position.set(0, 0.80, zOff);
        wallGroup.add(rib);
      }

      const noseProw = new THREE.Mesh(noseProwGeo, gunmetalMat);
      noseProw.position.set(0, 0.78, 0.05);
      wallGroup.add(noseProw);

      const noseOutline = new THREE.Mesh(noseOutlineGeo, outlineMat);
      noseOutline.position.set(0, 0.78, 0.05);
      wallGroup.add(noseOutline);

      const noseHazard = new THREE.Mesh(noseHazardGeo, curbMat);
      noseHazard.position.set(0, 0.62, 0.20);
      wallGroup.add(noseHazard);

      const prowBeacon = new THREE.Mesh(
        prowBeaconGeo,
        isLeftWall ? beaconGlowMat : goldVaultConduitMat
      );
      prowBeacon.position.set(0, 1.72, 0.05);
      wallGroup.add(prowBeacon);

      group.add(wallGroup);
      return wallGroup;
    };

    const leftWall = buildWall(
      SPLIT_LEFT_DIVIDER_X,
      this.leftConduitMat,
      this.rightConduitMat
    );
    const rightWall = buildWall(
      SPLIT_RIGHT_DIVIDER_X,
      goldVaultConduitMat,
      this.rightConduitMat
    );

    return { group, leftWall, rightWall };
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    const normalized: GraphicsQuality = quality === 'med' ? 'med' : 'hd';
    this.graphicsQuality = normalized;
    const isMed = normalized === 'med';
    this.volumetricConeMesh.visible = !isMed;
    this.atmospherePoints.geometry.setDrawRange(
      0,
      isMed ? Math.floor(this.moteCount * 0.5) : this.moteCount
    );
    this.waterUniforms.uQualityMed.value = isMed ? 1.0 : 0.0;
  }

  public getGraphicsQuality(): GraphicsQuality {
    return this.graphicsQuality;
  }

  public setVisualTheme(skinTheme: SkinThemeId, stageNumber: number): void {
    const biomeIdx = getBiomeIndex(stageNumber);
    if (this.activeSkinTheme === skinTheme && this.activeBiomeIndex === biomeIdx) {
      return;
    }
    this.activeSkinTheme = skinTheme;
    this.activeBiomeIndex = biomeIdx;

    const palette = getBiomeVisualPalette(skinTheme, stageNumber);

    // 1. Update ocean water shader uniforms in-place (zero allocations, zero shader rebuild)
    setRawShaderColorHex(this.waterUniforms.uDeepCol.value, palette.waterDeepHex);
    setRawShaderColorHex(this.waterUniforms.uSeaCol.value, palette.waterSeaHex);
    setRawShaderColorHex(this.waterUniforms.uSkyCol.value, palette.waterSkyHex);
    setRawShaderColorHex(this.waterUniforms.uZenithCol.value, palette.skyZenithHex);
    setRawShaderColorHex(this.waterUniforms.uBandCol.value, palette.skyBandHex);
    setRawShaderColorHex(this.waterUniforms.uHorizonCol.value, palette.skyHorizonHex);
    setRawShaderColorHex(this.waterUniforms.uFlareCol.value, palette.skyFlareHex);
    setRawShaderColorHex(this.waterUniforms.uSpecCol.value, palette.waterSpecHex);
    setRawShaderColorHex(this.waterUniforms.uFogCol.value, palette.waterFogHex);
    setRawShaderColorHex(this.waterUniforms.uSssCol.value, palette.waterSssHex);
    setRawShaderColorHex(this.waterUniforms.uLampCol.value, palette.lampEmissiveHex);
    setRawShaderColorHex(this.waterUniforms.uBeaconCol.value, palette.beaconEmissiveHex);

    // 1b. Update volumetric lamp cones & billboard beacon halo colors
    setRawShaderColorHex(this.volumetricConeUniforms.uConeColor.value, palette.lampEmissiveHex);
    this.volumetricConeUniforms.uOpacity.value = skinTheme === 'UNICORN' ? 0.095 : 0.115;
    setRawShaderColorHex(this.lampHaloColor, palette.lampHex);
    setRawShaderColorHex(this.beaconHaloColor, palette.beaconHex);
    this.volumetricDirty = true;

    // 2. Tint bridge deck, curbs, towers, barriers, lamps, beacons & conduits cohesively
    this.deckMat.color.setHex(palette.deckTintHex);
    this.curbMat.color.setHex(palette.curbTintHex);
    this.towerMat.color.setHex(palette.towerTintHex);
    this.concreteBarrierMat.color.setHex(palette.barrierTintHex);
    this.gunmetalMat.color.setHex(palette.gunmetalTintHex);

    this.lampGlowMat.color.setHex(palette.lampHex);
    this.lampGlowMat.emissive.setHex(palette.lampEmissiveHex);
    this.beaconGlowMat.color.setHex(palette.beaconHex);
    this.beaconGlowMat.emissive.setHex(palette.beaconEmissiveHex);

    this.leftConduitMat.color.setHex(palette.leftConduitHex);
    this.rightConduitMat.color.setHex(palette.rightConduitHex);

    // 3. Tint & switch biome GPU weather mode cleanly via uniforms (zero buffer rebuild)
    const [moteA, moteB, moteC] = palette.moteHexes;
    this.moteUniforms.uWeatherMode.value = palette.weatherMode;
    this.moteUniforms.uColorA.value.setHex(moteA);
    this.moteUniforms.uColorB.value.setHex(moteB);
    this.moteUniforms.uColorC.value.setHex(moteC);
  }

  public configureBoardLayout(
    layout: BoardLayout,
    dividerTipWorldZ = -7.4,
    laneCount: SplitLaneCount = 3
  ): void {
    const isSplit = layout === 'SPLIT_CAUSEWAY';
    const isTwoLane = isSplit && laneCount === 2;

    const nextAlbedo = !isSplit
      ? this.textures.albedo
      : isTwoLane
        ? this.textures.causeway2LaneAlbedo
        : this.textures.causewayAlbedo;
    const nextNormal = !isSplit
      ? this.textures.normal
      : isTwoLane
        ? this.textures.causeway2LaneNormal
        : this.textures.causewayNormal;
    const nextRoughness = !isSplit
      ? this.textures.roughness
      : isTwoLane
        ? this.textures.causeway2LaneRoughness
        : this.textures.causewayRoughness;

    if (
      this.deckMat.map !== nextAlbedo ||
      this.deckMat.normalMap !== nextNormal ||
      this.deckMat.roughnessMap !== nextRoughness
    ) {
      this.deckMat.map = nextAlbedo;
      this.deckMat.normalMap = nextNormal;
      this.deckMat.roughnessMap = nextRoughness;
      this.deckMat.needsUpdate = true;
    }

    this.splitDividerGroup.visible = isSplit;
    if (isSplit) {
      this.leftDividerWall.visible = true;
      this.leftDividerWall.position.x = isTwoLane
        ? SPLIT_2LANE_DIVIDER_X
        : SPLIT_LEFT_DIVIDER_X;
      // Slim divider on X in 2-lane wide arena complementing the 0.09m straddle shooting gap
      this.leftDividerWall.scale.set(isTwoLane ? 0.62 : 1, 1, 1);

      this.rightDividerWall.visible = !isTwoLane;
      this.rightDividerWall.position.x = SPLIT_RIGHT_DIVIDER_X;
      this.rightDividerWall.scale.set(1, 1, 1);
    }

    this.dividerRetracted = false;
    this.dividerCurrentY = 0;
    this.splitDividerGroup.position.set(0, 0, dividerTipWorldZ);
  }

  public setDividerRetracted(retracted: boolean): void {
    this.dividerRetracted = retracted;
  }

  public configureBossPlatformZ(bossStartZ: number, finiteCampaignTerminus = true): void {
    this.bossPlatform.position.set(0, 0.01, bossStartZ + 2);
    this.finiteTerminusZ = finiteCampaignTerminus ? bossStartZ - 18 : null;
    this.waterUniforms.uTerminusZ.value = finiteCampaignTerminus ? bossStartZ - 23.8 : -1e6;
    this.endBulkheadGroup.visible = finiteCampaignTerminus;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      chunk.visible =
        this.finiteTerminusZ === null || chunk.position.z - CHUNK_LENGTH >= this.finiteTerminusZ;
    }
    this.volumetricDirty = true;
  }

  /**
   * Synchronizes the 2 instanced volumetric meshes (streetlamp/floodlight cones & beacon halos)
   * whenever bridge chunks recycle, biome colors shift, or the Boss Bastion repositions.
   */
  private syncVolumetricInstances(): void {
    let coneCount = 0;
    let haloCount = 0;
    const pushCone = (
      x: number,
      y: number,
      z: number,
      rx: number,
      rz: number,
      radius: number,
      height: number
    ) => {
      if (coneCount >= MAX_VOLUMETRIC_CONES) return;
      _vPos.set(x, y, z);
      _vEuler.set(rx, 0, rz);
      _vQuat.setFromEuler(_vEuler);
      _vScale.set(radius, height, radius);
      _vMat4.compose(_vPos, _vQuat, _vScale);
      this.volumetricConeMesh.setMatrixAt(coneCount++, _vMat4);
    };
    const pushHalo = (x: number, y: number, z: number, size: number, color: THREE.Color) => {
      if (haloCount >= MAX_BEACON_HALOS) return;
      _vPos.set(x, y, z);
      _vQuat.identity();
      _vScale.set(size, size, 1);
      _vMat4.compose(_vPos, _vQuat, _vScale);
      this.beaconHaloMesh.setMatrixAt(haloCount, _vMat4);
      this.beaconHaloMesh.setColorAt(haloCount, color);
      haloCount++;
    };

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (!chunk.visible) continue;
      const cz = chunk.position.z;
      const lampWorldZ = cz - 20;
      for (const sign of [-1, 1]) {
        // Streetlamp volumetric cone (apex at y=5.95, fades completely by y=1.65 above gates/troops)
        pushCone(sign * 5.65, 5.95, lampWorldZ, 0, sign * 0.10, 2.05, 4.30);
        pushHalo(sign * 5.65, 5.95, lampWorldZ, 1.35, this.lampHaloColor);
      }
      if (i % 2 === 0) {
        // Phase-0 suspension tower aviation warning beacon halos
        for (const sign of [-1, 1]) {
          pushHalo(sign * 7.30, 34.3, cz, 2.35, this.beaconHaloColor);
        }
      }
    }

    // Boss Bastion floodlight cones & gantry/bulkhead beacon halos
    const bz = this.bossPlatform.position.z;
    for (const sign of [-1, 1]) {
      pushCone(sign * 8.50, 9.28, bz - 23.5, 0.42, sign * 0.22, 3.4, 7.6);
      pushHalo(sign * 8.50, 9.32, bz - 23.5, 2.15, this.lampHaloColor);
      pushHalo(sign * 8.55, 11.75, bz - 23.6, 1.85, this.beaconHaloColor);
    }
    if (this.endBulkheadGroup.visible) {
      for (const bx of [-5.4, 0, 5.4]) {
        pushHalo(bx, 1.52, bz - 25.6, 1.15, this.beaconHaloColor);
      }
    }

    this.volumetricConeMesh.count = coneCount;
    this.volumetricConeMesh.instanceMatrix.needsUpdate = true;

    this.beaconHaloMesh.count = haloCount;
    this.beaconHaloMesh.instanceMatrix.needsUpdate = true;
    if (this.beaconHaloMesh.instanceColor) {
      this.beaconHaloMesh.instanceColor.needsUpdate = true;
    }
    this.volumetricDirty = false;
  }

  /**
   * Zero-allocation per-frame update recycling 80m-paired bridge spans & ocean position around camera.
   */
  public update(
    dt: number,
    elapsedSeconds: number,
    squadZ: number,
    camPos?: THREE.Vector3
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    if (Number.isFinite(elapsedSeconds)) {
      this.waterUniforms.uTime.value = elapsedSeconds;
    }
    if (camPos) {
      this.waterUniforms.uCamPos.value.copy(camPos);
    }
    this.waterMesh.position.z = squadZ - 210;

    if (this.splitDividerGroup.visible || this.dividerCurrentY > -4.1) {
      const targetY = this.dividerRetracted ? -4.2 : 0;
      this.dividerCurrentY += (targetY - this.dividerCurrentY) * Math.min(1, safeDt * 6.5);
      this.splitDividerGroup.position.y = this.dividerCurrentY;
      if (this.dividerRetracted && this.dividerCurrentY < -4.05) {
        this.splitDividerGroup.visible = false;
      }
    }

    // Recycle chunks by totalSpan (400m = 5 * 80m) so catenary phase 0/1 pairs stay 100% seamless!
    const totalSpan = CHUNK_COUNT * CHUNK_LENGTH;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      const prevZ = chunk.position.z;
      const prevVis = chunk.visible;
      if (chunk.position.z - CHUNK_LENGTH > squadZ + 50) {
        chunk.position.z -= totalSpan;
      } else if (chunk.position.z < squadZ - totalSpan + 50) {
        chunk.position.z += totalSpan;
      }
      chunk.visible =
        this.finiteTerminusZ === null || chunk.position.z - CHUNK_LENGTH >= this.finiteTerminusZ;
      if (chunk.position.z !== prevZ || chunk.visible !== prevVis) {
        this.volumetricDirty = true;
      }
    }

    if (this.volumetricDirty) {
      this.syncVolumetricInstances();
    }

    // Update GPU shader uniforms for biome weather particles (zero CPU loop or buffer upload)
    if (Number.isFinite(elapsedSeconds)) {
      this.moteUniforms.uTime.value = elapsedSeconds;
    }
    this.moteUniforms.uSquadZ.value = squadZ;
  }
}
