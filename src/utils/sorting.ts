import type { LocalFile } from '../components/NetflixUI';
import { getRecommendationScore } from './recommendations';
import { getCachedForVideo } from './tmdb';
import { isTmdbDisabled } from './mediaOverrides';

export type SortField = 'recommended' | 'score' | 'title' | 'year' | 'added' | 'length' | 'size';
/** Search adds "Best match", which keeps the relevance order. */
export type SearchSortField = 'relevance' | SortField;
export type SortDir = 'asc' | 'desc';

export interface SortState<F extends string = SortField> {
  field: F;
  dir: SortDir;
}

export const SORT_FIELD_LABELS: Record<SearchSortField, string> = {
  relevance: 'Best match',
  recommended: 'Recommended',
  score: 'Review score',
  title: 'Title',
  year: 'Release year',
  added: 'Date added',
  length: 'Length',
  size: 'File size',
};

/** Direction a field starts in when picked: A–Z, newest, longest, largest. */
export const DEFAULT_SORT_DIR: Record<SearchSortField, SortDir> = {
  relevance: 'desc',
  recommended: 'desc',
  score: 'desc',
  title: 'asc',
  year: 'desc',
  added: 'desc',
  length: 'desc',
  size: 'desc',
};

/** Short label for the direction button, e.g. "A–Z" / "Z–A", "Newest" / "Oldest". */
export function sortDirLabel(field: SearchSortField, dir: SortDir): string {
  switch (field) {
    case 'title': return dir === 'asc' ? 'A–Z' : 'Z–A';
    case 'year':
    case 'added': return dir === 'desc' ? 'Newest first' : 'Oldest first';
    case 'length': return dir === 'desc' ? 'Longest first' : 'Shortest first';
    case 'size': return dir === 'desc' ? 'Largest first' : 'Smallest first';
    case 'score': return dir === 'desc' ? 'Highest first' : 'Lowest first';
    case 'recommended': return dir === 'desc' ? 'Best first' : 'Least first';
    default: return '';
  }
}

function sortTitle(v: LocalFile): string {
  return (v.meta?.title || v.name).toLowerCase();
}

function sortYear(v: LocalFile): number {
  const n = parseInt(v.meta?.year ?? '', 10);
  return Number.isFinite(n) ? n : 0;
}

function sortDuration(v: LocalFile): number {
  if (v.isFolder && v.folderFiles?.length) {
    return v.folderFiles.reduce((sum, ep) => sum + (ep.duration ?? 0), 0);
  }
  return v.duration ?? 0;
}

/** Bytes on disk: a series counts all its episodes. */
export function getItemSize(v: LocalFile): number {
  if (v.isFolder && v.folderFiles?.length) {
    return v.folderFiles.reduce((sum, ep) => sum + (ep.size ?? 0), 0);
  }
  return v.size ?? 0;
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(gb >= 100 ? 0 : 2)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** Titles without a score (for recommendations also watched or in progress ones) sort after every scored one. */
const UNSCORED = -1e9;

const KEY: Record<SortField, (v: LocalFile) => number | string> = {
  recommended: (v) => getRecommendationScore(v.path) ?? UNSCORED,
  score: (v) => (!isTmdbDisabled(v) && getCachedForVideo(v)?.rating) || UNSCORED,
  title: sortTitle,
  year: sortYear,
  added: (v) => v.dateModified ?? 0,
  length: sortDuration,
  size: getItemSize,
};

/** Returns a sorted copy; "relevance" keeps the given order. Ties fall back to title. */
export function sortVideos(videos: LocalFile[], field: SearchSortField, dir: SortDir): LocalFile[] {
  if (field === 'relevance') return [...videos];
  const key = KEY[field];
  const sign = dir === 'asc' ? 1 : -1;
  return videos
    .map((v) => ({ v, k: key(v), t: sortTitle(v) }))
    .sort((a, b) => {
      // Unscored titles stay at the end whichever way round, A–Z.
      if ((a.k === UNSCORED) !== (b.k === UNSCORED)) return a.k === UNSCORED ? 1 : -1;
      const c = typeof a.k === 'string' ? a.k.localeCompare(b.k as string) : (a.k as number) - (b.k as number);
      return c !== 0 ? c * sign : a.t.localeCompare(b.t);
    })
    .map((x) => x.v);
}
