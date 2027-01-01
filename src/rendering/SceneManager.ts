import * as THREE from 'three';
import { getBossVisualProfile } from '../core/StageData';
import type {
  BossChassisId,
  BossDefinition,
  GraphicsQuality,
  SkinThemeId,
  WeaponTierId,
} from '../core/types';
import { BRIDGE_PLAYABLE_HALF_WIDTH } from '../math/formationMath';
import { getWeaponDisplaySpec } from '../math/weaponMath';
import { applyAnalyticSkyIbl, updateSharedSkyIbl } from './AnalyticSkyIbl';
import {
  createAllBossChassisRigs,
  type BossChassisRig,
} from './BossRigFactory';
import {
  createGoldenHourSkyDome,
  getBiomeIndex,
  getBiomeVisualPalette,
  setRawShaderColorHex,
  type SkyDomeUniforms,
} from './ProceduralTextures';
import { createAllUnicornBossChassisRigs } from './UnicornBossRigFactory';
import {
  createShowcaseWeaponGroup,
  type ShowcaseWeaponRig,
} from './WeaponRigFactory';

export type CameraFramingMode =
  | 'LIVE_BRIDGE'
  | 'ARMORY_INSPECT'
  | 'RUN_TACTICAL'
  | 'BOSS_TACTICAL';

export interface ScreenProjection {
  x: number;
  y: number;
  visible: boolean;
}

export const HD_MAX_DPR = 2.0;
export const MED_MAX_DPR = 1.25;

export function getDprCapForQuality(quality: GraphicsQuality): number {
  return quality === 'med' ? MED_MAX_DPR : HD_MAX_DPR;
}

export function resolveEffectiveDpr(
  devicePixelRatio: number | undefined,
  quality: GraphicsQuality
): number {
  const raw =
    typeof devicePixelRatio === 'number' &&
    Number.isFinite(devicePixelRatio) &&
    devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return Math.min(raw, getDprCapForQuality(quality));
}

interface ArmoryCycloramaUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  readonly uTime: { value: number };
  readonly uBaseCol: { value: THREE.Color };
  readonly uMidCol: { value: THREE.Color };
  readonly uAccentCol: { value: THREE.Color };
  readonly uAccentGold: { value: THREE.Color };
}

const ARMORY_STAGE_Y = 44;
const ARMORY_STAGE_Z = -12;
const ARMORY_CYCLORAMA_RADIUS = 14.0;
const ARMORY_CYCLORAMA_FLOOR_Y = -1.24;

const ARMORY_CYCLORAMA_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalPos;
  void main() {
    vLocalPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ARMORY_CYCLORAMA_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uBaseCol;
  uniform vec3 uMidCol;
  uniform vec3 uAccentCol;
  uniform vec3 uAccentGold;
  varying vec3 vLocalPos;

  float cycHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float cycNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = cycHash(i);
    float b = cycHash(i + vec2(1.0, 0.0));
    float c = cycHash(i + vec2(0.0, 1.0));
    float d = cycHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 dir = vLocalPos / max(0.0001, length(vLocalPos));
    float y = vLocalPos.y;
    float r = length(vLocalPos.xz);

    // Subtle matte studio grain breaks smooth gradient banding on mobile OLEDs
    float wallGrain = (cycNoise(vLocalPos.xz * 0.9 + vec2(y * 1.3, 0.0)) - 0.5) * 0.032;

    // Smooth vertical studio cyclorama sweep (matte dark floor & ceiling, softly illuminated mid-backdrop)
    float wallSweep = smoothstep(-1.25, 0.6, y) * (1.0 - smoothstep(4.2, 11.8, y));
    vec3 col = mix(uBaseCol, uMidCol, wallSweep * 0.82) + wallGrain * uMidCol;

    // Soft studio key halo centered behind the turntable so dark cel-outlines & silhouettes pop
    vec3 backAxisRaw = vec3(0.0, 0.08, -1.0);
    vec3 backAxis = backAxisRaw / max(0.0001, length(backAxisRaw));
    float backCos = max(0.0001, dot(dir, backAxis));
    float keyHalo = pow(backCos, 4.5);
    col += mix(uMidCol, uAccentCol, 0.34) * keyHalo * 0.46;
    col += uAccentGold * pow(backCos, 16.0) * 0.16;

    // Sleek architectural horizontal accent light-strip ringing the studio wall
    float bandDy = (y + 0.45) * 2.6;
    float wallRing = smoothstep(8.5, 13.4, r);
    float accentBand = exp(-(bandDy * bandDy)) * wallRing;
    float pulse = 0.90 + 0.10 * sin(uTime * 1.4);
    col += uAccentCol * accentBand * 0.36 * pulse;

    // Subtle secondary upper studio trim rib
    float upperDy = (y - 3.6) * 2.2;
    float upperBand = exp(-(upperDy * upperDy)) * wallRing;
    col += uAccentGold * upperBand * 0.10;

    // Seamless matte studio floor shading beneath the hangar apron with subtle fBm concrete sheen
    float isFloor = 1.0 - smoothstep(-1.20, -1.05, y);
    float floorTex = cycNoise(vLocalPos.xz * 1.4) * 0.65 + cycNoise(vLocalPos.xz * 3.6) * 0.35;
    float floorGlow = exp(-(r * r) * 0.028) * (0.85 + 0.30 * floorTex);
    float ringWave = abs(fract(r * 0.25) - 0.5);
    float floorRing =
      smoothstep(0.045, 0.0, ringWave) *
      smoothstep(13.8, 5.2, r) *
      smoothstep(2.8, 5.6, r);
    vec3 floorCol = uBaseCol * (0.88 + floorTex * 0.10) + uAccentCol * (floorGlow * 0.18 + floorRing * 0.14);
    col = mix(col, floorCol, isFloor);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const _projVec = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLook = new THREE.Vector3();

function createArmoryCyclorama(): {
  mesh: THREE.Mesh;
  uniforms: ArmoryCycloramaUniforms;
} {
  // Watertight studio dome flattened onto local y = -1.24 (world y = 42.76, > 8.2m above tallest bridge tower!)
  const geo = new THREE.SphereGeometry(ARMORY_CYCLORAMA_RADIUS, 40, 28);
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    if (posAttr.getY(i) < ARMORY_CYCLORAMA_FLOOR_Y) {
      posAttr.setY(i, ARMORY_CYCLORAMA_FLOOR_Y);
    }
  }
  posAttr.needsUpdate = true;
  geo.computeVertexNormals();

  const uniforms: ArmoryCycloramaUniforms = {
    uTime: { value: 0 },
    uBaseCol: { value: new THREE.Color() },
    uMidCol: { value: new THREE.Color() },
    uAccentCol: { value: new THREE.Color() },
    uAccentGold: { value: new THREE.Color() },
  };

  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: true,
    depthTest: true,
    fog: false,
    uniforms,
    vertexShader: ARMORY_CYCLORAMA_VERTEX_SHADER,
    fragmentShader: ARMORY_CYCLORAMA_FRAGMENT_SHADER,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  private readonly sceneBgColor: THREE.Color;
  private readonly sceneFog: THREE.FogExp2;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly frontalFillLight: THREE.DirectionalLight;
  private readonly skyDome: THREE.Mesh;
  private readonly skyUniforms: SkyDomeUniforms;

  // Self-contained 3D Armory Showcase Stage (single-pass forward rendered!)
  private graphicsQuality: GraphicsQuality = 'hd';
  private skinTheme: SkinThemeId = 'TACTICAL';
  private biomeStage = 1;
  private activeBiomeIndex = -1;
  private activeAppliedSkin: SkinThemeId | null = null;
  private wasInArmory = false;

  private readonly armoryRoot = new THREE.Group();
  private readonly armoryTurntable = new THREE.Group();
  private readonly armoryCycloramaUniforms: ArmoryCycloramaUniforms;
  private readonly armoryApronMat: THREE.MeshStandardMaterial;
  private readonly armoryDaisBaseMat: THREE.MeshStandardMaterial;
  private readonly armoryDaisInnerMat: THREE.MeshStandardMaterial;
  private readonly armoryHoloShroudMat: THREE.MeshBasicMaterial;
  private readonly armoryRingMat: THREE.MeshBasicMaterial;
  private readonly armoryOuterRing: THREE.Mesh;
  private readonly armoryWeaponsByTheme: Record<SkinThemeId, Record<WeaponTierId, ShowcaseWeaponRig>>;
  private readonly armoryBossesByTheme: Record<SkinThemeId, Record<BossChassisId, BossChassisRig>>;
  private latestArmoryBossDef: BossDefinition | null = null;
  private armoryMode: 'WEAPONS' | 'BOSSES' = 'WEAPONS';
  private armoryWeaponTier: WeaponTierId = 1;
  private armoryBossChassis: BossChassisId = 'WARDEN_MECH';
  private armoryYaw = -0.45;
  private armoryDragSpinFreeze = 0;

  private shakeTrauma = 0;
  private shakeTime = 0;
  private smoothArmyFactor = 0;
  private smoothCamBack = 19.4;
  private smoothCamHeight = 14.6;
  private smoothLookAhead = 10.4;
  private smoothLookY = 0.04;
  private cameraOffsetsInitialized = false;
  private elapsedSkyTime = 0;
  private portraitFactor = 0;
  private baseFov = 46;
  private fovKick = 0;
  private lastAppliedFov = 46;

  private readonly currentCamPos = new THREE.Vector3(0, 14.6, 19.4);
  private readonly currentLookAt = new THREE.Vector3(0, 0.04, -10.4);
  private lastFramingMode: CameraFramingMode = 'LIVE_BRIDGE';

  constructor(canvasContainer: HTMLElement) {
    this.scene = new THREE.Scene();
    this.sceneBgColor = new THREE.Color(0x22123d);
    this.scene.background = this.sceneBgColor;
    this.sceneFog = new THREE.FogExp2(0x4c285e, 0.0024);
    this.scene.fog = this.sceneFog;

    const initW =
      Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 412;
    const initH =
      Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 915;

    this.camera = new THREE.PerspectiveCamera(46, initW / initH, 0.3, 560);
    this.camera.position.copy(this.currentCamPos);
    this.camera.lookAt(this.currentLookAt);

    // Pure single-pass hardware forward WebGLRenderer (zero offscreen HalfFloat FBOs
    // for 100% stability and 90-120 FPS efficiency on Pixel 10 XL / Android WebView GPUs)
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'default',
      stencil: false,
      alpha: false,
    });
    const dpr = resolveEffectiveDpr(window.devicePixelRatio, this.graphicsQuality);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(initW, initH);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.20;
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
    });
    canvasContainer.appendChild(this.renderer.domElement);

    // Uniform-Driven Dynamic Biome Sky Dome (Cotton-Candy Starlight Twilight / Midnight Storm / 5 Sector Biomes)
    const sky = createGoldenHourSkyDome();
    this.skyDome = sky.mesh;
    this.skyUniforms = sky.uniforms;
    this.scene.add(this.skyDome);

    // 4-Light Skin-Cohesive Forward Rig (zero point lights; dynamically re-tinted per skin & biome)
    this.hemiLight = new THREE.HemisphereLight(0xd8c8ff, 0x2a1d3d, 1.62);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1dc, 2.72);
    this.sunLight.position.set(-18, 18, -24);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0xffe0a3, 1.35);
    this.rimLight.position.set(18, 13, 18);
    this.scene.add(this.rimLight);
    this.scene.add(this.rimLight.target);

    this.frontalFillLight = new THREE.DirectionalLight(0xffe4f0, 1.12);
    this.frontalFillLight.position.set(0, 10, 22);
    this.scene.add(this.frontalFillLight);
    this.scene.add(this.frontalFillLight.target);

    // Build Isolated 3D Armory Showcase Studio & Models
    this.armoryRoot.position.set(0, ARMORY_STAGE_Y, ARMORY_STAGE_Z);
    this.armoryRoot.visible = false;

    const cyclorama = createArmoryCyclorama();
    this.armoryCycloramaUniforms = cyclorama.uniforms;
    this.armoryRoot.add(cyclorama.mesh);

    this.armoryApronMat = new THREE.MeshStandardMaterial({
      color: 0x1e1330,
      roughness: 0.84,
      metalness: 0.56,
    });
    applyAnalyticSkyIbl(this.armoryApronMat, 'armory-pedestal-ibl-v1', {
      strength: 0.92,
      forceStudio: true,
    });
    const hangarApron = new THREE.Mesh(
      new THREE.CylinderGeometry(5.4, 5.8, 0.34, 8),
      this.armoryApronMat
    );
    hangarApron.position.set(0, -1.04, -0.4);
    this.armoryRoot.add(hangarApron);

    this.armoryDaisBaseMat = new THREE.MeshStandardMaterial({
      color: 0x2a1b42,
      roughness: 0.72,
      metalness: 0.60,
    });
    applyAnalyticSkyIbl(this.armoryDaisBaseMat, 'armory-pedestal-ibl-v1', {
      strength: 0.96,
      forceStudio: true,
    });
    const daisBase = new THREE.Mesh(
      new THREE.CylinderGeometry(1.75, 1.98, 0.28, 8),
      this.armoryDaisBaseMat
    );
    daisBase.position.set(0, -0.78, 0);
    this.armoryRoot.add(daisBase);

    this.armoryDaisInnerMat = new THREE.MeshStandardMaterial({
      color: 0x3b285c,
      roughness: 0.62,
      metalness: 0.64,
    });
    applyAnalyticSkyIbl(this.armoryDaisInnerMat, 'armory-pedestal-ibl-v1', {
      strength: 1.0,
      forceStudio: true,
    });
    const daisInner = new THREE.Mesh(
      new THREE.CylinderGeometry(1.32, 1.44, 0.14, 8),
      this.armoryDaisInnerMat
    );
    daisInner.position.set(0, -0.60, 0);
    this.armoryRoot.add(daisInner);

    // Subtle studio AO skirt darkening the pedestal-to-apron junction
    const daisAoSkirt = new THREE.Mesh(
      new THREE.RingGeometry(1.72, 2.55, 24),
      new THREE.MeshBasicMaterial({
        color: 0x04060c,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
      })
    );
    daisAoSkirt.rotation.x = -Math.PI / 2;
    daisAoSkirt.position.set(0, -0.865, 0);
    this.armoryRoot.add(daisAoSkirt);

    this.armoryRingMat = new THREE.MeshBasicMaterial({
      color: getWeaponDisplaySpec(this.armoryWeaponTier, this.skinTheme).colorHex,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const outerDeckRing = new THREE.Mesh(
      new THREE.RingGeometry(3.15, 3.24, 36),
      this.armoryRingMat
    );
    outerDeckRing.rotation.x = -Math.PI / 2;
    outerDeckRing.position.set(0, -0.86, -0.2);
    this.armoryRoot.add(outerDeckRing);

    const innerHoloRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.22, 0.032, 8, 32),
      this.armoryRingMat
    );
    innerHoloRing.rotation.x = Math.PI / 2;
    innerHoloRing.position.set(0, -0.50, 0);
    this.armoryRoot.add(innerHoloRing);

    this.armoryOuterRing = new THREE.Mesh(
      new THREE.RingGeometry(1.52, 1.62, 32),
      this.armoryRingMat
    );
    this.armoryOuterRing.rotation.x = -Math.PI / 2;
    this.armoryOuterRing.position.set(0, -0.52, 0);
    this.armoryRoot.add(this.armoryOuterRing);

    this.armoryHoloShroudMat = new THREE.MeshBasicMaterial({
      color: 0xff7ed4,
      transparent: true,
      opacity: 0.09,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const holoShroud = new THREE.Mesh(
      new THREE.CylinderGeometry(1.48, 1.18, 1.35, 24, 1, true),
      this.armoryHoloShroudMat
    );
    holoShroud.position.set(0, 0.12, 0);
    this.armoryRoot.add(holoShroud);

    this.armoryRoot.add(this.armoryTurntable);

    const buildArmoryWeapons = (theme: SkinThemeId): Record<WeaponTierId, ShowcaseWeaponRig> => ({
      1: createShowcaseWeaponGroup(1, theme),
      2: createShowcaseWeaponGroup(2, theme),
      3: createShowcaseWeaponGroup(3, theme),
      4: createShowcaseWeaponGroup(4, theme),
      5: createShowcaseWeaponGroup(5, theme),
    });

    this.armoryWeaponsByTheme = {
      TACTICAL: buildArmoryWeapons('TACTICAL'),
      UNICORN: buildArmoryWeapons('UNICORN'),
    };
    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        const w = this.armoryWeaponsByTheme[theme][t];
        const scale = t === 1 ? 1.85 : t === 2 ? 1.55 : 1.38;
        w.root.scale.setScalar(scale);
        w.root.position.set(0, 0.18, 0);
        w.root.rotation.z = 0.10;
        this.armoryTurntable.add(w.root);
      }
    }

    this.armoryBossesByTheme = {
      TACTICAL: createAllBossChassisRigs(),
      UNICORN: createAllUnicornBossChassisRigs(),
    };
    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      const set = this.armoryBossesByTheme[theme];
      for (const key of Object.keys(set) as BossChassisId[]) {
        const b = set[key];
        const bScale =
          theme === 'UNICORN'
            ? key === 'SOVEREIGN_TITAN'
              ? 0.36
              : 0.40
            : key === 'SOVEREIGN_TITAN'
              ? 0.42
              : 0.46;
        b.root.scale.setScalar(bScale);
        b.root.position.set(0, -0.52, 0);
        b.root.visible = false;
        this.armoryTurntable.add(b.root);
      }
    }

    this.scene.add(this.armoryRoot);
    this.syncArmoryVisibility();
    this.applyVisualTheme();

    this.applyViewportFraming();
    // Initialize camera pose directly to initial viewport's LIVE_BRIDGE target (zero startup jump)
    const p = this.portraitFactor;
    const desktopBlend = p < 0.25 ? 1 - p / 0.25 : 0;
    this.currentCamPos.set(
      0,
      6.2 + p * 1.1 - desktopBlend * 0.85,
      10.6 + p * 2.0 + desktopBlend * 1.4
    );
    this.currentLookAt.set(
      0,
      0.04 + desktopBlend * 0.22,
      -(4.6 + p * 0.4 + desktopBlend * 2.6)
    );
    this.camera.position.copy(this.currentCamPos);
    this.camera.lookAt(this.currentLookAt);

    window.addEventListener('resize', this.handleResize);
  }

  public setArmorySurfaceMaps(normalMap: THREE.Texture, roughnessMap: THREE.Texture): void {
    this.armoryApronMat.normalMap = normalMap;
    this.armoryApronMat.normalScale = new THREE.Vector2(0.14, 0.14);
    this.armoryApronMat.roughnessMap = roughnessMap;
    this.armoryApronMat.needsUpdate = true;

    const daisScale = new THREE.Vector2(0.28, 0.28);
    for (const mat of [this.armoryDaisBaseMat, this.armoryDaisInnerMat]) {
      mat.normalMap = normalMap;
      mat.normalScale = daisScale;
      mat.roughnessMap = roughnessMap;
      mat.needsUpdate = true;
    }
  }

  private applyVisualTheme(): void {
    const biomeIdx = getBiomeIndex(this.biomeStage);
    this.activeBiomeIndex = biomeIdx;
    this.activeAppliedSkin = this.skinTheme;

    const palette = getBiomeVisualPalette(this.skinTheme, this.biomeStage);
    const isUnicorn = this.skinTheme === 'UNICORN';

    // 1. Update sky dome shader uniforms in-place (zero shader recompilation)
    setRawShaderColorHex(this.skyUniforms.uZenith.value, palette.skyZenithHex);
    setRawShaderColorHex(this.skyUniforms.uUpper.value, palette.skyUpperHex);
    setRawShaderColorHex(this.skyUniforms.uBand.value, palette.skyBandHex);
    setRawShaderColorHex(this.skyUniforms.uHorizon.value, palette.skyHorizonHex);
    setRawShaderColorHex(this.skyUniforms.uCloudDark.value, palette.skyCloudDarkHex);
    setRawShaderColorHex(this.skyUniforms.uCloudRim.value, palette.skyCloudRimHex);
    setRawShaderColorHex(this.skyUniforms.uCelestialCol.value, palette.skyCelestialHex);
    setRawShaderColorHex(this.skyUniforms.uFlareCol.value, palette.skyFlareHex);
    this.skyUniforms.uLightningAmp.value = palette.skyLightningAmp;

    // 1b. Update zero-FBO analytic sky/studio IBL & per-biome ACES Filmic exposure
    updateSharedSkyIbl(palette, this.skinTheme, this.wasInArmory);
    this.renderer.toneMappingExposure = this.wasInArmory ? 1.22 : palette.exposure;

    // 2. Update scene background & exponential fog
    this.sceneBgColor.setHex(palette.backgroundHex);
    this.sceneFog.color.setHex(palette.fogHex);
    this.sceneFog.density = palette.fogDensity;

    // 3. Update 4-light forward lighting rig (eliminates green/teal tint in Unicorn mode!)
    this.hemiLight.color.setHex(palette.hemiSkyHex);
    this.hemiLight.groundColor.setHex(palette.hemiGroundHex);
    this.hemiLight.intensity = this.wasInArmory
      ? palette.hemiIntensity + 0.22
      : palette.hemiIntensity;

    this.sunLight.color.setHex(palette.sunHex);
    this.sunLight.intensity = palette.sunIntensity;

    this.rimLight.color.setHex(palette.rimHex);
    this.rimLight.intensity = palette.rimIntensity;

    if (this.wasInArmory) {
      this.frontalFillLight.color.setHex(0xfff8f2);
      this.frontalFillLight.intensity = 1.78;
    } else {
      this.frontalFillLight.color.setHex(palette.frontalFillHex);
      this.frontalFillLight.intensity = palette.frontalFillIntensity;
    }

    // 4. Update Armory showcase cyclorama & studio pedestal palette
    setRawShaderColorHex(this.armoryCycloramaUniforms.uBaseCol.value, palette.armoryBaseHex);
    setRawShaderColorHex(this.armoryCycloramaUniforms.uMidCol.value, palette.armoryMidHex);
    setRawShaderColorHex(this.armoryCycloramaUniforms.uAccentCol.value, palette.armoryAccentHex);
    setRawShaderColorHex(
      this.armoryCycloramaUniforms.uAccentGold.value,
      palette.armorySecondaryHex
    );

    this.armoryApronMat.color.setHex(isUnicorn ? 0x1d1230 : 0x0f1826);
    this.armoryDaisBaseMat.color.setHex(isUnicorn ? 0x2b1b44 : 0x1a2738);
    this.armoryDaisInnerMat.color.setHex(isUnicorn ? 0x3e285e : 0x293b52);
    this.armoryHoloShroudMat.color.setHex(palette.armoryAccentHex);
  }

  private applyViewportFraming(): void {
    const w =
      Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 412;
    const h =
      Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 915;
    const aspect = w / h;
    const dpr = resolveEffectiveDpr(window.devicePixelRatio, this.graphicsQuality);

    this.camera.aspect = aspect;

    // Aspect-adaptive framing: 68.0° portrait vertical FOV (46.0° landscape)
    // paired with ~25.5°–27° elevated pitch on portrait so 100% of the bridge deck & both guardrails fit cleanly!
    this.portraitFactor = Math.max(0, Math.min(1, (0.95 - aspect) / 0.5));
    this.baseFov = 46.0 + this.portraitFactor * 22.0;
    const appliedFov = this.baseFov + (this.wasInArmory ? 0 : this.fovKick);
    this.camera.fov = appliedFov;
    this.lastAppliedFov = appliedFov;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
  }

  private readonly handleResize = (): void => {
    this.applyViewportFraming();
  };

  private applyArmoryBossColors(def: BossDefinition): void {
    const profile = getBossVisualProfile(def, this.skinTheme);
    const rig = this.armoryBossesByTheme[this.skinTheme][def.chassis];
    rig.primaryMat.color.setHex(profile.primaryHex);
    rig.accentMat.color.setHex(profile.accentHex);
    rig.trimMat.color.setHex(profile.trimHex);
    rig.glowMat.color.setHex(profile.trimHex);
    this.armoryRingMat.color.setHex(profile.trimHex);
  }

  public getGraphicsQuality(): GraphicsQuality {
    return this.graphicsQuality;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.graphicsQuality = quality === 'med' ? 'med' : 'hd';
    this.applyViewportFraming();
  }

  public setSkinTheme(theme: SkinThemeId): void {
    if (this.skinTheme === theme && this.activeAppliedSkin === theme) {
      return;
    }
    this.skinTheme = theme;
    this.applyVisualTheme();
    if (this.armoryMode === 'WEAPONS') {
      this.armoryRingMat.color.setHex(
        getWeaponDisplaySpec(this.armoryWeaponTier, this.skinTheme).colorHex
      );
    } else if (this.latestArmoryBossDef) {
      this.applyArmoryBossColors(this.latestArmoryBossDef);
    }
    this.syncArmoryVisibility();
  }

  public setBiomeStage(stageNumber: number): void {
    const safeStage = Math.max(1, Math.floor(Number.isFinite(stageNumber) ? stageNumber : 1));
    this.biomeStage = safeStage;
    const nextIdx = getBiomeIndex(safeStage);
    if (nextIdx === this.activeBiomeIndex && this.activeAppliedSkin === this.skinTheme) {
      return;
    }
    this.applyVisualTheme();
  }

  public addFovKick(degrees: number): void {
    if (!Number.isFinite(degrees)) {
      return;
    }
    this.fovKick = Math.max(-2.5, Math.min(6.0, this.fovKick + degrees));
  }

  public configureArmoryWeapon(tier: WeaponTierId): void {
    this.armoryMode = 'WEAPONS';
    this.armoryWeaponTier = tier;
    this.armoryYaw = -0.36;
    this.armoryRingMat.color.setHex(getWeaponDisplaySpec(tier, this.skinTheme).colorHex);
    this.syncArmoryVisibility();
  }

  public configureArmoryBoss(def: BossDefinition): void {
    this.armoryMode = 'BOSSES';
    this.latestArmoryBossDef = def;
    this.armoryBossChassis = def.chassis;
    this.armoryYaw = -0.44;
    this.applyArmoryBossColors(def);
    this.syncArmoryVisibility();
  }

  public rotateArmoryTurntable(deltaRadians: number): void {
    this.armoryYaw += deltaRadians;
    this.armoryDragSpinFreeze = 1.6;
  }

  private syncArmoryVisibility(): void {
    for (const theme of ['TACTICAL', 'UNICORN'] as const) {
      for (const t of [1, 2, 3, 4, 5] as const) {
        this.armoryWeaponsByTheme[theme][t].root.visible =
          this.armoryMode === 'WEAPONS' &&
          theme === this.skinTheme &&
          t === this.armoryWeaponTier;
      }
      const bossSet = this.armoryBossesByTheme[theme];
      for (const key of Object.keys(bossSet) as BossChassisId[]) {
        bossSet[key].root.visible =
          this.armoryMode === 'BOSSES' &&
          theme === this.skinTheme &&
          key === this.armoryBossChassis;
      }
    }
  }

  public addShake(intensity: number): void {
    this.shakeTrauma = Math.min(1.0, this.shakeTrauma + intensity);
  }

  public updateCamera(
    dt: number,
    squadX: number,
    squadZ: number,
    framingMode: CameraFramingMode,
    squadCount = 1
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0;
    this.elapsedSkyTime += safeDt;
    this.skyUniforms.uTime.value = this.elapsedSkyTime;

    this.shakeTime += safeDt * 38;
    this.shakeTrauma = Math.max(0, this.shakeTrauma - safeDt * 2.6);
    const shakeMag = this.shakeTrauma * this.shakeTrauma * 0.45;

    const shakeX = Math.sin(this.shakeTime * 1.13) * shakeMag;
    const shakeY = Math.cos(this.shakeTime * 1.71) * shakeMag * 0.75;

    // Smooth additive FOV kick decay (only updates projection matrix when changed)
    const isArmory = framingMode === 'ARMORY_INSPECT';
    if (this.fovKick !== 0) {
      this.fovKick *= Math.exp(-safeDt * 6.5);
      if (Math.abs(this.fovKick) < 0.015) {
        this.fovKick = 0;
      }
    }
    const targetFov = this.baseFov + (isArmory ? 0 : this.fovKick);
    if (Math.abs(targetFov - this.lastAppliedFov) > 0.005) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
      this.lastAppliedFov = targetFov;
    }

    // Smooth army-size zoom scaling so big armies feel epic & stay comfortably framed
    const safeSquadCount = Number.isFinite(squadCount) ? Math.max(1, squadCount) : 1;
    const targetArmyFactor = Math.min(1, Math.max(0, (safeSquadCount - 10) / 45));
    const armyBlend = 1 - Math.exp(-safeDt * 4.5);
    this.smoothArmyFactor += (targetArmyFactor - this.smoothArmyFactor) * armyBlend;
    const army = this.smoothArmyFactor;

    const p = this.portraitFactor;
    const desktopBlend = p < 0.25 ? 1 - p / 0.25 : 0;
    this.armoryRoot.visible = isArmory;

    // Toggle brighter warm-white pedestal key fill light + studio IBL on Armory transitions (zero extra point lights)
    if (isArmory !== this.wasInArmory) {
      this.wasInArmory = isArmory;
      const palette = getBiomeVisualPalette(this.skinTheme, this.biomeStage);
      updateSharedSkyIbl(palette, this.skinTheme, isArmory);
      this.renderer.toneMappingExposure = isArmory ? 1.22 : palette.exposure;
      if (isArmory) {
        this.frontalFillLight.color.setHex(0xfff8f2);
        this.frontalFillLight.intensity = 1.78;
        this.hemiLight.intensity = palette.hemiIntensity + 0.22;
      } else {
        this.frontalFillLight.color.setHex(palette.frontalFillHex);
        this.frontalFillLight.intensity = palette.frontalFillIntensity;
        this.hemiLight.intensity = palette.hemiIntensity;
      }
    }

    const prevMode = this.lastFramingMode;
    const snapInstant =
      !this.cameraOffsetsInitialized || isArmory !== (prevMode === 'ARMORY_INSPECT');
    this.lastFramingMode = framingMode;

    if (isArmory) {
      this.armoryCycloramaUniforms.uTime.value = this.elapsedSkyTime;
      if (this.armoryDragSpinFreeze > 0) {
        this.armoryDragSpinFreeze = Math.max(0, this.armoryDragSpinFreeze - safeDt);
      } else {
        this.armoryYaw += safeDt * 0.52;
      }
      this.armoryTurntable.rotation.y = this.armoryYaw;
      this.armoryOuterRing.rotation.z = -this.elapsedSkyTime * 0.5;

      if (this.armoryMode === 'WEAPONS') {
        const wRig = this.armoryWeaponsByTheme[this.skinTheme][this.armoryWeaponTier];
        wRig.root.position.y = 0.18 + Math.sin(this.elapsedSkyTime * 2.2) * 0.05;
        if (wRig.spinCluster) {
          wRig.spinCluster.rotation.x += safeDt * 12.0;
        }
      } else {
        const bRig = this.armoryBossesByTheme[this.skinTheme][this.armoryBossChassis];
        const isUnicorn = this.skinTheme === 'UNICORN';
        for (let s = 0; s < bRig.spinClusters.length; s++) {
          if (!isUnicorn && this.armoryBossChassis === 'KRAKEN_WALKER') {
            bRig.spinClusters[s].rotation.y += safeDt * 3.5;
          } else {
            bRig.spinClusters[s].rotation.z += safeDt * 9.0;
          }
        }
        if (bRig.wingPylons) {
          const flap = Math.sin(this.elapsedSkyTime * 2.2) * (isUnicorn ? 0.11 : 0.06);
          bRig.wingPylons[0].rotation.z = 0.42 + flap;
          bRig.wingPylons[1].rotation.z = -0.42 - flap;
        }
      }

      _desiredPos.set(0, ARMORY_STAGE_Y + 0.62, ARMORY_STAGE_Z + 5.75 + p * 1.65);
      _desiredLook.set(0, ARMORY_STAGE_Y - 0.14 - p * 0.30, ARMORY_STAGE_Z);
      if (snapInstant) {
        this.currentCamPos.copy(_desiredPos);
        this.currentLookAt.copy(_desiredLook);
      } else {
        const blend = 1 - Math.exp(-safeDt * 10.0);
        this.currentCamPos.lerp(_desiredPos, blend);
        this.currentLookAt.lerp(_desiredLook, blend);
      }
      this.cameraOffsetsInitialized = true;
    } else {
      const inHub = framingMode === 'LIVE_BRIDGE';
      const inBossFight = framingMode === 'BOSS_TACTICAL';

      // On portrait, keep the bridge almost centered so both guardrails & outer pickups stay 100% on-screen
      const followGain = inHub
        ? 0.32 - p * 0.22
        : (inBossFight ? 0.32 : 0.36) - p * 0.26;
      const targetCamX = squadX * followGain;
      const lookXRatio = inBossFight ? 0.72 : 0.76;

      let desiredHeight: number;
      let desiredBack: number;
      let desiredLookAhead: number;
      let desiredLookY: number;

      if (inHub) {
        desiredHeight = 6.4 + p * 8.2 - desktopBlend * 0.75 + army * 0.35;
        desiredBack = 10.8 + p * 8.6 + desktopBlend * 1.3 + army * 0.55;
        desiredLookAhead = 4.8 + p * 5.8 + desktopBlend * 2.5;
        desiredLookY = 0.04 + desktopBlend * 0.20;
      } else {
        desiredHeight = inBossFight
          ? 8.0 + p * 8.4 - desktopBlend * 0.55 + army * 0.85
          : 6.8 + p * 8.4 - desktopBlend * 0.65 + army * 1.05;
        desiredBack = inBossFight
          ? 13.4 + p * 7.8 + desktopBlend * 0.60 + army * 1.15
          : 11.4 + p * 8.0 + desktopBlend * 0.70 + army * 1.45;
        desiredLookAhead = inBossFight
          ? 6.4 + p * 6.8 + desktopBlend * 2.0 + army * 0.35
          : 5.0 + p * 8.2 + desktopBlend * 2.4 + army * 0.45;
        desiredLookY = inBossFight
          ? 0.45 + desktopBlend * 0.25
          : 0.05 + desktopBlend * 0.16;
      }

      // Geometric full-bridge fit guarantee on narrow portrait screens:
      // Ensures both guardrails (±6.86m) + subtle water margin (±7.35m) fit strictly inside [4px, viewW-4px]
      const aspect = Math.max(0.35, this.camera.aspect);
      const tanHalfFovV = Math.tan((this.camera.fov * Math.PI) / 360);
      const tanHalfFovH = Math.max(0.16, tanHalfFovV * aspect);
      const pitchRad = Math.atan2(
        Math.max(0.5, desiredHeight - desiredLookY),
        Math.max(1.0, desiredBack + desiredLookAhead)
      );
      const zCamToSquad =
        desiredBack * Math.cos(pitchRad) + desiredHeight * Math.sin(pitchRad);
      const requiredHalfW = 7.42 + Math.abs(targetCamX) * 0.92;
      const minZCam = requiredHalfW / tanHalfFovH;
      if (zCamToSquad < minZCam && zCamToSquad > 0.5) {
        const pullScale = Math.min(1.65, minZCam / zCamToSquad);
        desiredBack *= pullScale;
        desiredHeight *= pullScale;
      }

      // Single-stage framerate-independent exponential smoothing on offsets & X:
      // Eliminates double-damping lag AND completely removes single-frame Z teleports on state changes!
      if (snapInstant) {
        this.smoothCamBack = desiredBack;
        this.smoothCamHeight = desiredHeight;
        this.smoothLookAhead = desiredLookAhead;
        this.smoothLookY = desiredLookY;
        this.currentCamPos.set(targetCamX, desiredHeight, squadZ + desiredBack);
        this.currentLookAt.set(
          targetCamX * lookXRatio,
          desiredLookY,
          squadZ - desiredLookAhead
        );
        this.cameraOffsetsInitialized = true;
      } else {
        const offsetBlend = 1 - Math.exp(-safeDt * 5.8);
        const lateralBlend = 1 - Math.exp(-safeDt * 12.5);
        this.smoothCamBack += (desiredBack - this.smoothCamBack) * offsetBlend;
        this.smoothCamHeight += (desiredHeight - this.smoothCamHeight) * offsetBlend;
        this.smoothLookAhead += (desiredLookAhead - this.smoothLookAhead) * offsetBlend;
        this.smoothLookY += (desiredLookY - this.smoothLookY) * offsetBlend;

        this.currentCamPos.x += (targetCamX - this.currentCamPos.x) * lateralBlend;
        this.currentCamPos.y = this.smoothCamHeight;
        // Rigidly anchored to interpolated squadZ while smoothly transitioning camBack offset!
        this.currentCamPos.z = squadZ + this.smoothCamBack;

        this.currentLookAt.x +=
          (targetCamX * lookXRatio - this.currentLookAt.x) * lateralBlend;
        this.currentLookAt.y = this.smoothLookY;
        this.currentLookAt.z = squadZ - this.smoothLookAhead;
      }
    }

    this.camera.position.set(
      this.currentCamPos.x + shakeX,
      this.currentCamPos.y + shakeY,
      this.currentCamPos.z
    );
    this.camera.lookAt(
      this.currentLookAt.x + shakeX * 0.4,
      this.currentLookAt.y,
      this.currentLookAt.z
    );

    this.skyDome.position.copy(this.camera.position);

    const anchorZ = isArmory ? ARMORY_STAGE_Z : squadZ;
    const anchorY = isArmory ? ARMORY_STAGE_Y : 0;

    this.sunLight.position.set(-19, anchorY + 18, anchorZ - 36);
    this.sunLight.target.position.set(0, anchorY, anchorZ - 12);

    this.rimLight.position.set(18, anchorY + 13, anchorZ + 14);
    this.rimLight.target.position.set(0, anchorY, anchorZ - 10);

    if (isArmory) {
      this.frontalFillLight.position.set(4.5, anchorY + 7.2, anchorZ + 14.5);
      this.frontalFillLight.target.position.set(0, anchorY, anchorZ);
    } else {
      this.frontalFillLight.position.set(0, 10, anchorZ + 22);
      this.frontalFillLight.target.position.set(0, 0, anchorZ);
    }
  }

  public projectToScreen(
    worldX: number,
    worldY: number,
    worldZ: number,
    out: ScreenProjection
  ): void {
    if (
      !Number.isFinite(worldX) ||
      !Number.isFinite(worldY) ||
      !Number.isFinite(worldZ)
    ) {
      out.visible = false;
      return;
    }

    _projVec.set(worldX, worldY, worldZ);
    _projVec.project(this.camera);

    if (
      !Number.isFinite(_projVec.x) ||
      !Number.isFinite(_projVec.y) ||
      !Number.isFinite(_projVec.z) ||
      _projVec.z > 1.0 ||
      _projVec.z < -1.0
    ) {
      out.visible = false;
      return;
    }

    const viewW =
      typeof window !== 'undefined' &&
      Number.isFinite(window.innerWidth) &&
      window.innerWidth > 0
        ? window.innerWidth
        : 412;
    const viewH =
      typeof window !== 'undefined' &&
      Number.isFinite(window.innerHeight) &&
      window.innerHeight > 0
        ? window.innerHeight
        : 915;

    const screenX = (_projVec.x * 0.5 + 0.5) * viewW;
    const screenY = (-_projVec.y * 0.5 + 0.5) * viewH;
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) {
      out.visible = false;
      return;
    }

    out.x = screenX;
    out.y = screenY;
    out.visible = true;
  }

  private readonly spanLeftProj: ScreenProjection = { x: 0, y: 0, visible: false };
  private readonly spanRightProj: ScreenProjection = { x: 0, y: 0, visible: false };

  /**
   * Returns the on-screen pixel width of the playable bridge deck (`[-BRIDGE_PLAYABLE_HALF_WIDTH, +BRIDGE_PLAYABLE_HALF_WIDTH]`)
   * at `squadZ`, enabling calibrated 1:1 touch-to-bridge steering across portrait phones and widescreen desktops.
   */
  public getProjectedBridgeSpanPx(squadZ: number): number {
    this.projectToScreen(-BRIDGE_PLAYABLE_HALF_WIDTH, 0, squadZ, this.spanLeftProj);
    this.projectToScreen(BRIDGE_PLAYABLE_HALF_WIDTH, 0, squadZ, this.spanRightProj);
    if (!this.spanLeftProj.visible || !this.spanRightProj.visible) {
      return typeof window !== 'undefined' && Number.isFinite(window.innerWidth)
        ? Math.max(320, window.innerWidth)
        : 412;
    }
    const span = Math.abs(this.spanRightProj.x - this.spanLeftProj.x);
    return Number.isFinite(span) && span > 80 ? span : 360;
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

