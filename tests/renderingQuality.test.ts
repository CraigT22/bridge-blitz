import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface RecordedRendererInstance {
  readonly options: Record<string, unknown>;
  pixelRatio: number;
  readonly pixelRatios: number[];
  readonly sizes: Array<{ width: number; height: number }>;
  toneMapping: number;
  toneMappingExposure: number;
  readonly domElement: {
    addEventListener: (event: string, listener: (e: { preventDefault(): void }) => void) => void;
    listeners: Map<string, Array<(e: { preventDefault(): void }) => void>>;
  };
  setPixelRatio: (dpr: number) => void;
  setSize: (width: number, height: number) => void;
  render: () => void;
}

const { recordedRenderers } = vi.hoisted(() => ({
  recordedRenderers: [] as RecordedRendererInstance[],
}));

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();

  class MockWebGLRenderer {
    public readonly options: Record<string, unknown>;
    public pixelRatio = 1;
    public readonly pixelRatios: number[] = [];
    public readonly sizes: Array<{ width: number; height: number }> = [];
    public toneMapping = 0;
    public toneMappingExposure = 1;
    public readonly domElement: {
      addEventListener: (event: string, listener: (e: { preventDefault(): void }) => void) => void;
      listeners: Map<string, Array<(e: { preventDefault(): void }) => void>>;
    };

    constructor(options: Record<string, unknown> = {}) {
      this.options = { ...options };
      const listeners = new Map<string, Array<(e: { preventDefault(): void }) => void>>();
      this.domElement = {
        listeners,
        addEventListener: (event, listener) => {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
      };
      recordedRenderers.push(this);
    }

    public setPixelRatio(dpr: number): void {
      this.pixelRatio = dpr;
      this.pixelRatios.push(dpr);
    }

    public setSize(width: number, height: number): void {
      this.sizes.push({ width, height });
    }

    public render(): void {
      // Headless mock no-op
    }
  }

  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer,
  };
});

import * as THREE from 'three';
import { BulletPool, RagdollPool } from '../src/core/ObjectPool';
import {
  SPLIT_2LANE_DIVIDER_X,
  SPLIT_LEFT_DIVIDER_X,
  SPLIT_RIGHT_DIVIDER_X,
} from '../src/math/formationMath';
import { BridgeEnvironment } from '../src/rendering/BridgeEnvironment';
import { CombatTextOverlay, MAX_ACTIVE_POPUPS } from '../src/rendering/CombatTextOverlay';
import { CombatVfxRenderer } from '../src/rendering/CombatVfxRenderer';
import {
  computeVolleyVisualFactors,
  InstancedBatchRenderer,
  VOLLEY_DIM_MAX_EMITTERS,
  VOLLEY_DIM_START_EMITTERS,
  VOLLEY_MIN_INTENSITY,
  VOLLEY_MIN_WIDTH_SCALE,
} from '../src/rendering/InstancedBatchRenderer';
import {
  createProceduralSurfaceTextures,
  SPLIT_2LANE_DIVIDER_PX,
} from '../src/rendering/ProceduralTextures';
import {
  getDprCapForQuality,
  HD_MAX_DPR,
  MED_MAX_DPR,
  resolveEffectiveDpr,
  SceneManager,
  type ScreenProjection,
} from '../src/rendering/SceneManager';
import { UnicornCelebrationOverlay } from '../src/ui/UnicornCelebrationOverlay';

interface RecordedCanvasOps {
  fillRects: Array<{ x: number; y: number; w: number; h: number; fillStyle: unknown }>;
  linearGradients: Array<{ x0: number; y0: number; x1: number; y1: number }>;
  clearRectCalls: number;
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly __ops: RecordedCanvasOps;
  getContext: (kind: string) => unknown;
}

function makeStrictFakeCanvas(width = 512, height = 512): FakeCanvasElement {
  const ops: RecordedCanvasOps = {
    fillRects: [],
    linearGradients: [],
    clearRectCalls: 0,
  };
  let currentFillStyle: unknown = '#000000';
  const noop = (): void => {};

  const assertFiniteArgs = (method: string, args: number[]): void => {
    for (const v of args) {
      if (!Number.isFinite(v)) {
        throw new TypeError(
          `Failed to execute '${method}' on 'CanvasRenderingContext2D': The provided double value is non-finite.`
        );
      }
    }
  };

  const target: Record<string, unknown> = {
    get fillStyle(): unknown {
      return currentFillStyle;
    },
    set fillStyle(val: unknown) {
      currentFillStyle = val;
    },
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, Math.floor(w)) * Math.max(1, Math.floor(h)) * 4),
    }),
    putImageData: noop,
    fillRect: (x: number, y: number, w: number, h: number) => {
      assertFiniteArgs('fillRect', [x, y, w, h]);
      ops.fillRects.push({ x, y, w, h, fillStyle: currentFillStyle });
    },
    clearRect: (x: number, y: number, w: number, h: number) => {
      assertFiniteArgs('clearRect', [x, y, w, h]);
      ops.clearRectCalls++;
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      assertFiniteArgs('createLinearGradient', [x0, y0, x1, y1]);
      ops.linearGradients.push({ x0, y0, x1, y1 });
      return { addColorStop: noop };
    },
    createRadialGradient: (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number
    ) => {
      assertFiniteArgs('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return { addColorStop: noop };
    },
    measureText: (txt: string) => ({ width: txt.length * 10 }),
  };

  const ctxProxy = new Proxy(target, {
    get(obj, prop) {
      if (prop === 'createImageData') {
        throw new Error('Forbidden canvas API: createImageData');
      }
      if (typeof prop === 'string' && prop in obj) {
        return obj[prop];
      }
      return noop;
    },
    set(obj, prop, value) {
      if (typeof prop === 'string') {
        obj[prop] = value;
      }
      return true;
    },
  });

  return {
    width,
    height,
    __ops: ops,
    getContext: (kind: string) => (kind === '2d' ? ctxProxy : null),
  };
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  public add(...names: string[]): void {
    for (const name of names) {
      this.tokens.add(name);
    }
  }

  public remove(...names: string[]): void {
    for (const name of names) {
      this.tokens.delete(name);
    }
  }

  public toggle(name: string, force?: boolean): boolean {
    if (force === true) {
      this.tokens.add(name);
      return true;
    }
    if (force === false) {
      this.tokens.delete(name);
      return false;
    }
    if (this.tokens.has(name)) {
      this.tokens.delete(name);
      return false;
    }
    this.tokens.add(name);
    return true;
  }

  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeDomElement {
  public className = '';
  public textContent = '';
  public readonly style: Record<string, string> = {};
  public readonly classList = new FakeClassList();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
  public parentElement: FakeDomElement | null = null;
  private rectWidth = 412;
  private rectHeight = 915;

  public setRect(width: number, height: number): void {
    this.rectWidth = width;
    this.rectHeight = height;
  }

  public getBoundingClientRect(): { width: number; height: number } {
    return { width: this.rectWidth, height: this.rectHeight };
  }

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeDomElement): FakeDomElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  private readonly listeners = new Map<string, Set<(e: unknown) => void>>();

  public addEventListener(event: string, listener: (e: unknown) => void): void {
    const set = this.listeners.get(event) ?? new Set<(e: unknown) => void>();
    set.add(listener);
    this.listeners.set(event, set);
  }

  public removeEventListener(event: string, listener: (e: unknown) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  public listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  public dispatch(event: string, payload: unknown): void {
    const set = this.listeners.get(event);
    if (!set) {
      return;
    }
    for (const fn of set) {
      fn(payload);
    }
  }
}

interface FakeWindowEnv {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (event: string, listener: () => void) => void;
  removeEventListener: (event: string, listener: () => void) => void;
  trigger: (event: string) => void;
  listenerCount: (event: string) => number;
}

function createFakeWindow(
  innerWidth = 412,
  innerHeight = 915,
  devicePixelRatio = 3.0
): FakeWindowEnv {
  const listeners = new Map<string, Set<() => void>>();
  return {
    innerWidth,
    innerHeight,
    devicePixelRatio,
    addEventListener(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(event, set);
    },
    removeEventListener(event: string, listener: () => void) {
      listeners.get(event)?.delete(listener);
    },
    trigger(event: string) {
      const set = listeners.get(event);
      if (!set) {
        return;
      }
      for (const fn of set) {
        fn();
      }
    },
    listenerCount(event: string): number {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

function withFakeDom<T>(
  config: {
    window?: FakeWindowEnv;
    elementsById?: Record<string, unknown>;
  },
  run: () => T
): T {
  const g = globalThis as { document?: unknown; window?: unknown };
  const prevDocument = g.document;
  const prevWindow = g.window;

  const elementsById = config.elementsById ?? {};
  g.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return makeStrictFakeCanvas();
      }
      return new FakeDomElement();
    },
    getElementById: (id: string) => elementsById[id] ?? null,
  };
  if (config.window) {
    g.window = config.window;
  }

  try {
    return run();
  } finally {
    if (prevDocument === undefined) {
      delete g.document;
    } else {
      g.document = prevDocument;
    }
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }
}

function isFakeCanvasWithOps(image: unknown): image is FakeCanvasElement {
  return (
    typeof image === 'object' &&
    image !== null &&
    '__ops' in image &&
    typeof (image as { __ops?: unknown }).__ops === 'object'
  );
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function extractShaderTemplates(source: string): string[] {
  const shaders: string[] = [];
  const regex = /`([\s\S]*?)`/g;
  let match: RegExpExecArray | null = regex.exec(source);
  while (match !== null) {
    const body = match[1];
    if (
      body.includes('gl_FragColor') ||
      body.includes('gl_Position') ||
      body.includes('#include <') ||
      body.includes('varying ')
    ) {
      shaders.push(stripComments(body));
    }
    match = regex.exec(source);
  }
  return shaders;
}

function extractPowBaseExpressions(glsl: string): string[] {
  const bases: string[] = [];
  const token = /\bpow\s*\(/g;
  let match: RegExpExecArray | null = token.exec(glsl);
  while (match !== null) {
    let idx = match.index + match[0].length;
    let depth = 0;
    let base = '';
    while (idx < glsl.length) {
      const ch = glsl[idx];
      if (ch === '(') {
        depth++;
        base += ch;
      } else if (ch === ')') {
        if (depth === 0) {
          break;
        }
        depth--;
        base += ch;
      } else if (ch === ',' && depth === 0) {
        break;
      } else {
        base += ch;
      }
      idx++;
    }
    bases.push(base.trim());
    match = token.exec(glsl);
  }
  return bases;
}

function isSafePowBase(baseExpr: string, shaderBody: string): boolean {
  if (/^max\s*\(\s*0\.0001\b/.test(baseExpr)) {
    return true;
  }
  const numVal = Number(baseExpr);
  if (Number.isFinite(numVal) && numVal >= 0.0001) {
    return true;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(baseExpr)) {
    const declRe = new RegExp(`\\bfloat\\s+${baseExpr}\\s*=\\s*max\\s*\\(\\s*0\\.0001\\b`);
    if (declRe.test(shaderBody)) {
      return true;
    }
  }
  return false;
}

beforeEach(() => {
  recordedRenderers.length = 0;
});

describe('M2 Suite 1: ProceduralTextures 2-Lane Causeway PBR Maps & Zero-createImageData', () => {
  it('generates distinct 2-lane causeway PBR textures aligned to 203px without calling createImageData', () => {
    expect(SPLIT_2LANE_DIVIDER_PX).toBe(203);
    expect(SPLIT_2LANE_DIVIDER_PX).toBe(
      Math.round(((SPLIT_2LANE_DIVIDER_X + 7.1) / 14.2) * 512)
    );

    const textures = withFakeDom({}, () => createProceduralSurfaceTextures());

    expect(textures.causeway2LaneAlbedo).toBeInstanceOf(THREE.CanvasTexture);
    expect(textures.causeway2LaneBump).toBeInstanceOf(THREE.CanvasTexture);
    expect(textures.causeway2LaneNormal).toBeInstanceOf(THREE.DataTexture);
    expect(textures.causeway2LaneRoughness).toBeInstanceOf(THREE.CanvasTexture);

    expect(textures.causeway2LaneAlbedo).not.toBe(textures.causewayAlbedo);
    expect(textures.causeway2LaneAlbedo).not.toBe(textures.albedo);
    expect(textures.causeway2LaneNormal).not.toBe(textures.causewayNormal);
    expect(textures.causeway2LaneRoughness).not.toBe(textures.causewayRoughness);

    const img2Lane: unknown = textures.causeway2LaneAlbedo.image;
    const img3Lane: unknown = textures.causewayAlbedo.image;
    expect(isFakeCanvasWithOps(img2Lane)).toBe(true);
    expect(isFakeCanvasWithOps(img3Lane)).toBe(true);

    if (isFakeCanvasWithOps(img2Lane) && isFakeCanvasWithOps(img3Lane)) {
      const centers2Lane = img2Lane.__ops.linearGradients.map((g) => (g.x0 + g.x1) * 0.5);
      const centers3Lane = img3Lane.__ops.linearGradients.map((g) => (g.x0 + g.x1) * 0.5);

      expect(centers2Lane.some((c) => Math.abs(c - 203) <= 1.5)).toBe(true);
      expect(centers2Lane.some((c) => Math.abs(c - 330) <= 1.5)).toBe(false);
      expect(centers2Lane.some((c) => Math.abs(c - 182) <= 1.5)).toBe(false);

      expect(centers3Lane.some((c) => Math.abs(c - 182) <= 1.5)).toBe(true);
      expect(centers3Lane.some((c) => Math.abs(c - 330) <= 1.5)).toBe(true);
    }
  });
});

describe('M2 Suite 2: BridgeEnvironment 2-Lane/3-Lane Layouts & Live QUALITY HD/MED', () => {
  it('switches standard, 2-lane, and 3-lane causeway deck maps and divider walls cleanly', () => {
    withFakeDom({}, () => {
      const env = new BridgeEnvironment();

      const splitDividerGroup = env.root.getObjectByName('splitDividerGroup');
      const leftWall = env.root.getObjectByName('splitLeftDividerWall');
      const rightWall = env.root.getObjectByName('splitRightDividerWall');
      expect(splitDividerGroup).toBeInstanceOf(THREE.Group);
      expect(leftWall).toBeInstanceOf(THREE.Group);
      expect(rightWall).toBeInstanceOf(THREE.Group);

      let deckMat: THREE.MeshStandardMaterial | null = null;
      env.root.traverse((obj) => {
        if (
          !deckMat &&
          obj instanceof THREE.Mesh &&
          obj.material instanceof THREE.MeshStandardMaterial &&
          obj.material.map === env.textures.albedo
        ) {
          deckMat = obj.material;
        }
      });
      expect(deckMat).not.toBeNull();
      const mat = deckMat!;

      env.configureBoardLayout('STANDARD_BRIDGE');
      expect(mat.map).toBe(env.textures.albedo);
      expect(mat.normalMap).toBe(env.textures.normal);
      expect(mat.roughnessMap).toBe(env.textures.roughness);
      expect(mat.bumpMap).toBeNull();
      expect(splitDividerGroup?.visible).toBe(false);

      env.configureBoardLayout('SPLIT_CAUSEWAY', -7.4, 2);
      expect(mat.map).toBe(env.textures.causeway2LaneAlbedo);
      expect(mat.normalMap).toBe(env.textures.causeway2LaneNormal);
      expect(mat.roughnessMap).toBe(env.textures.causeway2LaneRoughness);
      expect(mat.bumpMap).toBeNull();
      expect(splitDividerGroup?.visible).toBe(true);
      expect(leftWall?.visible).toBe(true);
      expect(leftWall?.position.x).toBeCloseTo(SPLIT_2LANE_DIVIDER_X, 4);
      expect(leftWall?.scale.x).toBeCloseTo(0.62, 4);
      expect(rightWall?.visible).toBe(false);

      env.configureBoardLayout('SPLIT_CAUSEWAY', -7.4, 3);
      expect(mat.map).toBe(env.textures.causewayAlbedo);
      expect(mat.normalMap).toBe(env.textures.causewayNormal);
      expect(mat.roughnessMap).toBe(env.textures.causewayRoughness);
      expect(leftWall?.visible).toBe(true);
      expect(leftWall?.position.x).toBeCloseTo(SPLIT_LEFT_DIVIDER_X, 4);
      expect(leftWall?.scale.x).toBe(1);
      expect(rightWall?.visible).toBe(true);
      expect(rightWall?.position.x).toBeCloseTo(SPLIT_RIGHT_DIVIDER_X, 4);
      expect(rightWall?.scale.x).toBe(1);

      // Backward-compatible 2-argument call defaults to 3-lane layout
      env.configureBoardLayout('SPLIT_CAUSEWAY', -7.4, 2);
      env.configureBoardLayout('SPLIT_CAUSEWAY', -7.4);
      expect(mat.map).toBe(env.textures.causewayAlbedo);
      expect(rightWall?.visible).toBe(true);
    });
  });

  it('toggles HD/MED volumetrics, atmosphere drawRange (220 vs 110), and ocean uQualityMed without clobbering', () => {
    withFakeDom({}, () => {
      const env = new BridgeEnvironment();

      const waterMesh = env.root.getObjectByName('waterMesh');
      const coneMesh = env.root.getObjectByName('volumetricConeMesh');
      const points = env.root.getObjectByName('atmospherePoints');

      expect(waterMesh).toBeInstanceOf(THREE.Mesh);
      expect(coneMesh).toBeInstanceOf(THREE.InstancedMesh);
      expect(points).toBeInstanceOf(THREE.Points);

      const waterMat = (waterMesh as THREE.Mesh).material;
      expect(waterMat).toBeInstanceOf(THREE.ShaderMaterial);
      const waterUniforms = (waterMat as THREE.ShaderMaterial).uniforms;
      const moteGeo = (points as THREE.Points).geometry;

      expect(env.getGraphicsQuality()).toBe('hd');
      expect(coneMesh?.visible).toBe(true);
      expect(moteGeo.drawRange.start).toBe(0);
      expect(moteGeo.drawRange.count).toBe(220);
      expect(waterUniforms.uQualityMed.value).toBe(0);

      env.setGraphicsQuality('med');
      expect(env.getGraphicsQuality()).toBe('med');
      expect(coneMesh?.visible).toBe(false);
      expect(moteGeo.drawRange.count).toBe(110);
      expect(waterUniforms.uQualityMed.value).toBe(1);

      // Theme & frame updates must not clobber MED quality state
      env.setVisualTheme('UNICORN', 2);
      env.update(0.016, 1.5, -12);
      expect(coneMesh?.visible).toBe(false);
      expect(moteGeo.drawRange.count).toBe(110);
      expect(waterUniforms.uQualityMed.value).toBe(1);

      env.setGraphicsQuality('hd');
      expect(env.getGraphicsQuality()).toBe('hd');
      expect(coneMesh?.visible).toBe(true);
      expect(moteGeo.drawRange.count).toBe(220);
      expect(waterUniforms.uQualityMed.value).toBe(0);

      // Hardening: non-finite & negative dt/elapsedSeconds must never corrupt divider retraction or uTime
      const splitDividerGroup = env.root.getObjectByName('splitDividerGroup');
      expect(splitDividerGroup).toBeInstanceOf(THREE.Group);
      env.configureBoardLayout('SPLIT_CAUSEWAY', -7.4, 2);
      env.setDividerRetracted(true);
      env.update(Number.NaN, Number.NaN, -12);
      env.update(-0.5, Number.POSITIVE_INFINITY, -12);
      expect(Number.isFinite(splitDividerGroup?.position.y)).toBe(true);
      expect(splitDividerGroup?.position.y).toBe(0);
      expect(Number.isFinite(waterUniforms.uTime.value)).toBe(true);
      env.update(0.05, 2.0, -12);
      expect(splitDividerGroup?.position.y).toBeLessThan(0);
    });
  });
});

describe('M2 Suite 3: SceneManager DPR Caps (2.0 vs 1.25), Live Quality & Zero-FBO Options', () => {
  it('resolves DPR caps cleanly across valid and hostile devicePixelRatio values', () => {
    expect(HD_MAX_DPR).toBe(2.0);
    expect(MED_MAX_DPR).toBe(1.25);
    expect(getDprCapForQuality('hd')).toBe(2.0);
    expect(getDprCapForQuality('med')).toBe(1.25);

    expect(resolveEffectiveDpr(3.0, 'hd')).toBe(2.0);
    expect(resolveEffectiveDpr(3.0, 'med')).toBe(1.25);
    expect(resolveEffectiveDpr(2.0, 'hd')).toBe(2.0);
    expect(resolveEffectiveDpr(2.0, 'med')).toBe(1.25);
    expect(resolveEffectiveDpr(1.5, 'hd')).toBe(1.5);
    expect(resolveEffectiveDpr(1.5, 'med')).toBe(1.25);
    expect(resolveEffectiveDpr(1.0, 'hd')).toBe(1.0);
    expect(resolveEffectiveDpr(1.0, 'med')).toBe(1.0);

    for (const invalid of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
      expect(resolveEffectiveDpr(invalid, 'hd')).toBe(1.0);
      expect(resolveEffectiveDpr(invalid, 'med')).toBe(1.0);
    }
  });

  it('constructs strict zero-FBO WebGLRenderer and updates live DPR on quality toggle & resize', () => {
    const fakeWin = createFakeWindow(412, 915, 3.0);
    const container = new FakeDomElement();

    withFakeDom({ window: fakeWin }, () => {
      const sceneManager = new SceneManager(container as unknown as HTMLElement);
      expect(recordedRenderers.length).toBe(1);
      const renderer = recordedRenderers[0];

      expect(renderer.options.antialias).toBe(true);
      expect(renderer.options.stencil).toBe(false);
      expect(renderer.options.alpha).toBe(false);
      expect(sceneManager.getGraphicsQuality()).toBe('hd');
      expect(renderer.pixelRatio).toBe(2.0);

      const sizesBeforeToggle = renderer.sizes.length;
      sceneManager.setGraphicsQuality('med');
      expect(sceneManager.getGraphicsQuality()).toBe('med');
      expect(renderer.pixelRatio).toBe(1.25);
      expect(renderer.sizes.length).toBeGreaterThan(sizesBeforeToggle);
      expect(renderer.sizes[renderer.sizes.length - 1]).toEqual({ width: 412, height: 915 });

      fakeWin.innerWidth = 390;
      fakeWin.innerHeight = 844;
      fakeWin.trigger('resize');
      expect(renderer.pixelRatio).toBe(1.25);
      expect(renderer.sizes[renderer.sizes.length - 1]).toEqual({ width: 390, height: 844 });

      sceneManager.setGraphicsQuality('hd');
      expect(sceneManager.getGraphicsQuality()).toBe('hd');
      expect(renderer.pixelRatio).toBe(2.0);
    });
  });

  it('guards projectToScreen against non-finite inputs, extreme overflow NDC, and hostile window dims (C2-D1)', () => {
    const fakeWin = createFakeWindow(412, 915, 2.0);
    const container = new FakeDomElement();

    withFakeDom({ window: fakeWin }, () => {
      const sceneManager = new SceneManager(container as unknown as HTMLElement);
      sceneManager.camera.updateMatrixWorld(true);

      const out: ScreenProjection = { x: 0, y: 0, visible: false };

      // Valid world point in front of camera projects cleanly to finite screen coords
      sceneManager.projectToScreen(0, 1.5, -10, out);
      expect(out.visible).toBe(true);
      expect(Number.isFinite(out.x)).toBe(true);
      expect(Number.isFinite(out.y)).toBe(true);

      // Extreme finite coordinates causing Vector3.project() -> NaN must report visible = false
      sceneManager.projectToScreen(
        Number.MAX_VALUE,
        Number.MAX_VALUE,
        -Number.MAX_VALUE,
        out
      );
      expect(out.visible).toBe(false);

      // Direct non-finite world coordinates must report visible = false
      for (const coords of [
        [Number.NaN, 1, -5],
        [0, Number.POSITIVE_INFINITY, -5],
        [0, 1, Number.NEGATIVE_INFINITY],
      ] as const) {
        out.visible = true;
        sceneManager.projectToScreen(coords[0], coords[1], coords[2], out);
        expect(out.visible).toBe(false);
      }

      // Hostile window dimensions fall back to 412x915 instead of producing NaN
      fakeWin.innerWidth = Number.NaN;
      fakeWin.innerHeight = -100;
      sceneManager.projectToScreen(0, 1.5, -10, out);
      expect(out.visible).toBe(true);
      expect(Number.isFinite(out.x)).toBe(true);
      expect(Number.isFinite(out.y)).toBe(true);
      expect(out.x).toBeCloseTo(206, 1);
    });
  });
});

describe('M2 Suite 4: InstancedBatchRenderer Volley Dimming, Overcharge Spears & Matte Grey Ragdolls', () => {
  it('computes strictly monotonic volley attenuation on [18, 40] and safe edge clamping', () => {
    expect(VOLLEY_DIM_START_EMITTERS).toBe(18);
    expect(VOLLEY_DIM_MAX_EMITTERS).toBe(40);
    expect(VOLLEY_MIN_INTENSITY).toBe(0.70);
    expect(VOLLEY_MIN_WIDTH_SCALE).toBe(0.62);

    for (const low of [Number.NaN, Number.NEGATIVE_INFINITY, -10, 0, 1, 18]) {
      expect(computeVolleyVisualFactors(low)).toEqual({ intensity: 1.0, widthScale: 1.0 });
    }

    let prev = computeVolleyVisualFactors(18);
    for (let e = 19; e <= 40; e++) {
      const cur = computeVolleyVisualFactors(e);
      expect(cur.intensity).toBeLessThan(prev.intensity);
      expect(cur.widthScale).toBeLessThan(prev.widthScale);
      prev = cur;
    }

    for (const high of [40, 60, Number.POSITIVE_INFINITY, Number.MAX_VALUE]) {
      const res = computeVolleyVisualFactors(high);
      expect(res.intensity).toBe(0.70);
      expect(res.widthScale).toBe(0.62);
    }
  });

  it('attenuates projectile width & shader uVolleyIntensity past 18 emitters and renders Overcharge spears', () => {
    withFakeDom({}, () => {
      const scene = new THREE.Scene();
      const renderer = new InstancedBatchRenderer(scene, 64, 64);

      const singlePool = new BulletPool(16);
      // spawn(x, y, z, vx, vz, damage, pierceCount, maxAge, scale, tier, hexColor, isExplosive, overchargeRank)
      singlePool.spawn(0, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 0);

      const m18 = new THREE.Matrix4();
      const m40 = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const s18 = new THREE.Vector3();
      const s40 = new THREE.Vector3();

      renderer.syncBullets(singlePool, 18);
      expect(renderer.volleyIntensity).toBe(1.0);
      expect(renderer.volleyWidthScale).toBe(1.0);
      expect(renderer.bulletArrowheadMesh.count).toBe(1);
      renderer.bulletArrowheadMesh.getMatrixAt(0, m18);
      m18.decompose(pos, quat, s18);

      renderer.syncBullets(singlePool, 29);
      const midIntensity = renderer.volleyIntensity;
      const midWidth = renderer.volleyWidthScale;
      expect(midIntensity).toBeLessThan(1.0);
      expect(midIntensity).toBeGreaterThan(VOLLEY_MIN_INTENSITY);
      expect(midWidth).toBeLessThan(1.0);
      expect(midWidth).toBeGreaterThan(VOLLEY_MIN_WIDTH_SCALE);

      renderer.syncBullets(singlePool, 40);
      expect(renderer.volleyIntensity).toBe(0.70);
      expect(renderer.volleyWidthScale).toBe(0.62);
      renderer.bulletArrowheadMesh.getMatrixAt(0, m40);
      m40.decompose(pos, quat, s40);
      expect(s40.x).toBeLessThan(s18.x);
      expect(s40.y).toBeLessThan(s18.y);
      expect(s40.z).toBeCloseTo(s18.z, 5);

      // Lv1 streaks on bulletMesh also narrow smoothly past 18 emitters
      const lv1Pool = new BulletPool(8);
      lv1Pool.spawn(0, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 1, 0x2ef8ff, 0, 0);
      renderer.syncBullets(lv1Pool, 18);
      expect(renderer.bulletMesh.count).toBe(1);
      renderer.bulletMesh.getMatrixAt(0, m18);
      m18.decompose(pos, quat, s18);
      renderer.syncBullets(lv1Pool, 40);
      renderer.bulletMesh.getMatrixAt(0, m40);
      m40.decompose(pos, quat, s40);
      expect(s40.x).toBeLessThan(s18.x);
      expect(s40.y).toBeLessThan(s18.y);
      expect(s40.z).toBeCloseTo(s18.z, 5);

      // Verify onBeforeCompile wires live uVolleyIntensity and attenuates RGB, vCoreHot, and alpha
      const mat = renderer.bulletArrowheadMesh.material as THREE.MeshBasicMaterial;
      const mockShader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: '#include <common>\n#include <begin_vertex>',
        fragmentShader: '#include <common>\n#include <dithering_fragment>',
      };
      mat.onBeforeCompile(
        mockShader as unknown as THREE.WebGLProgramParametersWithUniforms,
        {} as THREE.WebGLRenderer
      );
      expect(mockShader.uniforms.uVolleyIntensity.value).toBe(0.70);
      renderer.syncBullets(singlePool, 12);
      expect(mockShader.uniforms.uVolleyIntensity.value).toBe(1.0);
      expect(mockShader.fragmentShader).toContain('uniform float uVolleyIntensity;');
      expect(mockShader.fragmentShader).toContain('gl_FragColor.rgb = gl_FragColor.rgb + vec3(vCoreHot * 0.42 * alphaFade);');
      expect(mockShader.fragmentShader).not.toContain('gl_FragColor.rgb * volleyGain');
      expect(mockShader.fragmentShader).toContain('gl_FragColor.a *= alphaFade * volleyGain;');

      // Overcharge rank > 0 routes even Lv1 bullets onto bulletArrowheadMesh
      const lv1OcPool = new BulletPool(8);
      lv1OcPool.spawn(0, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 1, 0x2ef8ff, 0, 1);
      renderer.syncBullets(lv1OcPool, 10);
      expect(renderer.bulletMesh.count).toBe(0);
      expect(renderer.bulletArrowheadMesh.count).toBe(1);

      // Overcharge spear length & HDR color progression in both Tactical and Unicorn skins
      const ocPool = new BulletPool(16);
      ocPool.spawn(-2, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 0);
      ocPool.spawn(-1, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 1);
      ocPool.spawn(1, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 2);
      ocPool.spawn(2, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 3);
      ocPool.spawn(3, 1.1, -4, 0, -40, 10, 1, 1.0, 1.0, 5, 0x5affff, 0, 99);

      for (const theme of ['TACTICAL', 'UNICORN'] as const) {
        renderer.setSkinTheme(theme);
        renderer.syncBullets(ocPool, 10);
        expect(renderer.bulletArrowheadMesh.count).toBe(5);

        const scalesZ: number[] = [];
        const colors: THREE.Color[] = [];
        const tmpMat = new THREE.Matrix4();
        const tmpScale = new THREE.Vector3();
        for (let i = 0; i < 5; i++) {
          renderer.bulletArrowheadMesh.getMatrixAt(i, tmpMat);
          tmpMat.decompose(pos, quat, tmpScale);
          scalesZ.push(tmpScale.z);
          const col = new THREE.Color();
          renderer.bulletArrowheadMesh.getColorAt(i, col);
          colors.push(col);
        }

        // Strict spear elongation: base Lv5 < MK-II < MK-III < MK-IV, with rank 99 clamped to MK-IV
        expect(scalesZ[1]).toBeGreaterThan(scalesZ[0]);
        expect(scalesZ[2]).toBeGreaterThan(scalesZ[1]);
        expect(scalesZ[3]).toBeGreaterThan(scalesZ[2]);
        expect(scalesZ[4]).toBeCloseTo(scalesZ[3], 5);

        // Overcharge HDR brightness & distinct colors across ranks
        const lum = (c: THREE.Color) => c.r + c.g + c.b;
        const dist = (a: THREE.Color, b: THREE.Color) =>
          Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);

        expect(lum(colors[1])).toBeGreaterThan(lum(colors[0]));
        expect(lum(colors[2])).toBeGreaterThan(lum(colors[1]));
        expect(dist(colors[1], colors[0])).toBeGreaterThan(0.15);
        expect(dist(colors[2], colors[1])).toBeGreaterThan(0.10);
        expect(dist(colors[3], colors[2])).toBeGreaterThan(0.10);
        // Prismatic cycling between index 3 and index 4
        expect(dist(colors[4], colors[3])).toBeGreaterThan(0.05);
      }
    });
  });

  it('desaturates enemy ragdolls to exact 0% chroma matte grey and syncs playerRagdollOutlineMesh.count', () => {
    withFakeDom({}, () => {
      const scene = new THREE.Scene();
      const renderer = new InstancedBatchRenderer(scene, 32, 32);

      const enemyRagMat = renderer.enemyRagdollMesh.material;
      expect(enemyRagMat).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect((enemyRagMat as THREE.MeshStandardMaterial).roughness).toBe(0.92);
      expect((enemyRagMat as THREE.MeshStandardMaterial).metalness).toBe(0.0);

      for (const theme of ['TACTICAL', 'UNICORN'] as const) {
        renderer.setSkinTheme(theme);
        const colorAttr = renderer.enemyRagdollMesh.geometry.attributes.color as THREE.BufferAttribute;
        expect(colorAttr).toBeDefined();
        expect(colorAttr.count).toBeGreaterThan(0);
        for (let i = 0; i < colorAttr.count; i++) {
          const r = colorAttr.getX(i);
          const g = colorAttr.getY(i);
          const b = colorAttr.getZ(i);
          expect(r).toBe(g);
          expect(g).toBe(b);
          expect(r).toBeGreaterThanOrEqual(0.16 - 1e-6);
          expect(r).toBeLessThanOrEqual(0.44 + 1e-6);
        }
      }

      const ragPool = new RagdollPool(16);
      ragPool.spawnKnockback(0, -2, false);
      ragPool.spawnKnockback(1, -2, false);
      ragPool.spawnKnockback(-1, -2, false);
      ragPool.spawnKnockback(0, -6, true);
      ragPool.spawnKnockback(2, -6, true);

      renderer.syncRagdolls(ragPool);
      expect(renderer.playerRagdollMesh.count).toBe(3);
      expect(renderer.playerRagdollOutlineMesh.count).toBe(3);
      expect(renderer.enemyRagdollMesh.count).toBe(2);
      expect(renderer.enemyRagdollOutlineMesh.count).toBe(2);
    });
  });
});

describe('M2 Suite 5: CombatVfxRenderer Quality Spark Halving & Subtle Grey Death Smoke Puff', () => {
  it('enforces HD (160) vs MED (80) spark caps, live clamping, emission halving, and grey death smoke puff', () => {
    withFakeDom({}, () => {
      const scene = new THREE.Scene();
      const vfx = new CombatVfxRenderer(scene);
      const cam = new THREE.PerspectiveCamera(60, 0.45, 0.3, 500);
      const baselineSceneChildren = scene.children.length;

      const sparkMesh = scene.getObjectByName('combatVfxSparkMesh') as THREE.InstancedMesh;
      const splashMesh = scene.getObjectByName('combatVfxSplashMesh') as THREE.InstancedMesh;
      expect(sparkMesh).toBeInstanceOf(THREE.InstancedMesh);
      expect(splashMesh).toBeInstanceOf(THREE.InstancedMesh);

      expect(vfx.getGraphicsQuality()).toBe('hd');
      expect(vfx.maxSparkCapacity).toBe(160);

      vfx.spawnImpactSparks(0, 1, -10, 200, 0xffcc44);
      vfx.updateAndSync(0.016, cam);
      expect(vfx.activeSparkCount).toBe(160);
      expect(sparkMesh.count).toBe(160);

      // Live HD -> MED immediately clamps active sparks & GPU instance count to 80
      vfx.setGraphicsQuality('med');
      expect(vfx.getGraphicsQuality()).toBe('med');
      expect(vfx.maxSparkCapacity).toBe(80);
      expect(vfx.activeSparkCount).toBe(80);
      expect(sparkMesh.count).toBe(80);

      vfx.clear();
      vfx.spawnImpactSparks(0, 1, -10, 200, 0xffcc44);
      vfx.updateAndSync(0.016, cam);
      expect(vfx.activeSparkCount).toBe(80);
      expect(sparkMesh.count).toBe(80);

      vfx.clear();
      vfx.spawnImpactSparks(0, 1, -10, 10, 0xffcc44);
      vfx.updateAndSync(0.016, cam);
      expect(vfx.activeSparkCount).toBe(5);
      expect(sparkMesh.count).toBe(5);

      // Floor preservation: count=1 in MED still emits 1; invalid counts emit 0
      vfx.clear();
      vfx.spawnImpactSparks(0, 1, -10, 1, 0xffcc44);
      expect(vfx.activeSparkCount).toBe(1);
      vfx.spawnImpactSparks(0, 1, -10, 0, 0xffcc44);
      vfx.spawnImpactSparks(0, 1, -10, -4, 0xffcc44);
      vfx.spawnImpactSparks(0, 1, -10, Number.NaN, 0xffcc44);
      expect(vfx.activeSparkCount).toBe(1);

      // Auto-sparks from spawnImpactSplash halve once (5 -> 2) without double-halving
      vfx.clear();
      vfx.spawnImpactSplash(0, 1, -10, 1.4, 0xffffff, 0.16);
      expect(vfx.activeSparkCount).toBe(2);

      // Subtle grey death smoke puff: zero additive sparks, zero extra meshes, neutral matte grey, 0.28s life
      vfx.clear();
      vfx.spawnDeathSmokePuff(1, 0.8, -6);
      vfx.updateAndSync(0.016, cam);
      expect(vfx.activeSparkCount).toBe(0);
      expect(sparkMesh.count).toBe(0);
      expect(vfx.activeSplashCount).toBe(1);
      expect(splashMesh.count).toBe(1);
      expect(scene.children.length).toBe(baselineSceneChildren);

      const smokeColor = new THREE.Color();
      splashMesh.getColorAt(0, smokeColor);
      expect(Math.abs(smokeColor.r - smokeColor.g)).toBeLessThan(1e-5);
      expect(Math.abs(smokeColor.g - smokeColor.b)).toBeLessThan(1e-5);
      expect(smokeColor.r).toBeGreaterThan(0.20);
      expect(smokeColor.r).toBeLessThan(0.35);

      // Negative & NaN dt guards do not corrupt puff age
      vfx.updateAndSync(Number.NaN, cam);
      vfx.updateAndSync(-0.5, cam);
      expect(vfx.activeSplashCount).toBe(1);

      // 0.28s lifetime verification
      vfx.updateAndSync(0.24, cam); // age = 0.256 < 0.28
      expect(splashMesh.count).toBe(1);
      vfx.updateAndSync(0.05, cam); // age = 0.306 >= 0.28
      expect(splashMesh.count).toBe(0);
      expect(vfx.activeSplashCount).toBe(0);
    });
  });

  it('never jumps sparkMesh.count upward when toggling HD -> MED before updateAndSync (C2-D2)', () => {
    withFakeDom({}, () => {
      const scene = new THREE.Scene();
      const vfx = new CombatVfxRenderer(scene);
      const cam = new THREE.PerspectiveCamera(60, 0.45, 0.3, 500);
      const sparkMesh = scene.getObjectByName('combatVfxSparkMesh') as THREE.InstancedMesh;

      vfx.setGraphicsQuality('hd');
      vfx.clear();
      expect(sparkMesh.count).toBe(0);

      vfx.spawnImpactSparks(0, 1, -10, 120, 0xffaa00);
      expect(vfx.activeSparkCount).toBe(120);
      expect(sparkMesh.count).toBe(0);

      // Switching to MED prior to updateAndSync clamps activeSparkCount -> 80 without raising sparkMesh.count above 0
      vfx.setGraphicsQuality('med');
      expect(vfx.activeSparkCount).toBe(80);
      expect(sparkMesh.count).toBe(0);

      // Once updateAndSync populates GPU instance matrices, sparkMesh.count syncs cleanly to 80
      vfx.updateAndSync(0.016, cam);
      expect(vfx.activeSparkCount).toBe(80);
      expect(sparkMesh.count).toBe(80);
    });
  });
});

describe('M2 Suite 6: CombatTextOverlay Coalescing, Throttling, Active Cap & Banner Preservation', () => {
  const projector = {
    projectToScreen(worldX: number, worldY: number, worldZ: number, out: ScreenProjection): void {
      out.x = 206 + worldX * 20;
      out.y = 450 - worldY * 30 - worldZ * 2;
      out.visible = true;
    },
  };

  it('coalesces numeric bursts, updates tight gate flips in-place, throttles spam, and caps active popups at 8', () => {
    const fakeWin = createFakeWindow(412, 915, 2.0);
    const container = new FakeDomElement();

    withFakeDom({ window: fakeWin }, () => {
      const overlay = new CombatTextOverlay(container as unknown as HTMLElement);
      expect(MAX_ACTIVE_POPUPS).toBe(8);

      // Positive numeric coalescing (+10 + +15 + +8 => +33)
      overlay.spawn(0, 2.0, -10, '+10', 'gold');
      overlay.update(0.05, projector);
      overlay.spawn(0.4, 2.0, -10.5, '+15', 'gold');
      overlay.update(0.05, projector);
      overlay.spawn(-0.3, 2.0, -9.8, '+8', 'gold');
      overlay.update(0, projector);
      expect(overlay.activeCount).toBe(1);
      expect(container.children.some((c) => c.textContent === '+33')).toBe(true);

      // Beyond coalesce window (0.30s) spawns a new popup
      overlay.update(0.35, projector);
      overlay.spawn(0, 2.0, -10, '+5', 'gold');
      expect(overlay.activeCount).toBe(2);

      // Negative numeric coalescing (-1 + -2 => -3)
      overlay.clear();
      overlay.spawn(0, 1.7, 0, '-1', 'negative');
      overlay.update(0.04, projector);
      overlay.spawn(0.2, 1.7, 0.2, '-2', 'negative');
      expect(overlay.activeCount).toBe(1);
      expect(container.children.some((c) => c.textContent === '-3')).toBe(true);

      // Gate-flip non-numeric cluster updates in-place (+2! -> +3! -> +4!) instead of stacking or summing
      overlay.clear();
      overlay.spawn(-3, 2.1, -18, '+2!', 'cyan', 0.95);
      overlay.update(0.04, projector);
      overlay.spawn(-3, 2.1, -18, '+3!', 'cyan', 0.95);
      overlay.update(0.04, projector);
      overlay.spawn(-3, 2.1, -18, '+4!', 'cyan', 0.95);
      expect(overlay.activeCount).toBe(1);
      expect(container.children.some((c) => c.textContent === '+4!')).toBe(true);

      // Exact duplicate spam suppression
      overlay.clear();
      for (let i = 0; i < 6; i++) {
        overlay.spawn(0, 2.0, -5, 'DODGED!', 'cyan', 0.75);
      }
      expect(overlay.activeCount).toBe(1);

      // Strict cap <= 8 across 20 wide-spaced distinct popups
      overlay.clear();
      for (let i = 0; i < 20; i++) {
        overlay.spawn((i % 5) * 4 - 8, 2.0, -i * 5, `HIT ${i}`, 'positive', 0.8);
      }
      overlay.update(0, projector);
      expect(overlay.activeCount).toBeLessThanOrEqual(MAX_ACTIVE_POPUPS);
      const visibleCount = container.children.filter((c) => Number(c.style.opacity) > 0).length;
      expect(visibleCount).toBeLessThanOrEqual(MAX_ACTIVE_POPUPS);

      // High-priority banner evicts oldest low-priority popup, and low-priority spam cannot evict 8 banners
      overlay.clear();
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        overlay.spawn(i * 5 - 20, 2.0, -i * 6, `LOW ${i}`, 'positive', 0.8);
        overlay.update(0.02, projector);
      }
      expect(overlay.activeCount).toBe(MAX_ACTIVE_POPUPS);

      overlay.spawn(0, 2.4, -12, 'OVERCHARGE MK-II!', 'gold', 1.25, 1.3);
      overlay.update(0, projector);
      expect(overlay.activeCount).toBe(MAX_ACTIVE_POPUPS);
      expect(container.children.some((c) => c.textContent === 'OVERCHARGE MK-II!')).toBe(true);

      overlay.clear();
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        overlay.spawn(i * 5 - 20, 2.4, -i * 6, `BANNER ${i}`, 'gold', 1.3, 1.3);
        overlay.update(0.05, projector);
      }
      expect(overlay.activeCount).toBe(MAX_ACTIVE_POPUPS);
      overlay.spawn(10, 2.0, -50, 'SPAM TICK', 'positive', 0.7);
      expect(container.children.some((c) => c.textContent === 'SPAM TICK')).toBe(false);
      expect(container.children.filter((c) => c.textContent.startsWith('BANNER ')).length).toBe(
        MAX_ACTIVE_POPUPS
      );

      // Aged low-priority eviction replaces oldest low-priority popup once past fresh guard (0.12s)
      overlay.clear();
      for (let i = 0; i < MAX_ACTIVE_POPUPS; i++) {
        overlay.spawn(i * 5 - 20, 2.0, -i * 6, `AGED ${i}`, 'positive', 0.85);
      }
      overlay.update(0.18, projector);
      overlay.spawn(18, 2.0, -70, 'AGED NEW', 'positive', 0.85);
      expect(overlay.activeCount).toBe(MAX_ACTIVE_POPUPS);
      expect(container.children.some((c) => c.textContent === 'AGED NEW')).toBe(true);
      expect(container.children.some((c) => c.textContent === 'AGED 0')).toBe(false);

      // Bounded vertical stacking: repeated nearby distinct spawns never climb above baseWorldY + 1.65m
      overlay.clear();
      const observedYs: number[] = [];
      const captureProjector = {
        projectToScreen(worldX: number, worldY: number, worldZ: number, out: ScreenProjection): void {
          observedYs.push(worldY);
          projector.projectToScreen(worldX, worldY, worldZ, out);
        },
      };
      overlay.spawn(0, 2.0, -10, 'STACK A', 'positive', 0.9);
      overlay.spawn(0, 2.0, -10, 'STACK B', 'cyan', 0.9);
      overlay.spawn(0, 2.0, -10, 'STACK C', 'gold', 0.9);
      overlay.spawn(0, 2.0, -10, 'STACK D', 'negative', 0.9);
      overlay.spawn(0, 2.0, -10, 'BIG 1!', 'gold', 1.25, 1.3);
      overlay.spawn(0, 2.0, -10, 'BIG 2!', 'cyan', 1.25, 1.3);
      overlay.update(0, captureProjector);
      expect(observedYs.length).toBeGreaterThan(0);
      expect(Math.max(...observedYs)).toBeLessThanOrEqual(2.0 + 1.65 + 1e-6);

      // Non-finite coords, whitespace-only text, invalid dt, clear(), and dispose() safety
      overlay.clear();
      expect(overlay.activeCount).toBe(0);
      overlay.spawn(Number.NaN, 2.0, 0, 'BAD COORD', 'gold');
      overlay.spawn(0, 2.0, 0, '   ', 'gold');
      expect(overlay.activeCount).toBe(0);
      overlay.spawn(0, 2.0, -5, 'CLEAN POST-CLEAR', 'gold');
      expect(overlay.activeCount).toBe(1);
      overlay.update(Number.NaN, projector);
      overlay.update(-0.5, projector);
      expect(overlay.activeCount).toBe(1);

      overlay.dispose();
      expect(overlay.activeCount).toBe(0);
      expect(container.children.length).toBe(0);
    });
  });

  it('hides popups and writes zero NaN/Infinity transforms on non-finite screen projections (C2-D1)', () => {
    const fakeWin = createFakeWindow(412, 915, 2.0);
    const hudContainer = new FakeDomElement();
    const sceneContainer = new FakeDomElement();

    withFakeDom({ window: fakeWin }, () => {
      const overlay = new CombatTextOverlay(hudContainer as unknown as HTMLElement);
      overlay.spawn(0, 2.0, -10, 'NAN_PROJ_TEST', 'gold');

      // Direct hostile projector returning NaN with visible = true
      overlay.update(0.016, {
        projectToScreen(_wx, _wy, _wz, out) {
          out.x = Number.NaN;
          out.y = Number.NaN;
          out.visible = true;
        },
      });
      for (const child of hudContainer.children) {
        expect(child.style.opacity).toBe('0');
        expect(child.style.transform ?? '').not.toContain('NaN');
        expect(child.style.transform ?? '').not.toContain('Infinity');
      }

      // Hostile projector returning +/-Infinity with visible = true
      overlay.update(0.016, {
        projectToScreen(_wx, _wy, _wz, out) {
          out.x = Number.POSITIVE_INFINITY;
          out.y = Number.NEGATIVE_INFINITY;
          out.visible = true;
        },
      });
      for (const child of hudContainer.children) {
        expect(child.style.opacity).toBe('0');
        expect(child.style.transform ?? '').not.toContain('NaN');
        expect(child.style.transform ?? '').not.toContain('Infinity');
      }

      // End-to-end with real SceneManager at extreme finite coordinates
      const sceneManager = new SceneManager(sceneContainer as unknown as HTMLElement);
      sceneManager.camera.updateMatrixWorld(true);
      overlay.clear();
      overlay.spawn(Number.MAX_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, 'EXTREME', 'gold');
      overlay.update(0.016, sceneManager);
      for (const child of hudContainer.children) {
        expect(child.style.opacity).toBe('0');
        expect(child.style.transform ?? '').not.toContain('NaN');
      }

      overlay.dispose();
    });
  });
});

describe('M2 Suite 7: UnicornCelebrationOverlay Quality DPR (2.0 vs 1.25) & Live Resize', () => {
  it('applies HD (2.0) and MED (1.25) DPR caps, repaints safely during finale, and cleans up on dispose', () => {
    const fakeWin = createFakeWindow(412, 915, 3.0);
    const parentEl = new FakeDomElement();
    parentEl.setRect(412, 915);
    const rootEl = new FakeDomElement();
    parentEl.appendChild(rootEl);
    const canvasEl = makeStrictFakeCanvas(412, 915);
    const bannerEl = new FakeDomElement();
    const kickerEl = new FakeDomElement();
    const titleEl = new FakeDomElement();

    withFakeDom(
      {
        window: fakeWin,
        elementsById: {
          'unicorn-celebration-overlay': rootEl,
          'unicorn-celebration-canvas': canvasEl,
          'unicorn-splash-banner': bannerEl,
          'unicorn-splash-kicker': kickerEl,
          'unicorn-splash-title': titleEl,
        },
      },
      () => {
        const overlay = new UnicornCelebrationOverlay({ onFireworkLaunchSound: () => {} });
        expect(overlay.getGraphicsQuality()).toBe('hd');
        expect(canvasEl.width).toBe(824);
        expect(canvasEl.height).toBe(1830);
        expect(fakeWin.listenerCount('resize')).toBe(1);
        expect(rootEl.listenerCount('pointerdown')).toBe(1);

        overlay.setGraphicsQuality('med');
        expect(overlay.getGraphicsQuality()).toBe('med');
        expect(canvasEl.width).toBe(515);
        expect(canvasEl.height).toBe(1144);

        overlay.setGraphicsQuality('hd');
        expect(overlay.getGraphicsQuality()).toBe('hd');
        expect(canvasEl.width).toBe(824);
        expect(canvasEl.height).toBe(1830);

        // Live toggle during active victory finale resizes and immediately repaints
        const clearsBefore = canvasEl.__ops.clearRectCalls;
        overlay.startVictoryFinale('VICTORY!', 'BRIDGE CLEARED!', () => {}, 'UNICORN');
        overlay.setGraphicsQuality('med');
        expect(canvasEl.width).toBe(515);
        expect(canvasEl.height).toBe(1144);
        expect(canvasEl.__ops.clearRectCalls).toBeGreaterThan(clearsBefore);

        // Resize event while in MED preserves 1.25 cap
        fakeWin.trigger('resize');
        expect(canvasEl.width).toBe(515);
        expect(canvasEl.height).toBe(1144);

        // Never upscales past devicePixelRatio=1.0, and safely handles NaN DPR
        fakeWin.devicePixelRatio = 1.0;
        overlay.setGraphicsQuality('hd');
        expect(canvasEl.width).toBe(412);
        expect(canvasEl.height).toBe(915);
        overlay.setGraphicsQuality('med');
        expect(canvasEl.width).toBe(412);
        expect(canvasEl.height).toBe(915);

        fakeWin.devicePixelRatio = Number.NaN;
        overlay.setGraphicsQuality('hd');
        expect(canvasEl.width).toBe(412);
        expect(canvasEl.height).toBe(915);

        overlay.dispose();
        expect(overlay.isActive).toBe(false);
        expect(fakeWin.listenerCount('resize')).toBe(0);
        expect(rootEl.listenerCount('pointerdown')).toBe(0);
      }
    );
  });

  it('guards non-finite/negative dimensions, non-finite tick dt, pointerdown cleanup, and SSR window absence (C1-D1 & C1-D2)', () => {
    const fakeWin = createFakeWindow(412, 915, 2.0);
    const parentEl = new FakeDomElement();
    parentEl.setRect(412, 915);
    const rootEl = new FakeDomElement();
    parentEl.appendChild(rootEl);
    const canvasEl = makeStrictFakeCanvas(412, 915);
    const bannerEl = new FakeDomElement();
    const kickerEl = new FakeDomElement();
    const titleEl = new FakeDomElement();

    const elementsById = {
      'unicorn-celebration-overlay': rootEl,
      'unicorn-celebration-canvas': canvasEl,
      'unicorn-splash-banner': bannerEl,
      'unicorn-splash-kicker': kickerEl,
      'unicorn-splash-title': titleEl,
    };

    withFakeDom({ window: fakeWin, elementsById }, () => {
      const overlay = new UnicornCelebrationOverlay({ onFireworkLaunchSound: () => {} });
      let revealCount = 0;
      overlay.startVictoryFinale('VICTORY!', 'CLEARED!', () => {
        revealCount++;
      }, 'UNICORN');

      // Case 1: rect.width = Infinity falls back to finite window.innerWidth (412)
      parentEl.setRect(Number.POSITIVE_INFINITY, 915);
      fakeWin.innerWidth = 412;
      fakeWin.innerHeight = 915;
      expect(() => overlay.setGraphicsQuality('hd')).not.toThrow();
      expect(canvasEl.width).toBe(824);
      expect(canvasEl.height).toBe(1830);

      // Case 2: rect = 0x0 and window = Infinity x Infinity falls back to 412x915
      parentEl.setRect(0, 0);
      fakeWin.innerWidth = Number.POSITIVE_INFINITY;
      fakeWin.innerHeight = Number.POSITIVE_INFINITY;
      expect(() => overlay.setGraphicsQuality('med')).not.toThrow();
      expect(canvasEl.width).toBe(515);
      expect(canvasEl.height).toBe(1144);

      // Case 3: negative rect falls back to valid window dimensions (412x915) instead of collapsing to 1px
      parentEl.setRect(-120, -300);
      fakeWin.innerWidth = 412;
      fakeWin.innerHeight = 915;
      expect(() => overlay.setGraphicsQuality('hd')).not.toThrow();
      expect(canvasEl.width).toBe(824);
      expect(canvasEl.height).toBe(1830);

      // Case 4: -Infinity rect & window falls back to 412x915
      parentEl.setRect(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
      fakeWin.innerWidth = Number.NEGATIVE_INFINITY;
      fakeWin.innerHeight = -50;
      expect(() => overlay.setGraphicsQuality('hd')).not.toThrow();
      expect(canvasEl.width).toBe(824);
      expect(canvasEl.height).toBe(1830);

      // Case 5: detached parentElement + NaN window dimensions falls back to 412x915
      rootEl.parentElement = null;
      fakeWin.innerWidth = Number.NaN;
      fakeWin.innerHeight = Number.NaN;
      expect(() => overlay.setGraphicsQuality('hd')).not.toThrow();
      expect(canvasEl.width).toBe(824);
      expect(canvasEl.height).toBe(1830);

      // Non-finite tick dt does not corrupt elapsed or crash render
      expect(() => overlay.tick(Number.NaN)).not.toThrow();
      expect(() => overlay.tick(Number.POSITIVE_INFINITY)).not.toThrow();
      expect(overlay.isPreCardSplashActive).toBe(true);

      // Valid ticks advance elapsed past 0.12s so pointerdown triggers early card reveal
      overlay.tick(0.05);
      overlay.tick(0.05);
      overlay.tick(0.05);
      let stoppedProp = false;
      rootEl.dispatch('pointerdown', {
        stopPropagation: () => {
          stoppedProp = true;
        },
      });
      expect(stoppedProp).toBe(true);
      expect(revealCount).toBe(1);
      expect(overlay.isPreCardSplashActive).toBe(false);

      // dispose() removes BOTH window 'resize' and rootEl 'pointerdown' listeners
      expect(fakeWin.listenerCount('resize')).toBe(1);
      expect(rootEl.listenerCount('pointerdown')).toBe(1);
      overlay.dispose();
      expect(fakeWin.listenerCount('resize')).toBe(0);
      expect(rootEl.listenerCount('pointerdown')).toBe(0);
    });

    // SSR guard: constructing and disposing when typeof window === 'undefined' succeeds cleanly
    parentEl.setRect(412, 915);
    rootEl.parentElement = parentEl;
    withFakeDom({ elementsById }, () => {
      const ssrOverlay = new UnicornCelebrationOverlay({ onFireworkLaunchSound: () => {} });
      expect(canvasEl.width).toBe(412);
      expect(canvasEl.height).toBe(915);
      expect(rootEl.listenerCount('pointerdown')).toBe(1);
      ssrOverlay.dispose();
      expect(rootEl.listenerCount('pointerdown')).toBe(0);
    });
  });
});

describe('M2 Suite 8: Static Source Audit (Zero-FBO, Zero-createImageData & GLSL ES 3.00 PowerVR Safety)', () => {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(thisDir, '..');
  const renderingDir = join(repoRoot, 'src', 'rendering');
  const renderingFiles = readdirSync(renderingDir)
    .filter((f: string) => f.endsWith('.ts'))
    .sort()
    .map((f: string) => ({ name: f, fullPath: join(renderingDir, f) }));
  const allAuditedFiles = [
    ...renderingFiles,
    {
      name: 'UnicornCelebrationOverlay.ts',
      fullPath: join(repoRoot, 'src', 'ui', 'UnicornCelebrationOverlay.ts'),
    },
  ];

  it('contains zero offscreen FBO APIs and zero createImageData calls across all rendering modules', () => {
    const forbiddenFbo = /\b(WebGLRenderTarget|PMREMGenerator|EffectComposer|shadowMap|Reflector|HalfFloatType)\b/;
    const forbiddenCreateImageData = /\bcreateImageData\b/;

    expect(renderingFiles.length).toBeGreaterThanOrEqual(10);

    for (const file of allAuditedFiles) {
      const raw = readFileSync(file.fullPath, 'utf8');
      const stripped = stripComments(raw);
      expect(stripped, `Forbidden FBO API in ${file.name}`).not.toMatch(forbiddenFbo);
      expect(stripped, `Forbidden createImageData in ${file.name}`).not.toMatch(
        forbiddenCreateImageData
      );
    }
  });

  it('enforces GLSL ES 3.00 / PowerVR safety (zero atan, clamped pow bases >= 0.0001, guarded normalize)', () => {
    const glslAtan = /(?<!Math\.)\batan2?\s*\(/;
    const rawZeroNormalize = /\bnormalize\s*\(\s*(?:0(?:\.0)?|vec[234]\s*\(\s*0(?:\.0)?(?:\s*,\s*0(?:\.0)?)*\s*\))\s*\)/;
    const m2StrictNormalizeFiles = new Set([
      'BridgeEnvironment.ts',
      'ProceduralTextures.ts',
      'SceneManager.ts',
      'InstancedBatchRenderer.ts',
      'CombatVfxRenderer.ts',
    ]);

    let totalShadersChecked = 0;
    let totalPowCallsChecked = 0;

    for (const file of renderingFiles) {
      const raw = readFileSync(file.fullPath, 'utf8');
      const shaders = extractShaderTemplates(raw);
      for (const shader of shaders) {
        totalShadersChecked++;
        expect(shader, `Forbidden GLSL atan in ${file.name}`).not.toMatch(glslAtan);
        expect(shader, `Zero-vector normalize in ${file.name}`).not.toMatch(rawZeroNormalize);

        if (m2StrictNormalizeFiles.has(file.name)) {
          // Every vector normalization in M2-owned shaders must be guarded via safeNormalize or / max(0.0001, length(...))
          const unguardedNormalize = /(?<![A-Za-z0-9_])normalize\s*\(/;
          expect(shader, `Unguarded GLSL normalize() in ${file.name}`).not.toMatch(
            unguardedNormalize
          );
        }

        const powBases = extractPowBaseExpressions(shader);
        for (const baseExpr of powBases) {
          totalPowCallsChecked++;
          expect(
            isSafePowBase(baseExpr, shader),
            `Unclamped GLSL pow() base "${baseExpr}" in ${file.name}`
          ).toBe(true);
        }
      }
    }

    expect(totalShadersChecked).toBeGreaterThanOrEqual(8);
    expect(totalPowCallsChecked).toBeGreaterThanOrEqual(15);
  });
});
