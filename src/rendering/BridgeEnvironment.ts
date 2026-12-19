import * as THREE from 'three';
import type { BoardLayout, SkinThemeId } from '../core/types';
import {
  SPLIT_LEFT_DIVIDER_X,
  SPLIT_RIGHT_DIVIDER_X,
} from '../math/formationMath';
import {
  createProceduralSurfaceTextures,
  getBiomeIndex,
  getBiomeVisualPalette,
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
  uniform vec3 uSpecCol;
  uniform vec3 uFogCol;
  varying vec3 vWorldPos;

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

    // 4 incommensurate, non-orthogonal shimmer ripple vectors (19°, 54°, 82°, 126°)
    vec2 r1 = vec2(0.340, 0.117);
    vec2 r2 = vec2(0.288, 0.396);
    vec2 r3 = vec2(0.093, 0.663);
    vec2 r4 = vec2(-0.523, 0.720);

    float rp1 = dot(pf, r1) + uTime * 1.95;
    float rp2 = dot(pf, r2) - uTime * 1.47 + 1.3;
    float rp3 = dot(pf, r3) + uTime * 2.31 + 2.7;
    float rp4 = dot(pf, r4) - uTime * 1.73 + 4.1;

    // Multi-directional analytic wave derivatives for organic ocean normals
    vec2 grad =
      (k1 * (cos(ph1) * 1.15) + k2 * (cos(ph2) * 0.78)) * farGradSoften +
      k3 * (cos(ph3) * 0.42 * swellDetailFade) +
      k4 * (cos(ph4) * 0.24 * nearFade) +
      r1 * (cos(rp1) * 0.24 * nearFade) +
      r2 * (cos(rp2) * 0.17 * nearFade) +
      r3 * (cos(rp3) * 0.10 * foamFade) +
      r4 * (cos(rp4) * 0.06 * foamFade);

    vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
    vec3 V = normalize(uCamPos - vWorldPos);

    // Schlick Fresnel sky reflection (strictly positive pow base for mobile GLSL ES)
    float NoV = clamp(dot(N, V), 0.02, 0.9999);
    float fresnel = pow(max(0.0001, 1.0 - NoV), 4.0);

    vec3 skyReflect = mix(uSeaCol * 1.18, uSkyCol, smoothstep(-0.2, 0.85, -V.z));

    float crestMix = smoothstep(-0.38, 0.42, waveElev);
    vec3 col = mix(uDeepCol, uSeaCol, crestMix);
    col = mix(col, skyReflect, clamp(fresnel * 0.78 + 0.08, 0.0, 0.88));

    // Celestial specular glitter path aligned with sky moon/sun across the bay
    vec3 celestialDir = normalize(vec3(-0.30, 0.22, -0.92));
    vec3 H = normalize(celestialDir + V);
    float NoH = max(0.0001, dot(N, H));
    float specTight = pow(NoH, 92.0);
    float specBroad = pow(NoH, 16.0);
    col += uSpecCol * specTight * 1.45;
    col += mix(uSkyCol, uSpecCol, 0.45) * specBroad * 0.36;

    // Organic summed whitecap foam ribbons riding warped swell crests (zero sin*cos grid product)
    float chop =
      sin(rp1) * 0.34 +
      sin(rp2) * 0.28 +
      sin(rp3) * 0.22 +
      sin(rp4) * 0.16;
    float whitecap = smoothstep(0.36, 0.62, waveElev + chop * 0.19) * foamFade;
    vec3 foamCol = mix(vec3(0.88, 0.92, 0.96), uSpecCol, 0.38);
    col = mix(col, foamCol, whitecap * 0.26);

    // Viaduct shadow band directly beneath widened roadway (X in [-7.1, +7.1])
    float underBridge = 1.0 - smoothstep(6.5, 12.2, abs(p.x));
    col *= (1.0 - underBridge * 0.46);

    // Distance atmospheric horizon blend synchronized with active biome fog
    float dNorm = dist * 0.0044;
    float fogFactor = 1.0 - exp(-(dNorm * dNorm));
    col = mix(col, uFogCol, clamp(fogFactor, 0.0, 0.94));

    gl_FragColor = vec4(col, 1.0);
  }
`;

const CHUNK_LENGTH = 40;
const CHUNK_COUNT = 10; // 5 seamless 80m cable-stayed naval viaduct spans!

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
    uSpecCol: { value: THREE.Color };
    uFogCol: { value: THREE.Color };
  };
  private readonly chunks: THREE.Group[] = [];
  private readonly bossPlatform: THREE.Group;
  private readonly endBulkheadGroup = new THREE.Group();
  private readonly splitDividerGroup: THREE.Group;
  private dividerRetracted = false;
  private dividerCurrentY = 0;
  private finiteTerminusZ: number | null = null;
  private readonly atmospherePoints: THREE.Points;
  private readonly moteUniforms: {
    uTime: { value: number };
    uSquadZ: { value: number };
    uColorA: { value: THREE.Color };
    uColorB: { value: THREE.Color };
    uColorC: { value: THREE.Color };
  };
  private readonly moteCount = 160;
  private activeSkinTheme: SkinThemeId | null = null;
  private activeBiomeIndex = -1;

  constructor() {
    this.textures = createProceduralSurfaceTextures();

    // 1. Per-Pixel Analytic Fresnel & Specular Ocean Water (zero desktop grid checkerboarding!)
    this.waterUniforms = {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3(0, 9, 14) },
      uDeepCol: { value: new THREE.Color() },
      uSeaCol: { value: new THREE.Color() },
      uSkyCol: { value: new THREE.Color() },
      uSpecCol: { value: new THREE.Color() },
      uFogCol: { value: new THREE.Color() },
    };
    const waterGeo = new THREE.PlaneGeometry(520, 620, 24, 32);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      uniforms: this.waterUniforms,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.position.set(0, -4.6, -210);
    this.root.add(this.waterMesh);

    // Shared PBR Viaduct Materials (tuned for direct 4-light forward pass, metalness <= 0.48)
    this.deckMat = new THREE.MeshStandardMaterial({
      map: this.textures.albedo,
      bumpMap: this.textures.bump,
      bumpScale: 0.045,
      roughnessMap: this.textures.roughness,
      roughness: 0.76,
      metalness: 0.24,
    });

    this.concreteBarrierMat = new THREE.MeshStandardMaterial({
      color: 0x38485c,
      bumpMap: this.textures.bump,
      bumpScale: 0.03,
      roughness: 0.68,
      metalness: 0.22,
    });

    this.curbMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazardCurb,
      roughness: 0.48,
      metalness: 0.22,
    });

    this.gunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x485c74,
      bumpMap: this.textures.steelPlate,
      bumpScale: 0.025,
      roughness: 0.34,
      metalness: 0.44,
    });

    const cableSteelMat = new THREE.MeshStandardMaterial({
      color: 0x7a96b2,
      roughness: 0.28,
      metalness: 0.48,
    });

    // Obsidian-Titanium Naval Truss Towers (tinted dynamically per skin & biome)
    this.towerMat = new THREE.MeshStandardMaterial({
      color: 0x243447,
      bumpMap: this.textures.steelPlate,
      bumpScale: 0.035,
      roughness: 0.38,
      metalness: 0.44,
    });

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

    // 3.5 Sculpted Split-Causeway Armored Naval Bulkhead Wall
    this.splitDividerGroup = this.createSplitDividerWall(
      this.concreteBarrierMat,
      this.curbMat,
      this.gunmetalMat,
      this.beaconGlowMat
    );
    this.splitDividerGroup.visible = false;
    this.root.add(this.splitDividerGroup);

    // 4. Wind-Driven Starlight Sparkles / Plasma Embers / Storm Spray Motes (100% GPU shader drift)
    this.moteUniforms = {
      uTime: { value: 0 },
      uSquadZ: { value: 0 },
      uColorA: { value: new THREE.Color(0x5ef8e0) },
      uColorB: { value: new THREE.Color(0xffb44c) },
      uColorC: { value: new THREE.Color(0xaed8ff) },
    };
    const dummyPositions = new Float32Array(this.moteCount * 3);
    const moteSeeds = new Float32Array(this.moteCount * 4);
    for (let i = 0; i < this.moteCount; i++) {
      const px = ((i * 37) % 36) - 18;
      const py = 0.4 + ((i * 19) % 11) * 0.85;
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
        attribute vec4 aSeed;
        varying float vColorIdx;
        void main() {
          float speedX = 0.85 + floor(mod(aSeed.w * 20.0, 4.0)) * 0.22;
          float mx = mod(aSeed.x + uTime * speedX + 18.0, 36.0) - 18.0;
          float my = 0.4 + mod(aSeed.y + sin(uTime * 1.6 + aSeed.z) * 0.55 + 9.2, 9.2);
          float mz = uSquadZ - 125.0 + mod((aSeed.z - (uSquadZ - 125.0)), 145.0);
          vec4 mvPosition = modelViewMatrix * vec4(mx, my, mz, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp((15.0 + fract(aSeed.w) * 10.0) * (18.0 / max(4.0, -mvPosition.z)), 2.0, 16.0);
          vColorIdx = floor(aSeed.w + 0.01);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        uniform vec3 uColorC;
        varying float vColorIdx;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float r = length(c) * 2.0;
          if (r > 1.0) discard;
          float alpha = pow(1.0 - r, 1.65) * 0.80;
          vec3 col = vColorIdx < 0.5 ? uColorA : (vColorIdx < 1.5 ? uColorB : uColorC);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.atmospherePoints = new THREE.Points(moteGeo, moteMat);
    this.atmospherePoints.frustumCulled = false;
    this.root.add(this.atmospherePoints);

    // Initialize default Tactical Ops Biome 0 theme so bridge, ocean & motes start 100% cohesive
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
  ): THREE.Group {
    const group = new THREE.Group();
    const len = 96;

    const armorWallMat = new THREE.MeshStandardMaterial({
      color: 0x222933,
      bumpMap: this.textures.steelPlate,
      bumpScale: 0.03,
      roughness: 0.42,
      metalness: 0.38,
    });
    const outlineMat = new THREE.MeshBasicMaterial({
      color: 0x090d14,
      side: THREE.BackSide,
    });
    const goldVaultConduitMat = new THREE.MeshBasicMaterial({
      color: 0xffcf48,
    });

    const shadowGeo = new THREE.PlaneGeometry(0.76, len + 0.6);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x05080d,
      transparent: true,
      opacity: 0.44,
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

    const wallSpecs = [
      {
        x: SPLIT_LEFT_DIVIDER_X,
        outerConduitMat: this.leftConduitMat,
        innerConduitMat: this.rightConduitMat,
      },
      {
        x: SPLIT_RIGHT_DIVIDER_X,
        outerConduitMat: goldVaultConduitMat,
        innerConduitMat: this.rightConduitMat,
      },
    ] as const;

    for (const spec of wallSpecs) {
      const wallGroup = new THREE.Group();
      wallGroup.position.set(spec.x, 0, 0);

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.set(0, 0.022, -len / 2);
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

      const isLeftWall = spec.x < 0;
      const outerConduit = new THREE.Mesh(conduitGeo, spec.outerConduitMat);
      outerConduit.position.set(isLeftWall ? -0.115 : 0.115, 1.18, -len / 2);
      const innerConduit = new THREE.Mesh(conduitGeo, spec.innerConduitMat);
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
    }

    return group;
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
    setRawShaderColorHex(this.waterUniforms.uSpecCol.value, palette.waterSpecHex);
    setRawShaderColorHex(this.waterUniforms.uFogCol.value, palette.waterFogHex);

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

    // 3. Tint GPU atmospheric motes cleanly via uniforms (zero buffer rebuild)
    const [moteA, moteB, moteC] = palette.moteHexes;
    this.moteUniforms.uColorA.value.setHex(moteA);
    this.moteUniforms.uColorB.value.setHex(moteB);
    this.moteUniforms.uColorC.value.setHex(moteC);
  }

  public configureBoardLayout(
    layout: BoardLayout,
    dividerTipWorldZ = -7.4
  ): void {
    const isSplit = layout === 'SPLIT_CAUSEWAY';
    const nextAlbedo = isSplit ? this.textures.causewayAlbedo : this.textures.albedo;
    const nextBump = isSplit ? this.textures.causewayBump : this.textures.bump;
    if (this.deckMat.map !== nextAlbedo) {
      this.deckMat.map = nextAlbedo;
      this.deckMat.bumpMap = nextBump;
      this.deckMat.needsUpdate = true;
    }
    this.splitDividerGroup.visible = isSplit;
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
    this.endBulkheadGroup.visible = finiteCampaignTerminus;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      chunk.visible =
        this.finiteTerminusZ === null || chunk.position.z - CHUNK_LENGTH >= this.finiteTerminusZ;
    }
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
    this.waterUniforms.uTime.value = elapsedSeconds;
    if (camPos) {
      this.waterUniforms.uCamPos.value.copy(camPos);
    }
    this.waterMesh.position.z = squadZ - 210;

    if (this.splitDividerGroup.visible || this.dividerCurrentY > -4.1) {
      const targetY = this.dividerRetracted ? -4.2 : 0;
      this.dividerCurrentY += (targetY - this.dividerCurrentY) * Math.min(1, dt * 6.5);
      this.splitDividerGroup.position.y = this.dividerCurrentY;
      if (this.dividerRetracted && this.dividerCurrentY < -4.05) {
        this.splitDividerGroup.visible = false;
      }
    }

    // Recycle chunks by totalSpan (400m = 5 * 80m) so catenary phase 0/1 pairs stay 100% seamless!
    const totalSpan = CHUNK_COUNT * CHUNK_LENGTH;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (chunk.position.z - CHUNK_LENGTH > squadZ + 50) {
        chunk.position.z -= totalSpan;
      } else if (chunk.position.z < squadZ - totalSpan + 50) {
        chunk.position.z += totalSpan;
      }
      chunk.visible =
        this.finiteTerminusZ === null || chunk.position.z - CHUNK_LENGTH >= this.finiteTerminusZ;
    }

    // Update GPU shader uniforms for drifting atmospheric motes (zero CPU loop or buffer upload)
    this.moteUniforms.uTime.value = elapsedSeconds;
    this.moteUniforms.uSquadZ.value = squadZ;
  }
}
