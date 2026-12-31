import type { LocalFile } from '../components/NetflixUI';
import { resolveEpisodeNumbers } from './episodeParsing';
import { basenameFromPath, cleanTitle, parseFilenameMeta, parseSeriesFolderName } from './metadata';
import { getInheritedMediaOverride, isTmdbDisabled } from './mediaOverrides';
import { runWithConcurrency } from './concurrency';
import { getActiveTmdbApiKey } from './settings';
import { searchAniList, fetchAniListById, getAniListCache, cleanAnimeQuery, searchAniListTitles } from './anilist';

const CACHE_KEY = 'tmdb_metadata_cache_v6';
const EP_CACHE_KEY = 'tmdb_episodes_cache_v3';
const SEASON_BULK_CACHE_KEY = 'tmdb_season_bulk_cache_v1';

export interface TMDBEpisodeMeta {
  name: string | null;
  synopsis: string | null;
  stillUrl: string | null;
}

/** TMDB allows ~40 requests per 10 seconds */
const MAX_REQUESTS_PER_WINDOW = 35;
const RATE_WINDOW_MS = 10_000;
const PREFETCH_CONCURRENCY = 2;
const DEFAULT_PREFETCH_LIMIT = 80;
const DEFAULT_EPISODE_PREFETCH_LIMIT = 24;

/**
 * A localStorage-backed JSON object kept parsed in memory. Reads never re-parse,
 * and writes are batched (a burst of prefetch results is one setItem).
 */
function storedObject<T>(key: string) {
  let value: Record<string, T> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!value) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.error(`Failed to save ${key}. Possibly full.`, e);
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('beforeunload', flush);
  return {
    get(): Record<string, T> {
      if (!value) {
        try {
          const raw = localStorage.getItem(key);
          value = raw ? JSON.parse(raw) : {};
        } catch {
          value = {};
        }
      }
      return value!;
    },
    save(next: Record<string, T>) {
      value = next;
      if (!timer) timer = setTimeout(flush, 500);
    },
    reset() {
      if (timer) clearTimeout(timer);
      timer = null;
      value = null;
      localStorage.removeItem(key);
    },
  };
}

const metadataStore = storedObject<TMDBResult | null>(CACHE_KEY);
const episodeStore = storedObject<TMDBEpisodeMeta | null>(EP_CACHE_KEY);
const seasonBulkStore = storedObject<true | null>(SEASON_BULK_CACHE_KEY);
/** TMDB person id -> IMDb id (null = TMDB has none), so each person is looked up once. */
const personImdbStore = storedObject<string | null>('tmdb_person_imdb_v1');

export interface TMDBResult {
  synopsis: string;
  poster: string | null;
  backdrop: string | null;
  genres: string[];
  rating: number;
  year: string | null;
  tvId?: number;
  movieId?: number;
  anilistId?: number;
  provider?: 'tmdb' | 'anilist';
  director?: string;
  creators?: string[];
  cast?: string[];
  /** TMDB person ids, parallel to director / creators / cast. */
  directorId?: number;
  creatorIds?: number[];
  castIds?: number[];
  imdbId?: string;
  runtimeMinutes?: number;
  seasons?: number;
  detailsFetched?: boolean;
  /** Bumped when the details fetch gains fields, so older cache entries refetch. */
  detailsVersion?: number;
  /** Set on search results made with the current title matcher (see recheckMovieMatches). */
  matchVersion?: number;
}

const DETAILS_VERSION = 2;
const MATCH_VERSION = 2;

/** True when the details (credits, person ids, IMDb id) are cached and current. */
export function hasFullDetails(r: TMDBResult | null | undefined): boolean {
  if (!r?.detailsFetched) return false;
  if (r.provider === 'anilist') return true;
  return (r.detailsVersion ?? 0) >= DETAILS_VERSION;
}

export interface TMDBLookupOptions {
  title: string;
  year?: string;
  mediaType?: 'movie' | 'tv';
  tmdbId?: number;
}

const inflight = new Map<string, Promise<TMDBResult | null>>();
const detailsInflight = new Map<string, Promise<TMDBResult | null>>();
const episodeInflight = new Map<string, Promise<TMDBEpisodeMeta | null>>();
const seasonInflight = new Map<string, Promise<void>>();
const episodeRetryQueue: { tvId: number; season: number; episode: number }[] = [];
const retryListeners = new Set<() => void>();
const rateTimestamps: number[] = [];
let prefetchGen = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

class TmdbTransientError extends Error {
  constructor() {
    super('TMDB rate limited');
    this.name = 'TmdbTransientError';
  }
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status === 503;
}

function checkTransientResponse(res: Response): void {
  if (isTransientStatus(res.status)) throw new TmdbTransientError();
}

function queueEpisodeRetry(tvId: number, season: number, episode: number): void {
  const key = episodeCacheKey(tvId, season, episode);
  if (episodeRetryQueue.some((e) => episodeCacheKey(e.tvId, e.season, e.episode) === key)) return;
  episodeRetryQueue.push({ tvId, season, episode });
  scheduleTmdbRetries();
}

function notifyRetryListeners(): void {
  retryListeners.forEach((fn) => fn());
}

export function onTmdbEpisodeRetry(listener: () => void): () => void {
  retryListeners.add(listener);
  return () => retryListeners.delete(listener);
}

export function scheduleTmdbRetries(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(async () => {
    retryTimer = null;
    const batch = episodeRetryQueue.splice(0, episodeRetryQueue.length);
    if (batch.length === 0) return;

    await runWithConcurrency(batch, PREFETCH_CONCURRENCY, async (item) => {
      await fetchEpisodeMeta(item.tvId, item.season, item.episode);
    });

    notifyRetryListeners();
    if (episodeRetryQueue.length > 0) scheduleTmdbRetries();
  }, RATE_WINDOW_MS + 500);
}

function apiKey(): string {
  return getActiveTmdbApiKey();
}

export function hasTmdbApiKey(): boolean {
  return !!apiKey().trim();
}

export function episodeCacheKey(tvId: number, season: number, episode: number): string {
  return `${tvId}_S${season}E${episode}`;
}

function seasonCacheKey(tvId: number, season: number): string {
  return `${tvId}_season_${season}`;
}

function tmdbStillUrl(stillPath: string | null | undefined): string | null {
  return stillPath ? `https://image.tmdb.org/t/p/w300${stillPath}` : null;
}

function mapEpisodeMeta(data: { name?: string; overview?: string; still_path?: string | null }): TMDBEpisodeMeta {
  return {
    name: data.name || null,
    synopsis: data.overview || null,
    stillUrl: tmdbStillUrl(data.still_path),
  };
}

export function clearTmdbCaches(): void {
  try {
    metadataStore.reset();
    episodeStore.reset();
    seasonBulkStore.reset();
  } catch {
    // ignore
  }
}

export function invalidateTmdbSession(): void {
  inflight.clear();
  detailsInflight.clear();
  episodeInflight.clear();
  prefetchGen++;
}

export function cacheKey(opts: TMDBLookupOptions): string {
  if (opts.tmdbId) {
    const type = opts.mediaType ?? 'any';
    return `id:${type}:${opts.tmdbId}`;
  }
  const type = opts.mediaType ?? 'any';
  const year = opts.year?.trim() || '';
  return `${type}:${year}:${opts.title.toLowerCase()}`;
}

export function getTMDBLookupOptions(video: LocalFile): TMDBLookupOptions {
  const override = getInheritedMediaOverride(video.path);
  const mediaType: 'movie' | 'tv' =
    video.isFolder || video.category === 'tv' ? 'tv' : 'movie';

  const overrideId = override?.provider !== 'anilist' ? override?.tmdbId?.trim() : '';
  const parsedId = overrideId ? Number.parseInt(overrideId, 10) : NaN;
  if (Number.isFinite(parsedId) && parsedId > 0) {
    return { tmdbId: parsedId, title: '', mediaType };
  }

  if (video.isFolder) {
    const root = video.name || video.relativePath?.split('/')[0] || video.meta?.title || '';
    const { title, year } = parseSeriesFolderName(root);
    const ovTitle = override?.title?.trim();
    const ovYear = override?.year?.trim();
    return {
      title: ovTitle || title,
      year: ovYear || year || video.meta?.year,
      mediaType: 'tv',
    };
  }

  if (video.relativePath && video.category === 'tv') {
    const root = video.relativePath.split('/')[0];
    const { title, year } = parseSeriesFolderName(root);
    const ovTitle = override?.title?.trim();
    const ovYear = override?.year?.trim();
    return {
      title: ovTitle || title,
      year: ovYear || year || video.meta?.year,
      mediaType: 'tv',
    };
  }

  const ovTitle = override?.title?.trim();
  const ovYear = override?.year?.trim();
  if (ovTitle) {
    return { title: ovTitle, year: ovYear || video.meta?.year?.trim() || undefined, mediaType };
  }

  if (video.path) {
    const fromPath = parseFilenameMeta(basenameFromPath(video.path));
    if (fromPath.title) {
      return {
        title: fromPath.title,
        year: ovYear || fromPath.year || video.meta?.year?.trim() || undefined,
        mediaType,
      };
    }
  }

  const title = cleanTitle(video.meta?.title || video.name);
  const year = ovYear || video.meta?.year?.trim() || undefined;
  return { title, year, mediaType };
}

export function invalidateTmdbForVideo(
  video: LocalFile,
  previousLookup?: TMDBLookupOptions,
): void {
  const cache = getFullCache();
  const keys = new Set<string>();
  if (previousLookup) keys.add(cacheKey(previousLookup));
  keys.add(cacheKey(getTMDBLookupOptions(video)));

  let changed = false;
  for (const key of keys) {
    if (key in cache) {
      delete cache[key];
      changed = true;
    }
  }
  if (changed) saveCache(cache);
}

/** Cached metadata by cache key (see cacheKey), without a library file. */
export function getCachedByKey(key: string): TMDBResult | null | undefined {
  return getFullCache()[key];
}

/**
 * Cached metadata for a title with no file to derive a lookup from (history of
 * deleted files). Matches the lookup title, preferring an exact year.
 */
export function findCachedByTitle(mediaType: 'movie' | 'tv', title: string, year?: string): TMDBResult | null {
  const t = title.trim().toLowerCase();
  if (!t) return null;
  const exact = year ? getFullCache()[`${mediaType}:${year}:${t}`] : undefined;
  if (exact) return exact;
  const pattern = /^(movie|tv):(\d*):(.*)$/;
  for (const [key, value] of Object.entries(getFullCache())) {
    if (!value) continue;
    const m = pattern.exec(key);
    if (m && m[1] === mediaType && m[3] === t) return value;
  }
  return null;
}

export function getCachedLookup(opts: TMDBLookupOptions): TMDBResult | null | undefined {
  const cache = getFullCache();
  const key = cacheKey(opts);
  if (key in cache) {
    rememberLookup(opts, cache[key]);
    return cache[key];
  }
  return undefined;
}

/**
 * "movie:123" -> the lookup that found it, so a logo request can use the details
 * call (which brings the logo along) instead of a separate /images call.
 */
const lookupById = new Map<string, TMDBLookupOptions>();
function rememberLookup(lookup: TMDBLookupOptions, r: TMDBResult | null | undefined) {
  if (!r || r.provider === 'anilist') return;
  const idKey = r.movieId ? `movie:${r.movieId}` : r.tvId ? `tv:${r.tvId}` : null;
  if (idKey && !lookupById.has(idKey)) lookupById.set(idKey, lookup);
}

export function isAniListVideo(video: LocalFile): boolean {
  const override = getInheritedMediaOverride(video.path);
  if (override?.provider === 'anilist') return true;
  if (override?.provider === 'tmdb') return false;
  if (override?.anilistId && !override?.tmdbId) return true;
  if (override?.tmdbId) return false;
  if (video.category === 'anime') return true;
  const text = `${video.name} ${video.relativePath || ''}`;
  return /\[(?:SubsPlease|Erai-raws|Judas|HorribleSubs|ASW|Commie|PuyaSubs|Golumpa|SallySubs)\]/i.test(text);
}

export function getCachedForVideo(video: LocalFile): TMDBResult | null | undefined {
  if (isAniListVideo(video)) {
    const override = getInheritedMediaOverride(video.path);
    const parsedAniListId = override?.anilistId ? Number.parseInt(override.anilistId, 10) : NaN;
    const cache = getAniListCache();
    if (Number.isFinite(parsedAniListId) && parsedAniListId > 0) {
      return cache[`id:${parsedAniListId}`];
    }
    const lookup = getTMDBLookupOptions(video);
    const clean = cleanAnimeQuery(lookup.title);
    return cache[`search:${clean.toLowerCase()}`];
  }
  return getCachedLookup(getTMDBLookupOptions(video));
}

/** @deprecated Use getCachedForVideo or getCachedLookup */
export function getCached(title: string): TMDBResult | null {
  const cache = getFullCache();
  for (const [key, value] of Object.entries(cache)) {
    if (key.endsWith(`:${title.toLowerCase()}`)) return value;
  }
  return null;
}

export async function getTMDBMetadataForVideo(video: LocalFile): Promise<TMDBResult | null> {
  if (isTmdbDisabled(video)) return null;
  if (isAniListVideo(video)) {
    const override = getInheritedMediaOverride(video.path);
    const parsedAniListId = override?.anilistId ? Number.parseInt(override.anilistId, 10) : NaN;
    if (Number.isFinite(parsedAniListId) && parsedAniListId > 0) {
      return fetchAniListById(parsedAniListId);
    }
    const lookup = getTMDBLookupOptions(video);
    return searchAniList(lookup.title);
  }
  return getTMDBMetadata(getTMDBLookupOptions(video));
}

/** Lazy details fetch for modal, search first, then details + credits. */
export async function fetchTMDBDetailsForVideo(video: LocalFile): Promise<TMDBResult | null> {
  if (isTmdbDisabled(video)) return null;
  if (isAniListVideo(video)) {
    return getTMDBMetadataForVideo(video);
  }

  return fetchTMDBDetailsForLookup(getTMDBLookupOptions(video));
}

/** Search + details (credits, runtime, IMDb id) for a title that may not be in the library. */
export async function fetchTMDBDetailsForLookup(lookup: TMDBLookupOptions): Promise<TMDBResult | null> {
  const key = cacheKey(lookup);

  let base = getCachedLookup(lookup);
  if (base === undefined) {
    base = await getTMDBMetadata(lookup);
  }
  if (!base) return null;
  if (hasFullDetails(base)) return base;

  const pending = detailsInflight.get(key);
  if (pending) return pending;

  const promise = enrichWithDetails(lookup, base);
  detailsInflight.set(key, promise);
  try {
    return await promise;
  } finally {
    detailsInflight.delete(key);
  }
}

export async function getTMDBMetadata(opts: TMDBLookupOptions | string): Promise<TMDBResult | null> {
  const lookup: TMDBLookupOptions =
    typeof opts === 'string' ? { title: opts } : opts;

  if (!hasTmdbApiKey()) return null;
  if (!lookup.tmdbId && !lookup.title.trim()) return null;

  if (!navigator.onLine) {
    const cached = getCachedLookup(lookup);
    return cached === undefined ? null : cached;
  }

  const key = cacheKey(lookup);
  const cache = getFullCache();
  if (key in cache) return cache[key];

  const pending = inflight.get(key);
  if (pending) return pending;

  const promise = fetchAndCache(lookup, key, cache);
  inflight.set(key, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(key);
  }
}

async function fetchTMDBById(id: number, mediaType: 'movie' | 'tv'): Promise<TMDBResult | null> {
  await waitForRateSlot();
  const key = apiKey();
  const url =
    mediaType === 'movie'
      ? `https://api.themoviedb.org/3/movie/${id}?api_key=${key}&language=en-US`
      : `https://api.themoviedb.org/3/tv/${id}?api_key=${key}&language=en-US`;
  const res = await fetch(url);
  checkTransientResponse(res);
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.id) return null;
  return mapResult(data, mediaType);
}

async function fetchAndCache(
  lookup: TMDBLookupOptions,
  key: string,
  cache: Record<string, TMDBResult | null>,
): Promise<TMDBResult | null> {
  try {
    await waitForRateSlot();
    const result =
      lookup.tmdbId && lookup.mediaType
        ? await fetchTMDBById(lookup.tmdbId, lookup.mediaType)
        : await searchTMDB(lookup);
    cache[key] = result;
    saveCache(cache);
    rememberLookup(lookup, result);
    return result;
  } catch (err) {
    if (err instanceof TmdbTransientError) return null;
    console.error('TMDB fetch error:', err);
    return null;
  }
}

async function enrichWithDetails(
  lookup: TMDBLookupOptions,
  base: TMDBResult,
): Promise<TMDBResult> {
  const id = base.movieId ?? base.tvId;
  const mediaType: 'movie' | 'tv' | null = base.movieId
    ? 'movie'
    : base.tvId
      ? 'tv'
      : null;

  if (!id || !mediaType || !navigator.onLine || !hasTmdbApiKey()) {
    return { ...base, detailsFetched: true };
  }

  try {
    await waitForRateSlot();
    const key = apiKey();
    const url =
      mediaType === 'movie'
        ? `https://api.themoviedb.org/3/movie/${id}?api_key=${key}&language=en-US&append_to_response=credits,external_ids,images&include_image_language=en,null`
        : `https://api.themoviedb.org/3/tv/${id}?api_key=${key}&language=en-US&append_to_response=credits,external_ids,images&include_image_language=en,null`;

    const res = await fetch(url);
    if (!res.ok) {
      if (isTransientStatus(res.status)) {
        return base;
      }
      const failed = { ...base, detailsFetched: true, detailsVersion: DETAILS_VERSION };
      persistLookupResult(lookup, failed);
      return failed;
    }

    const data = await res.json();
    // The logo comes free with the details request.
    if (data?.images && Array.isArray(data.images.logos)) storeLogo(`${mediaType}:${id}`, pickLogo(data.images.logos));
    const enriched = parseDetailsResponse(data, base, mediaType);
    persistLookupResult(lookup, enriched);
    return enriched;
  } catch (err) {
    console.error('TMDB details fetch error:', err);
    return { ...base, detailsFetched: true };
  }
}

function parseDetailsResponse(
  data: {
    overview?: string;
    genres?: { name: string }[];
    runtime?: number;
    number_of_seasons?: number;
    created_by?: { id: number; name: string }[];
    credits?: {
      cast?: { id: number; name: string }[];
      crew?: { id: number; job: string; name: string }[];
    };
    imdb_id?: string | null;
    external_ids?: { imdb_id?: string | null };
    poster_path?: string | null;
    backdrop_path?: string | null;
  },
  base: TMDBResult,
  mediaType: 'movie' | 'tv',
): TMDBResult {
  const genres = (data.genres ?? []).map((g) => g.name).filter(Boolean);
  const castPeople = (data.credits?.cast ?? []).filter((c) => c.name).slice(0, 5);

  let director: string | undefined;
  let directorId: number | undefined;
  let creatorPeople: { id: number; name: string }[] = [];

  if (mediaType === 'movie') {
    const d = data.credits?.crew?.find((c) => c.job === 'Director');
    director = d?.name;
    directorId = d?.id;
  } else {
    creatorPeople = (data.created_by ?? []).filter((c) => c.name);
  }
  const imdbId = data.external_ids?.imdb_id || data.imdb_id || undefined;

  return {
    ...base,
    synopsis: data.overview || base.synopsis,
    poster: base.poster ?? (data.poster_path ? `https://image.tmdb.org/t/p/w500${data.poster_path}` : null),
    backdrop: base.backdrop ?? (data.backdrop_path ? `https://image.tmdb.org/t/p/w1280${data.backdrop_path}` : null),
    genres,
    cast: castPeople.map((c) => c.name),
    castIds: castPeople.map((c) => c.id),
    director,
    directorId,
    creators: creatorPeople.length ? creatorPeople.map((c) => c.name) : undefined,
    creatorIds: creatorPeople.length ? creatorPeople.map((c) => c.id) : undefined,
    imdbId: imdbId ?? base.imdbId,
    runtimeMinutes: mediaType === 'movie' && data.runtime ? data.runtime : base.runtimeMinutes,
    seasons: mediaType === 'tv' && data.number_of_seasons ? data.number_of_seasons : base.seasons,
    detailsFetched: true,
    detailsVersion: DETAILS_VERSION,
  };
}

const personImdbInflight = new Map<number, Promise<string | null>>();

/** IMDb id (nm…) for a TMDB person, or null. Answers are kept, so each person costs one request ever. */
export function fetchPersonImdbId(personId: number): Promise<string | null> {
  const known = personImdbStore.get();
  if (personId in known) return Promise.resolve(known[personId]);
  let p = personImdbInflight.get(personId);
  if (!p) {
    p = (async () => {
      if (!hasTmdbApiKey() || !navigator.onLine) return null;
      try {
        await waitForRateSlot();
        const res = await fetch(`https://api.themoviedb.org/3/person/${personId}/external_ids?api_key=${apiKey()}`);
        if (!res.ok) {
          // 404 is a final answer; rate limits / server errors are not.
          if (res.status === 404) personImdbStore.save({ ...personImdbStore.get(), [personId]: null });
          return null;
        }
        const data = (await res.json()) as { imdb_id?: string | null };
        const id = data.imdb_id || null;
        personImdbStore.save({ ...personImdbStore.get(), [personId]: id });
        return id;
      } catch {
        return null;
      } finally {
        personImdbInflight.delete(personId);
      }
    })();
    personImdbInflight.set(personId, p);
  }
  return p;
}

function persistLookupResult(lookup: TMDBLookupOptions, result: TMDBResult) {
  const key = cacheKey(lookup);
  const cache = getFullCache();
  cache[key] = result;
  saveCache(cache);
}

async function waitForRateSlot(): Promise<void> {
  while (true) {
    const now = Date.now();
    while (rateTimestamps.length > 0 && now - rateTimestamps[0] >= RATE_WINDOW_MS) {
      rateTimestamps.shift();
    }
    if (rateTimestamps.length < MAX_REQUESTS_PER_WINDOW) {
      rateTimestamps.push(now);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getResultYear(item: { release_date?: string; first_air_date?: string }): string | null {
  const d = item.release_date || item.first_air_date;
  return d ? d.substring(0, 4) : null;
}

function scoreSearchResult(
  query: string,
  queryYear: string | undefined,
  item: { title?: string; name?: string; release_date?: string; first_air_date?: string },
): number {
  const resultTitle = item.title || item.name || '';
  const q = normalizeTitle(query);
  const t = normalizeTitle(resultTitle);
  if (!q || !t) return -1000;

  let score = 0;
  if (q === t) score += 200;

  const qWords = q.split(' ');
  const tWords = t.split(' ');
  if (qWords.length === tWords.length && qWords.every((w, i) => w === tWords[i])) {
    score += 150;
  }

  const ry = getResultYear(item);
  if (queryYear && ry === queryYear) score += 40;
  if (queryYear && ry && ry !== queryYear) score -= 15;

  const lastQueryToken = qWords[qWords.length - 1];
  if (lastQueryToken && /^\d{2,4}$/.test(lastQueryToken) && t.includes(lastQueryToken)) {
    score += 35;
  }

  if (t !== q && t.endsWith(` ${q}`)) score -= 50;
  if (t !== q && t.includes(` ${q} `)) score -= 30;
  if (t.includes(q) && t.length > q.length + 3) score -= t.length - q.length;
  if (tWords.length > qWords.length) score -= 12 * (tWords.length - qWords.length);

  return score;
}

type SearchHit = {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  media_type?: string;
};

function pickBestResult(results: SearchHit[], query: string, year?: string): SearchHit | null {
  if (!results?.length) return null;
  let best = results[0];
  let bestScore = -Infinity;
  for (const r of results.slice(0, 10)) {
    const s = scoreSearchResult(query, year, r);
    if (s > bestScore) {
      bestScore = s;
      best = r;
    }
  }
  return best;
}

/** Exact-title film released within a year of `year`, from an unfiltered search. */
async function searchNearYearExact(title: string, year: string): Promise<SearchHit | null> {
  const y = Number.parseInt(year, 10);
  if (!Number.isFinite(y)) return null;
  await waitForRateSlot();
  const res = await fetch(
    `https://api.themoviedb.org/3/search/movie?api_key=${apiKey()}&query=${encodeURIComponent(title)}&language=en-US&page=1`,
  );
  checkTransientResponse(res);
  if (!res.ok) return null;
  const data = (await res.json()) as { results?: SearchHit[] };
  const q = normalizeTitle(title);
  const candidates = (data.results ?? []).filter((r) => {
    const ry = Number.parseInt(getResultYear(r) ?? '', 10);
    return normalizeTitle(r.title ?? '') === q && Number.isFinite(ry) && Math.abs(ry - y) <= 1;
  });
  return candidates[0] ?? null;
}

async function searchTMDB(lookup: TMDBLookupOptions): Promise<TMDBResult | null> {
  const { title, year, mediaType } = lookup;
  const encoded = encodeURIComponent(title);
  const key = apiKey();

  if (mediaType === 'movie') {
    const yearParam = year ? `&year=${encodeURIComponent(year)}` : '';
    const movieRes = await fetch(
      `https://api.themoviedb.org/3/search/movie?api_key=${key}&query=${encoded}${yearParam}&language=en-US&page=1`,
    );
    checkTransientResponse(movieRes);
    if (movieRes.ok) {
      const data = await movieRes.json();
      let hit = pickBestResult(data.results ?? [], title, year);
      // A file's year is often the festival year, a year before TMDB's release
      // date (Happiness 1997 is 1998 on TMDB), so the year-filtered search can
      // miss the film. When nothing there has the exact title, look again
      // without the year and take an exact title from a year either side.
      if (year && (!hit || normalizeTitle(hit.title ?? '') !== normalizeTitle(title))) {
        const near = await searchNearYearExact(title, year);
        if (near) hit = near;
      }
      if (hit) return mapResult(hit, 'movie');
    }
  }

  if (mediaType === 'tv') {
    const tvRes = await fetch(
      `https://api.themoviedb.org/3/search/tv?api_key=${key}&query=${encoded}&language=en-US&page=1`,
    );
    checkTransientResponse(tvRes);
    if (tvRes.ok) {
      const data = await tvRes.json();
      const hit = pickBestResult(data.results ?? [], title, year);
      if (hit) return mapResult(hit, 'tv');
    }
  }

  const multiRes = await fetch(
    `https://api.themoviedb.org/3/search/multi?api_key=${key}&query=${encoded}&language=en-US&page=1`,
  );
  checkTransientResponse(multiRes);
  if (!multiRes.ok) return null;

  const data = await multiRes.json();
  if (!data.results?.length) return null;

  const filtered = (data.results as SearchHit[]).filter((r) =>
    mediaType ? r.media_type === mediaType : r.media_type === 'movie' || r.media_type === 'tv',
  );
  const pool = filtered.length ? filtered : (data.results as SearchHit[]);
  const preferred = pickBestResult(pool, title, year) ?? pool[0];

  const type = preferred.media_type === 'tv' ? 'tv' : 'movie';
  return mapResult(preferred, type);
}

function mapResult(
  item: {
    id: number;
    overview?: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
    vote_average?: number;
    release_date?: string;
    first_air_date?: string;
  },
  mediaType: 'movie' | 'tv',
): TMDBResult {
  const year = item.release_date
    ? item.release_date.substring(0, 4)
    : item.first_air_date
      ? item.first_air_date.substring(0, 4)
      : null;

  return {
    synopsis: item.overview || '',
    poster: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : null,
    backdrop: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : null,
    genres: [],
    rating: item.vote_average || 0,
    year,
    tvId: mediaType === 'tv' ? item.id : undefined,
    movieId: mediaType === 'movie' ? item.id : undefined,
    detailsFetched: false,
    matchVersion: MATCH_VERSION,
  };
}

let matchRecheckStarted = false;

/**
 * One pass over films matched by an older matcher (before the year-either-side
 * fix): searches each again, and swaps the match when it now finds a different
 * film. Unchanged matches are just marked. Uses the normal rate limit, so it
 * runs slowly in the background, once.
 */
export async function recheckMovieMatches(): Promise<number> {
  if (matchRecheckStarted || !navigator.onLine || !hasTmdbApiKey()) return 0;
  matchRecheckStarted = true;
  const pattern = /^movie:(\d{4}):(.+)$/;
  const todo = Object.entries(getFullCache()).filter(
    ([k, v]) => v && v.movieId && !v.matchVersion && v.provider !== 'anilist' && pattern.test(k),
  );
  let changed = 0;
  for (const [key, old] of todo) {
    if (!navigator.onLine) break;
    const [, year, title] = pattern.exec(key)!;
    let fresh: TMDBResult | null = null;
    try {
      await waitForRateSlot();
      fresh = await searchTMDB({ title, year, mediaType: 'movie' });
    } catch {
      continue;
    }
    const cache = getFullCache();
    const current = cache[key];
    if (!current || current.movieId !== old!.movieId) continue; // changed meanwhile
    if (fresh?.movieId && fresh.movieId !== current.movieId) {
      cache[key] = fresh;
      changed++;
    } else {
      cache[key] = { ...current, matchVersion: MATCH_VERSION };
    }
    saveCache(cache);
  }
  return changed;
}

/** Background prefetch: priority items first, capped per session, deduped + rate-limited. */
export function prefetchTMDBCatalog(
  catalog: LocalFile[],
  priority: LocalFile[] = [],
  limit = DEFAULT_PREFETCH_LIMIT,
): void {
  if (!navigator.onLine || !hasTmdbApiKey() || catalog.length === 0) return;

  const gen = ++prefetchGen;
  const priorityKeys = new Set(priority.map((v) => cacheKey(getTMDBLookupOptions(v))));
  const seen = new Set<string>();
  const queue: TMDBLookupOptions[] = [];

  for (const item of [...priority, ...catalog]) {
    if (isTmdbDisabled(item)) continue;
    const opts = getTMDBLookupOptions(item);
    const key = cacheKey(opts);
    if (seen.has(key)) continue;
    seen.add(key);
    if (getCachedLookup(opts) !== undefined) continue;
    queue.push(opts);
  }

  queue.sort((a, b) => {
    const aPri = priorityKeys.has(cacheKey(a)) ? 0 : 1;
    const bPri = priorityKeys.has(cacheKey(b)) ? 0 : 1;
    return aPri - bPri;
  });

  const batch = queue.slice(0, limit);
  if (batch.length === 0) return;

  runWithConcurrency(batch, PREFETCH_CONCURRENCY, async (opts) => {
    if (gen !== prefetchGen) return;
    await getTMDBMetadata(opts);
  }).catch((err) => console.error('TMDB prefetch failed:', err));
}

/** Background details prefetch so genre rows can use cached TMDB genres. */
export async function prefetchTMDBDetailsCatalog(
  catalog: LocalFile[],
  priority: LocalFile[] = [],
  limit = 40,
): Promise<void> {
  if (!navigator.onLine || !hasTmdbApiKey() || catalog.length === 0) return;

  const priorityPaths = new Set(priority.map((v) => v.path));
  const seen = new Set<string>();
  const queue: LocalFile[] = [];

  for (const item of [...priority, ...catalog]) {
    if (isTmdbDisabled(item)) continue;
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    const cached = getCachedForVideo(item);
    if (!cached || cached.detailsFetched) continue;
    queue.push(item);
  }

  queue.sort((a, b) => {
    const aPri = priorityPaths.has(a.path) ? 0 : 1;
    const bPri = priorityPaths.has(b.path) ? 0 : 1;
    return aPri - bPri;
  });

  const batch = queue.slice(0, limit);
  if (batch.length === 0) return;

  await runWithConcurrency(batch, PREFETCH_CONCURRENCY, async (video) => {
    await fetchTMDBDetailsForVideo(video);
  });
}

function getEpisodeCache(): Record<string, TMDBEpisodeMeta | null> {
  return episodeStore.get();
}

function saveEpisodeCache(cache: Record<string, TMDBEpisodeMeta | null>) {
  episodeStore.save(cache);
}

function getSeasonBulkCache(): Record<string, true | null> {
  return seasonBulkStore.get();
}

function saveSeasonBulkCache(cache: Record<string, true | null>) {
  seasonBulkStore.save(cache);
}

function isSeasonBulkFetched(tvId: number, season: number): boolean {
  const key = seasonCacheKey(tvId, season);
  return key in getSeasonBulkCache();
}

function markSeasonBulkFetched(tvId: number, season: number, ok: boolean) {
  const cache = getSeasonBulkCache();
  cache[seasonCacheKey(tvId, season)] = ok ? true : null;
  saveSeasonBulkCache(cache);
}

export function getCachedEpisodeMeta(
  tvId: number,
  season: number,
  episode: number,
): TMDBEpisodeMeta | null | undefined {
  const key = episodeCacheKey(tvId, season, episode);
  const cache = getEpisodeCache();
  if (key in cache) return cache[key];
  return undefined;
}

/**
 * Fetches every episode in a season with one API call and fills the per-episode cache.
 * Prefer this over individual episode requests when loading a season list.
 */
async function fetchSeasonEpisodeMeta(tvId: number, season: number): Promise<void> {
  if (isSeasonBulkFetched(tvId, season)) return;

  if (!navigator.onLine || !hasTmdbApiKey()) return;

  try {
    await waitForRateSlot();
    const res = await fetch(
      `https://api.themoviedb.org/3/tv/${tvId}/season/${season}?api_key=${apiKey()}&language=en-US`,
    );
    if (!res.ok) {
      if (res.status === 404) markSeasonBulkFetched(tvId, season, false);
      return;
    }
    const data = await res.json();
    const cache = getEpisodeCache();
    for (const ep of data.episodes ?? []) {
      if (typeof ep.episode_number !== 'number') continue;
      cache[episodeCacheKey(tvId, season, ep.episode_number)] = mapEpisodeMeta(ep);
    }
    saveEpisodeCache(cache);
    markSeasonBulkFetched(tvId, season, true);
  } catch {
    // ignore, DetailModal retry will attempt again
  }
}

async function ensureSeasonEpisodeMeta(tvId: number, season: number): Promise<void> {
  if (isSeasonBulkFetched(tvId, season)) return;

  const inflightKey = seasonCacheKey(tvId, season);
  const pending = seasonInflight.get(inflightKey);
  if (pending) {
    await pending;
    return;
  }

  const promise = fetchSeasonEpisodeMeta(tvId, season);
  seasonInflight.set(inflightKey, promise);
  try {
    await promise;
  } finally {
    seasonInflight.delete(inflightKey);
  }
}

async function fetchEpisodeMeta(
  tvId: number,
  season: number,
  episode: number,
): Promise<TMDBEpisodeMeta | null> {
  const key = episodeCacheKey(tvId, season, episode);
  const cache = getEpisodeCache();
  if (key in cache) return cache[key];

  if (!navigator.onLine || !hasTmdbApiKey()) return null;

  // Try bulk season fetch first, one call covers every episode in the season.
  await ensureSeasonEpisodeMeta(tvId, season);
  if (key in getEpisodeCache()) return getEpisodeCache()[key];

  try {
    await waitForRateSlot();
    const res = await fetch(
      `https://api.themoviedb.org/3/tv/${tvId}/season/${season}/episode/${episode}?api_key=${apiKey()}&language=en-US`,
    );
    if (!res.ok) {
      if (isTransientStatus(res.status)) {
        queueEpisodeRetry(tvId, season, episode);
        return null;
      }
      if (res.status === 404) {
        cache[key] = null;
        saveEpisodeCache(cache);
      }
      return null;
    }
    const data = await res.json();
    const meta = mapEpisodeMeta(data);
    cache[key] = meta;
    saveEpisodeCache(cache);
    return meta;
  } catch {
    return null;
  }
}

export async function getTMDBEpisodeMeta(
  tvId: number,
  season: number,
  episode: number,
): Promise<TMDBEpisodeMeta | null> {
  const key = episodeCacheKey(tvId, season, episode);
  const cached = getCachedEpisodeMeta(tvId, season, episode);
  if (cached !== undefined) return cached;

  const pending = episodeInflight.get(key);
  if (pending) return pending;

  const promise = fetchEpisodeMeta(tvId, season, episode);
  episodeInflight.set(key, promise);
  try {
    return await promise;
  } finally {
    episodeInflight.delete(key);
  }
}

/** Batch-fetch episode metadata for a series modal, rate-limited and deduped. */
export async function prefetchEpisodeMetaBatch(
  tvId: number,
  episodes: { season: number; episode: number }[],
  limit = DEFAULT_EPISODE_PREFETCH_LIMIT,
): Promise<void> {
  if (!navigator.onLine || !hasTmdbApiKey() || episodes.length === 0) return;

  const seasonsNeeded = new Set<number>();
  for (const ep of episodes.slice(0, limit)) {
    if (getCachedEpisodeMeta(tvId, ep.season, ep.episode) === undefined) {
      seasonsNeeded.add(ep.season);
    }
  }

  if (seasonsNeeded.size === 0) return;

  // One season endpoint call per season (includes stills for all episodes).
  const seasons = [...seasonsNeeded].slice(0, 5);
  await runWithConcurrency(seasons, PREFETCH_CONCURRENCY, async (season) => {
    await ensureSeasonEpisodeMeta(tvId, season);
  });
}

export async function getTMDBEpisode(tvId: number, season: number, episode: number): Promise<string | null> {
  const meta = await getTMDBEpisodeMeta(tvId, season, episode);
  return meta?.synopsis ?? null;
}

/** @deprecated Prefer resolveEpisodeNumbers(name, relativePath) for TV files. */
export function parseSeasonEpisode(filename: string): { season: number; episode: number } | null {
  return resolveEpisodeNumbers(filename);
}

export { resolveEpisodeNumbers, getSeasonGroupKey } from './episodeParsing';

export function tmdbArtwork(
  tmdb: TMDBResult | null | undefined,
  video: Pick<LocalFile, 'thumbnail' | 'localFanart' | 'localPoster' | 'art'>,
): string | undefined {
  return (
    video.art?.backdrop ||
    tmdb?.backdrop ||
    tmdb?.poster ||
    video.localFanart ||
    video.localPoster ||
    video.thumbnail ||
    undefined
  );
}

/** The stored 1280px TMDB URL at 780px: plenty for a card, and about half the download. */
export function cardArtwork<T extends string | null | undefined>(url: T): T {
  return (url && url.replace('/t/p/w1280/', '/t/p/w780/')) as T;
}

/**
 * srcset for a big TMDB image (the banner): the stored URLs are 1280px wide,
 * which looks soft on large or high-DPI screens. Lets the browser pick the
 * full-size original there, and keep the smaller file elsewhere.
 */
export function tmdbSrcSet(url: string | undefined): string | undefined {
  const m = url?.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)w\d+(\/.+)$/);
  if (!m) return undefined;
  return `${m[1]}w1280${m[2]} 1280w, ${m[1]}original${m[2]} 3840w`;
}

export interface TitleMatch {
  id: number;
  title: string;
  year: string;
  poster: string | null;
}

/** Titles to choose from when a match is wrong: a search, or the one with a known id. */
export async function searchTitles(
  by: { query: string } | { id: string },
  provider: 'tmdb' | 'anilist',
  mediaType: 'movie' | 'tv',
): Promise<TitleMatch[]> {
  if (provider === 'anilist') return searchAniListTitles(by);
  await waitForRateSlot();
  const base = `https://api.themoviedb.org/3`;
  const auth = `api_key=${apiKey()}&language=en-US`;
  const res = await fetch(
    'id' in by ? `${base}/${mediaType}/${by.id}?${auth}` : `${base}/search/${mediaType}?${auth}&query=${encodeURIComponent(by.query)}`,
  );
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  const data = await res.json();
  type Hit = { id: number; title?: string; name?: string; release_date?: string; first_air_date?: string; poster_path?: string | null };
  return (('id' in by ? [data] : data.results ?? []) as Hit[]).slice(0, 15).map((h) => ({
    id: h.id,
    title: h.title || h.name || '',
    year: (h.release_date || h.first_air_date || '').slice(0, 4),
    poster: h.poster_path ? `https://image.tmdb.org/t/p/w92${h.poster_path}` : null,
  }));
}

/** Average review score out of 10 ("7.8"), or null when there is none. */
export function reviewScore(tmdb: TMDBResult | null | undefined): string | null {
  return tmdb?.rating ? tmdb.rating.toFixed(1) : null;
}

export function formatTmdbGenres(tmdb: TMDBResult | null | undefined, localGenre?: string): string | null {
  if (tmdb?.genres?.length) return tmdb.genres.join(' · ');
  if (localGenre && localGenre !== 'Local Media' && localGenre !== 'Movie' && localGenre !== 'Series') {
    return localGenre;
  }
  return null;
}

function getFullCache(): Record<string, TMDBResult | null> {
  return metadataStore.get();
}

function saveCache(cache: Record<string, TMDBResult | null>) {
  metadataStore.save(cache);
}

// --- Title logos --------------------------------------------------------------

/** A title's logo artwork (transparent PNG/SVG from TMDB). */
export interface TitleLogo {
  url: string;
  /** width / height */
  aspect: number;
}

interface TmdbLogoImage {
  file_path?: string;
  iso_639_1?: string | null;
  aspect_ratio?: number;
  vote_average?: number;
  vote_count?: number;
  width?: number;
}

/** "movie:123" / "tv:456" -> logo, or null when TMDB has none. */
const logoStore = storedObject<TitleLogo | null>('tmdb_logos_v1');
const logoInflight = new Map<string, Promise<TitleLogo | null>>();
const LOGO_CONCURRENCY = 2;
let logoActive = 0;
const logoQueue: (() => void)[] = [];

function logoKey(r: TMDBResult | null | undefined): string | null {
  if (!r || r.provider === 'anilist') return null;
  if (r.movieId) return `movie:${r.movieId}`;
  if (r.tvId) return `tv:${r.tvId}`;
  return null;
}

/** English logo first, then a text-free one; best voted, PNG over SVG. */
function pickLogo(logos: TmdbLogoImage[] | undefined): TitleLogo | null {
  const usable = (logos ?? []).filter(
    (l) => l.file_path && (l.iso_639_1 === 'en' || l.iso_639_1 == null) && (l.aspect_ratio ?? 0) > 0,
  );
  if (!usable.length) return null;
  usable.sort(
    (a, b) =>
      Number(b.iso_639_1 === 'en') - Number(a.iso_639_1 === 'en') ||
      Number(/\.png$/i.test(b.file_path!)) - Number(/\.png$/i.test(a.file_path!)) ||
      (b.vote_average ?? 0) - (a.vote_average ?? 0) ||
      (b.vote_count ?? 0) - (a.vote_count ?? 0) ||
      (b.width ?? 0) - (a.width ?? 0),
  );
  const best = usable[0];
  return { url: `https://image.tmdb.org/t/p/w500${best.file_path}`, aspect: best.aspect_ratio! };
}

/**
 * When a "no logo" answer was saved. TMDB keeps adding logos, so those answers
 * expire and get asked again (older ones, saved before this, count as expired).
 */
const logoMissStore = storedObject<number>('tmdb_logo_misses_v1');
const LOGO_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function storeLogo(key: string, logo: TitleLogo | null) {
  logoStore.save({ ...logoStore.get(), [key]: logo });
  if (!logo) logoMissStore.save({ ...logoMissStore.get(), [key]: Date.now() });
}

/** Cached logo: a logo, null (none), or undefined (not looked up yet, or worth asking again). */
export function getCachedLogo(r: TMDBResult | null | undefined): TitleLogo | null | undefined {
  const key = logoKey(r);
  if (!key) return null;
  const known = logoStore.get();
  if (!(key in known)) return undefined;
  const logo = known[key];
  if (logo) return logo;
  const missedAt = logoMissStore.get()[key];
  return missedAt && Date.now() - missedAt < LOGO_MISS_TTL_MS ? null : undefined;
}

/** Looks up a title's logo once (a couple at a time, so metadata isn't held up). */
export function fetchTitleLogo(r: TMDBResult | null | undefined): Promise<TitleLogo | null> {
  const key = logoKey(r);
  if (!key) return Promise.resolve(null);
  const cached = getCachedLogo(r);
  if (cached !== undefined) return Promise.resolve(cached);
  let p = logoInflight.get(key);
  if (p) return p;
  // Details not fetched yet: fetch them now. The logo comes with them, and the
  // details pass would have made that call for this title anyway.
  const lookup = lookupById.get(key);
  const cachedMeta = lookup ? getFullCache()[cacheKey(lookup)] : undefined;
  if (lookup && cachedMeta && !hasFullDetails(cachedMeta)) {
    p = fetchTMDBDetailsForLookup(lookup)
      .then(() => {
        const known = getCachedLogo(r); // null = TMDB has none, a real answer
        return known !== undefined ? known : fetchLogoImages(key);
      })
      .finally(() => logoInflight.delete(key));
    logoInflight.set(key, p);
    return p;
  }
  p = fetchLogoImages(key);
  logoInflight.set(key, p);
  return p;
}

/** A title's logo from the /images endpoint (when its details are already cached). */
function fetchLogoImages(key: string): Promise<TitleLogo | null> {
  const p = (async () => {
    if (logoActive >= LOGO_CONCURRENCY) await new Promise<void>((resolve) => logoQueue.push(resolve));
    logoActive++;
    try {
      if (!hasTmdbApiKey() || !navigator.onLine) return null;
      await waitForRateSlot();
      const [type, id] = key.split(':');
      const res = await fetch(
        `https://api.themoviedb.org/3/${type}/${id}/images?api_key=${apiKey()}&include_image_language=en,null`,
      );
      if (!res.ok) {
        if (res.status === 404) storeLogo(key, null);
        return null;
      }
      const data = (await res.json()) as { logos?: TmdbLogoImage[] };
      const logo = pickLogo(data.logos);
      storeLogo(key, logo);
      return logo;
    } catch {
      return null;
    } finally {
      logoActive--;
      logoQueue.shift()?.();
      logoInflight.delete(key);
    }
  })();
  return p;
}

// --- Cache management -------------------------------------------------------------------

/** Every TMDB cache's localStorage key, for size reporting. */
export const TMDB_CACHE_KEYS = [
  CACHE_KEY,
  EP_CACHE_KEY,
  SEASON_BULK_CACHE_KEY,
  'tmdb_person_imdb_v1',
  'tmdb_logos_v1',
  'tmdb_logo_misses_v1',
];

/**
 * Keeps metadata only for the given cache keys (titles in the library or in
 * someone's history), plus the logos and episode data of those titles.
 * Returns how many entries were removed.
 */
export function pruneTmdbCaches(keepKeys: Set<string>): number {
  let removed = 0;
  const meta = getFullCache();
  const nextMeta: Record<string, TMDBResult | null> = {};
  const movieIds = new Set<number>();
  const tvIds = new Set<number>();
  for (const [k, v] of Object.entries(meta)) {
    if (!keepKeys.has(k)) {
      removed++;
      continue;
    }
    nextMeta[k] = v;
    if (v?.movieId) movieIds.add(v.movieId);
    if (v?.tvId) tvIds.add(v.tvId);
  }
  saveCache(nextMeta);

  const keepId = (k: string) => {
    const [type, id] = k.split(':');
    return type === 'movie' ? movieIds.has(Number(id)) : type === 'tv' ? tvIds.has(Number(id)) : false;
  };
  for (const store of [logoStore, logoMissStore] as const) {
    const all = store.get() as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(all)) {
      if (keepId(k)) next[k] = v;
      else removed++;
    }
    (store.save as (n: Record<string, unknown>) => void)(next);
  }

  const keepTv = (k: string) => tvIds.has(Number(k.split('_')[0]));
  const eps = getEpisodeCache();
  const nextEps: Record<string, TMDBEpisodeMeta | null> = {};
  for (const [k, v] of Object.entries(eps)) {
    if (keepTv(k)) nextEps[k] = v;
    else removed++;
  }
  saveEpisodeCache(nextEps);
  const bulk = getSeasonBulkCache();
  const nextBulk: Record<string, true | null> = {};
  for (const [k, v] of Object.entries(bulk)) {
    if (keepTv(k)) nextBulk[k] = v;
  }
  saveSeasonBulkCache(nextBulk);
  return removed;
}

/** Forgets every TMDB response (they're fetched again as needed). */
export function clearAllTmdbCaches(): void {
  for (const store of [metadataStore, episodeStore, seasonBulkStore, personImdbStore, logoStore, logoMissStore]) {
    store.reset();
  }
  invalidateTmdbSession();
}
