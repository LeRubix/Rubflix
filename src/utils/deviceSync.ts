import { generateLocalAvatar } from './avatar';
import { AVATAR_PAGES } from './avatarOptions';
import { getLetterboxd, removeLetterboxd, restoreLetterboxd } from './letterboxd';
import { DEFAULT_PROFILES, type Profile } from './profiles';
import { loadLastWatched } from './seriesResume';
import { carryUnknown, mergeRecords, sameRecord, titleOf, type Records } from './syncMerge';
import { syncedPath, type TitleIndex } from './titleKey';
import { loadLists, saveLists, type UserList } from './userLists';
import { changeWatchHistory, getWatchHistorySnapshot } from './watchHistory';

/**
 * Syncing profiles with another PC (the rules are in syncMerge.ts). One side sends
 * its data, the other merges and answers with the result, and both remember that
 * result as the base for next time. If the two bases ever disagree (a sync was cut
 * off), the next merge only adds, so nothing can be lost.
 */
interface SyncBase {
  id: string;
  /**
   * Profiles shared with that PC, by shared id. `gone`: deleted on one side, so left alone.
   * `held`: records about titles that weren't in this library.
   */
  profiles: Record<string, { local: string; gone?: true; records: Records; held?: string[] }>;
}
interface SentProfile {
  sid: string;
  name: string;
  color: string;
  records: Records;
}
export interface SyncPayload {
  base: string | null;
  profiles: SentProfile[];
  gone: string[];
}
export interface SyncReply {
  id: string;
  profiles: SentProfile[];
  gone: string[];
}

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) || 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
};
const loadProfiles = () => readJson<Profile[]>('netflix_profiles', DEFAULT_PROFILES);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isBuiltInAvatar = (v: unknown): v is string => typeof v === 'string' && AVATAR_PAGES.some((p) => p.avatars.includes(v));
const isPhoto = (v: unknown): v is string => typeof v === 'string' && v.length < 3_000_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(v);

/** This PC's profile photos, as { file URL: data URL }. */
let photos = new Map<string, string>();

/** Reads the photos in use. Call right before building, receiving or finishing a sync. */
export async function readPhotos() {
  const next = new Map<string, string>();
  for (const { avatar } of loadProfiles()) {
    if (!avatar?.startsWith('file:')) continue;
    const data = await window.electronAPI?.readProfileImage?.(avatar);
    if (data) next.set(avatar, data);
  }
  photos = next;
}

/** Moves photos a sync just brought in from the profile list to files. */
export async function storePhotos() {
  for (const { avatar } of loadProfiles()) {
    if (!avatar?.startsWith('data:image/jpeg')) continue;
    const file = await window.electronAPI?.saveProfileImage?.(avatar);
    if (file) saveProfiles(loadProfiles().map((p) => (p.avatar === avatar ? { ...p, avatar: file } : p)));
  }
}

function saveProfiles(profiles: Profile[]) {
  localStorage.setItem('netflix_profiles', JSON.stringify(profiles));
  window.dispatchEvent(new Event('kudflix-profiles-changed'));
}

type ResumePoint = { t: number; at: number };

function exportRecords(profileId: string, index: TitleIndex): Records {
  const out = new Map<string, unknown>();

  const last = loadLastWatched(profileId);
  for (const [path, seconds] of Object.entries(readJson<Record<string, number>>(`netflix_progress_${profileId}`, {}))) {
    const key = index.keyOf(path);
    if (!key || !isNum(seconds)) continue;
    const point: ResumePoint = { t: Math.round(seconds), at: last[path] ?? 0 };
    const other = out.get(`p|${key}`) as ResumePoint | undefined; // the same film twice in the library
    if (!other || point.at > other.at) out.set(`p|${key}`, point);
  }
  for (const [path, watched] of Object.entries(readJson<Record<string, boolean>>(`netflix_watched_manual_${profileId}`, {}))) {
    const key = index.keyOf(path);
    if (key) out.set(`w|${key}`, watched === true || out.get(`w|${key}`) === true);
  }
  for (const { path, thumbnailKey: _thumb, ...entry } of getWatchHistorySnapshot(profileId)) {
    const k = index.keyOf(path);
    if (k) out.set(`h|${entry.id}`, { ...entry, k, f: path.split(/[\\/]/).pop() });
  }
  for (const list of loadLists(profileId)) {
    out.set(`l|${list.id}`, { name: list.name, kind: list.kind, order: list.order });
    for (const path of list.paths) {
      const key = index.keyOf(path);
      if (key) out.set(`i|${list.id}|${key}`, 1);
    }
  }
  const letterboxd = getLetterboxd(profileId);
  if (letterboxd) out.set('b', letterboxd);
  const avatar = loadProfiles().find((p) => p.id === profileId)?.avatar;
  const picture = isBuiltInAvatar(avatar) || isPhoto(avatar) ? avatar : photos.get(avatar ?? '');
  if (picture) out.set('a', picture);
  return Object.fromEntries(out);
}

/** Writes the differences between `before` (this PC, as exported) and `after`. */
function applyRecords(profileId: string, before: Records, after: Records, index: TitleIndex) {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => {
    if (sameRecord(before[k], after[k])) return false;
    const title = titleOf(k);
    return title === null || k in before || index.pathsOf(title).length > 0; // else there's nothing to attach it to yet
  });
  if (changed.length === 0) return;
  const of = (kind: string) => changed.filter((k) => k.startsWith(`${kind}|`)).map((k) => ({ key: k.slice(2), value: after[k] }));

  /** Updates a { path: value } store, writing to the paths it already uses for a title, else the first one. */
  const updateMap = <T,>(storageKeys: string[], changes: { key: string; value: unknown }[], valid: (v: unknown) => boolean, pick: (v: unknown, i: number) => T) => {
    if (changes.length === 0) return;
    const stores = storageKeys.map((k) => readJson<Record<string, T>>(k, {}));
    const used = new Map<string, string[]>();
    for (const path of Object.keys(stores[0])) {
      const key = index.keyOf(path);
      if (key) used.set(key, [...(used.get(key) ?? []), path]);
    }
    for (const { key, value } of changes) {
      const existing = used.get(key) ?? [];
      if (value === undefined) {
        for (const path of existing) for (const store of stores) delete store[path];
      } else if (valid(value)) {
        for (const path of existing.length ? existing : index.pathsOf(key).slice(0, 1)) {
          stores.forEach((store, i) => { store[path] = pick(value, i); });
        }
      }
    }
    storageKeys.forEach((k, i) => localStorage.setItem(k, JSON.stringify(stores[i])));
  };

  updateMap<number>(
    [`netflix_progress_${profileId}`, `netflix_lastwatched_${profileId}`],
    of('p'),
    (v) => isObject(v) && isNum(v.t) && isNum(v.at),
    (v, i) => (i === 0 ? (v as ResumePoint).t : (v as ResumePoint).at),
  );
  updateMap<boolean>([`netflix_watched_manual_${profileId}`], of('w'), (v) => typeof v === 'boolean', (v) => v as boolean);

  const history = of('h');
  if (history.length) {
    changeWatchHistory(
      profileId,
      new Set(history.filter((h) => h.value === undefined).map((h) => h.key)),
      history.flatMap(({ key, value }) => {
        if (!isObject(value) || typeof value.k !== 'string') return [];
        const { k, f, ...entry } = value;
        const name = typeof f === 'string' ? f.replace(/[\\/]/g, '_') : '';
        return [{ ...entry, id: key, path: index.pathsOf(k)[0] ?? syncedPath(k, name) }];
      }),
    );
  }

  const lists = of('l');
  const items = of('i');
  if (lists.length || items.length) {
    const byId = new Map(loadLists(profileId).map((l) => [l.id, l]));
    for (const { key: id, value } of lists) {
      if (value === undefined) byId.delete(id);
      else if (isObject(value) && typeof value.name === 'string') {
        byId.set(id, {
          paths: byId.get(id)?.paths ?? [],
          id,
          name: value.name.slice(0, 40),
          kind: value.kind === 'tv' ? 'tv' : 'movie',
          order: isNum(value.order) ? value.order : 0,
        });
      }
    }
    for (const { key, value } of items) {
      const at = key.indexOf('|');
      const list = byId.get(key.slice(0, at));
      const title = key.slice(at + 1);
      if (!list) continue;
      if (value === undefined) byId.set(list.id, { ...list, paths: list.paths.filter((p) => index.keyOf(p) !== title) });
      else {
        const path = index.pathsOf(title)[0];
        if (path && !list.paths.some((p) => index.keyOf(p) === title)) byId.set(list.id, { ...list, paths: [...list.paths, path] });
      }
    }
    saveLists(profileId, [...byId.values()]);
  }

  // Missing means the photo couldn't be read on one side, so it's never a reason to remove one.
  if (changed.includes('a') && (isBuiltInAvatar(after.a) || isPhoto(after.a))) {
    const avatar = after.a;
    saveProfiles(loadProfiles().map((p) => (p.id === profileId ? { ...p, avatar } : p)));
  }

  if (changed.includes('b')) {
    if (after.b === undefined) removeLetterboxd(profileId);
    else restoreLetterboxd(profileId, after.b);
  }
}

/** Two lists called the same on both PCs become one: this PC's takes the other's id. */
function adoptListIds(profileId: string, theirs: Records) {
  const mine = loadLists(profileId);
  const taken = new Set(mine.map((l) => l.id));
  let changed = false;
  const next = mine.map((list): UserList => {
    if (Object.hasOwn(theirs, `l|${list.id}`)) return list;
    const match = Object.entries(theirs).find(
      ([k, v]) =>
        k.startsWith('l|') && !taken.has(k.slice(2)) && isObject(v) && v.kind === list.kind &&
        String(v.name).trim().toLowerCase() === list.name.trim().toLowerCase(),
    );
    if (!match) return list;
    changed = true;
    taken.add(match[0].slice(2));
    return { ...list, id: match[0].slice(2) };
  });
  if (changed) saveLists(profileId, next);
}

function createProfile(p: SentProfile): string {
  const profiles = loadProfiles();
  let id = Date.now();
  while (profiles.some((x) => x.id === String(id))) id++;
  const name = String(p.name).trim().slice(0, 40) || 'Profile';
  const avatar = isBuiltInAvatar(p.records.a) || isPhoto(p.records.a) ? p.records.a : generateLocalAvatar(name);
  const color = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#0071eb';
  saveProfiles([...profiles, { id: String(id), name, color, avatar }]);
  return String(id);
}

const validProfiles = (list: unknown): SentProfile[] =>
  (Array.isArray(list) ? list : []).filter((p) => isObject(p) && typeof p.sid === 'string' && /^[\w-]{1,64}$/.test(p.sid) && isObject(p.records));
const ids = (list: unknown) => (Array.isArray(list) ? list : []).filter((v): v is string => typeof v === 'string');
function heldBack(profileId: string, records: Records, index: TitleIndex): string[] {
  const here = exportRecords(profileId, index);
  return Object.keys(records).filter((k) => titleOf(k) !== null && !(k in here) && !known(index)(titleOf(k)!));
}
const known = (index: TitleIndex) => (key: string) => index.pathsOf(key).length > 0;
const summary = (p: Profile) => ({ name: p.name, color: p.color });

/** What this PC sends, and which local profile each entry is. */
export function buildSyncPayload(base: SyncBase | null, index: TitleIndex): { payload: SyncPayload; links: Map<string, string> } {
  const profiles = loadProfiles();
  const payload: SyncPayload = { base: base?.id ?? null, profiles: [], gone: [] };
  const links = new Map<string, string>();
  const linked = new Set<string>();
  for (const [sid, link] of Object.entries(base?.profiles ?? {})) {
    linked.add(link.local);
    const profile = profiles.find((p) => p.id === link.local);
    if (link.gone || !profile) {
      payload.gone.push(sid);
      continue;
    }
    links.set(sid, profile.id);
    payload.profiles.push({ sid, ...summary(profile), records: carryUnknown(link.records, exportRecords(profile.id, index), known(index), new Set(link.held)) });
  }
  for (const profile of profiles) {
    if (linked.has(profile.id)) continue;
    const sid = crypto.randomUUID();
    links.set(sid, profile.id);
    payload.profiles.push({ sid, ...summary(profile), records: exportRecords(profile.id, index) });
  }
  return { payload, links };
}

/** Merges what another PC sent into this one. */
export function receiveSync(raw: unknown, base: SyncBase | null, index: TitleIndex): { reply: SyncReply; next: SyncBase } {
  const sent = isObject(raw) ? raw : {};
  const incoming = validProfiles(sent.profiles);
  const theirGone = new Set(ids(sent.gone));
  const sameBase = !!base && sent.base === base.id;
  const next: SyncBase = { id: crypto.randomUUID(), profiles: {} };
  const reply: SyncReply = { id: next.id, profiles: [], gone: [] };

  // Links the other PC still knows. The rest (it was reset) are matched by name again.
  const links = new Map(Object.entries(base?.profiles ?? {}).filter(([sid, l]) => l.gone || theirGone.has(sid) || incoming.some((p) => p.sid === sid)));
  const used = new Set([...links.values()].map((l) => l.local));
  for (const [sid, link] of links) {
    if (!link.gone && !theirGone.has(sid) && loadProfiles().some((p) => p.id === link.local)) continue;
    next.profiles[sid] = { local: link.local, gone: true, records: {} };
    reply.gone.push(sid);
  }

  for (const p of incoming) {
    if (next.profiles[p.sid]) continue;
    const link = links.get(p.sid);
    const name = String(p.name).trim().toLowerCase();
    const local = link?.local ?? loadProfiles().find((x) => !used.has(x.id) && x.name.trim().toLowerCase() === name)?.id ?? createProfile(p);
    used.add(local);
    adoptListIds(local, p.records);
    const before = exportRecords(local, index);
    const mine = carryUnknown(link?.records ?? {}, before, known(index), new Set(link?.held));
    const records = mergeRecords(sameBase && link ? link.records : {}, mine, p.records);
    applyRecords(local, before, records, index);
    next.profiles[p.sid] = { local, records, held: heldBack(local, records, index) };
    reply.profiles.push({ sid: p.sid, name: p.name, color: p.color, records });
  }
  for (const profile of loadProfiles()) {
    if (used.has(profile.id)) continue;
    const sid = crypto.randomUUID();
    const records = exportRecords(profile.id, index);
    next.profiles[sid] = { local: profile.id, records };
    reply.profiles.push({ sid, ...summary(profile), records });
  }
  return { reply, next };
}

/** Takes in the other PC's answer. Anything changed here since sending is kept for next time. */
export function finishSync(sent: SyncPayload, links: Map<string, string>, raw: unknown, base: SyncBase | null, index: TitleIndex): SyncBase {
  if (!isObject(raw) || typeof raw.id !== 'string') throw new Error('The other PC sent an unexpected answer.');
  const next: SyncBase = { id: raw.id, profiles: {} };
  for (const sid of new Set([...sent.gone, ...ids(raw.gone)])) {
    const local = links.get(sid) ?? base?.profiles[sid]?.local;
    if (local) next.profiles[sid] = { local, gone: true, records: {} };
  }
  for (const p of validProfiles(raw.profiles)) {
    if (next.profiles[p.sid]) continue;
    const local = links.get(p.sid) ?? createProfile(p);
    const sentRecords = sent.profiles.find((x) => x.sid === p.sid)?.records ?? {};
    const before = exportRecords(local, index);
    const mine = carryUnknown(sentRecords, before, known(index), new Set(base?.profiles[p.sid]?.held));
    applyRecords(local, before, mergeRecords(sentRecords, mine, p.records), index);
    next.profiles[p.sid] = { local, records: p.records, held: heldBack(local, p.records, index) };
  }
  return next;
}
