import type { LocalFile } from '../components/NetflixUI';
import type { Settings } from '../components/SettingsModal';
import { toBasicFile } from './libraryLoader';
import { hydrateFilesFromCache, deleteCachedMedia } from './thumbnailCache';
import { pruneWatchedManual } from './watched';

type ScannedFile = Parameters<typeof toBasicFile>[0];

export interface LibraryDiff {
  added: LocalFile[];
  removedPaths: string[];
  kept: LocalFile[];
}

export async function scanAllFolders(settings: Pick<Settings, 'movieFolders' | 'tvFolders' | 'animeFolders'>) {
  const api = window.electronAPI;
  const roots: { folder: string; category: 'movie' | 'tv' | 'anime' }[] = [
    ...settings.movieFolders.map((folder) => ({ folder, category: 'movie' as const })),
    ...settings.tvFolders.map((folder) => ({ folder, category: 'tv' as const })),
    ...(settings.animeFolders ?? []).map((folder) => ({ folder, category: 'anime' as const })),
  ];
  const results = await Promise.all(roots.map((r) => api.scanDirectory(r.folder)));

  /** Roots that couldn't be read (e.g. an unplugged drive): their titles aren't deleted. */
  const offlineRoots: string[] = [];
  const enrichQueue: { file: ScannedFile; category: 'movie' | 'tv' | 'anime' }[] = [];
  results.forEach((files, i) => {
    if (files === null) offlineRoots.push(roots[i].folder);
    else for (const file of files) enrichQueue.push({ file, category: roots[i].category });
  });

  const basicFiles = await hydrateFilesFromCache(
    enrichQueue.map(({ file, category }) => toBasicFile(file, category)),
  );
  return { basicFiles, enrichQueue, offlineRoots };
}

/** True when `filePath` lives inside one of `roots` (case-insensitive, either slash). */
export function isUnderAnyRoot(filePath: string, roots: string[]): boolean {
  if (roots.length === 0) return false;
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(filePath);
  return roots.some((root) => target.startsWith(`${norm(root)}/`));
}

export function diffLibrary(prev: LocalFile[], nextBasic: LocalFile[]): LibraryDiff {
  const prevMap = new Map(prev.map((f) => [f.path, f]));
  const nextPaths = new Set(nextBasic.map((f) => f.path));

  const removedPaths = prev.filter((f) => !nextPaths.has(f.path)).map((f) => f.path);
  const added = nextBasic.filter((f) => !prevMap.has(f.path));
  const kept = prev.filter((f) => nextPaths.has(f.path));

  return { added, removedPaths, kept };
}

export function mergeLibrarySync(prev: LocalFile[], added: LocalFile[], removedPaths: string[]): LocalFile[] {
  const removed = new Set(removedPaths);
  return [...prev.filter((f) => !removed.has(f.path)), ...added];
}

/** Remove progress/playcount entries for deleted files across all profiles. */
export function pruneRemovedPaths(removedPaths: string[]) {
  if (removedPaths.length === 0) return;
  const removed = new Set(removedPaths);
  deleteCachedMedia(removedPaths).catch(() => {});

  try {
    const profiles = JSON.parse(localStorage.getItem('netflix_profiles') || '[]') as { id: string }[];
    for (const profile of profiles) {
      const progKey = `netflix_progress_${profile.id}`;
      const countKey = `netflix_playcounts_${profile.id}`;
      const lastWatchedKey = `netflix_lastwatched_${profile.id}`;
      for (const key of [progKey, countKey, lastWatchedKey]) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const data = JSON.parse(raw) as Record<string, number>;
        let changed = false;
        for (const path of removed) {
          if (path in data) {
            delete data[path];
            changed = true;
          }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(data));
      }
      pruneWatchedManual(profile.id, removed);
    }
  } catch {
    // ignore parse errors
  }
}
