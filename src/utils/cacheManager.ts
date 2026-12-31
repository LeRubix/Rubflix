import type { LocalFile } from '../components/NetflixUI';
import { TMDB_CACHE_KEYS, cacheKey, clearAllTmdbCaches, getTMDBLookupOptions, pruneTmdbCaches } from './tmdb';
import { clearThumbnailCache, estimateThumbnailBytes, pruneCachedMedia, pruneWatchHistoryThumbs, shrinkOldThumbnails } from './thumbnailCache';
import { clearMediaRecords, pruneMediaRecords } from './mediaCache';
import { getWatchHistorySnapshot } from './watchHistory';
import { customArtFiles, isTmdbDisabled } from './mediaOverrides';

/** localStorage records that are caches (safe to rebuild), never settings or history. */
const OTHER_CACHE_KEYS = [
  'anilist_metadata_cache_v1',
  'kudflix_logo_measure_v1',
  'netflix_duration_cache_v1',
  'kudflix_media_format_v1',
];

export interface CacheReport {
  items: { label: string; bytes: number; note: string }[];
  total: number;
}

const storageBytes = (keys: string[]) =>
  keys.reduce((sum, k) => sum + ((localStorage.getItem(k)?.length ?? 0) + k.length) * 2, 0);

export async function getCacheReport(): Promise<CacheReport> {
  const [main, thumbs] = await Promise.all([
    window.electronAPI?.cacheInfo?.().catch(() => null) ?? Promise.resolve(null),
    estimateThumbnailBytes(),
  ]);
  const items = [
    { label: 'Images', bytes: main?.web ?? 0, note: 'Posters, backdrops and logos downloaded from TMDB.' },
    { label: 'Thumbnails', bytes: thumbs, note: 'Frames made from your files, and history thumbnails.' },
    { label: 'Metadata', bytes: storageBytes([...TMDB_CACHE_KEYS, ...OTHER_CACHE_KEYS]), note: 'Titles, descriptions, episodes and file details.' },
    { label: 'Skip Intro', bytes: main?.intro ?? 0, note: 'Audio fingerprints used to find intros.' },
    { label: 'Player', bytes: main?.shaders ?? 0, note: 'Compiled video shaders, so playback starts faster.' },
    { label: 'App code', bytes: main?.code ?? 0, note: "Chromium's compiled-script cache." },
  ];
  return { items, total: items.reduce((s, i) => s + i.bytes, 0) };
}

function allProfileIds(): string[] {
  try {
    const profiles = JSON.parse(localStorage.getItem('netflix_profiles') || '[]') as { id: string }[];
    return profiles.map((p) => p.id).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Removes cached data for media that's no longer in the library. Metadata of
 * titles in anyone's watch history is kept (history and recommendations use it).
 * Also drops downloaded artwork (fetched again when shown) and shrinks old thumbnails.
 */
export async function clearUnusedCache(files: LocalFile[]): Promise<void> {
  const paths = new Set<string>();
  const keys = new Set<string>();
  const add = (f: LocalFile) => {
    paths.add(f.path);
    if (!isTmdbDisabled(f)) keys.add(cacheKey(getTMDBLookupOptions(f)));
  };
  for (const f of files) {
    add(f);
    for (const ep of f.folderFiles ?? []) add(ep);
  }
  const historyThumbs = new Set<string>();
  for (const id of allProfileIds()) {
    for (const e of getWatchHistorySnapshot(id)) {
      if (e.metaKey) keys.add(e.metaKey);
      if (e.thumbnailKey) historyThumbs.add(e.thumbnailKey);
    }
  }
  pruneTmdbCaches(keys);
  pruneMediaRecords(paths);
  await Promise.all([
    pruneCachedMedia(paths),
    pruneWatchHistoryThumbs(historyThumbs),
    window.electronAPI?.cachePrune?.([...paths], customArtFiles()),
  ]);
  await shrinkOldThumbnails();
}

/** Clears every cache, then reloads so nothing in memory writes it back. */
export async function clearAllCache(): Promise<void> {
  clearAllTmdbCaches();
  clearMediaRecords();
  for (const k of OTHER_CACHE_KEYS) localStorage.removeItem(k);
  await Promise.all([clearThumbnailCache(), window.electronAPI?.cacheClearAll?.()]);
  window.location.reload();
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
