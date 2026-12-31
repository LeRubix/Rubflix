import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LocalFile } from '../components/NetflixUI';
import { buildSyncPayload, finishSync, readPhotos, receiveSync, storePhotos } from '../utils/deviceSync';
import { artFor, describeLibrary, toRemoteFile } from '../utils/networkLibrary';
import { buildTitleIndex } from '../utils/titleKey';

/** Calls the main process's network module; throws with a readable message. */
export async function networkCall<T = void>(method: string, ...args: unknown[]): Promise<T> {
  const res = await window.electronAPI.networkCall?.(method, ...args);
  if (!res) throw new Error('Not available');
  if (!res.ok) throw new Error(res.error);
  return res.value as T;
}

export function useNetworkStatus(): NetworkStatus | null {
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  useEffect(() => {
    void window.electronAPI?.networkStatus?.().then((s) => setStatus((prev) => prev ?? s));
    return window.electronAPI?.onNetworkChanged?.(setStatus);
  }, []);
  return status;
}

/** Titles on the paired PCs that are switched on and sharing. */
export function useRemoteLibraries(status: NetworkStatus | null) {
  const [loaded, setLoaded] = useState<Record<string, { rev: string; files: LocalFile[] }>>({});
  const loading = useRef(new Set<string>());
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!status) return;
    const available = status.peers.filter((p) => status.running && p.online && p.show && p.rev);
    setLoaded((prev) => {
      const keep = Object.entries(prev).filter(([id]) => available.some((p) => p.id === id));
      return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep);
    });
    for (const p of available) {
      if (loaded[p.id]?.rev === p.rev || loading.current.has(p.id)) continue;
      loading.current.add(p.id);
      networkCall<unknown[] | null>('fetchLibrary', p.id)
        .then((list) => {
          if (!list) throw new Error('Not connected yet');
          const files = list.flatMap((raw) => toRemoteFile(raw, p.name) ?? []);
          loading.current.delete(p.id);
          setLoaded((prev) => ({ ...prev, [p.id]: { rev: p.rev!, files } }));
        })
        .catch((err) => {
          console.warn('[network] library of', p.name, err);
          loading.current.delete(p.id);
          setTimeout(() => setRetry((n) => n + 1), 5000);
        });
    }
  }, [status, loaded, retry]);

  const files = useMemo(() => Object.values(loaded).flatMap((l) => l.files), [loaded]);
  /** False while a PC whose titles belong here is missing, so nothing treats them as deleted. */
  const complete = !!status && status.peers.every((p) => !p.show || !!loaded[p.id]);
  return { files, complete };
}

interface Library {
  localFiles: LocalFile[];
  remoteFiles: LocalFile[];
  /** Films and shows, as listed in the app. */
  titles: LocalFile[];
  resume: LocalFile[];
  progresses: Record<string, number>;
  profileId: string | null;
  info: { name: string; accent: string };
  /** The library has finished loading. */
  ready: boolean;
  onPlay: (path: string) => boolean;
  /** Synced data was written to storage. */
  onSynced: () => void;
}

type Base = Parameters<typeof buildSyncPayload>[0];
const stampKey = (peerId: string) => `kudflix_sync_${peerId}`;

/**
 * The state after the last sync, unless this PC's data was reset, restored or lost since
 * (its stamp goes with it): what's missing then isn't deleted, and a sync without a base only adds.
 */
async function loadBase(peerId: string): Promise<Base> {
  const base = (await window.electronAPI.syncBaseGet?.(peerId)) as Base;
  return base && base.id === localStorage.getItem(stampKey(peerId)) ? base : null;
}

async function saveBase(peerId: string, base: NonNullable<Base>) {
  await window.electronAPI.syncBaseSet?.(peerId, base);
  localStorage.setItem(stampKey(peerId), base.id);
}

const PUBLISH_DELAY_MS = 1500;
const SYNC_DELAY_MS = 15_000;
const SYNC_EVERY_MS = 10 * 60_000;

/** Publishes this library to phones and PCs, answers them, and keeps paired PCs in sync. `changes`: anything that means data changed. */
export function useNetworkLibrary(status: NetworkStatus | null, library: Library, changes: unknown[]) {
  const ref = useRef(library);
  ref.current = library;
  const statusRef = useRef(status);
  statusRef.current = status;
  const enabled = !!status?.enabled;

  const { localFiles, titles, resume, progresses, profileId, info, ready } = library;
  useEffect(() => {
    // Half a library would look like deleted titles to the other PCs.
    if (!enabled || !ready) return;
    const timer = setTimeout(() => {
      networkCall('setLibrary', describeLibrary({ titles, files: localFiles, resume, progresses, profileId, info }))
        .then(() => {}, (err) => console.warn('[network] publish', err));
    }, PUBLISH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, ready, localFiles, titles, resume, progresses, profileId, info.name, info.accent]);

  // One sync at a time, in either direction.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const appliedAt = useRef(0);
  const index = () => buildTitleIndex([...ref.current.localFiles, ...ref.current.remoteFiles]);
  const exclusive = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(work);
    queue.current = run.catch(() => {});
    return run;
  }, []);

  const syncWith = useCallback(async (peerId: string) => {
    const peer = statusRef.current?.peers.find((p) => p.id === peerId);
    if (!peer?.sync || !peer.online || !ref.current.ready) return;
    try {
      if (!peer.initiates) return await networkCall('nudge', peerId);
      await exclusive(async () => {
        const base = await loadBase(peerId);
        await readPhotos();
        const { payload, links } = buildSyncPayload(base, index());
        const reply = await networkCall<unknown>('sync', peerId, payload);
        await readPhotos();
        const next = finishSync(payload, links, reply, base, index());
        await saveBase(peerId, next);
        await storePhotos();
        appliedAt.current = Date.now();
        ref.current.onSynced();
        await networkCall('setPeer', peerId, { synced: Date.now(), syncError: null });
      });
    } catch (err) {
      await networkCall('setPeer', peerId, { syncError: err instanceof Error ? err.message : String(err) }).catch(() => {});
    }
  }, [exclusive]);

  useEffect(() => window.electronAPI?.onNetworkNudge?.((id) => void syncWith(id)), [syncWith]);

  useEffect(
    () =>
      window.electronAPI?.onNetworkAsk?.(async (kind, payload: never) => {
        const lib = ref.current;
        if (kind === 'art') {
          const { path, want } = payload as { path: string; want: 'poster' | 'thumbnail' };
          return artFor(want, path, lib.titles, lib.localFiles);
        }
        if (kind === 'play') return lib.onPlay((payload as { path: string }).path);
        if (kind === 'sync' && lib.ready) {
          const { peerId, data } = payload as { peerId: string; data: unknown };
          return exclusive(async () => {
            const base = await loadBase(peerId);
            await readPhotos();
            const { reply, next } = receiveSync(data, base, index());
            await saveBase(peerId, next);
            await storePhotos();
            appliedAt.current = Date.now();
            ref.current.onSynced();
            void networkCall('setPeer', peerId, { synced: Date.now(), syncError: null });
            return reply;
          });
        }
        return null;
      }),
    [exclusive],
  );

  // When: a PC comes online, a while after something changed here, and now and then.
  const online = (status?.peers ?? []).filter((p) => p.online && p.sync).map((p) => p.id).join();
  useEffect(() => {
    if (!online || !library.ready) return;
    const all = () => online.split(',').forEach((id) => void syncWith(id));
    const soon = setTimeout(all, 1000);
    const timer = setInterval(all, SYNC_EVERY_MS);
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [online, library.ready, syncWith]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    // The change is what a sync just wrote.
    if (!online || Date.now() - appliedAt.current < 3000) return;
    const timer = setTimeout(() => online.split(',').forEach((id) => void syncWith(id)), SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, changes);

  return syncWith;
}
