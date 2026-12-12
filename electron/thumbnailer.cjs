/**
 * Scrub-bar previews. A second, hidden mpv opens the playing file (no window,
 * no audio, software decoding at below-normal priority), seeks to keyframes
 * and saves small JPEG screenshots into a temp folder. Requests for the spot
 * under the cursor jump the queue; idle time fills in an even spread across
 * the file so quick sweeps already have something to show.
 */
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

const THUMB_WIDTH = 320;
/** Spread filled in the background. */
const PREFILL_COUNT = 60;
/** Wait after playback starts before background filling, so the real player opens first. */
const PREFILL_DELAY_MS = 4000;
const STEP_TIMEOUT_MS = 5000;

const SDR_FILTER = `scale=${THUMB_WIDTH}:-2`;
// HDR (PQ / HLG) frames look washed out as plain SDR JPEGs, so tone-map them.
const hdrFilter = (transfer) =>
  `lavfi=[scale=${THUMB_WIDTH}:-2,zscale=tin=${transfer}:min=bt2020nc:pin=bt2020:t=linear:npl=100,` +
  'format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p]';

function getMpvPath() {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'mpv', 'mpv.exe')
    : path.join(__dirname, 'bin', 'mpv', 'mpv.exe');
  return fs.existsSync(bundled) ? bundled : 'mpv';
}

const thumbsRoot = () => path.join(app.getPath('temp'), 'kudflix-thumbs');
const toFileUrl = (p) => `file:///${p.replace(/\\/g, '/')}`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let sessionCounter = 0;

class ThumbnailSession {
  constructor(filePath) {
    this.id = `${process.pid}-${Date.now()}-${++sessionCounter}`;
    this.file = filePath;
    this.dir = path.join(thumbsRoot(), this.id);
    this.pipe = `\\\\.\\pipe\\kudflix-thumbs-${this.id}`;
    this.closed = false;
    this.interval = 0;
    this.ready = new Map(); // bucket -> file path
    this.failed = new Set();
    this.wanted = null; // bucket the cursor is over
    this.prefill = [];
    this.busy = false;
    this.requestId = 0;
    this.pending = new Map();
    this.restartWaiters = [];
    this.buffer = '';
  }

  async open() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.proc = spawn(getMpvPath(), [
      '--no-config', '--pause', '--keep-open=always', '--idle=no',
      '--vo=null', '--ao=null', '--aid=no', '--sid=no',
      '--hr-seek=no', '--hwdec=no', '--vd-lavc-threads=2',
      `--vf=${SDR_FILTER}`,
      '--screenshot-format=jpg', '--screenshot-jpeg-quality=70',
      `--input-ipc-server=${this.pipe}`,
      '--', this.file,
    ], { windowsHide: true, stdio: 'ignore' });
    this.proc.on('exit', () => this.close());
    try {
      os.setPriority(this.proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // not fatal
    }

    this.socket = await this.connect();
    if (this.closed) return;
    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', () => this.close());

    // The paused file shows its first frame; after that duration and video params are known.
    const firstFrame = this.waitForRestart();
    const duration = await this.pollProperty('duration');
    await Promise.race([firstFrame, delay(3000)]);
    if (this.closed || !(duration > 0)) return this.close();
    // ~300 buckets across the file, between 2 s and 20 s apart.
    this.interval = Math.min(20, Math.max(2, duration / 300));
    this.lastBucket = Math.floor(duration / this.interval);

    const params = await this.command('get_property', 'video-params').catch(() => null);
    const gamma = params?.gamma;
    if (gamma === 'pq' || gamma === 'hlg') {
      await this.command('vf', 'set', hdrFilter(gamma === 'pq' ? 'smpte2084' : 'arib-std-b67')).catch(() => {});
    }

    this.prefill = spreadOrder(this.lastBucket, PREFILL_COUNT);
    setTimeout(() => this.pump(), PREFILL_DELAY_MS);
  }

  connect() {
    const deadline = Date.now() + 8000;
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (this.closed) return reject(new Error('closed'));
        const socket = net.connect(this.pipe, () => resolve(socket));
        socket.once('error', () => {
          socket.destroy();
          if (Date.now() > deadline) reject(new Error('thumbnailer did not start'));
          else setTimeout(attempt, 60);
        });
      };
      attempt();
    });
  }

  onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.event === 'playback-restart') {
        this.restartWaiters.splice(0).forEach((fn) => fn());
      } else if (msg.request_id && this.pending.has(msg.request_id)) {
        const { resolve, reject } = this.pending.get(msg.request_id);
        this.pending.delete(msg.request_id);
        if (msg.error === 'success') resolve(msg.data);
        else reject(new Error(msg.error));
      }
    }
  }

  command(...args) {
    if (this.closed || !this.socket) return Promise.reject(new Error('closed'));
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ command: args, request_id: id })}\n`);
    });
  }

  waitForRestart() {
    return new Promise((resolve) => this.restartWaiters.push(resolve));
  }

  async pollProperty(name) {
    for (let i = 0; i < 100 && !this.closed; i++) {
      const value = await this.command('get_property', name).catch(() => null);
      if (value) return value;
      await delay(50);
    }
    return null;
  }

  bucketOf(time) {
    return Math.max(0, Math.min(this.lastBucket, Math.round(time / this.interval)));
  }

  /** The exact preview if it's ready, otherwise the nearest ready one (and the exact one gets made next). */
  request(time) {
    if (!this.interval) return null;
    const bucket = this.bucketOf(time);
    const exact = this.ready.get(bucket);
    if (exact) return { url: toFileUrl(exact), time: bucket * this.interval, exact: true };
    if (!this.failed.has(bucket)) {
      this.wanted = bucket;
      this.pump();
    }
    let best = null;
    let bestDistance = Infinity;
    for (const [b, file] of this.ready) {
      const d = Math.abs(b - bucket);
      if (d < bestDistance) {
        bestDistance = d;
        best = { url: toFileUrl(file), time: b * this.interval, exact: false };
      }
    }
    return best;
  }

  nextBucket() {
    if (this.wanted != null) {
      const b = this.wanted;
      this.wanted = null;
      if (!this.ready.has(b) && !this.failed.has(b)) return b;
    }
    while (this.prefill.length) {
      const b = this.prefill.shift();
      if (!this.ready.has(b) && !this.failed.has(b)) return b;
    }
    return null;
  }

  async pump() {
    if (this.busy || this.closed || !this.interval) return;
    this.busy = true;
    try {
      let bucket;
      while (!this.closed && (bucket = this.nextBucket()) != null) {
        await this.capture(bucket);
      }
    } finally {
      this.busy = false;
    }
  }

  async capture(bucket) {
    const file = path.join(this.dir, `${bucket}.jpg`);
    try {
      fs.mkdirSync(this.dir, { recursive: true }); // in case temp cleanup removed it
      const restarted = this.waitForRestart();
      await this.command('seek', bucket * this.interval, 'absolute+keyframes');
      await Promise.race([restarted, delay(STEP_TIMEOUT_MS).then(() => { throw new Error('seek timeout'); })]);
      await Promise.race([
        this.command('screenshot-to-file', file, 'video'),
        delay(STEP_TIMEOUT_MS).then(() => { throw new Error('screenshot timeout'); }),
      ]);
      if (fs.existsSync(file)) this.ready.set(bucket, file);
      else this.failed.add(bucket);
    } catch {
      this.failed.add(bucket);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending.forEach(({ reject }) => reject(new Error('closed')));
    this.pending.clear();
    this.restartWaiters.splice(0).forEach((fn) => fn());
    try { this.socket?.destroy(); } catch { /* ignore */ }
    try { this.proc?.kill(); } catch { /* ignore */ }
    const dir = this.dir;
    // mpv may still hold the last file for a moment.
    setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => {}), 1000);
  }
}

/** `count` buckets spread over 0..last, ordered coarse-to-fine (halves, then quarters...). */
function spreadOrder(last, count) {
  const n = Math.min(count, last + 1);
  const points = Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * last));
  const order = [];
  const seen = new Set();
  for (let step = n; step >= 1; step = Math.floor(step / 2)) {
    for (let i = Math.floor(step / 2); i < n; i += step) {
      if (!seen.has(i)) {
        seen.add(i);
        order.push(points[i]);
      }
    }
    if (step === 1) break;
  }
  for (let i = 0; i < n; i++) if (!seen.has(i)) order.push(points[i]);
  return order;
}

class Thumbnailer {
  constructor() {
    this.session = null;
    // Leftovers from a crash or a previous run. Synchronous: an async delete
    // would land after the first session has made its folder and wipe it.
    try {
      fs.rmSync(thumbsRoot(), { recursive: true, force: true });
    } catch {
      // in use; harmless
    }
  }

  start(filePath) {
    this.stop();
    if (!filePath || typeof filePath !== 'string' || /^https?:\/\//i.test(filePath) || !fs.existsSync(filePath)) return;
    const session = new ThumbnailSession(filePath);
    this.session = session;
    session.open().catch(() => session.close());
  }

  request(time) {
    const s = this.session;
    if (!s || s.closed || !Number.isFinite(time)) return null;
    return s.request(time);
  }

  stop() {
    this.session?.close();
    this.session = null;
  }
}

module.exports = { Thumbnailer };
