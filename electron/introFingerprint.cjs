/**
 * Audio fingerprints and intro matching (no Electron imports, so it can be tested on its own).
 *
 * A fingerprint is one 32-bit hash per ~0.124 s of audio (8 per second), using
 * the Haitsma-Kalker method: each bit says whether the energy difference
 * between two neighbouring frequency bands rose or fell since the last frame.
 * The same intro audio gives nearly the same bits in every episode, even after
 * re-encoding; unrelated audio differs in about half the bits.
 */
const { spawn } = require('child_process');

const SAMPLE_RATE = 11025;
const FRAME = 4096; // ~0.37 s analysis window
const HOP = 1365; // ~0.124 s between hashes
const FPS = SAMPLE_RATE / HOP;
const BANDS = 33; // 33 bands -> 32 band differences -> 32 bits
const MIN_HZ = 300;
const MAX_HZ = 3000;

/** Decodes audio from `start` for `seconds` to mono 16-bit PCM with mpv. */
function extractPcm(mpvPath, file, start, seconds, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      '--no-config',
      '--really-quiet',
      '--vid=no',
      '--sid=no',
      '--audio-display=no',
      `--start=${Math.max(0, start)}`,
      `--length=${seconds}`,
      '--audio-channels=mono',
      `--audio-samplerate=${SAMPLE_RATE}`,
      '--of=s16le',
      '--oac=pcm_s16le',
      '--o=-',
      file,
    ];
    const child = spawn(mpvPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      require('os').setPriority(child.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* keep normal priority */
    }
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (c) => {
      chunks.push(c);
      size += c.length;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks, size);
      const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
      resolve(samples);
    });
  });
}

// --- FFT (radix-2, in place) ---------------------------------------------------

function makeFft(n) {
  const levels = Math.log2(n);
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j;
          const b = a + half;
          const tre = re[b] * cos[k] + im[b] * sin[k];
          const tim = -re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tre;
          im[b] = im[a] - tim;
          re[a] += tre;
          im[a] += tim;
        }
      }
    }
  };
}

const fft = makeFft(FRAME);
const window = new Float64Array(FRAME).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
const bandEdges = (() => {
  const edges = [];
  for (let b = 0; b <= BANDS; b++) {
    const hz = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, b / BANDS);
    edges.push(Math.round((hz / SAMPLE_RATE) * FRAME));
  }
  return edges;
})();

/**
 * PCM -> { hashes: Uint32Array, silent: Uint8Array } (one entry per hop).
 * Silent frames are flagged: digital silence hashes identically everywhere
 * and must never count as a match.
 */
function fingerprint(samples) {
  const count = samples.length >= FRAME ? Math.floor((samples.length - FRAME) / HOP) + 1 : 0;
  const hashes = new Uint32Array(count);
  const silent = new Uint8Array(count);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  let prev = null;
  const energy = new Float64Array(BANDS);
  for (let f = 0; f < count; f++) {
    const off = f * HOP;
    let power = 0;
    for (let i = 0; i < FRAME; i++) {
      const s = samples[off + i] / 32768;
      power += s * s;
      re[i] = s * window[i];
      im[i] = 0;
    }
    // About -60 dBFS: treat as silence.
    silent[f] = power / FRAME < 1e-6 ? 1 : 0;
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let e = 0;
      for (let k = bandEdges[b]; k < bandEdges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k];
      energy[b] = e;
    }
    let hash = 0;
    if (prev) {
      for (let b = 0; b < BANDS - 1; b++) {
        const d = energy[b] - energy[b + 1] - (prev[b] - prev[b + 1]);
        if (d > 0) hash |= 1 << b;
      }
    }
    hashes[f] = hash >>> 0;
    if (!prev) prev = new Float64Array(BANDS);
    prev.set(energy);
  }
  if (count) silent[0] = 1; // first hash has no previous frame
  return { hashes, silent };
}

const POP16 = new Uint8Array(65536);
for (let i = 1; i < 65536; i++) POP16[i] = (i & 1) + POP16[i >> 1];
const popcount = (x) => POP16[x & 0xffff] + POP16[x >>> 16];

// Matching thresholds. Unrelated audio averages ~16 differing bits of 32.
const SMOOTH = 8; // frames (~1 s) averaged before deciding
const MATCH_ERR = 10; // average differing bits for "same audio"
const MAX_GAP = Math.round(2.5 * FPS); // short drop-outs inside a match are bridged
const MIN_RUN = Math.round(12 * FPS);

/**
 * Longest stretch of shared audio between two fingerprints, at any alignment.
 * Returns { aStart, aEnd, bStart, bEnd, err } in seconds, or null.
 */
function longestSharedRun(a, b) {
  const na = a.hashes.length;
  const nb = b.hashes.length;
  if (na < MIN_RUN || nb < MIN_RUN) return null;
  let best = null;
  const errs = new Float32Array(Math.min(na, nb));
  for (let d = -(na - MIN_RUN); d <= nb - MIN_RUN; d++) {
    // Align a[i] with b[i + d].
    const i0 = Math.max(0, -d);
    const i1 = Math.min(na, nb - d);
    const len = i1 - i0;
    if (len < MIN_RUN) continue;
    for (let k = 0; k < len; k++) {
      const i = i0 + k;
      const j = i + d;
      errs[k] = a.silent[i] || b.silent[j] ? 16 : popcount(a.hashes[i] ^ b.hashes[j]);
    }
    // Cheap pre-check: a real match has a dense block of low errors.
    let lows = 0;
    for (let k = 0; k < len; k++) if (errs[k] <= MATCH_ERR) lows++;
    if (lows < MIN_RUN * 0.5) continue;

    let runStart = -1;
    let lastGood = -1;
    let sum = 0;
    const flush = (endK) => {
      if (runStart < 0) return;
      const length = endK - runStart + 1;
      if (length >= MIN_RUN && (!best || length > best.length)) {
        let total = 0;
        for (let k = runStart; k <= endK; k++) total += errs[k];
        best = { d, start: i0 + runStart, length, err: total / length };
      }
    };
    for (let k = 0; k < len; k++) {
      sum += errs[k];
      if (k >= SMOOTH) sum -= errs[k - SMOOTH];
      const avg = sum / Math.min(k + 1, SMOOTH);
      if (avg <= MATCH_ERR) {
        if (runStart < 0 || k - lastGood > MAX_GAP) {
          flush(lastGood);
          runStart = Math.max(0, k - SMOOTH + 1);
        }
        lastGood = k;
      }
    }
    flush(lastGood);
  }
  if (!best) return null;
  return {
    aStart: best.start / FPS,
    aEnd: (best.start + best.length) / FPS,
    bStart: (best.start + best.d) / FPS,
    bEnd: (best.start + best.d + best.length) / FPS,
    err: best.err,
  };
}

const MIN_INTRO = 15;
const MAX_INTRO = 200;

/**
 * Finds the intro of `target` from its matches with other episodes of the
 * season. Every comparison votes for a range; ranges that agree (within a few
 * seconds) are grouped, and the intro must be backed by enough episodes. A
 * clip shared by only two episodes (a recap) doesn't win.
 *
 * Returns { start, end, support, compared } or null.
 */
function chooseIntro(candidates, compared) {
  const usable = candidates.filter((c) => c && c.end - c.start >= MIN_INTRO && c.end - c.start <= MAX_INTRO);
  if (!usable.length) return null;
  // Group ranges that mostly overlap (the same intro, with edges a few seconds apart).
  const overlap = (x, y) => {
    const inter = Math.min(x.end, y.end) - Math.max(x.start, y.start);
    const union = Math.max(x.end, y.end) - Math.min(x.start, y.start);
    return union > 0 ? inter / union : 0;
  };
  const groups = [];
  for (const c of usable) {
    const g = groups.find((x) => x.items.every((it) => overlap(it, c) >= 0.75));
    if (g) g.items.push(c);
    else groups.push({ items: [c] });
  }
  for (const g of groups) {
    g.start = Math.min(...g.items.map((c) => c.start));
    g.end = Math.max(...g.items.map((c) => c.end));
  }
  groups.sort((x, y) => y.items.length - x.items.length || y.end - y.start - (x.end - x.start));
  const top = groups[0];
  const support = top.items.length;
  // With 3+ other episodes, at least two must agree; with one, the match must be clean.
  const needed = compared >= 3 ? 2 : 1;
  if (support < needed) return null;
  if (compared < 3 && top.items[0].err > MATCH_ERR - 2) return null;
  const med = (arr) => {
    const s = [...arr].sort((p, q) => p - q);
    return s[Math.floor(s.length / 2)];
  };
  return {
    start: med(top.items.map((c) => c.start)),
    end: med(top.items.map((c) => c.end)),
    support,
    compared,
  };
}

const PRINT_VERSION = 1;

/** Name of a file's stored fingerprint (changes when the file does). */
function printFileName(file, seconds) {
  const st = require('fs').statSync(file);
  const key = require('crypto')
    .createHash('sha1')
    .update(`${PRINT_VERSION}|${seconds}|${file.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
    .digest('hex');
  return `${key}.bin`;
}

module.exports = { extractPcm, fingerprint, longestSharedRun, chooseIntro, printFileName, FPS, SAMPLE_RATE };
