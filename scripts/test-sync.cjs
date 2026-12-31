/** Self-check for syncing profiles between two PCs. Run: node scripts/test-sync.cjs (fetches esbuild with npx if needed). */
const assert = require('assert');
const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const src = path.join(__dirname, '..', 'src', 'utils').replace(/\\/g, '/');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kudflix-sync-'));
fs.writeFileSync(path.join(dir, 'in.ts'), `
export * from '${src}/deviceSync'; export * from '${src}/titleKey'; export * from '${src}/syncMerge'; export { qrCode } from '${src}/qr';
export { mergeRemoteFiles, toRemoteFile } from '${src}/networkLibrary';`);
execSync(`npx --yes esbuild "${path.join(dir, 'in.ts')}" --bundle --platform=browser --format=iife --global-name=K --log-level=error --define:import.meta.env={} --outfile="${path.join(dir, 'out.js')}"`, {
  stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(__dirname, '..', 'node_modules') },
});
const code = fs.readFileSync(path.join(dir, 'out.js'), 'utf8');

/** A PC: its own storage and its own copy of the code. */
function pc(paths) {
  const store = new Map();
  const g = {
    console, TextEncoder, URL, setTimeout, clearTimeout, crypto: globalThis.crypto, performance, structuredClone,
    localStorage: {
      getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k),
      key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; },
    },
    Event: class { constructor(t) { this.type = t; } }, CustomEvent: class { constructor(t) { this.type = t; } },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, fetch: async () => { throw new Error('offline'); },
    navigator: { onLine: false }, document: { createElement: () => ({}) },
  };
  g.window = g.self = g.globalThis = g;
  vm.createContext(g);
  vm.runInContext(`${code};globalThis.K = K;`, g);
  const files = paths.map((p) => ({ path: p, name: p.split('\\').pop().replace(/\.\w+$/, ''), category: /\\TV\\/.test(p) ? 'tv' : 'movie' }));
  const json = (k) => JSON.parse(store.get(k) ?? 'null');
  return { K: g.K, store, json, set: (k, v) => store.set(k, JSON.stringify(v)), files, index: () => g.K.buildTitleIndex(files), base: null };
}
const wire = (v) => JSON.parse(JSON.stringify(v));
function sync(a, b, { cutOff = false, between = () => {} } = {}) {
  const { payload, links } = a.K.buildSyncPayload(a.base, a.index());
  const { reply, next } = b.K.receiveSync(wire(payload), b.base, b.index());
  b.base = wire(next);
  if (cutOff) return;
  between();
  a.base = wire(a.K.finishSync(payload, links, wire(reply), a.base, a.index()));
}
const entry = (id, p, title, at) => ({ id, path: p, watchedAt: at, position: 5, duration: 10, percent: 0.5, completed: false, mediaType: 'movie', title });

const A = pc(['D:\\Movies\\Dune (2021)\\Dune.2021.1080p.mkv', 'D:\\Movies\\Heat (1995).mkv', 'D:\\TV\\Severance\\Season 1\\Severance S01E01.mkv', 'D:\\TV\\Severance\\Season 1\\Severance S01E02.mkv']);
const B = pc(['E:\\Films\\Dune (2021).mkv', 'E:\\TV\\Severance (2022)\\Severance.S01E01.2160p.mkv', 'E:\\Films\\Alien (1979).mkv']);

// Titles match whatever they're called on disk.
const key = (x, i) => x.K.fileKey(x.files[i]);
assert.equal(key(A, 0), key(B, 0));
assert.equal(key(A, 2), key(B, 1));
assert.notEqual(key(A, 2), key(A, 3));

const [photoA, photoB] = ['data:image/jpeg;base64,/9j/AAAA', 'data:image/jpeg;base64,/9j/BBBB'];
const guest = { id: '1', name: 'Guest', color: '#0071eb', avatar: './avatars/smile1.svg' };
A.set('netflix_profiles', [guest, { id: '100', name: 'Matt', color: '#ff0000', avatar: './avatars/smile2.svg' }]);
B.set('netflix_profiles', [guest, { id: '200', name: 'matt', color: '#00ff00', avatar: './avatars/smile3.svg' }, { id: '300', name: 'Kid', color: '#00ff00', avatar: photoA }]);
A.set('netflix_progress_100', { [A.files[0].path]: 600.4, [A.files[1].path]: 50, [A.files[2].path]: 100 });
A.set('netflix_lastwatched_100', { [A.files[0].path]: 1000, [A.files[1].path]: 900, [A.files[2].path]: 2000 });
B.set('netflix_progress_200', { [B.files[0].path]: 1200, [B.files[2].path]: 30 });
B.set('netflix_lastwatched_200', { [B.files[0].path]: 500, [B.files[2].path]: 400 });
A.set('netflix_watched_manual_100', { [A.files[3].path]: true });
A.set('netflix_watch_history_100', [{ ...entry('h1', A.files[1].path, 'Heat', '2026-01-02T00:00:00Z'), thumbnailKey: 'h1' }]);
B.set('netflix_watch_history_200', [entry('h2', B.files[0].path, 'Dune', '2026-01-03T00:00:00Z')]);
A.set('kudflix_user_lists_100', [{ id: 'la', name: 'Favourites', kind: 'movie', order: 0, paths: [A.files[0].path, A.files[1].path] }]);
B.set('kudflix_user_lists_200', [{ id: 'lb', name: 'favourites', kind: 'movie', order: 0, paths: [B.files[2].path] }]);

sync(A, B);
assert.equal(B.json('netflix_progress_200')[B.files[0].path], 600, 'the later resume point wins');
assert.equal(B.json('netflix_progress_200')[B.files[1].path], 100, 'episodes match across folder names');
assert.equal(A.json('netflix_progress_100')[A.files[0].path], 600.4, 'unchanged values are left alone');
assert.deepEqual(B.json('netflix_watch_history_200').map((e) => e.id), ['h2', 'h1']);
assert.deepEqual(A.json('netflix_watch_history_100').map((e) => e.id), ['h2', 'h1']);
assert.equal(A.json('netflix_watch_history_100')[0].path, A.files[0].path, 'history points at this PC’s file');
assert.equal(A.json('netflix_watch_history_100')[1].thumbnailKey, 'h1');
const listsB = B.json('kudflix_user_lists_200');
assert(listsB.length === 1 && listsB[0].id === 'la' && listsB[0].paths.length === 2, 'same-named lists become one');
assert.equal(A.json('netflix_profiles').length, 3);
const kid = A.json('netflix_profiles')[2];
assert(kid.name === 'Kid' && kid.avatar === photoA, 'a new profile brings its photo');

// Avatars: a change travels either way, a photo beats a built-in picture, and one that can't be read is never lost.
const avatarOf = (x, name) => x.json('netflix_profiles').find((p) => p.name.toLowerCase() === name).avatar;
const setAvatar = (x, name, avatar) => x.set('netflix_profiles', x.json('netflix_profiles').map((p) => (p.name.toLowerCase() === name ? { ...p, avatar } : p)));
assert.equal(avatarOf(A, 'matt'), avatarOf(B, 'matt'));
for (const [x, avatar] of [[A, photoB], [B, './avatars/key3.jpg'], [B, photoA], [A, './avatars/smile2.svg']]) {
  setAvatar(x, 'matt', avatar);
  sync(A, B);
  assert.deepEqual([avatarOf(A, 'matt'), avatarOf(B, 'matt')], [avatar, avatar]);
}
setAvatar(A, 'matt', './avatars/key1.jpg');
setAvatar(B, 'matt', photoB);
sync(A, B);
assert.deepEqual([avatarOf(A, 'matt'), avatarOf(B, 'matt')], [photoB, photoB]);
setAvatar(A, 'matt', 'file:///C:/gone.jpg');
sync(A, B);
assert.equal(avatarOf(B, 'matt'), photoB);
sync(A, B);
assert.deepEqual([avatarOf(A, 'matt'), avatarOf(B, 'matt')], [photoB, photoB], 'and it comes back');
for (const bad of ['https://evil.example/x.jpg', 'file:///C:/x.jpg', 'data:image/svg+xml;base64,AAAA', 5]) {
  B.K.receiveSync(wire({ base: B.base.id, gone: [], profiles: Object.entries(B.base.profiles).map(([sid, p]) => ({ sid, name: 'x', records: { ...p.records, a: bad } })) }), B.base, B.index());
  assert.equal(avatarOf(B, 'matt'), photoB);
}

// Nothing changed: nothing is written, however often it runs.
const snap = () => JSON.stringify([[...A.store], [...B.store]]);
const before = snap();
sync(A, B);
sync(A, B);
assert.equal(snap(), before);

// Deletions travel, but only of things really deleted: Heat isn't on B, Alien isn't on A.
const prog = A.json('netflix_progress_100');
delete prog[A.files[0].path];
A.set('netflix_progress_100', prog);
sync(A, B);
assert(!(B.files[0].path in B.json('netflix_progress_200')));
assert.equal(A.json('netflix_progress_100')[A.files[1].path], 50, 'Heat kept');
assert.equal(B.json('netflix_progress_200')[B.files[2].path], 30, 'Alien kept');

// A drive goes missing on A: its titles vanish from the library and its data is pruned there. B keeps its own.
const [filesA, progA] = [A.files.splice(2), A.json('netflix_progress_100')];
delete progA[filesA[0].path];
A.set('netflix_progress_100', progA);
sync(A, B);
assert.equal(B.json('netflix_progress_200')[B.files[1].path], 100, 'kept while the title is missing');
A.files.push(...filesA);

// Back again, it gets its resume point back instead of deleting B's. The same for a title A never had.
A.files.push({ path: 'D:\\Movies\\Alien (1979).mkv', name: 'Alien (1979)', category: 'movie' });
sync(A, B);
assert.equal(A.json('netflix_progress_100')[filesA[0].path], 100);
assert.equal(B.json('netflix_progress_200')[B.files[1].path], 100);
assert.equal(A.json('netflix_progress_100')[A.files.at(-1).path], 30);
assert.equal(B.json('netflix_progress_200')[B.files[2].path], 30);
assert.equal(A.json('kudflix_user_lists_100')[0].paths.length, 3);
A.files.pop();

// Cut off half-way: the next one adds, never removes. Changes made during a sync survive too.
B.set('netflix_progress_200', { ...B.json('netflix_progress_200'), [B.files[0].path]: 77 });
B.set('netflix_lastwatched_200', { ...B.json('netflix_lastwatched_200'), [B.files[0].path]: 9000 });
sync(A, B, { cutOff: true });
sync(A, B, { between: () => A.set('netflix_watched_manual_100', { ...A.json('netflix_watched_manual_100'), [A.files[1].path]: true }) });
assert.equal(A.json('netflix_progress_100')[A.files[0].path], 77);
assert.equal(A.json('netflix_watched_manual_100')[A.files[1].path], true);
assert.equal(A.json('netflix_watch_history_100').length, 2);

// A deleted profile stays deleted there and isn't touched on the other PC.
A.set('netflix_profiles', A.json('netflix_profiles').filter((p) => p.name !== 'Kid'));
sync(A, B);
sync(A, B);
assert.equal(A.json('netflix_profiles').length, 2);
assert.equal(B.json('netflix_profiles').length, 3);

// Junk from the other side changes nothing.
const safe = JSON.stringify([...B.store]);
for (const junk of [null, [], { profiles: 'x' }, { profiles: [{ sid: '../x', records: {} }, { sid: 'ok' }] }]) {
  B.K.receiveSync(junk, B.base, B.index());
}
assert.equal(JSON.stringify([...B.store]), safe);
sync(A, B);
const bad = Object.entries(B.base.profiles).find(([, p]) => p.local === '200')[0];
B.K.receiveSync(wire({ base: null, gone: [], profiles: [{ sid: bad, name: 'x', records: JSON.parse('{"p|m|alien|1979":{"t":"9","at":1e99},"__proto__":{"y":1},"h|z":{"k":5},"w|m|alien|1979":"yes"}') }] }), B.base, B.index());
assert.equal(typeof B.json('netflix_progress_200')[B.files[2].path], 'number');
assert.equal({}.y, undefined);

// Another PC's titles: hidden when they're here, joined to the same show otherwise.
const remote = [['Dune (2021)', 'movie', 'Dune (2021).mkv'], ['Alien (1979)', 'movie', 'Alien (1979).mkv'], ['Severance S01E01', 'tv', 'Severance (2022)/Severance.S01E01.mkv'], ['Severance S01E03', 'tv', 'Severance (2022)/Severance.S01E03.mkv']]
  .map(([name, category, relativePath], i) => A.K.toRemoteFile({ name, category, relativePath, path: `kudflix-peer://peerpeer/file000${i}/${relativePath.split('/').pop()}` }, 'B'));
const merged = A.K.mergeRemoteFiles(A.files, remote);
assert.deepEqual([...merged.slice(4)].map((f) => f.name), ['Alien (1979)', 'Severance S01E03']);
assert.equal(merged[5].relativePath, 'Severance/Severance.S01E03.mkv');
assert.equal(A.K.toRemoteFile({ name: 'x', path: 'C:\\Windows\\x.mkv' }, 'B'), null);

fs.writeFileSync(path.join(os.tmpdir(), 'kudflix-qr.json'), JSON.stringify(A.K.qrCode('https://192.168.100.200:47820/#abcdefghijklmnopqrstuv')));
fs.rmSync(dir, { recursive: true, force: true });
console.log('sync: all checks passed');
