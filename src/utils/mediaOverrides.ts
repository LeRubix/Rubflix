import type { LocalFile } from '../components/NetflixUI';
import type { CustomArt } from './artwork';

export interface MediaOverride {
  title?: string;
  description?: string;
  genre?: string;
  year?: string;
  tmdbId?: string;
  anilistId?: string;
  provider?: 'tmdb' | 'anilist';
  disableTmdb?: boolean;
  useSeriesThumbnailForEpisodes?: boolean;
  /** Next-episode UI appears this many seconds before end. */
  outroSkipSeconds?: number;
  /** Intro times set by hand for every episode of a show (seconds). Beats detection. */
  introStartSeconds?: number;
  introEndSeconds?: number;
  /** Images chosen by hand. */
  art?: CustomArt;
  /** Fields typed by hand that beat TMDB's (older overrides stored these without meaning to). */
  edited?: ('description' | 'genre')[];
}

const STORAGE_KEY = 'netflix_media_overrides';

function loadAll(): Record<string, MediaOverride> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function getMediaOverride(path: string): MediaOverride | undefined {
  return loadAll()[path];
}

function normalizePathKey(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/** Override on this path, or the nearest parent folder that has one (series → episodes). */
export function getInheritedMediaOverride(path: string): MediaOverride | undefined {
  if (!path) return undefined;
  const all = loadAll();
  const byNorm = new Map(Object.entries(all).map(([key, value]) => [normalizePathKey(key), value]));
  let current = path;
  while (current) {
    const found = byNorm.get(normalizePathKey(current));
    if (found) return found;
    const trimmed = current.replace(/[/\\]+$/, '');
    const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
    if (cut <= 0) break;
    current = trimmed.slice(0, cut);
  }
  return undefined;
}

export function metadataSourceKey(path: string | undefined): string {
  if (!path) return '';
  const o = getInheritedMediaOverride(path);
  return `${o?.provider ?? ''}|${o?.tmdbId ?? ''}|${o?.anilistId ?? ''}|${o?.disableTmdb ? '1' : '0'}`;
}

export function saveMediaOverride(path: string, override: MediaOverride): void {
  const all = loadAll();
  const merged = { ...all[path], ...override };
  if ('tmdbId' in override) {
    if (override.tmdbId) merged.tmdbId = override.tmdbId;
    else delete merged.tmdbId;
  }
  if ('anilistId' in override) {
    if (override.anilistId) merged.anilistId = override.anilistId;
    else delete merged.anilistId;
  }
  delete (merged as Record<string, unknown>).introSkipSeconds;
  if ('outroSkipSeconds' in override) {
    if (override.outroSkipSeconds != null && override.outroSkipSeconds > 0) {
      merged.outroSkipSeconds = override.outroSkipSeconds;
    } else {
      delete merged.outroSkipSeconds;
    }
  }
  if ('introStartSeconds' in override || 'introEndSeconds' in override) {
    const start = override.introStartSeconds;
    const end = override.introEndSeconds;
    if (start != null && end != null && start >= 0 && end > start) {
      merged.introStartSeconds = start;
      merged.introEndSeconds = end;
    } else {
      delete merged.introStartSeconds;
      delete merged.introEndSeconds;
    }
  }
  all[path] = merged;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function clearMediaOverride(path: string): void {
  const all = loadAll();
  if (!(path in all)) return;
  delete all[path];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

/** A description or genre typed in the edit dialog, which wins over TMDB's. */
export function getEditedField(path: string, field: 'description' | 'genre'): string | undefined {
  const o = getMediaOverride(path);
  return o?.edited?.includes(field) ? o[field] : undefined;
}

/** File names of every custom image in use. */
export function customArtFiles(): string[] {
  return Object.values(loadAll())
    .flatMap((o) => [o.art?.backdrop, o.art?.poster, o.art?.logo])
    .flatMap((url) => (url ? [url.split('/').pop()!] : []));
}

export function isTmdbDisabled(video: Pick<LocalFile, 'path'> | null | undefined): boolean {
  if (!video) return false;
  return getInheritedMediaOverride(video.path)?.disableTmdb === true;
}

export function applyMediaOverride(file: LocalFile): LocalFile {
  const override = getMediaOverride(file.path);
  if (!override) return file;

  return {
    ...file,
    tmdbDisabled: override.disableTmdb === true,
    art: override.art,
    meta: {
      ...file.meta,
      title: override.title ?? file.meta?.title,
      description: override.description ?? file.meta?.description,
      genre: override.genre ?? file.meta?.genre,
      year: override.year ?? file.meta?.year,
    },
  };
}

export function mergeOverrideIntoMeta(
  meta: { title: string; description: string; poster: string | null; year: string; genre: string },
  path: string,
) {
  const override = getMediaOverride(path);
  if (!override) return meta;

  return {
    ...meta,
    title: override.title ?? meta.title,
    description: override.description ?? meta.description,
    genre: override.genre ?? meta.genre,
    year: override.year ?? meta.year,
  };
}
