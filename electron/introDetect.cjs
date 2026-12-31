/**
 * Intro detection for Skip Intro: finds the opening an episode shares with
 * the rest of its season (see introFingerprint.cjs), one job at a time in a
 * low-priority utility process. Results and fingerprints are cached, so each
 * episode is analysed once.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const fp = require('./introFingerprint.cjs');
const crypto = require('crypto');
const { app, utilityProcess } = require('electron');

/** How much of each episode's start is searched (intros after long cold opens included). */
const SEARCH_SECONDS = 720;
/** Other episodes compared with each one; agreement between them is required. */
const COMPARE_WITH = 4;
const RESULTS_VERSION = 1;
const WORKER_IDLE_MS = 60_000;

const mpvPath = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'mpv', 'mpv.exe')
    : path.join(__dirname, 'bin', 'mpv', 'mpv.exe');
const resultsFile = () => path.join(app.getPath('userData'), 'intro-results.json');
const printDir = () => path.join(app.getPath('userData'), 'intro-prints');

// --- results cache -----------------------------------------------------------------

let results = null;
function loadResults() {
  if (results) return results;
  try {
    const data = JSON.parse(fs.readFileSync(resultsFile(), 'utf8'));
    results = data?.version === RESULTS_VERSION && data.items ? data.items : {};
  } catch {
    results = {};
  }
  return results;
}
let saveTimer = null;
function saveResults() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = `${resultsFile()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: RESULTS_VERSION, items: results }));
      fs.renameSync(tmp, resultsFile());
    } catch (err) {
      console.warn('[intro] could not save results:', err.message);
    }
  }, 1000);
}

function fileKey(file) {
  try {
    const st = fs.statSync(file);
    return crypto
      .createHash('sha1')
      .update(`${file.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
      .digest('hex');
  } catch {
    return null;
  }
}

// --- worker -------------------------------------------------------------------------

let worker = null;
let idleTimer = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (worker) return worker;
  worker = utilityProcess.fork(path.join(__dirname, 'introWorker.cjs'), [], {
    serviceName: 'Kudflix intro detection',
    stdio: 'ignore',
  });
  worker.on('spawn', () => {
    try {
      os.setPriority(worker.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* not allowed: run at normal priority */
    }
  });
  worker.on('message', (msg) => {
    const p = pending.get(msg?.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error));
  });
  worker.on('exit', () => {
    worker = null;
    for (const p of pending.values()) p.reject(new Error('Intro detection stopped.'));
    pending.clear();
  });
  return worker;
}

function scheduleIdleStop() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (worker && pending.size === 0) worker.kill();
  }, WORKER_IDLE_MS);
}

function runWorker(job) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, type: 'analyze', mpvPath: mpvPath(), printDir: printDir(), seconds: SEARCH_SECONDS, ...job });
  });
}

// --- queue --------------------------------------------------------------------------

/** Episodes to compare with: the nearest ones in the season, both sides. */
function pickOthers(target, season) {
  const idx = season.findIndex((p) => p.toLowerCase() === target.toLowerCase());
  const others = [];
  for (let step = 1; others.length < COMPARE_WITH && step < season.length; step++) {
    for (const i of [idx + step, idx - step]) {
      if (i >= 0 && i < season.length && i !== idx && others.length < COMPARE_WITH) others.push(season[i]);
    }
  }
  return others.filter((p) => fs.existsSync(p));
}

const queue = []; // { target, season, waiters: [] }
let running = false;

function cachedResult(target, season) {
  const key = fileKey(target);
  if (!key) return { known: true, value: null };
  const hit = loadResults()[key];
  if (!hit) return { known: false };
  // A "no intro" from too few episodes is retried once more of the season is here.
  const possible = Math.min(COMPARE_WITH, Math.max(0, season.length - 1));
  if (!hit.intro && hit.compared < possible && hit.compared < 3) return { known: false };
  return { known: true, value: hit.intro ?? null };
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      let value = null;
      try {
        const cached = cachedResult(job.target, job.season);
        if (cached.known) {
          value = cached.value;
        } else {
          const others = pickOthers(job.target, job.season);
          const intro = others.length ? await runWorker({ target: job.target, others }) : null;
          const key = fileKey(job.target);
          if (key) {
            loadResults()[key] = {
              intro: intro ? { start: intro.start, end: intro.end } : null,
              compared: intro?.compared ?? others.length,
              at: Date.now(),
            };
            saveResults();
          }
          value = intro ? { start: intro.start, end: intro.end } : null;
        }
      } catch (err) {
        console.warn('[intro] analysis failed:', err.message);
        value = null;
      }
      for (const w of job.waiters) w(value);
    }
  } finally {
    running = false;
    scheduleIdleStop();
  }
}

function enqueue(target, season, { front = false } = {}) {
  const existing = queue.find((j) => j.target.toLowerCase() === target.toLowerCase());
  if (existing) {
    if (front) {
      queue.splice(queue.indexOf(existing), 1);
      queue.unshift(existing);
    }
    return new Promise((resolve) => existing.waiters.push(resolve));
  }
  return new Promise((resolve) => {
    const job = { target, season, waiters: [resolve] };
    if (front) queue.unshift(job);
    else queue.push(job);
    void pump();
  });
}

/**
 * The detected intro of an episode ({ start, end } in seconds) or null.
 * season: the episode paths of its season, in order. Also starts on the next
 * episode in the background, so its intro is ready when it plays.
 */
async function getIntro(target, season) {
  if (typeof target !== 'string' || !Array.isArray(season)) return null;
  const list = season.filter((p) => typeof p === 'string');
  if (list.length < 2 || !fs.existsSync(target)) return null;
  const cached = cachedResult(target, list);
  const idx = list.findIndex((p) => p.toLowerCase() === target.toLowerCase());
  const next = idx >= 0 ? list[idx + 1] : undefined;
  if (next && !cachedResult(next, list).known) void enqueue(next, list);
  if (cached.known) return cached.value;
  return enqueue(target, list, { front: true });
}

function stop() {
  if (worker) worker.kill();
}

/** Bytes used by stored results and fingerprints. */
function cacheSize() {
  let total = 0;
  try { total += fs.statSync(resultsFile()).size; } catch { /* none */ }
  try {
    for (const f of fs.readdirSync(printDir())) {
      try { total += fs.statSync(path.join(printDir(), f)).size; } catch { /* gone */ }
    }
  } catch { /* none */ }
  return total;
}

/** Drops results and fingerprints of files that aren't in `keepPaths` (or have changed). */
function prune(keepPaths) {
  const keepKeys = new Set();
  const keepPrints = new Set();
  for (const file of keepPaths) {
    const key = fileKey(file);
    if (!key) continue;
    keepKeys.add(key);
    try { keepPrints.add(fp.printFileName(file, SEARCH_SECONDS)); } catch { /* unreadable */ }
  }
  const items = loadResults();
  let changed = false;
  for (const key of Object.keys(items)) {
    if (!keepKeys.has(key)) { delete items[key]; changed = true; }
  }
  if (changed) saveResults();
  try {
    for (const f of fs.readdirSync(printDir())) {
      if (!keepPrints.has(f)) fs.rmSync(path.join(printDir(), f), { force: true });
    }
  } catch { /* none */ }
}

function clearAll() {
  results = {};
  try { fs.rmSync(resultsFile(), { force: true }); } catch { /* none */ }
  try { fs.rmSync(printDir(), { recursive: true, force: true }); } catch { /* none */ }
}

module.exports = { getIntro, stop, cacheSize, prune, clearAll };
