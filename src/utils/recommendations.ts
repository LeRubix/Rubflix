import type { LocalFile } from '../components/NetflixUI';
import type { WatchHistoryEntry } from './watchHistory';
import type { TMDBResult } from './tmdb';
import { cacheKey, findCachedByTitle, getCachedByKey, getCachedForVideo, getTMDBLookupOptions } from './tmdb';
import { getItemGenres } from './grouping';
import { isTmdbDisabled } from './mediaOverrides';
import { isSeriesWatched, isStartedNotFinished, isWatched } from './watched';
import { getLibraryDisplayTitle } from './displayTitle';
import { useMemo, useSyncExternalStore } from 'react';

/**
 * Content-based recommendations, computed locally from data the app already
 * has: the profile's watch history and the cached TMDB / AniList metadata.
 *
 * 1. Every title becomes a weighted feature vector (genres, director /
 *    creators, top cast, decade, kind), scaled by how rare each feature is in
 *    the library (IDF), so a shared director counts far more than "Drama".
 * 2. The taste profile is the sum of the vectors of watched titles, each
 *    weighted by how much of it was watched and how recently. Titles whose
 *    files were deleted still count, through the metadata key their history
 *    entries carry.
 * 3. Unwatched library titles are ranked by cosine similarity to the profile,
 *    nudged by their review score.
 */

type Vector = Map<string, number>;

export interface RecommendationRow {
  key: string;
  title: string;
  videos: LocalFile[];
}

export interface Recommendations {
  /** Home: "Recommended for You" plus "Because You Watched X" rows. */
  rows: RecommendationRow[];
  /** Movies tab: best matches among films only. */
  movies: LocalFile[];
  /** TV tab: best matches among series only. */
  series: LocalFile[];
}

const NO_RECOMMENDATIONS: Recommendations = { rows: [], movies: [], series: [] };

/** Half-life of a watch's influence. */
const RECENCY_HALF_LIFE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAIN_ROW_SIZE = 20;
const SEED_ROW_SIZE = 15;
const MIN_ROW_SIZE = 4;
const MAX_SEED_ROWS = 2;
const MIN_MAIN_SCORE = 0.05;
const MIN_SEED_SIMILARITY = 0.15;
const CAST_WEIGHTS = [1.2, 1, 0.8, 0.6, 0.5];

export interface Features {
  genres: string[];
  meta: TMDBResult | null;
  year?: string;
  kind: 'movie' | 'series' | 'anime';
}

/** Display names for feature keys (keys are lowercased), for explanations. */
const featureLabels = new Map<string, string>();

function featureVector({ genres, meta, year, kind }: Features): Vector {
  const v: Vector = new Map();
  const add = (key: string, w: number) => v.set(key, Math.max(v.get(key) ?? 0, w));
  const named = (prefix: string, name: string) => {
    const key = `${prefix}:${name.toLowerCase()}`;
    if (!featureLabels.has(key)) featureLabels.set(key, name);
    return key;
  };

  for (const g of genres) add(named('g', g), 1);
  if (meta?.director) add(named('p', meta.director), 2);
  for (const c of meta?.creators ?? []) add(named('p', c), 2);
  (meta?.cast ?? []).slice(0, CAST_WEIGHTS.length).forEach((name, i) => add(named('p', name), CAST_WEIGHTS[i]));

  const y = Number.parseInt(year || meta?.year || '', 10);
  if (y > 1900) add(`y:${Math.floor(y / 10) * 10}`, 0.6);
  add(`k:${kind}`, 0.4);
  return v;
}

function itemFeatures(item: LocalFile): Features {
  const anime = item.category === 'anime' || item.folderFiles?.some((ep) => ep.category === 'anime');
  return {
    genres: getItemGenres(item),
    meta: isTmdbDisabled(item) ? null : getCachedForVideo(item) ?? null,
    year: item.meta?.year,
    kind: anime ? 'anime' : item.isFolder ? 'series' : 'movie',
  };
}

/** Features of a history entry whose file is no longer in the library. */
function orphanFeatures(e: WatchHistoryEntry): Features | null {
  const type = e.mediaType === 'episode' ? 'tv' : 'movie';
  const meta =
    (e.metaKey ? getCachedByKey(e.metaKey) : null) ??
    findCachedByTitle(type, (e.mediaType === 'episode' ? e.seriesTitle : null) || e.title, e.year);
  if (!meta) return null;
  return {
    genres: meta.genres ?? [],
    meta,
    year: e.year,
    kind: meta.provider === 'anilist' ? 'anime' : type === 'tv' ? 'series' : 'movie',
  };
}

function norm(v: Vector): number {
  let s = 0;
  for (const w of v.values()) s += w * w;
  return Math.sqrt(s);
}

function cosine(a: Vector, b: Vector, aNorm = norm(a), bNorm = norm(b)): number {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, w] of small) {
    const o = large.get(k);
    if (o) dot += w * o;
  }
  const d = aNorm * bNorm;
  return d > 0 ? dot / d : 0;
}

/** Time an entry represents: measured when available, else where playback stopped. */
export function entrySeconds(e: WatchHistoryEntry): number {
  if (e.watchedSeconds != null) return e.watchedSeconds;
  const end = e.duration > 0 ? Math.min(e.position, e.duration) : e.position;
  return Math.max(0, end || 0);
}

/** How much one history entry says about taste: share watched, decayed by age. */
function entrySignal(e: WatchHistoryEntry, now: number): number {
  const engagement = e.completed ? 1 : Math.min(0.9, Math.max(0.25, e.percent || 0));
  const ageDays = Math.max(0, (now - new Date(e.watchedAt).getTime()) / DAY_MS);
  return engagement * Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
}

export interface Seed {
  title: string;
  item?: LocalFile;
  isSeries: boolean;
  features: Features;
  signal: number;
  latest: number;
  maxPercent: number;
  completed: boolean;
  /** Seconds watched across all its entries (estimated for older entries). */
  seconds: number;
  /** Plays (entries); episodes count individually. */
  plays: number;
  /** Local calendar days (YYYY-MM-DD) it was watched on. */
  watchDays: Set<string>;
}

export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Groups history by title (a library title, or the metadata of a deleted one)
 * with how much and how recently each was watched.
 */
export function collectSeeds(
  movies: LocalFile[],
  series: LocalFile[],
  history: WatchHistoryEntry[],
  now = Date.now(),
): Map<string, Seed> {
  const catalog = [...movies, ...series];
  // History paths are files; episodes belong to their series.
  const owner = new Map<string, LocalFile>();
  for (const m of movies) owner.set(m.path, m);
  for (const s of series) for (const ep of s.folderFiles ?? []) owner.set(ep.path, s);
  // Fallbacks for entries whose path changed (renamed / re-downloaded files).
  const byMetaKey = new Map<string, LocalFile>();
  const byTitle = new Map<string, LocalFile>();
  for (const item of catalog) {
    if (!isTmdbDisabled(item)) byMetaKey.set(cacheKey(getTMDBLookupOptions(item)), item);
    byTitle.set(`${item.isFolder ? 'episode' : 'movie'}:${getLibraryDisplayTitle(item).toLowerCase()}`, item);
  }
  const findItem = (e: WatchHistoryEntry) =>
    owner.get(e.path) ??
    (e.metaKey ? byMetaKey.get(e.metaKey) : undefined) ??
    byTitle.get(`${e.mediaType}:${((e.mediaType === 'episode' ? e.seriesTitle : null) || e.title).toLowerCase()}`);

  // Group history by title: a library title, or (deleted files) its metadata.
  const seeds = new Map<string, Seed>();
  for (const e of history) {
    if (/^https?:/i.test(e.path)) continue; // online trailers say little about taste
    const item = findItem(e);
    const id = item ? item.path : `orphan:${e.metaKey ?? `${e.mediaType}:${e.seriesTitle || e.title}`}`;
    let seed = seeds.get(id);
    if (!seed) {
      if (item) {
        seed = {
          title: getLibraryDisplayTitle(item), item, isSeries: !!item.isFolder, features: itemFeatures(item),
          signal: 0, latest: 0, maxPercent: 0, completed: false, seconds: 0, plays: 0, watchDays: new Set(),
        };
      } else {
        const features = orphanFeatures(e);
        if (!features) continue;
        seed = {
          title: (e.mediaType === 'episode' ? e.seriesTitle : null) || e.title, isSeries: e.mediaType === 'episode',
          features, signal: 0, latest: 0, maxPercent: 0, completed: false, seconds: 0, plays: 0, watchDays: new Set(),
        };
      }
      seeds.set(id, seed);
    }
    seed.signal += entrySignal(e, now);
    seed.latest = Math.max(seed.latest, new Date(e.watchedAt).getTime());
    seed.maxPercent = Math.max(seed.maxPercent, e.percent || 0);
    seed.completed ||= e.completed;
    seed.seconds += entrySeconds(e);
    seed.plays += 1;
    const at = new Date(e.watchedAt);
    if (!Number.isNaN(at.getTime())) seed.watchDays.add(localDay(at));
  }
  return seeds;
}

export function buildRecommendations(
  movies: LocalFile[],
  series: LocalFile[],
  history: WatchHistoryEntry[],
  progresses: Record<string, number>,
  profileId: string | null,
): Recommendations {
  publishContext(null);
  if (!profileId || history.length === 0) return NO_RECOMMENDATIONS;
  const catalog = [...movies, ...series];
  if (catalog.length < MIN_ROW_SIZE) return NO_RECOMMENDATIONS;

  const now = Date.now();
  const seeds = collectSeeds(movies, series, history, now);
  if (seeds.size === 0) return NO_RECOMMENDATIONS;

  // IDF from the library (features only seen in history get the rarest weight).
  const libFeatures = new Map<LocalFile, Vector>();
  const df = new Map<string, number>();
  for (const item of catalog) {
    const v = featureVector(itemFeatures(item));
    libFeatures.set(item, v);
    for (const k of v.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  }
  const n = catalog.length;
  const weigh = (v: Vector): Vector => {
    const out: Vector = new Map();
    for (const [k, w] of v) out.set(k, w * (Math.log((n + 1) / ((df.get(k) ?? 0) + 1)) + 1));
    return out;
  };
  const vecs = new Map<LocalFile, Vector>();
  for (const [item, v] of libFeatures) vecs.set(item, weigh(v));

  // Taste profile. Long series are dampened (log) so one binge doesn't drown
  // out everything else; a film dropped early and left for weeks counts against.
  const profile: Vector = new Map();
  const seedVecs = new Map<Seed, Vector>();
  for (const seed of seeds.values()) {
    const vec = seed.item ? vecs.get(seed.item)! : weigh(featureVector(seed.features));
    seedVecs.set(seed, vec);
    let w = Math.log2(1 + seed.signal);
    const abandoned = !seed.isSeries && !seed.completed && seed.maxPercent < 0.5 && now - seed.latest > 21 * DAY_MS;
    if (abandoned) w *= -0.5;
    for (const [k, fw] of vec) profile.set(k, (profile.get(k) ?? 0) + w * fw);
  }
  for (const [k, w] of profile) if (w <= 0) profile.delete(k);
  if (profile.size === 0) return NO_RECOMMENDATIONS;
  const profileNorm = norm(profile);

  const watchedItems = new Set<LocalFile>();
  for (const s of seeds.values()) if (s.item) watchedItems.add(s.item);
  const candidates = catalog.filter((item) => {
    if (watchedItems.has(item)) return false;
    if (item.isFolder ? isSeriesWatched(item, progresses, profileId) : isWatched(item, progresses, profileId)) return false;
    return !isStartedNotFinished(item, progresses, profileId);
  });
  if (candidates.length < MIN_ROW_SIZE) return NO_RECOMMENDATIONS;

  const quality = new Map<LocalFile, number>();
  for (const item of candidates) {
    const r = isTmdbDisabled(item) ? 0 : getCachedForVideo(item)?.rating ?? 0;
    quality.set(item, r ? Math.max(-1, Math.min(1, (r - 6.5) / 2.5)) * 0.05 : 0);
  }

  const rows: RecommendationRow[] = [];
  const scored = candidates
    .map((item) => ({ item, score: cosine(profile, vecs.get(item)!, profileNorm) + quality.get(item)! }))
    .sort((a, b) => b.score - a.score);
  publishContext({ profile, profileNorm, vecs, seedVecs, quality, scored, profileId });
  const allRanked = scored.filter((r) => r.score > MIN_MAIN_SCORE).map((r) => r.item);
  const ranked = allRanked.slice(0, MAIN_ROW_SIZE);
  // Per-kind rows for the Movies and TV tabs, from the same taste profile.
  const byKind = (isSeries: boolean) => {
    const picks = allRanked.filter((item) => Boolean(item.isFolder) === isSeries).slice(0, MAIN_ROW_SIZE);
    return picks.length >= MIN_ROW_SIZE ? picks : [];
  };
  if (ranked.length >= MIN_ROW_SIZE) rows.push({ key: 'rec-main', title: 'Recommended for You', videos: ranked });

  // "Because you watched X": the most recent well-liked titles with enough
  // close matches, skipping what already leads the main row.
  const leading = new Set(ranked.slice(0, 10));
  const recent = [...seeds.values()]
    .filter((s) => s.completed || s.maxPercent >= 0.5)
    .sort((a, b) => b.latest - a.latest);
  let seedRows = 0;
  for (const seed of recent) {
    if (seedRows >= MAX_SEED_ROWS) break;
    const seedVec = seedVecs.get(seed)!;
    const seedNorm = norm(seedVec);
    const similar = candidates
      .filter((c) => !leading.has(c))
      .map((item) => ({ item, score: cosine(seedVec, vecs.get(item)!, seedNorm) + quality.get(item)! }))
      .filter((r) => r.score > MIN_SEED_SIMILARITY)
      .sort((a, b) => b.score - a.score)
      .slice(0, SEED_ROW_SIZE)
      .map((r) => r.item);
    if (similar.length < MIN_ROW_SIZE) continue;
    seedRows++;
    rows.push({ key: `rec-seed-${seed.title}`, title: `Because You Watched ${seed.title}`, videos: similar });
  }

  return { rows, movies: byKind(false), series: byKind(true) };
}

// ---------------------------------------------------------------------------
// Scores and explanations for the rest of the app (sorting, "why recommended").

interface Context {
  profile: Vector;
  profileNorm: number;
  vecs: Map<LocalFile, Vector>;
  seedVecs: Map<Seed, Vector>;
  quality: Map<LocalFile, number>;
  scored: { item: LocalFile; score: number }[];
  profileId: string;
}

let context: Context | null = null;
let scoreByPath = new Map<string, { score: number; item: LocalFile }>();
// Films and shows are scored separately so each kind's top pick reads 99%.
let bestScore = { movie: 0, series: 0 };
let version = 0;
const listeners = new Set<() => void>();

function publishContext(next: Context | null) {
  if (!next && !context) return;
  context = next;
  scoreByPath = new Map((next?.scored ?? []).map(({ item, score }) => [item.path, { score, item }]));
  const scored = next?.scored ?? [];
  bestScore = {
    movie: scored.find((s) => !s.item.isFolder)?.score ?? 0,
    series: scored.find((s) => s.item.isFolder)?.score ?? 0,
  };
  version++;
  // Recommendations are built during render; notify afterwards.
  queueMicrotask(() => listeners.forEach((fn) => fn()));
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Changes whenever recommendations are rebuilt; use in memo deps that sort by score. */
export function useRecommendationVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** Taste-match score of an unwatched title, or null (watched, in progress, no data). */
export function getRecommendationScore(path: string): number | null {
  return scoreByPath.get(path)?.score ?? null;
}

/** 1-99, relative to the best match of the same kind (film or show). Null if it isn't a real match. */
export function matchPercent(path: string): number | null {
  const entry = scoreByPath.get(path);
  if (!entry) return null;
  const best = entry.item.isFolder ? bestScore.series : bestScore.movie;
  if (best <= 0 || entry.score <= MIN_MAIN_SCORE) return null;
  return Math.max(1, Math.min(99, Math.round((entry.score / best) * 99)));
}

export interface RecommendationExplanation {
  percent: number;
  /** Rank among unwatched titles of the same kind, 1 = top pick. */
  rank: number;
  of: number;
  isSeries: boolean;
  /** Watched titles it's most like. */
  becauseYouWatched: string[];
  /** Directors, creators and actors shared with what you watch. */
  people: string[];
  genres: string[];
  decade: string | null;
  /** TMDB / AniList score, when it nudged this up. */
  rating: number | null;
}

/** Why a title is recommended, from the last build. Computed on demand. */
export function explainRecommendation(video: LocalFile): RecommendationExplanation | null {
  const ctx = context;
  const entry = scoreByPath.get(video.path);
  const percent = matchPercent(video.path);
  if (!ctx || !entry || percent == null) return null;
  const vec = ctx.vecs.get(entry.item);
  if (!vec) return null;

  // Each shared feature's share of the match (profile weight x item weight).
  const contributions: { key: string; value: number }[] = [];
  for (const [key, w] of vec) {
    const p = ctx.profile.get(key);
    if (p) contributions.push({ key, value: p * w });
  }
  const total = contributions.reduce((sum, c) => sum + c.value, 0) || 1;
  const top = (prefix: string, limit: number, minShare: number) =>
    contributions
      .filter((c) => c.key.startsWith(prefix) && c.value / total >= minShare)
      .sort((a, b) => b.value - a.value)
      .slice(0, limit)
      .map((c) => featureLabels.get(c.key) ?? c.key.slice(2));

  const vecNorm = norm(vec);
  const becauseYouWatched = [...ctx.seedVecs]
    .filter(([seed]) => seed.completed || seed.maxPercent >= 0.5)
    .map(([seed, sv]) => ({ title: seed.title, sim: cosine(vec, sv, vecNorm) }))
    .filter((s) => s.sim > MIN_SEED_SIMILARITY)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3)
    .map((s) => s.title);

  const decadeKey = [...vec.keys()].find((k) => k.startsWith('y:'));
  const decadeShare = decadeKey ? ((ctx.profile.get(decadeKey) ?? 0) * vec.get(decadeKey)!) / total : 0;
  const rating = (ctx.quality.get(entry.item) ?? 0) > 0 ? getCachedForVideo(entry.item)?.rating ?? null : null;

  const sameKind = ctx.scored.filter((s) => Boolean(s.item.isFolder) === Boolean(entry.item.isFolder)).map((s) => s.item);
  return {
    percent,
    rank: sameKind.indexOf(entry.item) + 1,
    of: sameKind.length,
    isSeries: Boolean(entry.item.isFolder),
    becauseYouWatched: [...new Set(becauseYouWatched)],
    people: top('p:', 3, 0.04),
    genres: top('g:', 3, 0.04),
    decade: decadeKey && decadeShare >= 0.08 ? `${decadeKey.slice(2)}s` : null,
    rating,
  };
}

/** Re-renders when recommendations change; null when the title isn't a recommendation. */
export function useRecommendationExplanation(video: LocalFile | null): RecommendationExplanation | null {
  const v = useRecommendationVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (video ? explainRecommendation(video) : null), [video, v]);
}
