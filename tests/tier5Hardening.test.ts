import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SoundSynthesizer } from '../src/audio/SoundSynthesizer';
import { InputController } from '../src/core/InputController';
import { BulletPool } from '../src/core/ObjectPool';
import { SAVE_STORAGE_KEY, SaveManager, createDefaultSaveData } from '../src/core/SaveManager';
import { generateSplitCausewayStage } from '../src/core/StageData';
import type {
  GameSettings,
  RunSummary,
  SaveDataV1,
  SkinThemeId,
  WeaponTierId,
} from '../src/core/types';
import { EnemyWaveSlot } from '../src/entities/EnemyWave';
import { GatePairSlot } from '../src/entities/GatePair';
import { MidBridgeBrute } from '../src/entities/MidBridgeBrute';
import { SplitCausewayController } from '../src/entities/SplitCausewayController';
import { SquadController } from '../src/entities/SquadController';
import { SupplyDrumSlot } from '../src/entities/SupplyDrum';
import { TireWeaponStackSlot } from '../src/entities/TireWeaponStack';
import { evalSplitQueueOffsetZ } from '../src/math/formationMath';
import {
  formatCoinAmount,
  formatObstacleHp,
  MAX_STARTING_SQUAD_LEVEL,
} from '../src/math/progressionMath';
import {
  getWeaponDisplaySpec,
  MAX_SQUAD_COUNT,
  OVERFLOW_SQUAD_COIN_BONUS,
  resolveWeaponPickup,
  WEAPON_LOCK_BONUS_COINS,
  WEAPON_LOCK_BONUS_SQUAD,
} from '../src/math/weaponMath';
import { CombatTextOverlay } from '../src/rendering/CombatTextOverlay';
import { FlyingWeaponSystem } from '../src/rendering/FlyingWeaponSystem';
import type { InstancedBatchRenderer } from '../src/rendering/InstancedBatchRenderer';
import type { SceneManager, ScreenProjection } from '../src/rendering/SceneManager';
import { HudController, type HudCallbacks } from '../src/ui/HudController';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..');

/* -------------------------------------------------------------------------- */
/* Shared Strict Pure-Node Canvas & Real-HTML DOM Harness (getImageData only) */
/* -------------------------------------------------------------------------- */

interface CanvasTelemetry {
  strokeTextCount: number;
  fillTextCount: number;
  strokeTexts: string[];
  fillTexts: string[];
  clearRectCount: number;
}

interface StrictMockCanvas {
  width: number;
  height: number;
  style: Record<string, string>;
  getContext: (kind: string) => Record<string, unknown> | null;
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
}

function makeStrictCanvas(telemetry: CanvasTelemetry, w = 256, h = 256): StrictMockCanvas {
  const canvas: StrictMockCanvas = {
    width: w,
    height: h,
    style: {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: canvas.width, height: canvas.height };
    },
    getContext(kind: string) {
      if (kind !== '2d') {
        return null;
      }
      const grad = { addColorStop: () => {} };
      return {
        canvas,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        lineJoin: 'round',
        lineCap: 'round',
        font: '',
        textAlign: 'center',
        textBaseline: 'middle',
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        shadowColor: '',
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        save: () => {},
        restore: () => {},
        scale: () => {},
        setTransform: () => {},
        translate: () => {},
        rotate: () => {},
        clearRect: () => {
          telemetry.clearRectCount++;
        },
        fillRect: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        quadraticCurveTo: () => {},
        arc: () => {},
        arcTo: () => {},
        ellipse: () => {},
        rect: () => {},
        clip: () => {},
        fill: () => {},
        stroke: () => {},
        drawImage: () => {},
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
        measureText: (txt: string) => ({ width: String(txt).length * 14 }),
        strokeText: (txt: string) => {
          telemetry.strokeTextCount++;
          telemetry.strokeTexts.push(String(txt));
        },
        fillText: (txt: string) => {
          telemetry.fillTextCount++;
          telemetry.fillTexts.push(String(txt));
        },
        getImageData: (_x: number, _y: number, iw: number, ih: number) => ({
          data: new Uint8ClampedArray(Math.max(1, iw) * Math.max(1, ih) * 4),
          width: iw,
          height: ih,
        }),
        putImageData: () => {},
      };
    },
  };
  return canvas;
}

class MiniClassList {
  private readonly host: MiniElement;
  private readonly set = new Set<string>();

  constructor(host: MiniElement, initial = '') {
    this.host = host;
    this.syncFromString(initial);
  }

  public syncFromString(raw: string): void {
    this.set.clear();
    for (const tok of raw.split(/\s+/)) {
      if (tok) {
        this.set.add(tok);
      }
    }
  }

  public toString(): string {
    return Array.from(this.set).join(' ');
  }

  public contains(cls: string): boolean {
    return this.set.has(cls);
  }

  public add(...classes: string[]): void {
    for (const c of classes) {
      if (c) {
        this.set.add(c);
      }
    }
    this.host.syncClassAttr();
  }

  public remove(...classes: string[]): void {
    for (const c of classes) {
      this.set.delete(c);
    }
    this.host.syncClassAttr();
  }

  public toggle(cls: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(cls) : Boolean(force);
    if (next) {
      this.set.add(cls);
    } else {
      this.set.delete(cls);
    }
    this.host.syncClassAttr();
    return next;
  }
}

interface MiniEvent {
  type: string;
  target: unknown;
  currentTarget?: unknown;
  bubbles?: boolean;
  defaultPrevented?: boolean;
  _stopped?: boolean;
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  button?: number;
  pointerType?: string;
  key?: string;
  code?: string;
  stopPropagation: () => void;
  preventDefault: () => void;
}

function makeEvent(type: string, extra: Record<string, unknown> = {}): MiniEvent {
  const ev: MiniEvent = {
    type,
    target: null,
    bubbles: true,
    defaultPrevented: false,
    _stopped: false,
    stopPropagation() {
      ev._stopped = true;
    },
    preventDefault() {
      ev.defaultPrevented = true;
    },
    ...extra,
  };
  return ev;
}

function camelToKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function kebabToCamel(attr: string): string {
  return attr.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
}

class MiniElement {
  public readonly tagName: string;
  public id = '';
  public disabled = false;
  public type = '';
  public width = 412;
  public height = 915;
  public style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: MiniClassList;
  public readonly dataset: Record<string, string>;
  public parentNode: MiniElement | null = null;
  public parentElement: MiniElement | null = null;
  public children: MiniElement[] = [];
  public offsetWidth = 120;
  private _text = '';
  private readonly listeners = new Map<string, Array<(e: MiniEvent) => void>>();
  private readonly canvasTelemetry: CanvasTelemetry | null;
  private rect = { left: 0, top: 0, width: 412, height: 915 };

  constructor(tagName: string, canvasTelemetry: CanvasTelemetry | null = null) {
    this.tagName = tagName.toLowerCase();
    this.canvasTelemetry = canvasTelemetry;
    this.classList = new MiniClassList(this);
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get: (_target, prop: string) => {
          return this.attributes.get(`data-${camelToKebab(prop)}`);
        },
        set: (_target, prop: string, val: string) => {
          this.attributes.set(`data-${camelToKebab(prop)}`, String(val));
          return true;
        },
      }
    );
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.syncFromString(val);
    this.attributes.set('class', this.classList.toString());
  }

  public syncClassAttr(): void {
    this.attributes.set('class', this.classList.toString());
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = String(val ?? '');
    this.children = [];
  }

  public get innerHTML(): string {
    return this._text;
  }

  public set innerHTML(val: string) {
    this._text = String(val ?? '');
    this.children = [];
  }

  public setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    const strVal = String(value);
    this.attributes.set(key, strVal);
    if (key === 'id') {
      this.id = strVal;
    } else if (key === 'class') {
      this.classList.syncFromString(strVal);
    } else if (key === 'disabled') {
      this.disabled = true;
    } else if (key === 'type') {
      this.type = strVal;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public removeAttribute(name: string): void {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === 'disabled') {
      this.disabled = false;
    }
  }

  public appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: MiniElement): MiniElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  public contains(node: unknown): boolean {
    if (node === this) {
      return true;
    }
    for (let i = 0; i < this.children.length; i++) {
      if (this.children[i].contains(node)) {
        return true;
      }
    }
    return false;
  }

  public setRect(left: number, top: number, width: number, height: number): void {
    this.rect = { left, top, width, height };
  }

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect;
  }

  public getContext(kind: string): Record<string, unknown> | null {
    if (this.tagName !== 'canvas' || kind !== '2d') {
      return null;
    }
    const tel: CanvasTelemetry = this.canvasTelemetry ?? {
      strokeTextCount: 0,
      fillTextCount: 0,
      strokeTexts: [],
      fillTexts: [],
      clearRectCount: 0,
    };
    const mock = makeStrictCanvas(tel, this.width, this.height);
    const ctx = mock.getContext('2d');
    if (ctx) {
      ctx.canvas = this;
    }
    return ctx;
  }

  public setPointerCapture(_pointerId: number): void {
    // No-op in headless unit tests
  }

  public addEventListener(event: string, listener: (e: MiniEvent) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  public removeEventListener(event: string, listener: (e: MiniEvent) => void): void {
    const list = this.listeners.get(event);
    if (!list) {
      return;
    }
    const idx = list.indexOf(listener);
    if (idx >= 0) {
      list.splice(idx, 1);
    }
  }

  public dispatchLocal(ev: MiniEvent): void {
    const list = this.listeners.get(ev.type);
    if (!list) {
      return;
    }
    ev.currentTarget = this;
    for (const fn of [...list]) {
      fn(ev);
    }
  }

  public dispatch(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(e: MiniEvent) => void>>
  ): MiniEvent {
    const ev = makeEvent(type, extra);
    ev.target = this;
    let cursor: MiniElement | null = this;
    while (cursor && !ev._stopped) {
      cursor.dispatchLocal(ev);
      cursor = ev.bubbles === false ? null : cursor.parentElement;
    }
    if (!ev._stopped && ev.bubbles !== false && docListeners) {
      const list = docListeners.get(type);
      if (list) {
        for (const fn of [...list]) {
          fn(ev);
        }
      }
    }
    return ev;
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (!sel) {
      return false;
    }
    // Parse compound simple selector: tag, #id, .cls, [attr], [attr="val"], :first-child
    let rest = sel;
    let firstChildReq = false;
    if (rest.endsWith(':first-child')) {
      firstChildReq = true;
      rest = rest.slice(0, -':first-child'.length);
    }
    if (firstChildReq) {
      if (!this.parentElement || this.parentElement.children[0] !== this) {
        return false;
      }
    }
    const attrChecks: Array<{ key: string; val: string | null }> = [];
    rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_m, k: string, v?: string) => {
      attrChecks.push({ key: k.trim().toLowerCase(), val: v !== undefined ? v : null });
      return '';
    });
    const parts = rest.match(/([#.][^#.]+|[^#.]+)/g) ?? [];
    for (const part of parts) {
      if (part.startsWith('#')) {
        if (this.id !== part.slice(1)) {
          return false;
        }
      } else if (part.startsWith('.')) {
        if (!this.classList.contains(part.slice(1))) {
          return false;
        }
      } else if (this.tagName !== part.toLowerCase()) {
        return false;
      }
    }
    for (const chk of attrChecks) {
      const actual = this.attributes.get(chk.key);
      if (actual === undefined) {
        return false;
      }
      if (chk.val !== null && actual !== chk.val) {
        return false;
      }
    }
    return true;
  }

  public closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (let i = 0; i < node.children.length; i++) {
        const ch = node.children[i];
        if (ch.matches(selector)) {
          out.push(ch);
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  public querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'polygon',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
]);

function parseRealIndexHtml(html: string, telemetry: CanvasTelemetry): {
  root: MiniElement;
  byId: Map<string, MiniElement>;
} {
  const root = new MiniElement('document', telemetry);
  const byId = new Map<string, MiniElement>();
  const stack: MiniElement[] = [root];

  const stripped = html
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokenRe = /<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null = tokenRe.exec(stripped);

  while (match !== null) {
    const closeTag = match[1];
    const openTag = match[2];
    const rawAttrs = match[3];
    const selfClose = match[4];
    const textChunk = match[5];

    if (closeTag) {
      const target = closeTag.toLowerCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === target) {
          stack.length = i;
          break;
        }
      }
    } else if (openTag) {
      const tag = openTag.toLowerCase();
      const el = new MiniElement(tag, telemetry);
      const attrRe = /([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let am: RegExpExecArray | null = attrRe.exec(rawAttrs);
      while (am !== null) {
        const key = am[1];
        const val = am[2] ?? am[3] ?? am[4] ?? '';
        el.setAttribute(key, val);
        am = attrRe.exec(rawAttrs);
      }
      if (el.id) {
        byId.set(el.id, el);
      }
      stack[stack.length - 1].appendChild(el);
      if (selfClose !== '/' && !VOID_TAGS.has(tag)) {
        stack.push(el);
      }
    } else if (textChunk && textChunk.trim().length > 0) {
      const cur = stack[stack.length - 1];
      if (cur.children.length === 0) {
        cur.textContent = textChunk.trim();
      }
    }

    match = tokenRe.exec(stripped);
  }

  // Ensure dataset keys parsed cleanly (sanity check via kebabToCamel helper)
  void kebabToCamel('select-mode');
  return { root, byId };
}

interface MiniBrowserEnv {
  root: MiniElement;
  byId: Map<string, MiniElement>;
  docListeners: Map<string, Array<(e: MiniEvent) => void>>;
  winListeners: Map<string, Array<(e: MiniEvent) => void>>;
  windowObj: Record<string, unknown>;
  documentObj: Record<string, unknown>;
  telemetry: CanvasTelemetry;
  dispatchWindow: (type: string, extra?: Record<string, unknown>) => MiniEvent;
  dispatchDocument: (type: string, target: MiniElement, extra?: Record<string, unknown>) => MiniEvent;
  restore: () => void;
}

function mountRealIndexHtmlDom(innerWidth = 412, innerHeight = 915, dpr = 2.0): MiniBrowserEnv {
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  const telemetry: CanvasTelemetry = {
    strokeTextCount: 0,
    fillTextCount: 0,
    strokeTexts: [],
    fillTexts: [],
    clearRectCount: 0,
  };
  const { root, byId } = parseRealIndexHtml(html, telemetry);

  const viewport = byId.get('game-viewport');
  if (viewport) {
    viewport.setRect(0, 0, innerWidth, innerHeight);
  }
  const celebOverlay = byId.get('unicorn-celebration-overlay');
  if (celebOverlay?.parentElement) {
    celebOverlay.parentElement.setRect(0, 0, innerWidth, innerHeight);
  }

  const docListeners = new Map<string, Array<(e: MiniEvent) => void>>();
  const winListeners = new Map<string, Array<(e: MiniEvent) => void>>();
  let timerSeq = 1;

  const documentObj: Record<string, unknown> = {
    visibilityState: 'visible',
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    createElement: (tag: string) => new MiniElement(tag, telemetry),
    addEventListener: (event: string, fn: (e: MiniEvent) => void) => {
      const list = docListeners.get(event) ?? [];
      list.push(fn);
      docListeners.set(event, list);
    },
    removeEventListener: (event: string, fn: (e: MiniEvent) => void) => {
      const list = docListeners.get(event);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  const windowObj: Record<string, unknown> = {
    innerWidth,
    innerHeight,
    devicePixelRatio: dpr,
    addEventListener: (event: string, fn: (e: MiniEvent) => void) => {
      const list = winListeners.get(event) ?? [];
      list.push(fn);
      winListeners.set(event, list);
    },
    removeEventListener: (event: string, fn: (e: MiniEvent) => void) => {
      const list = winListeners.get(event);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    setTimeout: (_fn: () => void, _ms?: number) => timerSeq++,
    clearTimeout: (_id: number) => {},
    setInterval: (_fn: () => void, _ms?: number) => timerSeq++,
    clearInterval: (_id: number) => {},
    requestAnimationFrame: (_fn: () => void) => timerSeq++,
    cancelAnimationFrame: (_id: number) => {},
  };

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const prevInput = g.HTMLInputElement;
  const prevTextarea = g.HTMLTextAreaElement;
  const prevRaf = g.requestAnimationFrame;
  const prevCancelRaf = g.cancelAnimationFrame;

  g.document = documentObj;
  g.window = windowObj;
  g.HTMLInputElement = class FakeHTMLInputElement {};
  g.HTMLTextAreaElement = class FakeHTMLTextAreaElement {};
  g.requestAnimationFrame = (_fn: () => void) => timerSeq++;
  g.cancelAnimationFrame = (_id: number) => {};

  return {
    root,
    byId,
    docListeners,
    winListeners,
    windowObj,
    documentObj,
    telemetry,
    dispatchWindow(type: string, extra: Record<string, unknown> = {}): MiniEvent {
      const ev = makeEvent(type, extra);
      const list = winListeners.get(type);
      if (list) {
        for (const fn of [...list]) {
          fn(ev);
        }
      }
      return ev;
    },
    dispatchDocument(
      type: string,
      target: MiniElement,
      extra: Record<string, unknown> = {}
    ): MiniEvent {
      return target.dispatch(type, extra, docListeners);
    },
    restore() {
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevInput === undefined) delete g.HTMLInputElement;
      else g.HTMLInputElement = prevInput;
      if (prevTextarea === undefined) delete g.HTMLTextAreaElement;
      else g.HTMLTextAreaElement = prevTextarea;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
      if (prevCancelRaf === undefined) delete g.cancelAnimationFrame;
      else g.cancelAnimationFrame = prevCancelRaf;
    },
  };
}

function withStrictCanvasDom<T>(
  run: (telemetry: CanvasTelemetry) => T
): T {
  const telemetry: CanvasTelemetry = {
    strokeTextCount: 0,
    fillTextCount: 0,
    strokeTexts: [],
    fillTexts: [],
    clearRectCount: 0,
  };
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  g.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return makeStrictCanvas(telemetry);
      }
      return new MiniElement(tag, telemetry);
    },
  };
  g.window = {
    innerWidth: 412,
    innerHeight: 915,
    devicePixelRatio: 2,
  };
  try {
    return run(telemetry);
  } finally {
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  }
}

/* -------------------------------------------------------------------------- */
/* WCAG 2.1 Color Contrast Math Helpers                                       */
/* -------------------------------------------------------------------------- */

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const lin = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(hexToRgb(fgHex));
  const l2 = relativeLuminance(hexToRgb(bgHex));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/* -------------------------------------------------------------------------- */
/* WCR-01: SplitCausewayController.retractQueueForBoss() Barrel Cleanup       */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-01: SplitCausewayController.retractQueueForBoss() clears corridor barrels', () => {
  for (const stageNum of [1, 2] as const) {
    it(`clears barrelAlive/barrelHitFlash, emits 0 barrels in pushInstances(), and returns MISS on tryRightBarrelBulletHit() during BOSS_FIGHT (Stage ${stageNum})`, () => {
      withStrictCanvasDom(() => {
        const stage = generateSplitCausewayStage(stageNum);
        expect(stage.splitCauseway).toBeDefined();
        const splitDef = stage.splitCauseway!;
        const expectedLanes = stageNum === 1 ? 2 : 3;
        expect(splitDef.laneCount).toBe(expectedLanes);

        const controller = new SplitCausewayController();
        controller.configure(splitDef, 0);

        // Advance simulation until at least one barrel enters visible render range [-118, +10]
        for (let tick = 0; tick < 600; tick++) {
          controller.update(1 / 60, 0, 0, true);
        }

        let visibleBarrelsBefore = 0;
        let sampleBarrelX = 0;
        let sampleBarrelZ = -20;
        const mockRenderer = {
          pushEnemySoldier: () => {},
          pushHeavyEnemySoldier: () => {},
          pushWaveBarrel: (x: number, z: number) => {
            visibleBarrelsBefore++;
            sampleBarrelX = x;
            sampleBarrelZ = z;
          },
        } as unknown as InstancedBatchRenderer;

        controller.pushInstances(mockRenderer, true);
        expect(visibleBarrelsBefore).toBeGreaterThan(0);

        // Transition into BOSS_FIGHT
        controller.retractQueueForBoss();
        for (let tick = 0; tick < 120; tick++) {
          controller.update(1 / 60, 0, 0, true);
        }

        // All barrel slots must be cleared
        const anyAlive = Array.from(controller.barrelAlive).some((v) => v !== 0);
        const anyFlash = Array.from(controller.barrelHitFlash).some((v) => v !== 0);
        expect(anyAlive).toBe(false);
        expect(anyFlash).toBe(false);

        // pushInstances must emit 0 wave barrels while retractedForBoss === true
        let barrelsDuringBoss = 0;
        const bossRenderer = {
          pushEnemySoldier: () => {},
          pushHeavyEnemySoldier: () => {},
          pushWaveBarrel: () => {
            barrelsDuringBoss++;
          },
        } as unknown as InstancedBatchRenderer;
        controller.pushInstances(bossRenderer, true);
        expect(barrelsDuringBoss).toBe(0);

        // Direct tryRightBarrelBulletHit at the previously-live barrel coords must return MISS
        const directHit = controller.tryRightBarrelBulletHit(
          sampleBarrelX,
          sampleBarrelZ,
          sampleBarrelZ + 1.5,
          9999,
          -1
        );
        expect(directHit).toEqual({ status: 'MISS', entityId: -1 });
      });
    });
  }
});

/* -------------------------------------------------------------------------- */
/* WCR-02: Deferred Once-Per-Frame Canvas Label Redraws (All 5 Entities)      */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-02: Zero per-bullet canvas strokeText raster storms across all 5 entities', () => {
  it('defers SplitCausewayController Left & Right queue HP redraws from 20 same-tick hits to 1 sync on pushInstances()', () => {
    withStrictCanvasDom((tel) => {
      const stage = generateSplitCausewayStage(2); // 3-lane has both Left Armory & Right Mega-Vault
      const splitDef = stage.splitCauseway!;
      const controller = new SplitCausewayController();
      controller.configure(splitDef, 0);

      // Stabilize initial textures via one frame
      const noopRenderer = {
        pushEnemySoldier: () => {},
        pushHeavyEnemySoldier: () => {},
        pushWaveBarrel: () => {},
      } as unknown as InstancedBatchRenderer;
      controller.pushInstances(noopRenderer, true);

      const leftStartHp = controller.getFrontLeftBarrelHp();
      const rightStartHp = controller.getFrontRightBarrelHp();
      expect(leftStartHp).toBeGreaterThan(25);
      expect(rightStartHp).toBeGreaterThan(25);

      const leftZ = -evalSplitQueueOffsetZ(0);
      const rightZ = -evalSplitQueueOffsetZ(0);

      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;

      // 20 same-tick hits on Left Armory queue + 20 same-tick hits on Right Mega-Vault queue
      for (let i = 0; i < 20; i++) {
        const resL = controller.tryLeftQueueBulletHit(
          controller.leftLaneCenterX,
          leftZ,
          leftZ + 1.2,
          1,
          -1
        );
        expect(resL.type).toBe('BARREL_HIT');

        const resR = controller.tryRightQueueBulletHit(
          4.08,
          rightZ,
          rightZ + 1.2,
          1,
          -1
        );
        expect(resR.type).toBe('BARREL_HIT');
      }

      // Zero canvas rasters during all 40 bullet hits!
      expect(tel.strokeTextCount).toBe(0);

      // Single pre-render pushInstances() syncs Left (1) + Right (1) = at most 2 total (1 per queue)
      controller.pushInstances(noopRenderer, true);
      expect(tel.strokeTextCount).toBe(2);
      expect(tel.strokeTexts).toContain(formatObstacleHp(leftStartHp - 20));
      expect(tel.strokeTexts).toContain(formatObstacleHp(rightStartHp - 20));

      // Redundant second sync without new damage is a clean cache hit (0 redraws)
      tel.strokeTextCount = 0;
      controller.syncFrontHpTextures();
      expect(tel.strokeTextCount).toBe(0);
    });
  });

  it('defers MidBridgeBrute, TireWeaponStackSlot, SupplyDrumSlot, and GatePairSlot redraws to syncLabelTexture()', () => {
    withStrictCanvasDom((tel) => {
      // 1. MidBridgeBrute
      const brute = new MidBridgeBrute(0);
      brute.configure({
        name: 'IRON JUGGERNAUT',
        z: -24,
        maxHp: 500,
        speed: 3.0,
        clubDamage: 4,
        coinReward: 120,
      });
      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;
      for (let i = 0; i < 20; i++) {
        expect(brute.tryBulletHit(brute.x, brute.z, brute.z + 1.2, 5, -1, 0)).toBe('HIT');
      }
      expect(tel.strokeTextCount).toBe(0);
      brute.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(1);
      expect(tel.strokeTexts[0]).toBe(formatObstacleHp(400));
      tel.strokeTextCount = 0;
      brute.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(0);

      // 2. TireWeaponStackSlot
      const tire = new TireWeaponStackSlot(0);
      tire.configure({
        z: -22,
        lane: 'LEFT',
        breakCount: 300,
        weaponTier: 3,
        coinReward: 50,
      });
      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;
      for (let i = 0; i < 20; i++) {
        expect(tire.tryBulletHit(tire.x, tire.z, tire.z + 1.2, 5, -1)).toBe('HIT');
      }
      expect(tel.strokeTextCount).toBe(0);
      tire.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(1);
      expect(tel.strokeTexts[0]).toBe(formatObstacleHp(200));
      tel.strokeTextCount = 0;
      tire.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(0);

      // 3. SupplyDrumSlot
      const drum = new SupplyDrumSlot(0);
      drum.configure({
        z: -18,
        lane: 'CENTER',
        hp: 240,
        rewardType: 'WEAPON',
        rewardValue: 4,
      });
      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;
      for (let i = 0; i < 20; i++) {
        expect(drum.tryBulletHit(drum.x, drum.z, drum.z + 1.2, 4, -1)).toBe('HIT');
      }
      expect(tel.strokeTextCount).toBe(0);
      drum.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(1);
      expect(tel.strokeTexts[0]).toBe(formatObstacleHp(160));
      tel.strokeTextCount = 0;
      drum.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(0);

      // 4. GatePairSlot (dual-lane & full-span)
      const gate = new GatePairSlot(0);
      gate.configure({
        z: -16,
        left: { operator: 'ADD', initialValue: -10, damagePerIncrement: 5, isLocked: false },
        right: { operator: 'ADD', initialValue: 5, damagePerIncrement: 5, isLocked: false },
      });
      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;
      let lastGateLabel = '';
      for (let i = 0; i < 20; i++) {
        const hit = gate.tryBulletHit(-4.2, -16, -15, 5, -1);
        expect(hit).not.toBeNull();
        lastGateLabel = hit!.formattedLabel;
      }
      expect(lastGateLabel).toBe('+5');
      expect(tel.strokeTextCount).toBe(0);
      gate.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(1);
      expect(tel.strokeTexts[0]).toBe(lastGateLabel);
      tel.strokeTextCount = 0;
      gate.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(0);

      // Full-span gate check (1024x264 canvas)
      gate.configure({
        z: -16,
        left: null,
        right: null,
        full: { operator: 'MUL', initialValue: 1.0, damagePerIncrement: 5, isLocked: false },
      });
      tel.strokeTextCount = 0;
      tel.strokeTexts.length = 0;
      let lastFullLabel = '';
      for (let i = 0; i < 20; i++) {
        const hit = gate.tryBulletHit(0, -16, -15, 5, -1);
        expect(hit).not.toBeNull();
        lastFullLabel = hit!.formattedLabel;
      }
      expect(tel.strokeTextCount).toBe(0);
      gate.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(1);
      expect(tel.strokeTexts[0]).toBe(lastFullLabel);
      tel.strokeTextCount = 0;
      gate.syncLabelTexture();
      expect(tel.strokeTextCount).toBe(0);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* WCR-03: EnemyWaveSlot Orphaned Barrel Cleanup                              */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-03: EnemyWaveSlot clears all barrels and deactivates when aliveCount reaches 0', () => {
  it('clears remaining barrels and sets active=false when applySplashDamage() kills the last trooper', () => {
    const wave = new EnemyWaveSlot(0);
    wave.configure({
      z: -30,
      lane: 'CENTER',
      count: 24,
      hpPerEnemy: 10,
      speed: 4.0,
      explosiveBarrels: 3,
      heavyCount: 0,
    });

    expect(wave.active).toBe(true);
    expect(wave.barrelCount).toBe(3);
    expect(Array.from(wave.barrelAlive.slice(0, 3))).toEqual([1, 1, 1]);

    // Move all troopers inside barrel 0's blast radius and refresh bounds via public update(0, ...)
    const b0x = wave.barrelX[0];
    const b0z = wave.barrelZ[0];
    for (let i = 0; i < wave.getConfiguredCount(); i++) {
      wave.unitX[i] = b0x;
      wave.unitZ[i] = b0z;
    }
    wave.update(0, 0, 0);

    const det = wave.tryBarrelBulletHit(b0x, b0z, b0z + 1.2, 9999, -1);
    expect(det).toBe('DETONATED');
    expect(wave.aliveCount).toBe(0);
    expect(wave.active).toBe(false);
    expect(Array.from(wave.barrelAlive.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(wave.barrelHitFlash.slice(0, 3))).toEqual([0, 0, 0]);

    let pushedBarrels = 0;
    const mockRenderer = {
      pushEnemySoldier: () => {},
      pushHeavyEnemySoldier: () => {},
      pushWaveBarrel: () => {
        pushedBarrels++;
      },
    } as unknown as InstancedBatchRenderer;
    wave.pushInstances(mockRenderer, true);
    expect(pushedBarrels).toBe(0);

    // Shooting barrels 1 and 2 must return MISS
    expect(wave.tryBarrelBulletHit(wave.barrelX[1], wave.barrelZ[1], wave.barrelZ[1] + 1, 999, -1)).toBe('MISS');
    expect(wave.tryBarrelBulletHit(wave.barrelX[2], wave.barrelZ[2], wave.barrelZ[2] + 1, 999, -1)).toBe('MISS');
  });

  it('clears remaining barrels on tryBulletHit() and resolveSquadCollision() wave wipes', () => {
    // Path A: tryBulletHit killing final trooper in a 2-barrel wave
    const waveA = new EnemyWaveSlot(1);
    waveA.configure({
      z: -25,
      lane: 'CENTER',
      count: 24,
      hpPerEnemy: 10,
      speed: 3.5,
      explosiveBarrels: 2,
      heavyCount: 0,
    });
    expect(waveA.barrelCount).toBe(2);
    expect(waveA.barrelAlive[0]).toBe(1);
    expect(waveA.barrelAlive[1]).toBe(1);
    // Reduce to 1 surviving trooper via direct shots, then kill the final trooper
    for (let i = 0; i < 24; i++) {
      const k = waveA.tryBulletHit(waveA.unitX[i], waveA.unitZ[i], waveA.unitZ[i] + 1, 50, -1);
      expect(k).toBe(1);
    }
    expect(waveA.aliveCount).toBe(0);
    expect(waveA.active).toBe(false);
    expect(Array.from(waveA.barrelAlive.slice(0, 2))).toEqual([0, 0]);

    // Path B: resolveSquadCollision killing final trooper in a 2-barrel wave
    const waveB = new EnemyWaveSlot(2);
    waveB.configure({
      z: -2,
      lane: 'CENTER',
      count: 24,
      hpPerEnemy: 10,
      speed: 3.5,
      explosiveBarrels: 2,
      heavyCount: 0,
    });
    for (let i = 0; i < 24; i++) {
      waveB.unitX[i] = 0;
      waveB.unitZ[i] = 0;
    }
    const clash = waveB.resolveSquadCollision(0, 0, 60);
    expect(clash).not.toBeNull();
    expect(waveB.aliveCount).toBe(0);
    expect(waveB.active).toBe(false);
    expect(Array.from(waveB.barrelAlive.slice(0, 2))).toEqual([0, 0]);
  });
});

/* -------------------------------------------------------------------------- */
/* WCR-04: CombatTextOverlay 412px Portrait Safe-Margin Fit & Clamp           */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-04: CombatTextOverlay fits and clamps wide banners strictly inside [0, 412]', () => {
  it('keeps all 5 wide banners (including 33-char Unicorn Overcharge) inside [0, 412] across side lanes and t in {0, 0.16, 0.5}', () => {
    const viewW = 412;
    const banners: ReadonlyArray<{ text: string; variant: 'gold' | 'cyan' }> = [
      { text: 'MAGIC OVERCHARGE MK-III! +36% DPS', variant: 'gold' },
      { text: 'OVERCHARGE MK-III! +36% DPS', variant: 'gold' },
      { text: 'Lv4 PRISM HORN EQUIPPED!', variant: 'cyan' },
      { text: 'WAR-UNICORN DOWN! +1.2K', variant: 'gold' },
      { text: 'STARLIGHT CANNON OVERCHARGED!', variant: 'cyan' },
    ];
    const projXs = [20, 206, 392] as const;
    const duration = 1.0;

    withStrictCanvasDom(() => {
      const container = new MiniElement('div');
      const overlay = new CombatTextOverlay(container as unknown as HTMLElement);

      for (const b of banners) {
        const halfW = Math.max(48, b.text.length * 14.2 * 0.5 + 12);
        for (const px of projXs) {
          overlay.clear();
          overlay.spawn(0, 2.2, -10, b.text, b.variant, duration, 1.25);

          const projector = {
            projectToScreen(_wx: number, _wy: number, _wz: number, out: ScreenProjection) {
              out.x = px;
              out.y = 420;
              out.visible = true;
            },
          };

          const steps = [0.0, 0.16, 0.34]; // cumulative t = 0.00, 0.16, 0.50
          for (const dt of steps) {
            overlay.update(dt, projector);
            const activeEl = container.children.find((c) => c.textContent === b.text);
            expect(activeEl).toBeDefined();
            const transform = activeEl!.style.transform ?? '';
            expect(transform).not.toContain('NaN');
            expect(transform).not.toContain('Infinity');

            const m = /translate3d\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px,\s*0\)\s*translate\(-50%,\s*-50%\)\s*scale\((-?\d+(?:\.\d+)?)\)/.exec(
              transform
            );
            expect(m, `Transform format mismatch: ${transform}`).not.toBeNull();
            const clampedX = Number(m![1]);
            const clampedY = Number(m![2]);
            const animScale = Number(m![3]);

            expect(Number.isFinite(clampedX)).toBe(true);
            expect(Number.isFinite(clampedY)).toBe(true);
            expect(Number.isFinite(animScale)).toBe(true);
            expect(animScale).toBeGreaterThan(0);

            const leftEdge = clampedX - halfW * animScale;
            const rightEdge = clampedX + halfW * animScale;
            expect(leftEdge, `${b.text} @ projX=${px} left=${leftEdge}`).toBeGreaterThanOrEqual(0);
            expect(rightEdge, `${b.text} @ projX=${px} right=${rightEdge}`).toBeLessThanOrEqual(viewW);
          }
        }
      }

      overlay.dispose();
    });
  });
});

/* -------------------------------------------------------------------------- */
/* WCR-05: FlyingWeaponSystem Full Coverage & Non-Finite / Negative Guards    */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-05: FlyingWeaponSystem flight, sparks, skin swap, pool recycling, and finite guards', () => {
  it('flies along a parabolic arc, emits trail sparks while u < 0.92, arrives at 0.30s, swaps skins, recycles >4 slots, and clears', () => {
    const scene = new THREE.Scene();
    const fws = new FlyingWeaponSystem(scene);

    // 1. Parabolic arc + trail sparks + 0.30s arrival
    fws.setSkinTheme('TACTICAL');
    fws.launch(3, -3.8, 2.2, -14);
    expect(fws.activeCount).toBe(1);

    const sparks: Array<{ uIdx: number; y: number; tier: WeaponTierId }> = [];
    const arrivals: Array<{ tier: WeaponTierId; x: number; z: number }> = [];

    for (let step = 0; step < 18; step++) {
      fws.update(
        1 / 60,
        1.5,
        0,
        (tier, x, z) => arrivals.push({ tier, x, z }),
        (_x, y, _z, tier) => sparks.push({ uIdx: step, y, tier })
      );
    }

    // 18 * (1/60) = 0.30s -> arrived cleanly
    expect(arrivals).toEqual([{ tier: 3, x: 1.5, z: 0 }]);
    expect(fws.activeCount).toBe(0);
    // Sparks emitted on frames where u < 0.92 (steps 0..15 => u = 1/18..16/18 = 0.889), stopped on steps 16..17 (u = 0.944, 1.0)
    expect(sparks.length).toBeGreaterThanOrEqual(14);
    expect(sparks.length).toBeLessThanOrEqual(16);
    expect(Math.max(...sparks.map((s) => s.y))).toBeGreaterThan(3.0);

    // 2. Skin theme toggle updates visible rig & halo color
    fws.launch(5, 0, 2.0, -10);
    const activeRoot = scene.children.find((c) => c.visible) as THREE.Group;
    expect(activeRoot).toBeDefined();
    const spinPivot = activeRoot.children[0] as THREE.Group;
    const haloMesh = activeRoot.children[1] as THREE.Mesh;
    const haloMat = haloMesh.material as THREE.MeshBasicMaterial;

    fws.setSkinTheme('UNICORN');
    expect(fws.activeCount).toBe(1);
    expect(haloMat.color.getHex()).toBe(getWeaponDisplaySpec(5, 'UNICORN').colorHex);
    expect(spinPivot.children.filter((c) => c.visible).length).toBe(1);
    expect(spinPivot.children[9].visible).toBe(true); // UNICORN tier 5 rig

    fws.setSkinTheme('TACTICAL');
    expect(fws.activeCount).toBe(1);
    expect(haloMat.color.getHex()).toBe(0xffd84d);
    expect(spinPivot.children.filter((c) => c.visible).length).toBe(1);
    expect(spinPivot.children[4].visible).toBe(true); // TACTICAL tier 5 rig

    // 3. >4 pool recycling caps activeCount strictly at 4
    fws.clear();
    expect(fws.activeCount).toBe(0);
    for (let i = 0; i < 6; i++) {
      fws.update(0.01, 0, 0, () => {});
      fws.launch(((i % 5) + 1) as WeaponTierId, i - 2, 2.0, -10 - i);
    }
    expect(fws.activeCount).toBe(4);

    // 4. clear() deactivates all slots
    fws.clear();
    expect(fws.activeCount).toBe(0);
  });

  it('rejects non-finite origin coordinates and non-finite/negative dt or squad coordinates without leaking slots', () => {
    const scene = new THREE.Scene();
    const fws = new FlyingWeaponSystem(scene);

    // Non-finite launches are strict no-ops
    fws.launch(3, Number.NaN, 2.0, -10);
    fws.launch(3, 0, Number.POSITIVE_INFINITY, -10);
    fws.launch(3, 0, 2.0, Number.NEGATIVE_INFINITY);
    expect(fws.activeCount).toBe(0);

    // Valid launch followed by hostile update() calls must NOT poison age/position
    fws.launch(4, -3.5, 2.4, -12);
    expect(fws.activeCount).toBe(1);

    const arrivals: WeaponTierId[] = [];
    fws.update(Number.NaN, 0, 0, (t) => arrivals.push(t));
    fws.update(Number.POSITIVE_INFINITY, 0, 0, (t) => arrivals.push(t));
    fws.update(-1.0, 0, 0, (t) => arrivals.push(t));
    fws.update(0.05, Number.NaN, 0, (t) => arrivals.push(t));
    fws.update(0.05, 0, Number.NEGATIVE_INFINITY, (t) => arrivals.push(t));

    expect(fws.activeCount).toBe(1);
    expect(arrivals.length).toBe(0);

    // Subsequent valid 0.30s ticks arrive cleanly with zero leak!
    for (let i = 0; i < 20; i++) {
      fws.update(1 / 60, 0.5, 0, (t) => arrivals.push(t));
    }
    expect(arrivals).toEqual([4]);
    expect(fws.activeCount).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* WCR-06: Standard Bridge TireWeaponStack & SupplyDrum -> Overcharge Parity  */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-06: Standard Bridge TireWeaponStack & SupplyDrum -> FlyingWeaponSystem -> Overcharge parity (all 8 drops)', () => {
  it('advances Lv1->Lv5->MK-II->MK-III->MK-IV->drop #8 bonus with BulletPool.overchargeRank parity', () => {
    withStrictCanvasDom(() => {
      const scene = new THREE.Scene();
      const fws = new FlyingWeaponSystem(scene);
      const squad = new SquadController();
      const bulletPool = new BulletPool(256);
      squad.resetForRun(8);

      const tire = new TireWeaponStackSlot(0);
      const drum = new SupplyDrumSlot(0);

      let totalBonusCoins = 0;
      let totalBonusSquad = 0;
      let lockedBonusCount = 0;

      const expectedTiers: WeaponTierId[] = [2, 3, 4, 5, 5, 5, 5, 5];
      const expectedOvercharges = [0, 0, 0, 0, 1, 2, 3, 3];

      for (let dropIdx = 0; dropIdx < 8; dropIdx++) {
        let launchedTier: WeaponTierId | null = null;
        let originX = 0;
        let originZ = -18;

        if (dropIdx % 2 === 0) {
          // Alternating SupplyDrumSlot ('WEAPON')
          drum.configure({
            z: -18,
            lane: 'LEFT',
            hp: 10,
            rewardType: 'WEAPON',
            rewardValue: 2, // Even low pickup tier always upgrades +1 / stacks Overcharge!
          });
          expect(drum.tryBulletHit(drum.x, drum.z, drum.z + 1.2, 25, -1)).toBe('SHATTERED');
          launchedTier = drum.rewardValue as WeaponTierId;
          originX = drum.x;
          originZ = drum.z;
        } else {
          // Alternating TireWeaponStackSlot
          tire.configure({
            z: -20,
            lane: 'RIGHT',
            breakCount: 10,
            weaponTier: 2,
            coinReward: 40,
          });
          expect(tire.tryBulletHit(tire.x, tire.z, tire.z + 1.2, 25, -1)).toBe('SHATTERED');
          launchedTier = tire.weaponTier!;
          originX = tire.x;
          originZ = tire.z;
        }

        fws.launch(launchedTier, originX, 2.2, originZ);
        let arrived = false;
        for (let step = 0; step < 20; step++) {
          fws.update(1 / 60, squad.x, squad.z, (tier) => {
            arrived = true;
            const res = resolveWeaponPickup(
              squad.weaponTier,
              tier,
              'TACTICAL',
              squad.weaponOvercharge
            );
            squad.weaponTier = res.equippedTier;
            squad.weaponOvercharge = res.overchargeRank;
            if (res.lockedBonusTriggered) {
              lockedBonusCount++;
              totalBonusCoins += res.bonusCoins;
              totalBonusSquad += res.bonusSquad;
            }
          });
        }
        expect(arrived).toBe(true);
        expect(squad.weaponTier).toBe(expectedTiers[dropIdx]);
        expect(squad.weaponOvercharge).toBe(expectedOvercharges[dropIdx]);

        // Fire a volley and verify BulletPool.overchargeRank matches squad.weaponOvercharge
        bulletPool.clear();
        squad.updateAutoFire(0.35, 1, 1, bulletPool);
        expect(bulletPool.activeCount).toBeGreaterThan(0);
        for (let b = 0; b < bulletPool.activeCount; b++) {
          expect(bulletPool.overchargeRank[b]).toBe(expectedOvercharges[dropIdx]);
        }
      }

      expect(lockedBonusCount).toBe(1);
      expect(totalBonusCoins).toBe(WEAPON_LOCK_BONUS_COINS);
      expect(totalBonusSquad).toBe(WEAPON_LOCK_BONUS_SQUAD);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* WCR-07: Drop #8 Post-MK-IV Overflow Through Split Slide-Out Chain          */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-07: Drop #8 post-MK-IV overflow through Split slide-out pickup chain', () => {
  for (const theme of ['TACTICAL', 'UNICORN'] as const satisfies readonly SkinThemeId[]) {
    it(`triggers lockedBonusTriggered (+25 coins, +1 squad -> cap-60 overflow coin conversion) on drop #8 in ${theme} theme`, () => {
      withStrictCanvasDom(() => {
        const stage = generateSplitCausewayStage(1);
        const controller = new SplitCausewayController();
        controller.setSkinTheme(theme);
        controller.configure(stage.splitCauseway!, 0);

        const squad = new SquadController();
        squad.resetForRun(MAX_SQUAD_COUNT);

        // Claim 7 weapon drops through the Split slide-out chain to reach Lv5 MK-IV (overchargeRank === 3)
        for (let d = 0; d < 7; d++) {
          controller.spawnSlideOutReward(
            controller.leftLaneCenterX,
            -12,
            { kind: 'WEAPON', weaponTier: 2 },
            false
          );
          let claimed = false;
          for (let tick = 0; tick < 140 && !claimed; tick++) {
            controller.updateSlidePickups(
              1 / 60,
              controller.leftLaneCenterX,
              0,
              2.2,
              (claim) => {
                claimed = true;
                expect(claim.reward.kind).toBe('WEAPON');
                if (claim.reward.kind === 'WEAPON') {
                  const res = resolveWeaponPickup(
                    squad.weaponTier,
                    claim.reward.weaponTier,
                    theme,
                    squad.weaponOvercharge
                  );
                  squad.weaponTier = res.equippedTier;
                  squad.weaponOvercharge = res.overchargeRank;
                }
              }
            );
          }
          expect(claimed).toBe(true);
        }

        expect(squad.weaponTier).toBe(5);
        expect(squad.weaponOvercharge).toBe(3);
        expect(squad.logicalCount).toBe(MAX_SQUAD_COUNT);

        // Drop #8 through Split slide-out chain
        controller.spawnSlideOutReward(
          controller.leftLaneCenterX,
          -12,
          { kind: 'WEAPON', weaponTier: 5 },
          false
        );

        let drop8Claimed = false;
        let overflowCoinsAwarded = 0;
        for (let tick = 0; tick < 140 && !drop8Claimed; tick++) {
          controller.updateSlidePickups(
            1 / 60,
            controller.leftLaneCenterX,
            0,
            2.2,
            (claim) => {
              drop8Claimed = true;
              expect(claim.reward.kind).toBe('WEAPON');
              if (claim.reward.kind === 'WEAPON') {
                const res = resolveWeaponPickup(
                  squad.weaponTier,
                  claim.reward.weaponTier,
                  theme,
                  squad.weaponOvercharge
                );
                expect(res.upgraded).toBe(false);
                expect(res.overcharged).toBe(false);
                expect(res.lockedBonusTriggered).toBe(true);
                expect(res.equippedTier).toBe(5);
                expect(res.overchargeRank).toBe(3);
                expect(res.bonusCoins).toBe(WEAPON_LOCK_BONUS_COINS);
                expect(res.bonusSquad).toBe(WEAPON_LOCK_BONUS_SQUAD);
                expect(res.bannerText).toContain(theme === 'UNICORN' ? 'MAX' : 'MAX');

                const requestedSquad = squad.logicalCount + res.bonusSquad;
                const overflowUnits = Math.max(0, requestedSquad - MAX_SQUAD_COUNT);
                squad.setLogicalCount(requestedSquad);
                overflowCoinsAwarded = overflowUnits * OVERFLOW_SQUAD_COIN_BONUS;
              }
            }
          );
        }

        expect(drop8Claimed).toBe(true);
        expect(squad.logicalCount).toBe(MAX_SQUAD_COUNT);
        expect(overflowCoinsAwarded).toBe(WEAPON_LOCK_BONUS_SQUAD * OVERFLOW_SQUAD_COIN_BONUS);
      });
    });
  }
});

/* -------------------------------------------------------------------------- */
/* WCR-08: Multi-Bullet Same-Tick Single Clear & Repeated-Tick Single Claim   */
/* -------------------------------------------------------------------------- */

describe('Tier 5 WCR-08: Same-tick single-NODE_CLEARED and repeated-tick single-claim invariants', () => {
  it('fires exactly 1 NODE_CLEARED across 12 same-tick bullets (bullet #4 breaks stack) and leaves next node HP untouched for both queues', () => {
    withStrictCanvasDom(() => {
      const stage = generateSplitCausewayStage(2); // 3-lane has both Left Armory & Right Mega-Vault
      const splitDef = stage.splitCauseway!;
      const controller = new SplitCausewayController();
      controller.configure(splitDef, 0);

      // Left Armory queue
      const leftInitialHp = controller.getFrontLeftBarrelHp();
      const leftNextExpectedHp = splitDef.leftQueue[1].barrelHp;
      const leftDmgPerBullet = Math.ceil(leftInitialHp / 4);
      const leftZ = -evalSplitQueueOffsetZ(0);

      let leftHits = 0;
      let leftClears = 0;
      let leftMisses = 0;
      for (let i = 0; i < 12; i++) {
        const res = controller.tryLeftQueueBulletHit(
          controller.leftLaneCenterX,
          leftZ,
          leftZ + 1.2,
          leftDmgPerBullet,
          -1
        );
        if (res.type === 'BARREL_HIT') leftHits++;
        else if (res.type === 'NODE_CLEARED') leftClears++;
        else leftMisses++;
      }
      expect(leftHits).toBe(3);
      expect(leftClears).toBe(1);
      expect(leftMisses).toBe(8);
      expect(controller.getFrontLeftBarrelHp()).toBe(leftNextExpectedHp);

      // Right Mega-Vault queue
      const rightInitialHp = controller.getFrontRightBarrelHp();
      const rightNextExpectedHp = splitDef.rightQueue![1].barrelHp;
      const rightDmgPerBullet = Math.ceil(rightInitialHp / 4);
      const rightZ = -evalSplitQueueOffsetZ(0);

      let rightHits = 0;
      let rightClears = 0;
      let rightMisses = 0;
      for (let i = 0; i < 12; i++) {
        const res = controller.tryRightQueueBulletHit(
          4.08,
          rightZ,
          rightZ + 1.2,
          rightDmgPerBullet,
          -1
        );
        if (res.type === 'BARREL_HIT') rightHits++;
        else if (res.type === 'NODE_CLEARED') rightClears++;
        else rightMisses++;
      }
      expect(rightHits).toBe(3);
      expect(rightClears).toBe(1);
      expect(rightMisses).toBe(8);
      expect(controller.getFrontRightBarrelHp()).toBe(rightNextExpectedHp);
    });
  });

  it('claims parked slide-out pickups strictly once across 20 repeated ticks for both Left Armory and Right Mega-Vault', () => {
    withStrictCanvasDom(() => {
      const stage = generateSplitCausewayStage(2);
      const controller = new SplitCausewayController();
      controller.configure(stage.splitCauseway!, 0);

      for (const laneCase of [
        { x: controller.leftLaneCenterX, isRightMegaVault: false },
        { x: 4.08, isRightMegaVault: true },
      ]) {
        controller.spawnSlideOutReward(
          laneCase.x,
          -4,
          { kind: 'COINS', coins: 60 },
          laneCase.isRightMegaVault
        );
        expect(controller.activeSlidePickupCount).toBe(1);

        let claims = 0;
        // Slide to squadZ=0, claim, then stay parked on exact coordinates for 20 additional ticks
        for (let tick = 0; tick < 40; tick++) {
          controller.updateSlidePickups(1 / 60, laneCase.x, 0, 2.2, () => {
            claims++;
          });
        }
        expect(claims).toBe(1);
        expect(controller.activeSlidePickupCount).toBe(0);
      }
    });
  });
});

/* -------------------------------------------------------------------------- */
/* C2-BUG-1 (Math) & C2-BUG-2 (Live InputController Suppression + Armory)     */
/* -------------------------------------------------------------------------- */

describe('Tier 5 C2-BUG-1 & C2-BUG-2: Non-finite formatters and live InputController pointer suppression', () => {
  it('returns "0" for non-finite inputs in formatCoinAmount and formatObstacleHp', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatCoinAmount(bad)).toBe('0');
      expect(formatObstacleHp(bad)).toBe('0');
    }
    expect(formatCoinAmount(1250)).toBe('1.25K');
    expect(formatObstacleHp(1250)).toBe('1250');
  });

  it('cancels slow-hold >=300ms/1000ms drag-launches on popover/settings/suppression dismiss while keeping Armory turntable drag & fresh post-pointerup launch working', () => {
    const env = mountRealIndexHtmlDom(412, 915, 2.0);
    try {
      const canvas = new MiniElement('div');
      let nowMs = 1000;
      let state: 'PRE_RUN' | 'RUNNING' = 'PRE_RUN';
      let activeMenuTab: 'BATTLE' | 'ARMORY' = 'BATTLE';
      let isSettingsOpen = false;
      let isModePopoverOpen = true;
      let suppressUntil = 0;
      let launches = 0;
      let armoryDragPx = 0;

      const input = new InputController(canvas as unknown as HTMLElement, {
        onStartRequest: () => {
          state = 'RUNNING';
          launches++;
        },
        onBridgePointerLaunch: () => {
          if (state !== 'PRE_RUN') {
            return;
          }
          if (nowMs < suppressUntil) {
            input.cancelActivePointer();
            return;
          }
          if (isSettingsOpen) {
            isSettingsOpen = false;
            suppressUntil = nowMs + 260;
            input.cancelActivePointer();
            return;
          }
          if (isModePopoverOpen) {
            isModePopoverOpen = false;
            suppressUntil = nowMs + 260;
            input.cancelActivePointer();
            return;
          }
          if (activeMenuTab !== 'BATTLE') {
            return;
          }
          state = 'RUNNING';
          launches++;
        },
        onMenuCanvasDrag: (dx) => {
          if (state === 'PRE_RUN' && activeMenuTab === 'ARMORY') {
            armoryDragPx += dx;
          }
        },
        onTogglePause: () => {},
        onUpgradeShortcut: () => {},
        onFirstGesture: () => {},
        onContinueModal: () => {},
      });

      // 1. Popover dismiss slow-hold: pointerdown at t=1000, drift +4px at t=1300 & t=2000 without pointerup
      canvas.dispatch('pointerdown', { pointerId: 1, clientX: 200 });
      expect(isModePopoverOpen).toBe(false);
      expect(launches).toBe(0);
      nowMs = 1300;
      env.dispatchWindow('pointermove', { pointerId: 1, clientX: 204 });
      nowMs = 2000;
      env.dispatchWindow('pointermove', { pointerId: 1, clientX: 212 });
      expect(state).toBe('PRE_RUN');
      expect(launches).toBe(0);
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);
      env.dispatchWindow('pointerup', { pointerId: 1 });

      // 2. Settings dismiss slow-hold
      isSettingsOpen = true;
      nowMs = 3000;
      canvas.dispatch('pointerdown', { pointerId: 2, clientX: 150 });
      expect(isSettingsOpen).toBe(false);
      nowMs = 3350;
      env.dispatchWindow('pointermove', { pointerId: 2, clientX: 162 });
      nowMs = 4000;
      env.dispatchWindow('pointermove', { pointerId: 2, clientX: 170 });
      expect(state).toBe('PRE_RUN');
      expect(launches).toBe(0);
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);

      // 3. Rapid double-tap inside 260ms suppression window held past 260ms
      isModePopoverOpen = true;
      nowMs = 5000;
      canvas.dispatch('pointerdown', { pointerId: 3, clientX: 200 });
      env.dispatchWindow('pointerup', { pointerId: 3 });
      nowMs = 5100; // still inside [5000, 5260]
      canvas.dispatch('pointerdown', { pointerId: 4, clientX: 200 });
      nowMs = 5400; // past suppression window, same suppressed pointer drifts
      env.dispatchWindow('pointermove', { pointerId: 4, clientX: 215 });
      expect(state).toBe('PRE_RUN');
      expect(launches).toBe(0);
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);
      env.dispatchWindow('pointerup', { pointerId: 4 });

      // 4. Control: ARMORY turntable drag (+60px) works with 0 launches!
      activeMenuTab = 'ARMORY';
      nowMs = 6000;
      canvas.dispatch('pointerdown', { pointerId: 5, clientX: 100 });
      env.dispatchWindow('pointermove', { pointerId: 5, clientX: 160 });
      expect(armoryDragPx).toBe(60);
      expect(launches).toBe(0);
      expect(state).toBe('PRE_RUN');
      env.dispatchWindow('pointerup', { pointerId: 5 });
      input.resetFrameDeltas();

      // 5. Fresh pointerdown after pointerup and >260ms on BATTLE tab launches cleanly + isolates multi-pointer
      activeMenuTab = 'BATTLE';
      nowMs = 7000;
      canvas.dispatch('pointerdown', { pointerId: 6, clientX: 200 });
      expect(state).toBe('RUNNING');
      expect(launches).toBe(1);
      // Secondary pointerId=99 is ignored
      env.dispatchWindow('pointermove', { pointerId: 99, clientX: 350 });
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);
      // Active pointerId=6 moves +50px
      env.dispatchWindow('pointermove', { pointerId: 6, clientX: 250 });
      expect(input.consumeHorizontalDelta(1 / 60)).toBeGreaterThan(0);

      // 6. pointercancel & blur reset active pointer cleanly
      env.dispatchWindow('pointercancel', { pointerId: 6 });
      env.dispatchWindow('pointermove', { pointerId: 6, clientX: 310 });
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);

      input.beginExternalDrag(7, 200);
      env.dispatchWindow('blur');
      env.dispatchWindow('pointermove', { pointerId: 7, clientX: 280 });
      expect(input.consumeHorizontalDelta(1 / 60)).toBe(0);
    } finally {
      env.restore();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* C2-BUG-1 & C2-GAP-1: Live Instantiated HudController Against index.html    */
/* -------------------------------------------------------------------------- */

describe('Tier 5 C2-BUG-1 & C2-GAP-1: Live HudController DOM execution against real index.html', () => {
  function createCallbacks(overrides: Partial<HudCallbacks> = {}): HudCallbacks {
    return {
      onStartMarch: () => {},
      onBuyUpgrade: () => {},
      onBuyGemSoldier: () => {},
      onBuyGemEvolve: () => {},
      onSelectMode: () => {},
      onSelectDifficulty: () => {},
      onSelectStageDirect: () => {},
      onHubStateChange: () => {},
      onPauseRequest: () => {},
      onResumeRequest: () => {},
      onRestartRequest: () => {},
      onRetreatToHubRequest: () => {},
      onToggleSkin: () => {},
      onToggleMute: () => {},
      onToggleHaptics: () => {},
      onToggleQuality: () => {},
      onExportSave: () => {},
      onResetSave: () => {},
      onSummaryContinue: () => {},
      ...overrides,
    };
  }

  function makeSummary(gemsEarned: number, outcome: 'VICTORY' | 'DEFEAT' = 'DEFEAT'): RunSummary {
    return {
      outcome,
      mode: 'CAMPAIGN',
      stageNumber: 1,
      difficulty: 'NORMAL',
      difficultyMultiplier: 1,
      distanceMeters: 180,
      progressRatio: outcome === 'VICTORY' ? 1 : 0.42,
      enemiesDefeated: 14,
      drumsBroken: 3,
      gatesFlipped: 2,
      peakSquad: 12,
      liveCoinsEarned: 120,
      distanceCoins: 20,
      killCoins: 40,
      bonusCoins: 0,
      warChestMultiplier: 1,
      totalCoinsEarned: 180,
      gemsEarned,
    };
  }

  it('sanitizes non-finite summary gemsEarned, keeps single-glyph SVG #sum-gems-badge, and guards spend pops', () => {
    const env = mountRealIndexHtmlDom(412, 915, 2.0);
    try {
      const hud = new HudController(createCallbacks());
      const badgeEl = env.byId.get('sum-gems-badge')!;
      const earnedEl = env.byId.get('sum-gems-earned')!;
      const modalEl = env.byId.get('run-summary-modal')!;
      const coinPopEl = env.byId.get('coin-spend-pop')!;
      const gemPopEl = env.byId.get('gem-spend-pop')!;

      // Initial HTML static text must not have duplicate gem emoji
      expect(earnedEl.textContent).toBe('+0');
      expect(earnedEl.textContent).not.toContain('💎');
      expect(badgeEl.children.some((c) => c.tagName === 'svg')).toBe(true);

      const cases: Array<{ raw: unknown; expected: string }> = [
        { raw: Number.NaN, expected: '+0' },
        { raw: Number.POSITIVE_INFINITY, expected: '+0' },
        { raw: Number.NEGATIVE_INFINITY, expected: '+0' },
        { raw: -5, expected: '+0' },
        { raw: undefined, expected: '+0' },
        { raw: 2.9, expected: '+2' },
        { raw: 5, expected: '+5' },
      ];

      for (const c of cases) {
        hud.showSummaryModal(makeSummary(c.raw as number, 'DEFEAT'), false, 0, false);
        expect(earnedEl.textContent).toBe(c.expected);
        expect(earnedEl.textContent).not.toContain('💎');
        expect(earnedEl.textContent).not.toContain('NaN');
        expect(earnedEl.textContent).not.toContain('Infinity');
        expect(modalEl.classList.contains('is-compact-defeat')).toBe(true);
        expect(badgeEl.classList.contains('is-hidden')).toBe(false);
        expect(badgeEl.children.some((ch) => ch.tagName === 'svg')).toBe(true);
      }

      // Non-finite / non-positive spend pops must be strict no-ops
      coinPopEl.textContent = '';
      coinPopEl.classList.add('is-hidden');
      gemPopEl.textContent = '';
      gemPopEl.classList.add('is-hidden');
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -4]) {
        hud.showCoinSpendPop(bad);
        hud.showGemSpendPop(bad);
      }
      expect(coinPopEl.classList.contains('is-hidden')).toBe(true);
      expect(coinPopEl.textContent).toBe('');
      expect(gemPopEl.classList.contains('is-hidden')).toBe(true);
      expect(gemPopEl.textContent).toBe('');

      // Valid spend pops populate cleanly
      hud.showCoinSpendPop(250);
      hud.showGemSpendPop(3);
      expect(coinPopEl.classList.contains('is-hidden')).toBe(false);
      expect(coinPopEl.textContent).toBe('-250');
      expect(gemPopEl.classList.contains('is-hidden')).toBe(false);
      expect(gemPopEl.textContent).toBe('-3 💎');
    } finally {
      env.restore();
    }
  });

  it('exercises syncSaveState (9/9 MAX Vanguard takeover, aria-disabled click-through, #btn-gem-evolve, Unicorn labels), popover lifecycle, QUALITY sync, and Heavy-only micro-HP bars', () => {
    const env = mountRealIndexHtmlDom(412, 915, 2.0);
    try {
      let gemSoldierClicks = 0;
      let gemEvolveClicks = 0;
      const hud = new HudController(
        createCallbacks({
          onBuyGemSoldier: () => {
            gemSoldierClicks++;
          },
          onBuyGemEvolve: () => {
            gemEvolveClicks++;
          },
        })
      );

      const save: SaveDataV1 = {
        ...createDefaultSaveData(),
        coins: 500,
        gems: 0, // intentionally unaffordable to test aria-disabled click-through
        unlockedStage: 3,
        selectedStage: 2,
        unicornUnlocked: true,
        upgrades: {
          fireRate: 2,
          bulletPower: 3, // 1 level away from Tier 2 milestone (Lv4) -> #btn-gem-evolve visible
          startingSquad: MAX_STARTING_SQUAD_LEVEL, // 9/9 MAX -> Vanguard hidden, #btn-gem-soldier takes over
          warChest: 1,
        },
        settings: {
          muted: false,
          haptics: true,
          skinTheme: 'UNICORN',
          skinDefaultV72Applied: true,
          quality: 'hd',
        },
      };

      hud.syncSaveState(save, 'Crystal Viaduct', 'Starlight Mare', 1, 'STANDARD_BRIDGE', 1);

      const btnAddSoldier = env.byId.get('btn-add-soldier')!;
      const btnGemSoldier = env.byId.get('btn-gem-soldier')!;
      const btnGemEvolve = env.byId.get('btn-gem-evolve')!;
      const recruitTitle = env.byId.get('recruit-btn-title')!;
      const gemSoldierTitle = env.byId.get('gem-soldier-title')!;
      const dmgTitle = env.root.querySelector('[data-upg-title="bulletPower"]')!;

      // Vanguard 9/9 MAX takeover
      expect(btnAddSoldier.classList.contains('is-hidden')).toBe(true);
      expect(btnAddSoldier.disabled).toBe(true);
      expect(btnGemSoldier.classList.contains('is-primary-slot')).toBe(true);
      expect(btnGemSoldier.disabled).toBe(false);
      expect(btnGemSoldier.getAttribute('aria-disabled')).toBe('true');

      // Unicorn labels
      expect(recruitTitle.textContent).toBe('PINK GIRL');
      expect(gemSoldierTitle.textContent).toBe('+1 GIRL');
      expect(dmgTitle.textContent).toBe('MAGIC POWER');

      // #btn-gem-evolve visible when 1 level from milestone; click-through works even when aria-disabled
      expect(btnGemEvolve.classList.contains('is-hidden')).toBe(false);
      expect(btnGemEvolve.getAttribute('aria-disabled')).toBe('true');
      env.dispatchDocument('click', btnGemEvolve);
      expect(gemEvolveClicks).toBe(1);

      // Hide #btn-gem-evolve when far from milestone (Lv0)
      hud.syncSaveState(
        { ...save, upgrades: { ...save.upgrades, bulletPower: 0 } },
        'Crystal Viaduct',
        'Starlight Mare',
        1
      );
      expect(btnGemEvolve.classList.contains('is-hidden')).toBe(true);

      // Popover open/close via button, outside pointerdown, Escape, and rail/gem click
      const btnSummary = env.byId.get('btn-hub-mode-summary')!;
      const sideRail = env.byId.get('side-recruit-rail')!;
      const dmgSlot = env.byId.get('damage-upgrade-slot')!;
      const outsideEl = env.byId.get('game-viewport')!;

      expect(hud.isModePopoverOpen).toBe(false);
      env.dispatchDocument('click', btnSummary);
      expect(hud.isModePopoverOpen).toBe(true);
      expect(btnSummary.getAttribute('aria-expanded')).toBe('true');

      // Outside pointerdown closes popover
      env.dispatchDocument('pointerdown', outsideEl);
      expect(hud.isModePopoverOpen).toBe(false);
      expect(btnSummary.getAttribute('aria-expanded')).toBe('false');

      // Escape closes popover
      env.dispatchDocument('click', btnSummary);
      expect(hud.isModePopoverOpen).toBe(true);
      env.dispatchWindow('keydown', { key: 'Escape' });
      expect(hud.isModePopoverOpen).toBe(false);

      // Rail / Damage slot / unaffordable #btn-gem-soldier closes popover and fires callback
      env.dispatchDocument('click', btnSummary);
      env.dispatchDocument('pointerdown', sideRail);
      expect(hud.isModePopoverOpen).toBe(false);

      env.dispatchDocument('click', btnSummary);
      env.dispatchDocument('pointerdown', dmgSlot);
      expect(hud.isModePopoverOpen).toBe(false);

      env.dispatchDocument('click', btnSummary);
      env.dispatchDocument('click', btnGemSoldier);
      expect(hud.isModePopoverOpen).toBe(false);
      expect(gemSoldierClicks).toBe(1);

      // setGraphicsQuality('med' | 'hd') syncs both Settings & Pause badges + aria + overlay canvas DPR
      const badgeQuality = env.byId.get('badge-quality')!;
      const badgePauseQuality = env.byId.get('badge-pause-quality')!;
      const btnToggleQuality = env.byId.get('btn-toggle-quality')!;
      const btnPauseQuality = env.byId.get('btn-pause-quality')!;
      const celebCanvas = env.byId.get('unicorn-celebration-canvas')!;

      hud.setGraphicsQuality('med');
      expect(badgeQuality.textContent).toBe('MED');
      expect(badgePauseQuality.textContent).toBe('MED');
      expect(btnToggleQuality.getAttribute('aria-pressed')).toBe('false');
      expect(btnPauseQuality.getAttribute('aria-label')).toBe('Graphics Quality: MED');
      expect(celebCanvas.width).toBe(515);
      expect(celebCanvas.height).toBe(1144);

      hud.setGraphicsQuality('hd');
      expect(badgeQuality.textContent).toBe('HD');
      expect(badgePauseQuality.textContent).toBe('HD');
      expect(btnToggleQuality.getAttribute('aria-pressed')).toBe('true');
      expect(btnPauseQuality.getAttribute('aria-label')).toBe('Graphics Quality: HD');
      expect(celebCanvas.width).toBe(824);
      expect(celebCanvas.height).toBe(1830);

      // updateWorldOverlays: micro-HP bars allocated STRICTLY to wounded Heavies & Split Elites
      const wave = new EnemyWaveSlot(0);
      wave.configure({
        z: -15,
        lane: 'CENTER',
        count: 6,
        hpPerEnemy: 100,
        speed: 3.0,
        heavyCount: 2,
      });
      // Place all 6 units in visible range [-20, -10]
      let woundedHeavyCount = 0;
      for (let u = 0; u < wave.getConfiguredCount(); u++) {
        wave.unitZ[u] = -14;
        wave.unitX[u] = -2 + u * 0.8;
        if (wave.unitIsHeavy[u] === 1) {
          // Wound ONLY the first heavy; leave second heavy at full HP
          if (woundedHeavyCount === 0) {
            wave.unitHp[u] = wave.unitMaxHp[u] * 0.5;
            woundedHeavyCount++;
          }
        } else {
          // Wound every grunt — grunts must NEVER get micro-HP bars
          wave.unitHp[u] = wave.unitMaxHp[u] * 0.4;
        }
      }

      const splitStage = generateSplitCausewayStage(1);
      const split = new SplitCausewayController();
      split.configure(splitStage.splitCauseway!, 0);
      let woundedEliteCount = 0;
      for (let u = 0; u < split.totalTroopers; u++) {
        split.unitZ[u] = -16;
        if (split.unitRank[u] === 2) {
          if (woundedEliteCount === 0) {
            split.unitHp[u] = split.unitMaxHp[u] * 0.6;
            woundedEliteCount++;
          } else {
            split.unitHp[u] = split.unitMaxHp[u]; // full-HP elite must NOT get a bar
          }
        } else {
          split.unitHp[u] = split.unitMaxHp[u] * 0.3; // wounded non-elite must NOT get a bar
        }
      }

      const fakeScene = {
        projectToScreen: (wx: number, _wy: number, _wz: number, out: ScreenProjection) => {
          out.x = 206 + wx * 20;
          out.y = 400;
          out.visible = true;
        },
      } as unknown as SceneManager;

      hud.updateWorldOverlays(
        fakeScene,
        'RUNNING',
        0,
        0,
        20,
        3,
        [wave],
        false,
        '',
        0,
        100,
        3,
        split,
        false,
        0
      );

      const overlayLayer = env.byId.get('world-overlay-layer')!;
      const visibleBars = overlayLayer.children.filter(
        (c) => c.classList.contains('heavy-hp-bar') && !c.classList.contains('is-hidden')
      );
      expect(woundedHeavyCount).toBe(1);
      expect(woundedEliteCount).toBe(1);
      expect(visibleBars.length).toBe(2);
    } finally {
      env.restore();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* C2-BUG-3 & C2-BUG-4: CSS Unicorn Cascade Order & WCAG 2.1 Contrast         */
/* -------------------------------------------------------------------------- */

describe('Tier 5 C2-BUG-3 & C2-BUG-4: Unicorn CSS specificity cascade order and WCAG 2.1 contrast', () => {
  const css = readFileSync(join(REPO_ROOT, 'src', 'styles', 'index.css'), 'utf8');

  function extractRuleBlock(selector: string): { index: number; body: string } {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm');
    const match = re.exec(css);
    expect(match, `Missing CSS rule for selector: ${selector}`).not.toBeNull();
    return { index: match!.index, body: match![1] };
  }

  it('places Unicorn active HARD & NIGHTMARE diff pill rules after base Unicorn pill rule with >=5.5:1 HARD contrast', () => {
    const baseDiff = extractRuleBlock('.game-viewport[data-skin="UNICORN"] .hub-diff-pill');
    const normalActive = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .hub-diff-pill--normal.is-active'
    );
    const hardActive = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .hub-diff-pill--hard.is-active'
    );
    const nightmareActive = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .hub-diff-pill--nightmare.is-active'
    );

    expect(hardActive.index).toBeGreaterThan(baseDiff.index);
    expect(nightmareActive.index).toBeGreaterThan(baseDiff.index);
    expect(normalActive.body).toContain('text-shadow');

    // HARD active: #1c0b02 over #ffb830 -> #e06b12
    expect(hardActive.body).toContain('#1c0b02');
    expect(hardActive.body).toContain('#ffb830');
    expect(hardActive.body).toContain('#e06b12');
    expect(wcagContrastRatio('#1c0b02', '#ffb830')).toBeGreaterThanOrEqual(5.5);
    expect(wcagContrastRatio('#1c0b02', '#e06b12')).toBeGreaterThanOrEqual(5.5);

    // NIGHTMARE active: #fff6fa over #ff3366 -> #9e0b3e with text-shadow
    expect(nightmareActive.body).toContain('#fff6fa');
    expect(nightmareActive.body).toContain('#ff3366');
    expect(nightmareActive.body).toContain('#9e0b3e');
    expect(nightmareActive.body).toContain('text-shadow');
    expect(wcagContrastRatio('#fff6fa', '#9e0b3e')).toBeGreaterThanOrEqual(7.0);
  });

  it('restores Unicorn Second Chance shield CTA (>=4.5:1 WCAG) and armed reset-save crimson warning after (0,3,0) Unicorn rules', () => {
    const baseContinue = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .summary-continue-btn'
    );
    const shieldCta = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .summary-continue-btn--shield'
    );
    expect(shieldCta.index).toBeGreaterThan(baseContinue.index);
    expect(shieldCta.body).toContain('#32f2db');
    expect(shieldCta.body).toContain('#0d9488');
    expect(shieldCta.body).toContain('#b5fff5');
    expect(shieldCta.body).toContain('#031d1a');
    expect(wcagContrastRatio('#031d1a', '#32f2db')).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio('#031d1a', '#0d9488')).toBeGreaterThanOrEqual(4.5);

    const baseRow = extractRuleBlock('.game-viewport[data-skin="UNICORN"] .settings-row');
    const armedDanger = extractRuleBlock(
      '.game-viewport[data-skin="UNICORN"] .settings-row--danger.is-confirm-armed'
    );
    expect(armedDanger.index).toBeGreaterThan(baseRow.index);
    expect(armedDanger.body).toContain('rgba(190, 24, 56, 0.92)');
    expect(armedDanger.body).toContain('#ff94ad');
    expect(armedDanger.body).toContain('#ffffff');
    expect(wcagContrastRatio('#ffffff', '#be1838')).toBeGreaterThanOrEqual(5.5);
  });

  it('C4-BUG-1: preserves >=4.5:1 WCAG 2.1 contrast on compact-defeat INSTANT RETRY CTA in both Unicorn and Tactical skins', () => {
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const parseDeclarationsForExactSelector = (selector: string): Map<string, string> => {
      const decls = new Map<string, string>();
      const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
      let match: RegExpExecArray | null;
      while ((match = ruleRe.exec(strippedCss)) !== null) {
        const selectors = match[1]
          .split(',')
          .map((s) => s.trim().replace(/\s+/g, ' '))
          .filter((s) => s.length > 0);
        if (!selectors.includes(selector)) {
          continue;
        }
        for (const rawDecl of match[2].split(';')) {
          const colonIdx = rawDecl.indexOf(':');
          if (colonIdx === -1) continue;
          const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase();
          const val = rawDecl.slice(colonIdx + 1).trim();
          if (prop.length > 0 && val.length > 0) {
            decls.set(prop, val);
          }
        }
      }
      return decls;
    };

    const parseCssColorToRgb = (token: string): [number, number, number] => {
      const trimmed = token.trim();
      if (trimmed.startsWith('#')) {
        return hexToRgb(trimmed);
      }
      const rgbaMatch =
        /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
          trimmed
        );
      expect(rgbaMatch, `Unsupported CSS color token: ${trimmed}`).not.toBeNull();
      const r = Number(rgbaMatch![1]);
      const g = Number(rgbaMatch![2]);
      const b = Number(rgbaMatch![3]);
      const a = rgbaMatch![4] === undefined ? 1 : Number(rgbaMatch![4]);
      // Composite translucent stops over the dark summary modal surface (#120820)
      const bg: [number, number, number] = [18, 8, 32];
      return [
        Math.round(r * a + bg[0] * (1 - a)),
        Math.round(g * a + bg[1] * (1 - a)),
        Math.round(b * a + bg[2] * (1 - a)),
      ];
    };

    const contrastRgb = (
      fg: [number, number, number],
      bg: [number, number, number]
    ): number => {
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const extractGradientColorStops = (backgroundVal: string): string[] =>
      backgroundVal.match(/#[0-9a-fA-F]{6}|rgba?\([^)]+\)/g) ?? [];

    // 1. Tactical compact-defeat INSTANT RETRY CTA ((1,2,0) rule overrides earlier legacy rule)
    const tacticalSelector = '#run-summary-modal.is-compact-defeat .summary-continue-btn--retry';
    const tacticalDecls = parseDeclarationsForExactSelector(tacticalSelector);
    const tacticalColor = tacticalDecls.get('color');
    const tacticalBg = tacticalDecls.get('background');
    expect(tacticalColor, 'Tactical compact-defeat retry CTA must declare color').toBeDefined();
    expect(tacticalBg, 'Tactical compact-defeat retry CTA must declare background').toBeDefined();
    expect(tacticalColor!.toLowerCase()).toBe('#031a0d');

    const tacticalStops = extractGradientColorStops(tacticalBg!);
    expect(tacticalStops.length).toBeGreaterThanOrEqual(2);
    expect(tacticalStops.map((s) => s.toLowerCase())).toEqual(['#2ee884', '#0f9d58']);
    const tacticalFgRgb = parseCssColorToRgb(tacticalColor!);
    for (const stop of tacticalStops) {
      expect(
        contrastRgb(tacticalFgRgb, parseCssColorToRgb(stop)),
        `Tactical compact-defeat retry contrast ${tacticalColor} vs ${stop}`
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 2. Unicorn compact-defeat INSTANT RETRY CTA ((1,4,0) beats Tactical (1,2,0))
    const unicornSelector =
      '.game-viewport[data-skin="UNICORN"] #run-summary-modal.is-compact-defeat .summary-continue-btn--retry';
    const unicornDecls = parseDeclarationsForExactSelector(unicornSelector);
    const unicornColor = unicornDecls.get('color');
    const unicornBg = unicornDecls.get('background');

    // Must explicitly declare color so it NEVER inherits Tactical's near-black #031a0d
    expect(
      unicornColor,
      'Unicorn compact-defeat retry CTA must explicitly declare color (must not inherit #031a0d)'
    ).toBeDefined();
    expect(unicornColor!.toLowerCase()).not.toBe(tacticalColor!.toLowerCase());
    expect(unicornBg, 'Unicorn compact-defeat retry CTA must declare background').toBeDefined();

    const unicornStops = extractGradientColorStops(unicornBg!);
    expect(unicornStops.length).toBeGreaterThanOrEqual(2);
    const unicornFgRgb = parseCssColorToRgb(unicornColor!);
    for (const stop of unicornStops) {
      expect(
        contrastRgb(unicornFgRgb, parseCssColorToRgb(stop)),
        `Unicorn compact-defeat retry contrast ${unicornColor} vs ${stop}`
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Verify high-contrast magenta-gold Unicorn primary styling & crisp text-shadow
    expect(unicornColor!.toLowerCase()).toBe('#ffffff');
    expect(unicornStops.map((s) => s.toLowerCase())).toEqual(['#d6249a', '#8f1066']);
    expect(unicornDecls.get('border-color')?.toLowerCase()).toBe('#ffe27a');
    expect(unicornDecls.get('text-shadow')).toBeDefined();
  });
});

/* -------------------------------------------------------------------------- */
/* C2-BUG-5 & C2-GAP-2: SoundSynthesizer & SaveManager Hostile Resilience     */
/* -------------------------------------------------------------------------- */

describe('Tier 5 C2-BUG-5 & C2-GAP-2: SoundSynthesizer and SaveManager adversarial resilience', () => {
  const defaultSettings: GameSettings = {
    muted: true,
    haptics: false,
    skinTheme: 'TACTICAL',
    skinDefaultV72Applied: true,
    quality: 'hd',
  };

  it('handles undefined window, throwing AudioContext constructor, rejected ctx.resume(), and suspended/closed contexts cleanly', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      // 1. window === undefined
      delete g.window;
      const ssrSynth = new SoundSynthesizer({ ...defaultSettings });
      expect(() => ssrSynth.setMuted(false)).not.toThrow();
      expect(() => ssrSynth.unlockOnGesture()).not.toThrow();

      // 2. Throwing AudioContext constructor
      g.window = {
        AudioContext: class ThrowingAudioContext {
          constructor() {
            throw new Error('AudioContext hardware limit exceeded');
          }
        },
      };
      const throwingSynth = new SoundSynthesizer({ ...defaultSettings, muted: false });
      expect(() => throwingSynth.unlockOnGesture()).not.toThrow();
      expect(() => throwingSynth.playGemSpend(true)).not.toThrow();
      expect(() => throwingSynth.playWeaponOvercharge(2)).not.toThrow();

      // 3. ctx.resume() rejecting + suspended/closed states creating 0 oscillators
      let oscCount = 0;
      let resumeCalled = 0;
      let activeState: 'suspended' | 'closed' = 'suspended';

      class HostileAudioContext {
        public sampleRate = 44100;
        public currentTime = 0;
        public destination = {};
        public get state(): 'suspended' | 'closed' {
          return activeState;
        }
        public createDynamicsCompressor(): Record<string, unknown> {
          const param = { setValueAtTime: () => {} };
          return {
            threshold: param,
            knee: param,
            ratio: param,
            attack: param,
            release: param,
            connect: () => ({}),
          };
        }
        public createGain(): Record<string, unknown> {
          const node = {
            gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
            connect: (dest: unknown) => dest,
          };
          return node;
        }
        public createBuffer(_ch: number, len: number): Record<string, unknown> {
          const data = new Float32Array(len);
          return { getChannelData: () => data };
        }
        public createOscillator(): Record<string, unknown> {
          oscCount++;
          return {
            type: 'sine',
            frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
            connect: (dest: unknown) => dest,
            start: () => {},
            stop: () => {},
          };
        }
        public resume(): Promise<void> {
          resumeCalled++;
          return Promise.reject(new Error('Autoplay policy blocked'));
        }
      }

      g.window = { AudioContext: HostileAudioContext };
      const synth = new SoundSynthesizer({ ...defaultSettings, muted: false });
      expect(() => synth.unlockOnGesture()).not.toThrow();
      expect(resumeCalled).toBe(1);

      // Flush microtask queue to ensure rejected resume() produces ZERO unhandledRejection events
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled.length).toBe(0);

      // While suspended: 0 oscillators created
      synth.playGemSpend(true);
      synth.playWeaponOvercharge(3);
      synth.playGunfire(5, 10);
      expect(oscCount).toBe(0);

      // While closed: 0 oscillators created
      activeState = 'closed';
      synth.playGemSpend(false);
      synth.playWeaponOvercharge(1);
      synth.playGunfire(3, 8);
      expect(oscCount).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
    }
  });

  it('survives localStorage SecurityError/QuotaExceededError, malformed JSON, and flushes deferred updates on visibilitychange & beforeunload', () => {
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    const prevDoc = g.document;

    try {
      // 1. SecurityError on getItem + QuotaExceededError on setItem
      const winListeners = new Map<string, Array<() => void>>();
      const docListeners = new Map<string, Array<() => void>>();
      const docState = {
        visibilityState: 'visible',
        addEventListener: (ev: string, fn: () => void) => {
          const list = docListeners.get(ev) ?? [];
          list.push(fn);
          docListeners.set(ev, list);
        },
      };
      g.document = docState;
      g.window = {
        localStorage: {
          getItem: () => {
            throw new DOMException('Blocked', 'SecurityError');
          },
          setItem: () => {
            throw new DOMException('Full', 'QuotaExceededError');
          },
        },
        addEventListener: (ev: string, fn: () => void) => {
          const list = winListeners.get(ev) ?? [];
          list.push(fn);
          winListeners.set(ev, list);
        },
      };

      const mgrErr = new SaveManager();
      expect(mgrErr.getData().gems).toBe(0);
      expect(mgrErr.getData().settings.quality).toBe('hd');
      expect(() =>
        mgrErr.update((draft) => {
          draft.coins = 777;
          draft.gems = 12;
        })
      ).not.toThrow();
      expect(mgrErr.getData().coins).toBe(777);
      expect(mgrErr.getData().gems).toBe(12);

      // 2. Malformed JSON payloads sanitize to clean defaults
      const store = new Map<string, string>();
      let setItemCalls = 0;
      g.window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            setItemCalls++;
            store.set(k, v);
          },
        },
        addEventListener: (ev: string, fn: () => void) => {
          const list = winListeners.get(ev) ?? [];
          list.push(fn);
          winListeners.set(ev, list);
        },
      };

      for (const badJson of ['{broken', 'null', '[1,2,3]', '42']) {
        store.set(SAVE_STORAGE_KEY, badJson);
        const mgrCorrupt = new SaveManager();
        expect(mgrCorrupt.getData().version).toBe(1);
        expect(mgrCorrupt.getData().coins).toBe(0);
        expect(mgrCorrupt.getData().gems).toBe(0);
        expect(mgrCorrupt.getData().settings.quality).toBe('hd');
      }

      // 3. Deferred flush via visibilitychange (hidden) and beforeunload
      store.clear();
      winListeners.clear();
      docListeners.clear();
      setItemCalls = 0;
      const mgrFlush = new SaveManager();
      mgrFlush.updateDeferred((draft) => {
        draft.coins = 500;
        draft.gems = 9;
      });
      expect(setItemCalls).toBe(0);

      // visibilitychange while 'visible' does not flush
      docState.visibilityState = 'visible';
      for (const fn of docListeners.get('visibilitychange') ?? []) fn();
      expect(setItemCalls).toBe(0);

      // visibilitychange while 'hidden' flushes immediately
      docState.visibilityState = 'hidden';
      for (const fn of docListeners.get('visibilitychange') ?? []) fn();
      expect(setItemCalls).toBe(1);
      expect(JSON.parse(store.get(SAVE_STORAGE_KEY)!).gems).toBe(9);

      // beforeunload flushes new deferred mutation
      mgrFlush.updateDeferred((draft) => {
        draft.gems = 15;
      });
      expect(setItemCalls).toBe(1);
      for (const fn of winListeners.get('beforeunload') ?? []) fn();
      expect(setItemCalls).toBe(2);
      expect(JSON.parse(store.get(SAVE_STORAGE_KEY)!).gems).toBe(15);
    } finally {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
    }
  });
});
