/**
 * Everything Kudflix does on the local network: the phone remote, and syncing with /
 * streaming from other PCs. Off until the user turns it on.
 *
 * - One HTTPS (TLS 1.3) server with this PC's own certificate. Connections from
 *   outside private address ranges are dropped before the handshake.
 * - Phones pair with a one-time code in a QR code and can only use /api. PCs pair by
 *   comparing a 6-digit code on both screens and can only use /peer. Each device has
 *   its own 256-bit token; only its hash is kept here.
 * - PCs pin each other's certificate, so a device in between can't read or alter anything.
 * - Files are addressed by opaque ids of things in the published library, never by path.
 * - mpv plays another PC's files through a proxy on 127.0.0.1, so it never sees tokens.
 *
 * No Electron in here: main.cjs passes in what it needs (see `hooks`).
 */
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream');
const { createCertificate, toPem, HOSTNAME } = require('./cert.cjs');

const DEFAULT_PORT = 47820;
const DISCOVERY_PORT = 47819;
const PHONE_CODE_MS = 5 * 60 * 1000;
const PAIRING_MS = 5 * 60 * 1000;
const SMALL_BODY = 16 * 1024;
const SYNC_BODY = 64 * 1024 * 1024;
const PEER_PATH = /^kudflix-peer:\/\/([\w-]+)\/([\w-]+)\//;
const VIDEO = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.m4v']);
const SUBTITLES = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub']);
const REMOTE_DIR = path.join(__dirname, '..', 'remote');
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/remote.js': ['remote.js', 'text/javascript; charset=utf-8'],
  '/remote.css': ['remote.css', 'text/css; charset=utf-8'],
};

const sha256 = (v) => crypto.createHash('sha256').update(v).digest();
const secret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const cleanName = (v, fallback) => (typeof v === 'string' ? v.replace(/[\p{C}]/gu, '').trim().slice(0, 40) : '') || fallback;
const safeDecode = (v) => {
  try { return decodeURIComponent(v); } catch { return v; }
};
const isId = (v) => typeof v === 'string' && /^[\w-]{8,64}$/.test(v);

/** Loopback, RFC 1918 and link-local addresses only. */
function isPrivateAddress(address) {
  const m = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/.exec(address || '');
  if (!m) return address === '::1';
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

/** The six digits both PCs show: they only match when each saw the other's real certificate. */
function pairingCode(hostCert, clientCert, clientNonce, hostNonce) {
  const h = sha256(Buffer.concat([sha256(hostCert), sha256(clientCert), sha256(clientNonce), sha256(hostNonce)]));
  return String(h.readUIntBE(0, 6) % 1_000_000).padStart(6, '0');
}

/** "bytes=5-9" against a file size: { start, end }, null for the whole file, or 'bad'. */
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return 'bad';
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'bad' : { start, end };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * hooks: {
 *   dir                      where network.json lives
 *   seal(text), unseal(text) OS encryption for keys and tokens (null when it fails)
 *   changed()                status() has something new
 *   ask(kind, payload)       -> Promise, answered by the library UI ('art' | 'sync')
 *   tempDir                  for subtitle files fetched from another PC
 *   command(action, value)   a player command from a phone
 *   play(path)               -> Promise: start a title from a phone; false when no profile is open
 *   playerState()            what phones show
 *   subtitles(path)          external subtitle files next to a video
 *   nudge(peerId)            another PC asks us to start a sync
 *   streaming(active)        another PC is playing from here
 * }
 */
function createNetwork(hooks, { discoveryPort = DISCOVERY_PORT } = {}) {
  const file = path.join(hooks.dir, 'network.json');
  let config = load();
  let server = null;
  let discovery = null;
  let proxy = null;
  let error = null;
  let helloTimer = null;

  /** Library as published by the UI. */
  let phoneLibrary = { json: Buffer.from('{"items":[],"resume":[]}'), etag: '"0"' };
  let peerLibrary = { json: Buffer.from('[]'), rev: null }; // rev: null until the library has loaded
  let playable = new Map(); // id -> path (phones: films, shows, episodes)
  let shared = new Map(); // id -> path (PCs: video files)
  let artPaths = new Map(); // id -> path

  let phoneCode = null; // { code, expires }
  let pairingUntil = 0;
  let pending = null; // a PC pairing in progress
  const online = new Map(); // peerId -> { rev, share, sync }
  const agents = new Map();
  const streams = new Set(); // phone event streams: { res, phoneId }
  const failures = new Map(); // address -> { count, since }
  let mediaStreams = 0;

  // --- storage ---------------------------------------------------------------------
  function load() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      const key = hooks.unseal(saved.key);
      const idKey = hooks.unseal(saved.idKey);
      if (key && idKey && saved.cert && isId(saved.id)) {
        const peers = (saved.peers || []).map((p) => ({ ...p, token: hooks.unseal(p.token) })).filter((p) => p.token);
        return { ...saved, key, idKey, peers, phones: saved.phones || [] };
      }
    } catch {
      // first run, or copied from another PC: start afresh
    }
    return {
      id: secret(12), name: cleanName(os.hostname(), 'This PC'), enabled: false, port: DEFAULT_PORT,
      idKey: secret(), ...createCertificate(), phones: [], peers: [],
    };
  }

  function save() {
    const sealed = (v) => {
      const out = hooks.seal(v);
      if (!out) throw new Error("Windows can't store keys securely for this account, so network features stay off.");
      return out;
    };
    const data = {
      ...config,
      key: sealed(config.key),
      idKey: sealed(config.idKey),
      peers: config.peers.map((p) => ({ ...p, token: sealed(p.token) })),
    };
    fs.mkdirSync(hooks.dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  const saveAndTell = () => {
    save();
    hooks.changed();
  };

  const itemId = (p) => crypto.createHmac('sha256', config.idKey).update(p).digest('base64url').slice(0, 22);
  const ownCertDer = () => new crypto.X509Certificate(config.cert).raw;

  // --- requests --------------------------------------------------------------------
  function tooManyFailures(address) {
    const f = failures.get(address);
    if (!f) return false;
    if (Date.now() - f.since > 10 * 60 * 1000) {
      failures.delete(address);
      return false;
    }
    return f.count >= 20;
  }
  function noteFailure(address) {
    if (failures.size > 500) failures.clear();
    const f = failures.get(address) ?? { count: 0, since: Date.now() };
    f.count += 1;
    failures.set(address, f);
  }

  /** The paired device a token belongs to. Tokens look like "<device id>.<secret>". */
  function authenticate(token, devices, req) {
    const [id, value] = String(token || '').split('.');
    const device = devices.find((d) => d.id === id);
    if (device && value && crypto.timingSafeEqual(sha256(value), Buffer.from(device.hash, 'base64'))) return device;
    noteFailure(req.socket.remoteAddress);
    throw new HttpError(401, 'Not paired');
  }
  const phoneOf = (req) =>
    authenticate(/(?:^|;\s*)kudflix=([^;]+)/.exec(req.headers.cookie || '')?.[1], config.phones, req);
  const peerOf = (req) => authenticate(/^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1], config.peers, req);

  async function readJson(req, limit = SMALL_BODY) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON only');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, 'Too large');
      chunks.push(chunk);
    }
    let body = Buffer.concat(chunks);
    try {
      if (req.headers['content-encoding'] === 'gzip') body = await gunzip(body, limit);
      const data = JSON.parse(body.toString('utf8'));
      if (data && typeof data === 'object') return data;
    } catch {
      // fall through
    }
    throw new HttpError(400, 'Bad request');
  }
  const gunzip = (buf, limit) =>
    new Promise((resolve, reject) => zlib.gunzip(buf, { maxOutputLength: limit }, (e, out) => (e ? reject(e) : resolve(out))));
  const gzip = (buf) => new Promise((resolve, reject) => zlib.gzip(buf, { level: 5 }, (e, out) => (e ? reject(e) : resolve(out))));

  function sendJson(res, value, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const address = req.socket.remoteAddress;
    if (tooManyFailures(address)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
    const { pathname } = new URL(req.url, 'https://kudflix');
    const post = req.method === 'POST';
    if (!post && req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed');
    // Browsers always say where a POST came from; only our own page may send one.
    if (post && req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) throw new HttpError(403, 'Not allowed');

    if (!post && Object.hasOwn(PAGES, pathname)) {
      const [name, type] = PAGES[pathname];
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
          "img-src 'self' data: https://image.tmdb.org https://s4.anilist.co; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      res.writeHead(200, { 'Content-Type': type });
      return res.end(await fs.promises.readFile(path.join(REMOTE_DIR, name)));
    }
    if (post && pathname === '/pair') return pairPhone(req, res);
    if (pathname.startsWith('/api/')) return handlePhone(req, res, post, pathname.slice(5), phoneOf(req));
    if (post && pathname.startsWith('/pair-pc/')) return handlePcPairing(req, res, pathname.slice(9));
    if (pathname.startsWith('/peer/')) return handlePeer(req, res, post, pathname.slice(6).split('/'), peerOf(req));
    throw new HttpError(404, 'Not found');
  }

  function onRequest(req, res) {
    handle(req, res).catch((err) => {
      if (!(err instanceof HttpError)) console.error('[network]', err);
      if (res.headersSent) return res.destroy();
      // A body we refused to read would otherwise be taken for the next request.
      if (!req.complete) res.setHeader('Connection', 'close');
      sendJson(res, { error: err instanceof HttpError ? err.message : 'Something went wrong' }, err.status || 500);
    });
  }

  // --- phones ----------------------------------------------------------------------
  async function pairPhone(req, res) {
    const { code, name } = await readJson(req);
    const valid = phoneCode && Date.now() < phoneCode.expires && typeof code === 'string' &&
      crypto.timingSafeEqual(sha256(code), sha256(phoneCode.code));
    if (!valid) {
      noteFailure(req.socket.remoteAddress);
      throw new HttpError(403, 'This code has expired. Show a new one on your PC.');
    }
    phoneCode = null;
    const token = secret();
    const phone = { id: secret(9), name: cleanName(name, 'Phone'), hash: sha256(token).toString('base64'), added: Date.now() };
    config.phones.push(phone);
    saveAndTell();
    // Browsers cap cookies at 400 days; it's renewed on each visit.
    setPhoneCookie(res, `${phone.id}.${token}`);
    sendJson(res, { ok: true });
  }
  const setPhoneCookie = (res, value) =>
    res.setHeader('Set-Cookie', `kudflix=${value}; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Strict`);

  async function handlePhone(req, res, post, route, phone) {
    if (post && route === 'command') {
      const { action, value } = await readJson(req);
      await hooks.command(action, value);
      return sendJson(res, { ok: true });
    }
    if (post && route === 'play') {
      const { id } = await readJson(req);
      const target = playable.get(id);
      if (!target) throw new HttpError(404, 'That title is no longer in the library.');
      if (!(await hooks.play(target))) throw new HttpError(409, 'Choose a profile on your PC first.');
      return sendJson(res, { ok: true });
    }
    if (post) throw new HttpError(404, 'Not found');
    if (route === 'events') return openEvents(req, res, phone);
    if (route === 'library') {
      res.setHeader('ETag', phoneLibrary.etag);
      res.setHeader('Cache-Control', 'private, no-cache');
      if (req.headers['if-none-match'] === phoneLibrary.etag) return res.writeHead(304).end();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      return res.end(await gzip(phoneLibrary.json));
    }
    if (route.startsWith('art/')) return sendArt(res, route.slice(4), 'poster');
    throw new HttpError(404, 'Not found');
  }

  function openEvents(req, res, phone) {
    const mine = [...streams].filter((s) => s.phoneId === phone.id);
    if (mine.length >= 3) mine[0].res.destroy();
    phone.seen = Date.now();
    setPhoneCookie(res, /(?:^|;\s*)kudflix=([^;]+)/.exec(req.headers.cookie)[1]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const stream = { res, phoneId: phone.id };
    streams.add(stream);
    res.on('close', () => {
      streams.delete(stream);
      hooks.changed();
    });
    res.write(`data: ${JSON.stringify(hooks.playerState())}\n\n`);
    hooks.changed();
  }

  let lastSent = { at: 0, key: '' };
  let sendTimer = null;
  /** Tells phones about the player: changes at once, the position once a second. */
  function playerChanged() {
    if (streams.size === 0) return;
    const { time, ...rest } = hooks.playerState();
    const key = JSON.stringify(rest);
    const wait = key === lastSent.key ? 1000 - (Date.now() - lastSent.at) : 0;
    if (wait > 0) {
      sendTimer ??= setTimeout(() => {
        sendTimer = null;
        playerChanged();
      }, wait);
      return;
    }
    lastSent = { at: Date.now(), key };
    const message = `data: ${JSON.stringify({ ...rest, time })}\n\n`;
    // A phone that stopped reading (locked, out of range) isn't queued up for.
    for (const s of streams) if (s.res.writableLength < 64 * 1024) s.res.write(message);
  }

  async function sendArt(res, id, want) {
    const target = artPaths.get(id);
    const art = target && (await hooks.ask('art', { path: target, want }).catch(() => null));
    let image = null;
    let type = 'image/webp';
    const data = /^data:(image\/(?:webp|jpeg|png|gif));base64,(.+)$/.exec(art || '');
    if (data) {
      type = data[1];
      image = Buffer.from(data[2], 'base64');
    } else if (/^file:\/\/\//.test(art || '')) {
      let local = art.slice(8);
      // Some of the app's file URLs are escaped and some aren't.
      if (!fs.existsSync(local)) local = safeDecode(local);
      const kind = { '.webp': 'webp', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png' }[path.extname(local).toLowerCase()];
      if (kind) {
        type = `image/${kind}`;
        image = await fs.promises.readFile(local).catch(() => null);
      }
    }
    if (!image) throw new HttpError(404, 'No image');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': image.length });
    res.end(image);
  }

  // --- pairing PCs: compare a code on both screens ------------------------------------
  const pairingOpen = () => Date.now() < pairingUntil;
  const endPairing = (result) => {
    pending = result ? { done: result } : null;
    hooks.changed();
  };

  /** The PC being paired with (the "host" side). */
  async function handlePcPairing(req, res, step) {
    const body = await readJson(req);
    if (!pairingOpen()) throw new HttpError(403, 'That PC isn’t ready to pair.');
    if (step === 'start') {
      if (pending && !pending.done && Date.now() - pending.started < 2 * 60 * 1000) throw new HttpError(409, 'That PC is already pairing.');
      let clientCert;
      try {
        clientCert = new crypto.X509Certificate(String(body.cert)).raw;
      } catch {
        throw new HttpError(400, 'Bad request');
      }
      if (!isId(body.id) || body.id === config.id || !/^[\w-]{43}$/.test(body.commit) || !Number.isInteger(body.port) || body.port < 1 || body.port > 65535) {
        throw new HttpError(400, 'Bad request');
      }
      pending = {
        role: 'host', sid: secret(), started: Date.now(), commit: body.commit, nonce: secret(), clientCert,
        peer: { id: body.id, name: cleanName(body.name, 'Another PC'), cert: toPem(clientCert), port: body.port, host: req.socket.remoteAddress.replace('::ffff:', '') },
      };
      return sendJson(res, { sid: pending.sid, nonce: pending.nonce, id: config.id, name: config.name });
    }
    const p = pending;
    if (!p || p.role !== 'host' || p.sid !== body.sid) throw new HttpError(410, 'Pairing was cancelled.');
    if (step === 'reveal') {
      if (p.code || typeof body.nonce !== 'string' || sha256(body.nonce).toString('base64url') !== p.commit) {
        endPairing();
        throw new HttpError(400, 'Bad request');
      }
      p.code = pairingCode(ownCertDer(), p.clientCert, body.nonce, p.nonce);
      hooks.changed();
      return sendJson(res, { ok: true });
    }
    if (step === 'cancel') {
      endPairing();
      return sendJson(res, { ok: true });
    }
    if (step === 'finish' && p.code && /^[\w-]{43}$/.test(body.token)) {
      if (!p.confirmed) return sendJson(res, { waiting: true }, 202);
      const token = addPeer(p.peer, body.token);
      endPairing({ ok: true, name: p.peer.name });
      return sendJson(res, { token });
    }
    throw new HttpError(400, 'Bad request');
  }

  /** Remembers a PC; returns the token it will use with us. */
  function addPeer(peer, theirToken) {
    dropAgent(peer.id);
    const token = secret();
    config.peers = [
      ...config.peers.filter((p) => p.id !== peer.id),
      { ...peer, token: theirToken, hash: sha256(token).toString('base64'), sync: true, share: true, show: true },
    ];
    saveAndTell();
    setTimeout(() => void checkPeers(), 1500);
    return token;
  }

  /** The PC that started pairing (the "client" side). */
  async function pairWith({ host, port }) {
    if (!isPrivateAddress(host)) throw new Error('That address isn’t on your network.');
    let hostCert = null;
    // The certificate isn't trusted yet, only remembered: every step must see the same
    // one, and the code shown to the user proves whose it is.
    const call = (step, body) =>
      new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const req = https.request({
          host, port, method: 'POST', path: `/pair-pc/${step}`, rejectUnauthorized: false, agent: false, timeout: 8000,
          minVersion: 'TLSv1.3', headers: { 'Content-Type': 'application/json' },
        });
        req.on('socket', (socket) => socket.once('secureConnect', () => {
          const raw = socket.getPeerCertificate()?.raw;
          if (!raw || (hostCert && !raw.equals(hostCert))) return req.destroy(new Error('The other PC changed during pairing.'));
          hostCert = raw;
          req.end(data);
        }));
        req.on('timeout', () => req.destroy(new Error('The other PC didn’t answer.')));
        req.on('error', reject);
        req.on('response', async (r) => {
          try {
            const chunks = [];
            for await (const c of r) chunks.push(c);
            const out = JSON.parse(Buffer.concat(chunks).toString() || '{}');
            if (r.statusCode >= 400) reject(new Error(out.error || 'Pairing failed.'));
            else resolve(out);
          } catch (err) {
            reject(err);
          }
        });
      });
    const nonce = secret();
    const started = await call('start', {
      id: config.id, name: config.name, port: config.port, cert: config.cert, commit: sha256(nonce).toString('base64url'),
    });
    if (!isId(started.id) || typeof started.nonce !== 'string' || started.id === config.id) throw new Error('Pairing failed.');
    await call('reveal', { sid: started.sid, nonce });
    pending = {
      role: 'client', sid: started.sid, started: Date.now(), call,
      code: pairingCode(hostCert, ownCertDer(), nonce, started.nonce),
      peer: { id: started.id, name: cleanName(started.name, 'Another PC'), cert: toPem(hostCert), host, port },
    };
    hooks.changed();
  }

  /** The user compared the codes on this PC. */
  async function confirmPairing(matches) {
    const p = pending;
    if (!p?.code) return;
    if (!matches) {
      endPairing();
      if (p.role === 'client') await p.call('cancel', { sid: p.sid }).catch(() => {});
      return;
    }
    p.confirmed = true;
    hooks.changed();
    if (p.role !== 'client') return; // the other PC collects its token when it's confirmed too
    const mine = secret();
    try {
      while (pending === p && Date.now() - p.started < 3 * 60 * 1000) {
        const out = await p.call('finish', { sid: p.sid, token: mine });
        if (out.token && /^[\w-]{43}$/.test(out.token)) {
          dropAgent(p.peer.id);
          config.peers = [
            ...config.peers.filter((x) => x.id !== p.peer.id),
            { ...p.peer, token: out.token, hash: sha256(mine).toString('base64'), sync: true, share: true, show: true },
          ];
          save();
          endPairing({ ok: true, name: p.peer.name });
          void checkPeers();
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (pending === p) endPairing({ ok: false, error: 'The other PC didn’t confirm in time.' });
    } catch (err) {
      if (pending === p) endPairing({ ok: false, error: err.message });
    }
  }

  // --- what a paired PC can ask for -----------------------------------------------------
  async function handlePeer(req, res, post, [route, id, extra], peer) {
    const address = req.socket.remoteAddress.replace('::ffff:', '');
    if (peer.host !== address) {
      peer.host = address; // it moved; its token proves who it is
      save();
    }
    if (post && route === 'sync') {
      if (!peer.sync) throw new HttpError(403, 'Sync is off for this PC.');
      const data = await readJson(req, SYNC_BODY);
      const merged = await hooks.ask('sync', { peerId: peer.id, data });
      if (!merged) throw new HttpError(503, 'Not ready to sync yet.');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      return res.end(await gzip(Buffer.from(JSON.stringify(merged))));
    }
    if (post && route === 'nudge') {
      sendJson(res, { ok: true });
      if (peer.sync) hooks.nudge(peer.id);
      return;
    }
    if (post && route === 'changed') {
      sendJson(res, { ok: true });
      // A check already under way may have asked just before the change.
      return void Promise.resolve(checking).then(checkPeers);
    }
    if (post && route === 'unpair') {
      sendJson(res, { ok: true });
      return forgetPeer(peer.id);
    }
    if (post) throw new HttpError(404, 'Not found');
    if (route === 'hello') {
      if (!online.has(peer.id)) setTimeout(() => void checkPeers(), 500); // it just came online
      return sendJson(res, { name: config.name, rev: peer.share ? peerLibrary.rev : null, sync: peer.sync });
    }
    if (!peer.share) throw new HttpError(403, 'This PC isn’t sharing its library.');
    if (route === 'library') {
      if (!peerLibrary.rev) throw new HttpError(503, 'Its library is still loading.'); // an empty list would read as "all deleted"
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      return res.end(await gzip(peerLibrary.json));
    }
    if (route === 'art') return sendArt(res, id, 'thumbnail');
    const target = shared.get(id);
    if (!target) throw new HttpError(404, 'That file is no longer in the library.');
    if (route === 'media') return sendFile(req, res, target);
    if (route === 'subs' || route === 'sub') {
      const files = await hooks.subtitles(target);
      if (route === 'subs') return sendJson(res, files.map(({ name, language, label }) => ({ name, language, label })));
      const sub = files[Number(extra)];
      if (sub) return sendFile(req, res, sub.path);
    }
    throw new HttpError(404, 'Not found');
  }

  async function sendFile(req, res, target) {
    const stat = await fs.promises.stat(target).catch(() => null);
    if (!stat?.isFile()) throw new HttpError(404, 'That file isn’t available right now.');
    const range = parseRange(req.headers.range, stat.size);
    res.setHeader('Accept-Ranges', 'bytes');
    if (range === 'bad') {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      throw new HttpError(416, 'Bad range');
    }
    const { start, end } = range ?? { start: 0, end: stat.size - 1 };
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.writeHead(range ? 206 : 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size ? end - start + 1 : 0 });
    if (req.method === 'HEAD' || stat.size === 0) return res.end();
    if (++mediaStreams === 1) hooks.streaming(true);
    pipeline(fs.createReadStream(target, { start, end, highWaterMark: 1024 * 1024 }), res, () => {
      if (--mediaStreams === 0) hooks.streaming(false);
    });
  }

  // --- talking to paired PCs --------------------------------------------------------------
  function agentFor(peer) {
    let agent = agents.get(peer.id);
    if (!agent) {
      agent = new https.Agent({
        keepAlive: true, maxSockets: 12, timeout: 60000, minVersion: 'TLSv1.3',
        // Only this PC's own certificate is accepted.
        ca: peer.cert, servername: HOSTNAME,
      });
      agents.set(peer.id, agent);
    }
    return agent;
  }
  function dropAgent(id) {
    agents.get(id)?.destroy();
    agents.delete(id);
    online.delete(id);
  }
  const peerById = (id) => config.peers.find((p) => p.id === id);

  /** One request to a paired PC; resolves with the response stream. */
  function peerRequest(peer, method, route, { headers = {}, body, timeout = 8000 } = {}) {
    return new Promise((resolve, reject) => {
      const req = https.request({
        host: peer.host, port: peer.port, method, path: `/peer/${route}`, agent: agentFor(peer), timeout,
        headers: { ...headers, Authorization: `Bearer ${config.id}.${peer.token}` },
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('No answer'), { code: 'ETIMEDOUT' })));
      req.on('error', reject);
      req.on('response', resolve);
      req.end(body);
    });
  }
  async function peerBody(res, limit) {
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > limit) throw new Error('Too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  async function peerJson(peer, method, route, options = {}) {
    const res = await peerRequest(peer, method, route, options);
    let data = await peerBody(res, SYNC_BODY);
    if (res.headers['content-encoding'] === 'gzip') data = await gunzip(data, SYNC_BODY * 2);
    const out = JSON.parse(data.toString() || 'null');
    if (res.statusCode === 401) {
      throw Object.assign(new Error(`${peer.name} no longer knows this PC. Pair them again.`), { unpaired: true });
    }
    if (res.statusCode >= 400) throw new Error(out?.error || 'Something went wrong');
    return out;
  }

  let checking = null;
  /** Which paired PCs are reachable, and whether their library changed. */
  function checkPeers() {
    checking ??= (async () => {
      for (const peer of [...config.peers]) {
        let hello = await peerJson(peer, 'GET', 'hello', { timeout: 3000 }).catch((err) => (err.unpaired ? { unpaired: true } : null));
        if (!hello) {
          const found = (await search({ q: 'id', id: peer.id }, 1200))[0];
          if (found && (found.host !== peer.host || found.port !== peer.port)) {
            const before = { host: peer.host, port: peer.port };
            Object.assign(peer, { host: found.host, port: found.port });
            dropAgent(peer.id);
            hello = await peerJson(peer, 'GET', 'hello', { timeout: 3000 }).catch(() => null);
            if (hello) save();
            else Object.assign(peer, before); // someone else answering for it
          }
        }
        const before = JSON.stringify(online.get(peer.id));
        if (hello) online.set(peer.id, hello);
        else online.delete(peer.id);
        if (hello?.name && hello.name !== peer.name) {
          peer.name = cleanName(hello.name, peer.name);
          save();
        }
        if (JSON.stringify(online.get(peer.id)) !== before) hooks.changed();
      }
    })().catch((err) => console.error('[network] peers', err)).finally(() => {
      checking = null;
    });
    return checking;
  }

  function forgetPeer(id) {
    dropAgent(id);
    config.peers = config.peers.filter((p) => p.id !== id);
    saveAndTell();
  }

  // --- finding PCs (UDP broadcast) ---------------------------------------------------------
  /** This PC's private IPv4 addresses, each with its subnet's broadcast address. */
  function localAddresses() {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.family !== 'IPv4' || a.internal || !isPrivateAddress(a.address)) continue;
        const ip = a.address.split('.').map(Number);
        const mask = a.netmask.split('.').map(Number);
        out.push({
          address: a.address,
          broadcast: ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.'),
          virtual: /vEthernet|VirtualBox|VMware|WSL|Hyper-V|Docker|TAP|Loopback/i.test(name),
        });
      }
    }
    return out.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  }

  /** The address other devices most likely reach us on: the one used for the default route. */
  function mainAddress() {
    const fallback = localAddresses()[0]?.address ?? null;
    return new Promise((resolve) => {
      const probe = dgram.createSocket('udp4');
      const done = (v) => {
        try { probe.close(); } catch { /* closed */ }
        resolve(v);
      };
      probe.on('error', () => done(fallback));
      // Connecting a UDP socket sends nothing; it only picks the route.
      probe.connect(53, '192.0.2.1', () => {
        const { address } = probe.address();
        done(isPrivateAddress(address) && address !== '127.0.0.1' ? address : fallback);
      });
    });
  }

  function startDiscovery() {
    discovery = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let replies = 0;
    let second = 0;
    discovery.on('message', (msg, from) => {
      if (msg.length > 300 || !isPrivateAddress(from.address)) return;
      let q;
      try { q = JSON.parse(msg.toString()); } catch { return; }
      if (q?.k !== 'kudflix' || q.from === config.id) return;
      // Stay quiet unless pairing is open here, or a PC that knows our id is looking for us.
      if (!(q.q === 'pair' && pairingOpen()) && !(q.q === 'id' && q.id === config.id)) return;
      const now = Math.floor(Date.now() / 1000);
      if (now !== second) [second, replies] = [now, 0];
      if (++replies > 20) return;
      const reply = { k: 'kudflix', id: config.id, port: config.port, ...(pairingOpen() && { name: config.name }) };
      discovery.send(JSON.stringify(reply), from.port, from.address, () => {});
    });
    discovery.on('error', (err) => {
      console.error('[network] discovery', err.message);
      discovery?.close();
      discovery = null;
    });
    discovery.bind(discoveryPort, '0.0.0.0');
  }

  function search(query, wait) {
    return new Promise((resolve) => {
      const found = new Map();
      const socket = dgram.createSocket('udp4');
      const finish = () => {
        try { socket.close(); } catch { /* closed */ }
        resolve([...found.values()]);
      };
      socket.on('error', finish);
      socket.on('message', (msg, from) => {
        if (msg.length > 300 || !isPrivateAddress(from.address) || found.size > 30) return;
        try {
          const r = JSON.parse(msg.toString());
          if (r.k !== 'kudflix' || !isId(r.id) || r.id === config.id || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535) return;
          if (query.id && r.id !== query.id) return;
          found.set(r.id, { id: r.id, name: cleanName(r.name, 'Another PC'), host: from.address, port: r.port });
        } catch {
          // not ours
        }
      });
      socket.bind(0, '0.0.0.0', () => {
        socket.setBroadcast(true);
        const msg = JSON.stringify({ k: 'kudflix', from: config.id, ...query });
        const send = () => {
          for (const a of localAddresses()) socket.send(msg, discoveryPort, a.broadcast, () => {});
        };
        try {
          send();
          setTimeout(() => { try { send(); } catch { /* closed */ } }, wait / 2);
        } catch {
          // no network
        }
        setTimeout(finish, wait);
      });
    });
  }

  // --- local proxy: lets mpv open another PC's file -----------------------------------------
  const proxySecret = secret();
  function startProxy() {
    proxy = http.createServer((req, res) => {
      const [, key, peerId, kind, ...rest] = req.url.split('/');
      const peer = peerById(peerId);
      const okay = key?.length === proxySecret.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(proxySecret));
      if (!okay || !peer || !['media', 'art'].includes(kind) || !rest.length || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404).end();
        return;
      }
      // The last part is only a readable file name for mpv.
      peerRequest(peer, req.method, `${kind}/${encodeURIComponent(rest[0])}`, { headers: req.headers.range ? { Range: req.headers.range } : {}, timeout: 30000 })
        .then((up) => {
          const headers = {};
          for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
            if (up.headers[h]) headers[h] = up.headers[h];
          }
          res.writeHead(up.statusCode, headers);
          // A paused player reads nothing for as long as the pause lasts.
          up.socket?.setTimeout(0);
          pipeline(up, res, () => {});
        })
        .catch(() => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
    });
    proxy.on('error', (err) => console.error('[network] proxy', err.message));
    return new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  }
  const proxyUrl = (peerId, ...parts) =>
    `http://127.0.0.1:${proxy.address().port}/${proxySecret}/${[peerId, ...parts].map(encodeURIComponent).join('/')}`;

  /** What a player can open for a library path: local files as they are, other PCs' through the proxy. */
  function resolvePath(p) {
    const m = PEER_PATH.exec(p || '');
    if (!m) return p;
    if (!proxy?.listening || !peerById(m[1])) throw new Error('That PC isn’t connected.');
    return proxyUrl(m[1], 'media', m[2], p.slice(p.lastIndexOf('/') + 1));
  }

  async function peerSubtitles(p) {
    const m = PEER_PATH.exec(p || '');
    const peer = m && peerById(m[1]);
    if (!peer || !proxy?.listening) return [];
    const list = await peerJson(peer, 'GET', `subs/${m[2]}`).catch(() => []);
    // Fetched to a file with a fixed name, so the player can remember which one was picked.
    const dir = path.join(hooks.tempDir, `${peer.id}-${m[2]}`);
    const files = await Promise.all((Array.isArray(list) ? list : []).slice(0, 30).map(async (s, i) => {
      const name = path.basename(String(s.name)).replace(/[<>:"/\\|?*\p{C}]/gu, '_').slice(-150);
      if (!SUBTITLES.has(path.extname(name).toLowerCase())) return null;
      const res = await peerRequest(peer, 'GET', `sub/${m[2]}/${i}`);
      if (res.statusCode !== 200) return res.resume() && null;
      const data = await peerBody(res, 20 * 1024 * 1024);
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, name), data);
      return { path: path.join(dir, name), name, language: String(s.language ?? ''), label: String(s.label ?? name) };
    }).map((p) => p.catch(() => null)));
    return files.filter(Boolean);
  }

  // --- on / off ---------------------------------------------------------------------------
  async function listen() {
    const make = () => {
      const s = https.createServer({
        key: config.key, cert: config.cert, minVersion: 'TLSv1.3',
        headersTimeout: 10000, requestTimeout: 60000, handshakeTimeout: 8000, maxHeaderSize: 8192,
      }, onRequest);
      s.maxConnections = 100;
      s.on('connection', (socket) => {
        if (!isPrivateAddress(socket.remoteAddress)) socket.destroy();
      });
      s.on('tlsClientError', (_e, socket) => socket.destroy());
      return s;
    };
    for (let i = 0; i < 10; i++) {
      const s = make();
      const port = i === 0 ? config.port : DEFAULT_PORT + i;
      const err = await new Promise((resolve) => {
        s.once('error', resolve);
        s.listen(port, '0.0.0.0', () => resolve(null));
      });
      if (!err) {
        s.on('error', (e) => console.error('[network]', e.message));
        server = s;
        if (config.port !== port) {
          config.port = port;
          save();
        }
        return;
      }
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
    }
    throw new Error('Every port Kudflix can use is taken by another program.');
  }

  async function start() {
    if (server) return;
    error = null;
    try {
      await listen();
      await startProxy();
      startDiscovery();
      helloTimer = setInterval(() => void checkPeers(), 20000);
      void checkPeers();
    } catch (err) {
      stop();
      error = err.message;
    }
    hooks.changed();
  }

  function stop() {
    clearInterval(helloTimer);
    clearTimeout(sendTimer);
    sendTimer = null;
    for (const s of streams) s.res.destroy();
    server?.close();
    server?.closeAllConnections();
    proxy?.close();
    proxy?.closeAllConnections();
    try { discovery?.close(); } catch { /* closed */ }
    for (const id of [...agents.keys()]) dropAgent(id);
    online.clear();
    server = proxy = discovery = null;
    phoneCode = pending = null;
    pairingUntil = 0;
  }

  return {
    start: () => (config.enabled ? start() : Promise.resolve()),
    stop,
    playerChanged,
    resolvePath,
    peerSubtitles,
    checkPeers,

    status: () => ({
      enabled: config.enabled,
      running: !!server,
      error,
      name: config.name,
      phones: config.phones.map(({ id, name, seen, added }) => ({
        id, name, seen: seen ?? added, connected: [...streams].some((s) => s.phoneId === id),
      })),
      peers: config.peers.map(({ id, name, sync, share, show, synced, syncError }) => ({
        id, name, sync, share, show, synced, syncError,
        online: online.has(id) && !online.get(id).unpaired,
        unpaired: !!online.get(id)?.unpaired,
        rev: online.get(id)?.rev ?? null,
        initiates: config.id < id,
      })),
      pairing: pending && (pending.done
        ? { done: pending.done }
        : pending.code ? { code: pending.code, name: pending.peer.name, confirmed: !!pending.confirmed } : null),
    }),

    async setEnabled(on) {
      const before = config.enabled;
      config.enabled = !!on;
      try {
        save(); // refuses here when keys can't be stored safely
      } catch (err) {
        config.enabled = before;
        throw err;
      }
      if (on) await start();
      else stop();
      hooks.changed();
    },
    setName(name) {
      config.name = cleanName(name, config.name);
      saveAndTell();
    },
    async newPhoneCode() {
      if (!server) throw new Error('Turn on local network features first.');
      const address = await mainAddress();
      if (!address) throw new Error('This PC isn’t connected to a local network.');
      phoneCode = { code: secret(16), expires: Date.now() + PHONE_CODE_MS };
      return { url: `https://${address}:${config.port}/#${phoneCode.code}`, address: `${address}:${config.port}`, expires: phoneCode.expires };
    },
    cancelPhoneCode() {
      phoneCode = null;
    },
    removePhone(id) {
      config.phones = config.phones.filter((p) => p.id !== id);
      for (const s of streams) if (s.phoneId === id) s.res.destroy();
      saveAndTell();
    },

    openPairing() {
      if (!pairingOpen()) pending = null;
      if (pending?.done) pending = null;
      pairingUntil = Date.now() + PAIRING_MS;
    },
    closePairing() {
      pairingUntil = 0;
      if (pending && !pending.done && pending.role === 'client') void pending.call('cancel', { sid: pending.sid }).catch(() => {});
      pending = null;
    },
    findPcs: () => search({ q: 'pair' }, 1500),
    pairWith,
    confirmPairing,
    setPeer(id, changes) {
      const peer = peerById(id);
      if (!peer) return;
      for (const k of ['sync', 'share', 'show']) if (typeof changes[k] === 'boolean') peer[k] = changes[k];
      if ('synced' in changes) peer.synced = Number(changes.synced) || undefined;
      if ('syncError' in changes) peer.syncError = changes.syncError ? String(changes.syncError).slice(0, 200) : undefined;
      saveAndTell();
    },
    async removePeer(id) {
      const peer = peerById(id);
      if (!peer) return;
      await peerJson(peer, 'POST', 'unpair', { timeout: 2000 }).catch(() => {});
      forgetPeer(id);
    },
    /** For a full reset: removes every device and switches off. */
    async forgetAll() {
      await Promise.all(config.peers.map((p) => this.removePeer(p.id)));
      for (const p of [...config.phones]) this.removePhone(p.id);
      await this.setEnabled(false);
    },

    /** The library, from the UI: what phones list, and the video files other PCs may open. */
    setLibrary({ items = [], resume = [], files = [], info = {} }) {
      const nextPlayable = new Map();
      const nextShared = new Map();
      const nextArt = new Map();
      const publish = ({ path: p, art, ...rest }) => {
        const id = itemId(p);
        nextPlayable.set(id, p);
        if (art === 'local') nextArt.set(id, p);
        return { id, ...rest, ...(art && { art: art === 'local' ? `/api/art/${id}` : art }) };
      };
      const list = items.map(({ episodes, ...item }) => ({ ...publish(item), ...(episodes && { episodes: episodes.map(publish) }) }));
      phoneLibrary.json = Buffer.from(JSON.stringify({ ...info, items: list, resume: resume.map(itemId) }));
      phoneLibrary.etag = `"${sha256(phoneLibrary.json).toString('base64url').slice(0, 22)}"`;

      const own = [];
      for (const { path: p, thumb, ...rest } of files) {
        // Never pass on what came from another PC, and only ever video files.
        if (PEER_PATH.test(p) || !VIDEO.has(path.extname(p).toLowerCase())) continue;
        const id = itemId(p);
        nextShared.set(id, p);
        if (thumb) nextArt.set(id, p);
        own.push({ id, file: path.basename(p), ...rest, ...(thumb && { thumb: true }) });
      }
      peerLibrary.json = Buffer.from(JSON.stringify(own));
      const lastRev = peerLibrary.rev;
      peerLibrary.rev = sha256(peerLibrary.json).toString('base64url').slice(0, 22);
      playable = nextPlayable;
      shared = nextShared;
      artPaths = nextArt;
      if (peerLibrary.rev !== lastRev) {
        for (const p of config.peers) if (p.share) void peerJson(p, 'POST', 'changed', { timeout: 3000 }).catch(() => {});
      }
    },

    /** Another PC's files, with the paths this PC uses for them. */
    async fetchLibrary(id) {
      const peer = peerById(id);
      if (!peer || !proxy?.listening) return null;
      const list = await peerJson(peer, 'GET', 'library', { timeout: 20000 });
      return (Array.isArray(list) ? list : []).filter((f) => f && isId(f.id) && typeof f.file === 'string').map(({ id: fileId, file: name, thumb, ...rest }) => ({
        ...rest,
        streamUrl: proxyUrl(peer.id, 'media', fileId, name),
        path: `kudflix-peer://${peer.id}/${fileId}/${name.replace(/[\\/]/g, '_')}`,
        ...(thumb && { thumbnail: proxyUrl(peer.id, 'art', fileId) }),
      }));
    },
    async sync(id, data) {
      const peer = peerById(id);
      if (!peer) throw new Error('That PC isn’t paired.');
      return peerJson(peer, 'POST', 'sync', {
        body: await gzip(Buffer.from(JSON.stringify(data))), timeout: 60000,
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      });
    },
    async nudge(id) {
      const peer = peerById(id);
      if (peer) await peerJson(peer, 'POST', 'nudge');
    },
  };
}

module.exports = { createNetwork, isPrivateAddress, pairingCode, parseRange, PEER_PATH };
