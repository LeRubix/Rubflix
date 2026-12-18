/**
 * Utility process for intro detection: decodes audio with mpv, fingerprints
 * it and compares episodes, off the main process so playback never stutters.
 *
 * Message in:  { id, type: 'analyze', mpvPath, target, others: string[], printDir, seconds }
 * Message out: { id, ok: true, result: { start, end, support, compared } | null } or { id, ok: false, error }
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fp = require('./introFingerprint.cjs');

const PRINT_VERSION = 1;

function printFile(printDir, file, seconds) {
  const st = fs.statSync(file);
  const key = crypto
    .createHash('sha1')
    .update(`${PRINT_VERSION}|${seconds}|${file.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
    .digest('hex');
  return path.join(printDir, `${key}.bin`);
}

/** Fingerprint of a file's opening, from disk when already made. */
async function loadPrint(mpvPath, file, printDir, seconds) {
  const cacheFile = printFile(printDir, file, seconds);
  try {
    const buf = fs.readFileSync(cacheFile);
    const n = buf.readUInt32LE(0);
    const hashes = new Uint32Array(n);
    for (let i = 0; i < n; i++) hashes[i] = buf.readUInt32LE(4 + i * 4);
    const silent = new Uint8Array(buf.subarray(4 + n * 4, 4 + n * 5));
    if (silent.length === n) return { hashes, silent };
  } catch {
    /* not cached yet */
  }
  const pcm = await fp.extractPcm(mpvPath, file, 0, seconds);
  const print = fp.fingerprint(pcm);
  const n = print.hashes.length;
  const out = Buffer.alloc(4 + n * 5);
  out.writeUInt32LE(n, 0);
  for (let i = 0; i < n; i++) out.writeUInt32LE(print.hashes[i], 4 + i * 4);
  Buffer.from(print.silent.buffer, print.silent.byteOffset, n).copy(out, 4 + n * 4);
  fs.mkdirSync(printDir, { recursive: true });
  fs.writeFileSync(cacheFile, out);
  return print;
}

async function analyze({ mpvPath, target, others, printDir, seconds }) {
  const targetPrint = await loadPrint(mpvPath, target, printDir, seconds);
  // A file with almost no audio can't be matched.
  if (targetPrint.hashes.length < fp.FPS * 20) return null;
  const candidates = [];
  let compared = 0;
  for (const other of others) {
    let print;
    try {
      print = await loadPrint(mpvPath, other, printDir, seconds);
    } catch {
      continue; // unreadable file: skip it
    }
    compared++;
    const run = fp.longestSharedRun(targetPrint, print);
    candidates.push(run && { start: run.aStart, end: run.aEnd, err: run.err });
  }
  if (compared === 0) return null;
  return fp.chooseIntro(candidates, compared);
}

process.parentPort.on('message', async (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'analyze') return;
  try {
    const result = await analyze(msg);
    process.parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    process.parentPort.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) });
  }
});
