/** Self-check for electron/network: two PCs and a phone on this machine. Run: node scripts/test-network.cjs */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { createNetwork, isPrivateAddress, parseRange, pairingCode } = require('../electron/network/network.cjs');
const { createCertificate } = require('../electron/network/cert.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kudflix-net-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
};

function pc(name) {
  const dir = path.join(root, name);
  const log = { commands: [], played: [], nudges: 0, streaming: [] };
  const net = createNetwork({
    dir,
    tempDir: path.join(dir, 'subs'),
    seal: (v) => Buffer.from(v).toString('base64'),
    unseal: (v) => Buffer.from(v, 'base64').toString(),
    changed() {},
    ask: async (kind, p) => (kind === 'sync' ? { merged: true, got: p.data } : `data:image/png;base64,${Buffer.from('png').toString('base64')}`),
    command: async (a, v) => void log.commands.push([a, v]),
    play: (p) => (log.played.push(p), true),
    playerState: () => ({ playing: null, time: 0 }),
    subtitles: async () => [{ path: path.join(root, 'film.srt'), name: 'film.srt', language: 'en', label: 'English' }],
    nudge: () => void log.nudges++,
    streaming: (on) => void log.streaming.push(on),
  }, { discoveryPort: 47899 });
  return { net, log, dir, config: () => JSON.parse(fs.readFileSync(path.join(dir, 'network.json'))) };
}

const call = (port, method, route, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, method, path: route, headers, rejectUnauthorized: false, agent: false });
    req.on('error', reject);
    req.on('response', async (res) => {
      const chunks = [];
      for await (const c of res) chunks.push(c);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
    });
    req.end(body && (typeof body === 'string' ? body : JSON.stringify(body)));
  });
const json = { 'Content-Type': 'application/json' };
const get = (url, headers = {}) =>
  new Promise((resolve, reject) => http.get(url, { headers }, async (res) => {
    const chunks = [];
    for await (const c of res) chunks.push(c);
    resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
  }).on('error', reject));

(async () => {
  for (const ok of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.16.0.1', '172.31.9.9', '::ffff:192.168.1.1', '169.254.1.1']) assert(isPrivateAddress(ok), ok);
  for (const no of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.64.0.1', '2001:db8::1', '', undefined]) assert(!isPrivateAddress(no), String(no));
  assert.deepEqual(parseRange('bytes=5-9', 100), { start: 5, end: 9 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  for (const bad of ['bytes=100-', 'bytes=9-5', 'bytes=-', 'bytes=0-1,4-5', 'x']) assert.equal(parseRange(bad, 100), 'bad', bad);

  const film = path.join(root, 'Film (2020).mkv');
  const data = crypto.randomBytes(3 * 1024 * 1024);
  fs.writeFileSync(film, data);
  fs.writeFileSync(path.join(root, 'film.srt'), 'hello');
  const a = pc('A');
  const b = pc('B');

  // Off by default: nothing listens.
  await a.net.start();
  assert.equal(a.net.status().running, false);
  await a.net.setEnabled(true);
  await b.net.setEnabled(true);
  const A = a.config().port;
  assert(a.net.status().running && b.net.status().running && A !== b.config().port);
  a.net.setLibrary({
    items: [{ path: film, title: 'Film', year: '2020', kind: 'movie', art: 'local' }],
    resume: [film],
    files: [{ path: film, name: 'Film (2020)', category: 'movie' }, { path: path.join(root, 'A', 'network.json'), name: 'x' }, { path: 'kudflix-peer://abcdefgh/abcdefgh/x.mkv', name: 'y' }],
  });

  // --- phone ---
  assert.equal((await call(A, 'GET', '/')).status, 200);
  for (const p of ['/api/library', '/api/events', '/peer/library', '/peer/hello']) assert.equal((await call(A, 'GET', p)).status, 401, p);
  for (const p of ['/network.json', '/../network.json', '/%2e%2e/network.cjs', '/toString']) assert.equal((await call(A, 'GET', p)).status, 404, p);
  assert.equal((await call(A, 'POST', '/pair', { headers: json, body: { code: 'nope' } })).status, 403);
  const { url } = await a.net.newPhoneCode();
  assert(/^https:\/\/[\d.]+:\d+\/#[\w-]{22}$/.test(url), url);
  const code = url.split('#')[1];
  assert.equal((await call(A, 'POST', '/pair', { headers: { ...json, Origin: 'https://evil.example' }, body: { code } })).status, 403);
  const paired = await call(A, 'POST', '/pair', { headers: json, body: { code, name: 'Pixel\u0007' } });
  assert.equal(paired.status, 200);
  assert(/Secure; HttpOnly; SameSite=Strict/.test(paired.headers['set-cookie'][0]));
  assert.equal((await call(A, 'POST', '/pair', { headers: json, body: { code } })).status, 403, 'codes work once');
  const cookie = { Cookie: paired.headers['set-cookie'][0].split(';')[0] };
  const lib = await call(A, 'GET', '/api/library', { headers: cookie });
  const listed = JSON.parse(require('zlib').gunzipSync(lib.body));
  assert.equal(listed.items[0].title, 'Film');
  assert(!lib.body.includes('path') && !JSON.stringify(listed).includes('Film (2020)'), 'no paths go to phones');
  assert.equal((await call(A, 'GET', '/api/library', { headers: { ...cookie, 'If-None-Match': lib.headers.etag } })).status, 304);
  assert.equal((await call(A, 'GET', listed.items[0].art, { headers: cookie })).body.toString(), 'png');
  await call(A, 'POST', '/api/play', { headers: { ...json, ...cookie }, body: { id: listed.items[0].id } });
  assert.deepEqual(a.log.played, [film]);
  assert.equal((await call(A, 'POST', '/api/play', { headers: { ...json, ...cookie }, body: { id: film } })).status, 404);
  assert.equal((await call(A, 'POST', '/api/command', { headers: { ...cookie, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await call(A, 'POST', '/api/command', { headers: { ...json, ...cookie }, body: { x: 'y'.repeat(20000) } })).status, 413);
  assert.equal((await call(A, 'GET', '/peer/library', { headers: cookie })).status, 401, 'phones stay out of /peer');
  assert(!fs.readFileSync(path.join(a.dir, 'network.json'), 'utf8').includes(cookie.Cookie.split('.')[1]), 'only a hash is stored');
  assert.equal(a.net.status().phones[0].name, 'Pixel');

  // --- pairing two PCs ---
  await assert.rejects(b.net.pairWith({ host: '127.0.0.1', port: A }), /ready to pair/);
  await assert.rejects(b.net.pairWith({ host: '8.8.8.8', port: A }), /your network/);
  a.net.openPairing();
  const seen = await b.net.findPcs();
  assert(seen.some((p) => p.port === A), 'found by broadcast');
  await b.net.pairWith({ host: '127.0.0.1', port: A });
  const [pa, pb] = [a.net.status().pairing, b.net.status().pairing];
  assert(/^\d{6}$/.test(pa.code) && pa.code === pb.code, 'same code on both');
  void b.net.confirmPairing(true);
  await sleep(1500);
  assert.equal(a.net.status().peers.length + b.net.status().peers.length, 0, 'both must confirm');
  await a.net.confirmPairing(true);
  await until(() => b.net.status().peers.length && a.net.status().peers.length, 'paired');
  // Someone in between shows each side a different certificate, so the codes differ.
  const der = () => new crypto.X509Certificate(createCertificate().cert).raw;
  const [host, client, evil] = [der(), der(), der()];
  assert.notEqual(pairingCode(host, evil, 'n1', 'n2'), pairingCode(evil, client, 'n1', 'n2'));
  a.net.closePairing();

  // --- library, streaming, subtitles ---
  const idA = b.net.status().peers[0].id;
  const idB = a.net.status().peers[0].id;
  await until(() => b.net.status().peers[0].online, 'online');
  const files = await b.net.fetchLibrary(idA);
  assert.equal(files.length, 1, 'only video files that are really here');
  const media = b.net.resolvePath(files[0].path);
  assert(media.startsWith('http://127.0.0.1:') && !media.includes(a.config().peers[0].hash));
  assert((await get(media)).body.equals(data), 'whole file');
  const part = await get(media, { Range: 'bytes=1000000-1000009' });
  assert(part.status === 206 && part.body.equals(data.subarray(1000000, 1000010)), 'range');
  assert.equal((await get(media, { Range: 'bytes=999999999-' })).status, 416);
  assert.equal((await get(media.replace(/\/[\w-]{43}\//, `/${'x'.repeat(43)}/`))).status, 404, 'proxy needs its key');
  const [sub] = await b.net.peerSubtitles(files[0].path);
  assert.equal(fs.readFileSync(sub.path, 'utf8'), 'hello');
  assert.equal(files[0].streamUrl, media);
  assert.equal(b.net.resolvePath('C:\\x.mkv'), 'C:\\x.mkv');
  assert.deepEqual(a.log.streaming.slice(0, 2), [true, false]);

  await assert.rejects(a.net.fetchLibrary(idB), /still loading/, 'never an empty list that reads as "all deleted"');
  const oldRev = b.net.status().peers[0].rev;
  a.net.setLibrary({ files: [{ path: film, name: 'Renamed', category: 'movie' }] });
  await until(() => b.net.status().peers[0].rev !== oldRev, 'told about the change');

  // --- sync, permissions ---
  const big = { history: 'x'.repeat(5_000_000) };
  assert.equal((await b.net.sync(idA, big)).got.history.length, 5_000_000);
  await b.net.nudge(idA);
  assert.equal(a.log.nudges, 1);
  a.net.setPeer(idB, { sync: false, share: false });
  await assert.rejects(b.net.sync(idA, {}), /Sync is off/);
  await assert.rejects(b.net.fetchLibrary(idA), /sharing/);
  assert.equal((await get(media)).status, 403, 'streams stop with sharing');
  a.net.setPeer(idB, { sync: true, share: true });

  // --- a machine pretending to be A: pinned certificate refuses it before the token is sent ---
  const fake = createCertificate();
  let leaked = false;
  const impostor = https.createServer(fake, () => { leaked = true; }).listen(0, '127.0.0.1');
  await sleep(100);
  a.net.stop();
  const cfg = b.config();
  cfg.peers[0].port = impostor.address().port;
  fs.writeFileSync(path.join(b.dir, 'network.json'), JSON.stringify(cfg));
  b.net.stop();
  const b2 = pc('B');
  await b2.net.start();
  await assert.rejects(b2.net.sync(idA, {}), /certificate|self.signed/i);
  assert.equal(leaked, false);
  impostor.close();

  // --- it finds A again after its port changed, and unpairing works both ways ---
  await a.net.start();
  await b2.net.checkPeers();
  await b2.net.checkPeers();
  assert(b2.net.status().peers[0].online, 'found again');
  await b2.net.removePeer(idA);
  assert.equal(a.net.status().peers.length, 0, 'the other PC forgets too');

  // --- a removed phone is locked out; repeated guesses are blocked ---
  a.net.removePhone(a.net.status().phones[0].id);
  assert.equal((await call(A, 'GET', '/api/library', { headers: cookie })).status, 401);
  let last;
  for (let i = 0; i < 25; i++) last = await call(A, 'POST', '/pair', { headers: json, body: { code: String(i) } });
  assert.equal(last.status, 429);

  a.net.stop();
  b2.net.stop();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('network: all checks passed');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
