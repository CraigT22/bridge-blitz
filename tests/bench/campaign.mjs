#!/usr/bin/env node
/**
 * Bridge Blitz Campaign Benchmark Bot
 *
 * Drives the built production bundle via `vite preview` and `playwright-core`
 * using `window.__BRIDGE_BLITZ__.step(0.1, targetX, true)` to measure campaign
 * progression, boss fight duration, slam counts, Goliath stalls, and economy.
 *
 * Usage:
 *   npm run bench
 *   node tests/bench/campaign.mjs --seed 42 --stages 10 --max-runs 50
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const SAVE_STORAGE_KEY = 'bridge_blitz_save_v1';
const STEP_SEC = 0.1;
const REACTION_DELAY_SEC = 0.35;
const AIM_WOBBLE_METERS = 0.5;
const MAX_RUN_SECONDS = 240;

const UPGRADE_SPECS = {
  fireRate: { baseCost: 30, costGrowth: 1.28, maxLevel: 999 },
  bulletPower: { baseCost: 35, costGrowth: 1.30, maxLevel: 999 },
  warChest: { baseCost: 35, costGrowth: 1.28, maxLevel: 999 },
  startingSquad: { baseCost: 60, costGrowth: 1.38, maxLevel: 8 },
};
const UPGRADE_KEYS = ['fireRate', 'bulletPower', 'warChest', 'startingSquad'];

export function computeUpgradeCost(key, level) {
  const spec = UPGRADE_SPECS[key];
  const safeLevel = Math.max(0, Math.floor(level));
  return Math.round(spec.baseCost * Math.pow(spec.costGrowth, safeLevel));
}

export function createMulberry32(seed) {
  let a = seed >>> 0;
  return function nextRand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createFreshSave(overrides = {}) {
  return {
    version: 1,
    coins: 0,
    gems: 0,
    unlockedStage: 1,
    selectedStage: 1,
    selectedMode: 'CAMPAIGN',
    difficulty: 'NORMAL',
    splitCausewayStage: 1,
    bestSplitStage: 1,
    unicornUnlocked: false,
    ftueStep: 0,
    upgrades: {
      fireRate: 0,
      bulletPower: 0,
      startingSquad: 0,
      warChest: 0,
    },
    highScoreSquad: 1,
    bestEndlessDistance: 0,
    settings: {
      muted: true,
      haptics: false,
      skinTheme: 'TACTICAL',
      skinDefaultV72Applied: true,
      quality: 'hd',
    },
    ...overrides,
  };
}

export function buyCheapestUpgrades(save) {
  let bought = 0;
  while (true) {
    let bestKey = null;
    let bestCost = Infinity;
    for (const key of UPGRADE_KEYS) {
      const level = save.upgrades[key] ?? 0;
      if (level >= UPGRADE_SPECS[key].maxLevel) continue;
      const cost = computeUpgradeCost(key, level);
      if (cost < bestCost) {
        bestCost = cost;
        bestKey = key;
      }
    }
    if (!bestKey || save.coins < bestCost) {
      break;
    }
    save.coins -= bestCost;
    save.upgrades[bestKey] += 1;
    bought += 1;
  }
  return bought;
}

export function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 4173;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

export async function startPreviewServer(cwd = process.cwd()) {
  const distDir = path.join(cwd, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html not found. Run `npm run build` before `npm run bench`.');
  }
  const port = await getFreePort();
  const viteBin = path.join(
    cwd,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vite.cmd' : 'vite'
  );
  const cmd = fs.existsSync(viteBin) ? viteBin : process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const cmdArgs = fs.existsSync(viteBin)
    ? ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort']
    : ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  const proc = spawn(cmd, cmdArgs, {
    cwd,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env },
  });
  const url = `http://127.0.0.1:${port}/`;
  try {
    await waitForHttp(url, 15000);
  } catch (err) {
    proc.kill('SIGKILL');
    throw err;
  }
  return {
    url,
    close: async () => {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 150));
      if (!proc.killed) proc.kill('SIGKILL');
    },
  };
}

export async function launchBrowser(options = {}) {
  const executablePath = findChromeExecutable();
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
  ];
  return chromium.launch({
    headless: options.headless ?? true,
    executablePath,
    args,
  });
}

/**
 * Evaluate the best gate lane X using `probe.nextGateDebug`.
 */
function pickBestGateX(gate, squadCount) {
  if (gate.full !== null) {
    return 0;
  }
  const candidates = [];
  const evalGateScore = (val, locked) => {
    if (val === null) return -Infinity;
    // Locked gates still grant their displayed value (e.g. +2 locked); unlocked gates can be shot up slightly
    const shootableBonus = !locked && val >= 0 ? 0.5 : 0;
    return val >= 0
      ? val + shootableBonus
      : val * Math.max(1, squadCount * 0.05);
  };
  if (gate.isTripleSpan) {
    if (gate.left !== null) candidates.push({ x: -4.08, score: evalGateScore(gate.left, gate.leftLocked) });
    if (gate.center !== null) candidates.push({ x: 0, score: evalGateScore(gate.center, false) });
    if (gate.right !== null) candidates.push({ x: 4.08, score: evalGateScore(gate.right, gate.rightLocked) });
  } else {
    if (gate.left !== null) candidates.push({ x: -3.05, score: evalGateScore(gate.left, gate.leftLocked) });
    if (gate.right !== null) candidates.push({ x: 3.05, score: evalGateScore(gate.right, gate.rightLocked) });
  }
  if (candidates.length === 0) return 0;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].x;
}

/**
 * Core bot decision policy (prioritized):
 * 1. If `recommendedDodgeX` is set, go there.
 * 2. If a gate is within ~20m, steer to the best-value side.
 * 3. In Split, clear left armory until horde is within ~12m (or left armory empty), then shoot horde.
 * 4. Otherwise line up with nearest enemies (brutes, boss weak-point lane, or center).
 */
export function decideBotTargetX(snap, probe) {
  if (snap.recommendedDodgeX !== null && snap.recommendedDodgeX !== undefined) {
    return snap.recommendedDodgeX;
  }

  if (snap.state === 'BOSS_FIGHT') {
    if (typeof probe.bossWeakPointLaneX === 'number' && Number.isFinite(probe.bossWeakPointLaneX)) {
      return probe.bossWeakPointLaneX;
    }
    return 0;
  }

  if (snap.boardLayout === 'SPLIT_CAUSEWAY') {
    const leftX = probe.splitLaneCount === 2 ? -3.80 : -4.08;
    const hordeX = probe.splitLaneCount === 2 ? 2.32 : 0.0;
    const hordeDist =
      snap.splitClosestThreatZ !== null ? snap.squadZ - snap.splitClosestThreatZ : Infinity;
    const hasLeftTarget = (probe.splitFrontLeftBarrelHp ?? 0) > 0;
    if (hasLeftTarget && hordeDist > 12) {
      return leftX;
    }
    if (probe.activeBrutes && probe.activeBrutes.length > 0) {
      return probe.activeBrutes[0].x;
    }
    return hordeX;
  }

  const gate = probe.nextGateDebug;
  if (gate) {
    const dist = snap.squadZ - gate.z;
    if (dist >= -0.5 && dist <= 20) {
      return pickBestGateX(gate, snap.logicalSquad);
    }
  }

  if (probe.activeBrutes && probe.activeBrutes.length > 0) {
    let nearest = probe.activeBrutes[0];
    let bestDist = Math.abs(snap.squadZ - nearest.z);
    for (let i = 1; i < probe.activeBrutes.length; i++) {
      const d = Math.abs(snap.squadZ - probe.activeBrutes[i].z);
      if (d < bestDist) {
        bestDist = d;
        nearest = probe.activeBrutes[i];
      }
    }
    if (bestDist <= 26) {
      return nearest.x;
    }
  }

  return 0;
}

export async function createBotPage(browser, options = {}) {
  const viewport = options.viewport ?? { width: 412, height: 915 };
  const context = await browser.newContext({ viewport });
  if (options.suppressRaf !== false) {
    // Prevent real-time rAF frames from fighting deterministic window.__BRIDGE_BLITZ__.step() calls
    await context.addInitScript(() => {
      window.requestAnimationFrame = () => 0;
      window.cancelAnimationFrame = () => {};
    });
  }
  const page = await context.newPage();
  return { context, page };
}

export async function runSingleBotRun(page, url, saveData, opts = {}) {
  const seed = opts.seed ?? 42;
  const rng = createMulberry32(seed);
  const humanize = opts.humanize ?? true;
  const delaySec = opts.reactionDelaySec ?? (humanize ? REACTION_DELAY_SEC : 0);
  const wobbleMeters = opts.aimWobbleMeters ?? (humanize ? AIM_WOBBLE_METERS : 0);
  const maxSeconds = opts.maxSeconds ?? MAX_RUN_SECONDS;
  const overrideTargetX = opts.overrideTargetX ?? null;
  const stepSec = opts.stepSec ?? STEP_SEC;

  // Ensure sound off in save
  const saveToLoad = structuredClone(saveData);
  saveToLoad.settings = { ...saveToLoad.settings, muted: true };

  // Write save before page scripts execute on reload
  if (page.url() !== url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  }
  await page.evaluate(
    ({ key, payload }) => {
      localStorage.setItem(key, JSON.stringify(payload));
    },
    { key: SAVE_STORAGE_KEY, payload: saveToLoad }
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__BRIDGE_BLITZ__), { timeout: 30000 });

  // Start run from PRE_RUN via Space key
  await page.keyboard.press('Space');
  await page.waitForFunction(
    () => {
      const s = window.__BRIDGE_BLITZ__?.getSnapshot();
      return s && s.state !== 'PRE_RUN';
    },
    { timeout: 10000 }
  );

  // Execute the entire run inside browser context in chunks to avoid IPC overhead
  const result = await page.evaluate(
    ({ stepSec, delaySec, wobbleMeters, maxSeconds, seed, overrideTargetX, saveKey }) => {
      function mulberry32(s) {
        let a = s >>> 0;
        return () => {
          a |= 0;
          a = (a + 0x6d2b79f5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      const rand = mulberry32(seed);

      function pickGate(gate, squadCount) {
        if (gate.full !== null) return 0;
        const score = (val, locked) => {
          if (val === null) return -Infinity;
          const shootableBonus = !locked && val >= 0 ? 0.5 : 0;
          return val >= 0 ? val + shootableBonus : val * Math.max(1, squadCount * 0.05);
        };
        const c = [];
        if (gate.isTripleSpan) {
          if (gate.left !== null) c.push({ x: -4.08, s: score(gate.left, gate.leftLocked) });
          if (gate.center !== null) c.push({ x: 0, s: score(gate.center, false) });
          if (gate.right !== null) c.push({ x: 4.08, s: score(gate.right, gate.rightLocked) });
        } else {
          if (gate.left !== null) c.push({ x: -3.05, s: score(gate.left, gate.leftLocked) });
          if (gate.right !== null) c.push({ x: 3.05, s: score(gate.right, gate.rightLocked) });
        }
        if (c.length === 0) return 0;
        c.sort((a, b) => b.s - a.s);
        return c[0].x;
      }

      function decide(snap, probe) {
        if (snap.recommendedDodgeX !== null && snap.recommendedDodgeX !== undefined) {
          return snap.recommendedDodgeX;
        }
        if (snap.state === 'BOSS_FIGHT') {
          if (typeof probe.bossWeakPointLaneX === 'number' && Number.isFinite(probe.bossWeakPointLaneX)) {
            return probe.bossWeakPointLaneX;
          }
          return 0;
        }
        if (snap.boardLayout === 'SPLIT_CAUSEWAY') {
          const leftX = probe.splitLaneCount === 2 ? -3.80 : -4.08;
          const hordeX = probe.splitLaneCount === 2 ? 2.32 : 0.0;
          const hordeDist =
            snap.splitClosestThreatZ !== null ? snap.squadZ - snap.splitClosestThreatZ : Infinity;
          const hasLeft = (probe.splitFrontLeftBarrelHp ?? 0) > 0;
          if (hasLeft && hordeDist > 12) return leftX;
          if (probe.activeBrutes && probe.activeBrutes.length > 0) return probe.activeBrutes[0].x;
          return hordeX;
        }
        const gate = probe.nextGateDebug;
        if (gate) {
          const dist = snap.squadZ - gate.z;
          if (dist >= -0.5 && dist <= 20) return pickGate(gate, snap.logicalSquad);
        }
        if (probe.activeBrutes && probe.activeBrutes.length > 0) {
          let nearest = probe.activeBrutes[0];
          let bestD = Math.abs(snap.squadZ - nearest.z);
          for (let i = 1; i < probe.activeBrutes.length; i++) {
            const d = Math.abs(snap.squadZ - probe.activeBrutes[i].z);
            if (d < bestD) {
              bestD = d;
              nearest = probe.activeBrutes[i];
            }
          }
          if (bestD <= 26) return nearest.x;
        }
        return 0;
      }

      const api = window.__BRIDGE_BLITZ__;
      const startSnap = api.getSnapshot();
      const startCoins = startSnap.coins;

      let elapsed = 0;
      let peakSquad = startSnap.logicalSquad;
      let bossSeconds = 0;
      let bossEntered = false;
      let bossStartHpPct = null;
      let slams = 0;
      let wasTelegraphing = false;
      let goliathStopTime = 0;

      // Observation history for reaction delay
      const history = [];
      let wobbleOffset = 0;
      let wobbleHold = 0;

      let snap = startSnap;
      let probe = api.getProbe();

      while (elapsed < maxSeconds && snap.state !== 'VICTORY' && snap.state !== 'DEFEAT') {
        const intended = typeof overrideTargetX === 'number' ? overrideTargetX : decide(snap, probe);
        history.push({ t: elapsed, x: intended });

        // Pick delayed observation from ~delaySec ago
        const targetTime = elapsed - delaySec;
        let chosenX = history[0].x;
        while (history.length > 1 && history[1].t <= targetTime) {
          history.shift();
          chosenX = history[0].x;
        }

        // Smooth periodic aim wobble of ~0.5m
        if (wobbleMeters > 0) {
          if (wobbleHold <= 0) {
            wobbleOffset = (rand() * 2 - 1) * wobbleMeters;
            wobbleHold = 0.3 + rand() * 0.4;
          }
          wobbleHold -= stepSec;
        } else {
          wobbleOffset = 0;
        }

        const cmdX =
          typeof overrideTargetX === 'number'
            ? overrideTargetX
            : Math.max(-5.4, Math.min(5.4, chosenX + wobbleOffset));

        const prevSnap = snap;
        snap = api.step(stepSec, cmdX, true);
        probe = api.getProbe();
        elapsed += stepSec;

        if (snap.logicalSquad > peakSquad) peakSquad = snap.logicalSquad;
        if (snap.marchHaltedByBrute) goliathStopTime += stepSec;

        if (snap.state === 'BOSS_FIGHT') {
          if (!bossEntered) {
            bossEntered = true;
            // Measure boss HP right at fight entry (last RUNNING tick before 0.1s step's BOSS_FIGHT ticks fire)
            const entryHp =
              prevSnap.state === 'RUNNING' && prevSnap.bossMaxHp === snap.bossMaxHp
                ? prevSnap.bossHp
                : snap.bossHp;
            bossStartHpPct =
              snap.bossMaxHp > 0 ? Number(((entryHp / snap.bossMaxHp) * 100).toFixed(2)) : 100;
          }
          bossSeconds += stepSec;
        }

        if (wasTelegraphing && !probe.bossIsTelegraphing && (snap.state === 'BOSS_FIGHT' || snap.state === 'DEFEAT')) {
          slams += 1;
        }
        wasTelegraphing = Boolean(probe.bossIsTelegraphing);
      }

      const rawSave = localStorage.getItem(saveKey);
      const endSave = rawSave ? JSON.parse(rawSave) : null;
      const endCoins = endSave ? endSave.coins : snap.coins;

      return {
        stage: startSnap.stage,
        difficulty: startSnap.difficulty,
        mode: startSnap.mode,
        result: snap.state === 'VICTORY' ? 'WIN' : snap.state === 'DEFEAT' ? 'LOSS' : 'TIMEOUT',
        seconds: Number(elapsed.toFixed(1)),
        progress: Number((snap.progress * 100).toFixed(1)),
        peakSquad,
        endSquad: snap.logicalSquad,
        bossSeconds: Number(bossSeconds.toFixed(1)),
        bossStartHpPct,
        slams,
        bossSalvosDodged: snap.bossSalvosDodgedThisRun,
        goliathStopTime: Number(goliathStopTime.toFixed(1)),
        coinsEarned: endCoins - startCoins,
        endCoins,
        endSave,
      };
    },
    {
      stepSec,
      delaySec,
      wobbleMeters,
      maxSeconds,
      seed: Math.floor(rng() * 1e9),
      overrideTargetX,
      saveKey: SAVE_STORAGE_KEY,
    }
  );

  return result;
}

function pad(str, width, right = false) {
  const s = String(str);
  return right ? s.padStart(width) : s.padEnd(width);
}

export function formatRunHeader() {
  const header = [
    pad('Run', 4, true),
    pad('Stg', 4, true),
    pad('Res', 5),
    pad('Sec', 6, true),
    pad('Prog%', 6, true),
    pad('Peak', 5, true),
    pad('BossS', 6, true),
    pad('BHP%', 6, true),
    pad('Slams', 5, true),
    pad('GolS', 5, true),
    pad('Coins', 7, true),
    pad('Upgrades(F/P/W/S)', 18),
  ].join(' | ');
  return `${header}\n${'-'.repeat(header.length)}`;
}

export function formatRunRow(r, idx) {
  const u = r.upgradesBefore ?? { fireRate: 0, bulletPower: 0, warChest: 0, startingSquad: 0 };
  const uStr = `${u.fireRate}/${u.bulletPower}/${u.warChest}/${u.startingSquad}`;
  return [
    pad(idx + 1, 4, true),
    pad(r.stage, 4, true),
    pad(r.result, 5),
    pad(r.seconds.toFixed(1), 6, true),
    pad(r.progress.toFixed(1), 6, true),
    pad(r.peakSquad, 5, true),
    pad(r.bossSeconds.toFixed(1), 6, true),
    pad(r.bossStartHpPct !== null ? r.bossStartHpPct.toFixed(0) : '-', 6, true),
    pad(r.slams, 5, true),
    pad(r.goliathStopTime.toFixed(1), 5, true),
    pad(r.coinsEarned, 7, true),
    pad(uStr, 18),
  ].join(' | ');
}

export function formatRunTable(runs) {
  return [formatRunHeader(), ...runs.map((r, idx) => formatRunRow(r, idx))].join('\n');
}

function parseArgs(argv) {
  const out = {
    seed: 42,
    stages: 10,
    maxRuns: 60,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--seed' && argv[i + 1]) out.seed = Number(argv[++i]);
    else if (arg === '--stages' && argv[i + 1]) out.stages = Number(argv[++i]);
    else if (arg === '--max-runs' && argv[i + 1]) out.maxRuns = Number(argv[++i]);
    else if (arg === '--json') out.json = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const server = await startPreviewServer(process.cwd());
  const browser = await launchBrowser({ headless: true });

  try {
    const { page } = await createBotPage(browser, {
      viewport: { width: 412, height: 915 },
      suppressRaf: true,
    });

    const consoleErrors = [];
    page.on('pageerror', (err) => consoleErrors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    let save = createFreshSave({
      selectedStage: 1,
      unlockedStage: 1,
      selectedMode: 'CAMPAIGN',
      difficulty: 'NORMAL',
    });

    const runs = [];
    let currentStage = 1;

    if (!args.json) {
      console.log(`Bridge Blitz Campaign Bot (seed=${args.seed}, stages=1..${args.stages})`);
      console.log(formatRunHeader());
    }

    for (let runIdx = 0; runIdx < args.maxRuns && currentStage <= args.stages; runIdx++) {
      save.selectedStage = currentStage;
      save.selectedMode = 'CAMPAIGN';
      save.difficulty = 'NORMAL';
      const upgradesBefore = { ...save.upgrades };

      const res = await runSingleBotRun(page, server.url, save, {
        seed: args.seed + runIdx * 101,
        humanize: true,
      });

      res.upgradesBefore = upgradesBefore;
      runs.push(res);

      if (!args.json) {
        console.log(formatRunRow(res, runIdx));
      }

      if (res.endSave) {
        save = res.endSave;
      } else {
        save.coins = res.endCoins;
      }

      if (res.result === 'WIN') {
        currentStage += 1;
        save.unlockedStage = Math.max(save.unlockedStage, Math.min(10, currentStage));
        save.selectedStage = Math.min(10, currentStage);
      }

      const bought = buyCheapestUpgrades(save);
      res.upgradesBoughtAfter = bought;
      res.upgradesAfter = { ...save.upgrades };
    }

    const totalCombatSec = runs.reduce((acc, r) => acc + r.seconds, 0);
    const clearedAll = currentStage > args.stages;

    if (args.json) {
      console.log(
        JSON.stringify(
          {
            seed: args.seed,
            clearedAll,
            totalRuns: runs.length,
            totalCombatSec: Number(totalCombatSec.toFixed(1)),
            consoleErrors,
            runs,
          },
          null,
          2
        )
      );
    } else {
      console.log('');
      console.log(
        `Summary: ${runs.length} runs, cleared=${clearedAll ? 'YES' : 'NO'} (reached stage ${Math.min(currentStage, args.stages)}), total combat=${totalCombatSec.toFixed(1)}s, consoleErrors=${consoleErrors.length}`
      );
      if (consoleErrors.length > 0) {
        console.error('Console errors:', consoleErrors);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
