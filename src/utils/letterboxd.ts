import { useCallback, useSyncExternalStore } from 'react';
import { parseCsvRecords } from './csv';
import { readZip } from './zipReader';
import {
  fetchTMDBDetailsForLookup,
  getCachedLookup,
  hasFullDetails,
  hasTmdbApiKey,
  type TMDBLookupOptions,
  type TMDBResult,
} from './tmdb';

/**
 * Letterboxd export import. Kept apart from watch history (it has no files,
 * positions or episodes) and only read by the Stats page. Each import replaces
 * the previous one, since an export always contains the whole account.
 */

export interface LetterboxdFilm {
  /** `normalised title|year`, unique per film. */
  key: string;
  name: string;
  year?: string;
  /** 0.5 – 5 stars. */
  rating?: number;
  liked?: boolean;
  /** Dates (YYYY-MM-DD) of each diary entry, i.e. each logged watch. */
  watchedDates: string[];
  /** When it was marked as watched, for films with no diary entry. */
  markedAt?: string;
}

export interface LetterboxdData {
  importedAt: string;
  films: LetterboxdFilm[];
  /** 2: only watched / diary / ratings / liked films are read. Older imports also counted the watchlist. */
  version?: number;
}

export const LETTERBOXD_DATA_VERSION = 2;

const storageKey = (profileId: string) => `kudflix_letterboxd_${profileId}`;

// --- Store (same shape as watch history: cached snapshot + listeners) ---

const snapshots = new Map<string, LetterboxdData | null>();
const listeners = new Map<string, Set<() => void>>();

function read(profileId: string): LetterboxdData | null {
  if (snapshots.has(profileId)) return snapshots.get(profileId)!;
  let data: LetterboxdData | null = null;
  try {
    const raw = localStorage.getItem(storageKey(profileId));
    if (raw) data = JSON.parse(raw) as LetterboxdData;
  } catch {
    data = null;
  }
  snapshots.set(profileId, data);
  return data;
}

function write(profileId: string, data: LetterboxdData | null) {
  if (data) localStorage.setItem(storageKey(profileId), JSON.stringify(data));
  else localStorage.removeItem(storageKey(profileId));
  snapshots.set(profileId, data);
  listeners.get(profileId)?.forEach((fn) => fn());
}

export function useLetterboxd(profileId: string | null): LetterboxdData | null {
  const subscribe = useCallback(
    (fn: () => void) => {
      if (!profileId) return () => {};
      if (!listeners.has(profileId)) listeners.set(profileId, new Set());
      listeners.get(profileId)!.add(fn);
      return () => listeners.get(profileId)?.delete(fn);
    },
    [profileId],
  );
  const get = useCallback(() => (profileId ? read(profileId) : null), [profileId]);
  return useSyncExternalStore(subscribe, get, get);
}

export function removeLetterboxd(profileId: string) {
  write(profileId, null);
}

// --- Parsing ---

export function normaliseTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const filmKey = (name: string, year?: string) => `${normaliseTitle(name)}|${year ?? ''}`;

type CsvKind = 'watched' | 'diary' | 'ratings' | 'likes';

/**
 * Which export file a CSV is, by its exact place in the export. Only these four
 * mean "watched"; everything else is ignored: watchlist.csv (same columns as
 * watched.csv, but films not seen yet), reviews.csv (repeats diary entries),
 * deleted/ and orphaned/ (removed entries), comments, profile, liked lists.
 */
const KNOWN_FILES: Record<string, CsvKind> = {
  'watched.csv': 'watched',
  'diary.csv': 'diary',
  'ratings.csv': 'ratings',
  'likes/films.csv': 'likes',
};

/** `path` is relative to the export's root folder, lower case, forward slashes. */
function csvKind(path: string): CsvKind | null {
  return KNOWN_FILES[path] ?? null;
}

/** Paths relative to the export root: drops a folder that wraps everything (a re-zipped export folder). */
function relativePaths(names: string[]): string[] {
  const paths = names.map((n) => n.toLowerCase().replace(/\\/g, '/').replace(/^\/+/, ''));
  const top = paths[0]?.split('/')[0];
  const wrapped = top && paths.every((p) => p.startsWith(`${top}/`)) && !paths.some((p) => KNOWN_FILES[p]);
  return wrapped ? paths.map((p) => p.slice(top.length + 1)) : paths;
}

function validDate(value: string | undefined): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function buildFilms(files: { kind: CsvKind; records: Record<string, string>[] }[], base: LetterboxdFilm[] = []): LetterboxdFilm[] {
  const films = new Map(base.map((f) => [f.key, { ...f, watchedDates: [...f.watchedDates] }]));
  const film = (r: Record<string, string>) => {
    const name = r.Name?.trim();
    if (!name) return null;
    const year = /^\d{4}$/.test(r.Year ?? '') ? r.Year : undefined;
    const key = filmKey(name, year);
    let f = films.get(key);
    if (!f) {
      f = { key, name, year, watchedDates: [] };
      films.set(key, f);
    }
    return f;
  };
  const rating = (value: string | undefined) => {
    const n = Number.parseFloat(value ?? '');
    return n >= 0.5 && n <= 5 ? n : undefined;
  };

  // Order matters: diary dates first, then the overall rating overrides a diary entry's.
  const ordered = [...files].sort((a, b) => ['diary', 'watched', 'ratings', 'likes'].indexOf(a.kind) - ['diary', 'watched', 'ratings', 'likes'].indexOf(b.kind));
  const diaryKeys = new Set<string>();
  for (const { kind, records } of ordered) {
    for (const r of records) {
      const f = film(r);
      if (!f) continue;
      if (kind === 'diary') {
        // A re-import of diary.csv alone replaces that film's dates rather than doubling them.
        if (!diaryKeys.has(f.key)) {
          diaryKeys.add(f.key);
          f.watchedDates = [];
        }
        const date = validDate(r['Watched Date']) ?? validDate(r.Date);
        if (date) f.watchedDates.push(date);
        f.rating = rating(r.Rating) ?? f.rating;
      } else if (kind === 'watched') {
        f.markedAt = validDate(r.Date) ?? f.markedAt;
      } else if (kind === 'ratings') {
        f.rating = rating(r.Rating) ?? f.rating;
      } else if (kind === 'likes') {
        f.liked = true;
      }
    }
  }
  // Liked-only films (never marked watched) aren't watches.
  return [...films.values()]
    .filter((f) => f.watchedDates.length > 0 || f.markedAt || f.rating != null)
    .map((f) => ({ ...f, watchedDates: [...new Set(f.watchedDates)].sort() }));
}

/** A loose CSV's path within the export: likes/films.csv is picked as plain "films.csv". */
function loosePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  if (rel) return rel;
  const name = file.name.split(/[/\\]/).pop() ?? file.name;
  return name.toLowerCase() === 'films.csv' ? 'likes/films.csv' : name;
}

/**
 * Imports a Letterboxd export: the .zip from Settings > Data > Export your data,
 * or CSVs from it. A zip or several CSVs replace the previous import (an export
 * is the whole account); a single CSV updates it.
 */
export async function importLetterboxdFiles(profileId: string, picked: File[]): Promise<{ films: number }> {
  const sources: { name: string; text: string }[] = [];
  const decoder = new TextDecoder();
  for (const file of picked) {
    if (/\.zip$/i.test(file.name) || file.type.includes('zip')) {
      for (const entry of readZip(await file.arrayBuffer())) {
        if (entry.name.toLowerCase().endsWith('.csv')) sources.push({ name: entry.name, text: decoder.decode(await entry.read()) });
      }
    } else if (/\.csv$/i.test(file.name)) {
      sources.push({ name: loosePath(file), text: await file.text() });
    }
  }

  const paths = relativePaths(sources.map((s) => s.name));
  const files = sources
    .map(({ text }, i) => {
      const kind = csvKind(paths[i]);
      return kind ? { kind, records: parseCsvRecords(text) } : null;
    })
    .filter((f): f is { kind: CsvKind; records: Record<string, string>[] } => f !== null);

  if (!files.some((f) => f.kind !== 'likes')) {
    const onlyWatchlist = paths.length > 0 && paths.every((p) => p.endsWith('watchlist.csv'));
    throw new Error(
      onlyWatchlist
        ? "That's your watchlist, which isn't counted. Import watched.csv or diary.csv, or the whole export .zip."
        : "That doesn't look like a Letterboxd export. Use the .zip from letterboxd.com > Settings > Data > Export your data.",
    );
  }

  const replace = picked.length > 1 || sources.length > 1 || !read(profileId);
  const films = buildFilms(files, replace ? [] : read(profileId)?.films ?? []);
  write(profileId, { importedAt: new Date().toISOString(), films, version: LETTERBOXD_DATA_VERSION });
  void matchLetterboxdFilms(profileId);
  return { films: films.length };
}

// --- TMDB matching (genres, people, runtime) ---

export function lookupFor(film: LetterboxdFilm): TMDBLookupOptions {
  return { title: film.name, year: film.year, mediaType: 'movie' };
}

/** undefined: not looked up yet; null: no TMDB match. */
export function cachedMeta(film: LetterboxdFilm): TMDBResult | null | undefined {
  return getCachedLookup(lookupFor(film));
}

const isMatched = (film: LetterboxdFilm) => {
  const meta = cachedMeta(film);
  return meta === null || (meta !== undefined && hasFullDetails(meta));
};

export interface MatchProgress {
  running: boolean;
  done: number;
  total: number;
  /** Bumped as results land, so stats recompute. */
  tick: number;
}

let progress: MatchProgress = { running: false, done: 0, total: 0, tick: 0 };
const progressListeners = new Set<() => void>();
let runningFor: string | null = null;

function setProgress(next: Partial<MatchProgress>) {
  progress = { ...progress, ...next };
  progressListeners.forEach((fn) => fn());
}

export function useLetterboxdMatching(): MatchProgress {
  return useSyncExternalStore(
    (fn) => {
      progressListeners.add(fn);
      return () => progressListeners.delete(fn);
    },
    () => progress,
  );
}

/**
 * Looks up every imported film on TMDB (search, then credits/runtime), a few at
 * a time under the app's TMDB rate limit. Results go into the shared TMDB cache,
 * so each film is only ever fetched once.
 */
export async function matchLetterboxdFilms(profileId: string): Promise<void> {
  if (runningFor === profileId || !hasTmdbApiKey() || !navigator.onLine) return;
  const data = read(profileId);
  if (!data) return;
  const todo = data.films.filter((f) => !isMatched(f));
  const total = data.films.length;
  if (todo.length === 0) {
    setProgress({ running: false, done: total, total });
    return;
  }

  runningFor = profileId;
  let done = total - todo.length;
  setProgress({ running: true, done, total });
  let lastTick = 0;
  const queue = [...todo];
  const worker = async () => {
    for (let film = queue.shift(); film; film = queue.shift()) {
      if (runningFor !== profileId) return;
      await fetchTMDBDetailsForLookup(lookupFor(film)).catch(() => null);
      done++;
      // Don't recompute the stats page for every single film.
      const now = Date.now();
      const tick = now - lastTick > 1500 ? progress.tick + 1 : progress.tick;
      if (tick !== progress.tick) lastTick = now;
      setProgress({ done, tick });
    }
  };
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    if (runningFor === profileId) runningFor = null;
    setProgress({ running: false, tick: progress.tick + 1 });
  }
}

export function stopLetterboxdMatching() {
  runningFor = null;
}

/** Current import for a profile (not a React hook). */
export function getLetterboxd(profileId: string): LetterboxdData | null {
  return read(profileId);
}

/**
 * Restores an import from a Kudflix data file. Kept only if it's newer than
 * the one already here. Returns the number of films restored, or null if kept.
 */
export function restoreLetterboxd(profileId: string, raw: unknown): number | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Partial<LetterboxdData>;
  if (!Array.isArray(d.films) || typeof d.importedAt !== 'string') return null;
  const films = d.films.filter(
    (f): f is LetterboxdFilm =>
      !!f && typeof f.key === 'string' && typeof f.name === 'string' && Array.isArray(f.watchedDates),
  );
  const current = read(profileId);
  if (current && new Date(current.importedAt) >= new Date(d.importedAt)) return null;
  write(profileId, { importedAt: d.importedAt, films, ...(typeof d.version === 'number' && { version: d.version }) });
  void matchLetterboxdFilms(profileId);
  return films.length;
}
