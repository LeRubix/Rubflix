import type { LocalFile } from '../components/NetflixUI';
import type { WatchHistoryEntry } from './watchHistory';
import { collectSeeds, entrySeconds, localDay, type Seed } from './recommendations';
import { cachedMeta, normaliseTitle, type LetterboxdFilm } from './letterboxd';

/**
 * What the profile's history says about its viewing, for the Stats page. Built
 * from the same grouping the recommendations use, so what the user sees here is
 * what drives "Recommended for You". An imported Letterboxd diary adds the films
 * watched elsewhere; a film in both counts once.
 */

export interface StatBar {
  label: string;
  /** 0..1 share of weighted viewing that includes this. */
  share: number;
}

export interface PersonStat {
  name: string;
  titles: string[];
}

export interface TitleStat {
  title: string;
  seconds: number;
  isSeries: boolean;
  plays: number;
  item?: LocalFile;
}

/** One column of the activity chart: a day, week or month. */
export interface PeriodStat {
  start: Date;
  seconds: number;
}

export interface YearStat {
  year: number;
  films: number;
}

export interface RatingStats {
  count: number;
  average: number;
  /** Half-star buckets 0.5 … 5. */
  buckets: { stars: number; count: number }[];
  /** Directors with at least two rated films, best average first. */
  directors: { name: string; average: number; films: number }[];
}

export interface LetterboxdStats {
  films: number;
  /** Films only known from Letterboxd. */
  added: number;
  /** Films also in this profile's history (counted once). */
  overlap: number;
  /** Diary watches of films in history that don't line up with a watch here (cinema, other services...). */
  extraWatches: number;
  /** Time added from Letterboxd, estimated from TMDB runtimes. */
  estimatedSeconds: number;
}

export interface TasteStats {
  totalSeconds: number;
  titles: number;
  movies: number;
  series: number;
  episodes: number;
  finishedMovies: number;
  since: Date | null;
  genres: StatBar[];
  decades: StatBar[];
  kinds: StatBar[];
  makers: PersonStat[];
  actors: PersonStat[];
  topTitles: TitleStat[];
  activity: PeriodStat[];
  activityUnit: ActivityUnit;
  years: YearStat[];
  ratings: RatingStats | null;
  letterboxd: LetterboxdStats | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfWeek(d: Date): Date {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); // Monday
  return s;
}

/** YYYY-MM-DD as a local date. */
function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function rankShares(weights: Map<string, number>, total: number, limit: number): StatBar[] {
  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label, w]) => ({ label, share: total > 0 ? Math.min(1, w / total) : 0 }));
}

function rankPeople(people: Map<string, { name: string; weight: number; titles: Set<string> }>, limit: number): PersonStat[] {
  return [...people.values()]
    .sort((a, b) => b.titles.size - a.titles.size || b.weight - a.weight)
    .slice(0, limit)
    .map((p) => ({ name: p.name, titles: [...p.titles] }));
}

export type StatsFilter = 'all' | 'movies' | 'series';
export type ActivityUnit = 'day' | 'week' | 'month' | 'year';
/** Whole local days, both included. */
export interface CustomRange {
  from: Date;
  to: Date;
}
export type StatsRange = '7d' | '30d' | '90d' | '1y' | 'all' | CustomRange;

/** First day a range includes (today counts as a day), or null for all time. */
export function rangeStart(range: StatsRange, now = new Date()): Date | null {
  if (typeof range === 'object') return range.from;
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  switch (range) {
    case '7d': return new Date(y, m, d - 6);
    case '30d': return new Date(y, m, d - 29);
    case '90d': return new Date(y, m, d - 89);
    case '1y': return new Date(y - 1, m, d + 1);
    default: return null;
  }
}

/** Midnight after a custom range's last day; null when a range runs to now. */
export function rangeEnd(range: StatsRange): Date | null {
  return typeof range === 'object' ? new Date(range.to.getFullYear(), range.to.getMonth(), range.to.getDate() + 1) : null;
}

/** Chart columns covering the range, oldest first, in a unit that suits its length. */
export function activityPeriods(range: StatsRange, now = new Date()): { unit: ActivityUnit; starts: Date[] } {
  const to = typeof range === 'object' ? range.to : now;
  const [y, m, d] = [to.getFullYear(), to.getMonth(), to.getDate()];
  // "All time" charts the last 12 weeks.
  const from = rangeStart(range, now) ?? new Date(y, m, d - 7 * 11);
  const days = Math.round((new Date(y, m, d).getTime() - from.getTime()) / DAY_MS) + 1;
  const unit: ActivityUnit = days <= 31 ? 'day' : days <= 120 ? 'week' : days <= 750 ? 'month' : 'year';
  let at = unit === 'day' ? from
    : unit === 'week' ? startOfWeek(from)
    : new Date(from.getFullYear(), unit === 'month' ? from.getMonth() : 0, 1);
  const starts: Date[] = [];
  while (at <= to) {
    starts.push(at);
    const [ay, am, ad] = [at.getFullYear(), at.getMonth(), at.getDate()];
    at = unit === 'day' ? new Date(ay, am, ad + 1)
      : unit === 'week' ? new Date(ay, am, ad + 7)
      : unit === 'month' ? new Date(ay, am + 1, 1)
      : new Date(ay + 1, 0, 1);
  }
  return { unit, starts };
}

/** A diary date within a day of a watch here is the same viewing (time zones, late nights). */
function nearAny(day: string, days: Set<string>): boolean {
  if (days.has(day)) return true;
  const t = parseDay(day).getTime();
  return days.has(localDay(new Date(t - DAY_MS))) || days.has(localDay(new Date(t + DAY_MS)));
}

export function buildTasteStats(
  movies: LocalFile[],
  series: LocalFile[],
  history: WatchHistoryEntry[],
  filter: StatsFilter = 'all',
  letterboxd: LetterboxdFilm[] = [],
  range: StatsRange = 'all',
): TasteStats {
  const from = rangeStart(range);
  const end = rangeEnd(range);
  const inRange = (at: Date) => (!from || at >= from) && (!end || at < end);
  const local = history.filter(
    (e) =>
      !/^https?:/i.test(e.path) &&
      (!from || inRange(new Date(e.watchedAt))) &&
      (filter === 'all' || (filter === 'series') === (e.mediaType === 'episode')),
  );
  const seeds = [...collectSeeds(movies, series, local).values()].filter(
    (s) => filter === 'all' || (filter === 'series') === s.isSeries,
  );

  const periods = activityPeriods(range);
  const activity: PeriodStat[] = periods.starts.map((start) => ({ start, seconds: 0 }));
  const addActivity = (at: Date, secs: number) => {
    const period = activity.findLast((p) => p.start <= at);
    if (period) period.seconds += secs;
  };
  let since: Date | null = null;
  const noteSince = (at: Date) => {
    if (!since || at < since) since = at;
  };

  let totalSeconds = 0;
  for (const e of local) {
    const at = new Date(e.watchedAt);
    if (Number.isNaN(at.getTime())) continue;
    noteSince(at);
    const secs = entrySeconds(e);
    totalSeconds += secs;
    addActivity(at, secs);
  }

  // Films watched per year: days a film was watched here, plus Letterboxd diary watches.
  const filmYears = new Map<number, number>();
  const addFilmYear = (day: string) => {
    const y = Number(day.slice(0, 4));
    if (y > 1900) filmYears.set(y, (filmYears.get(y) ?? 0) + 1);
  };
  for (const s of seeds) if (!s.isSeries) s.watchDays.forEach(addFilmYear);

  // --- Letterboxd ---
  let lbStats: LetterboxdStats | null = null;
  let ratings: RatingStats | null = null;
  // In a range only dated diary watches count; films just marked as watched have no date.
  const lbFilms = filter === 'series'
    ? []
    : !from
      ? letterboxd
      : letterboxd
          .map((f) => ({ ...f, markedAt: undefined, watchedDates: f.watchedDates.filter((day) => inRange(parseDay(day))) }))
          .filter((f) => f.watchedDates.length > 0);
  if (lbFilms.length) {
    const byMovieId = new Map<number, Seed>();
    const byTitle = new Map<string, Seed>();
    for (const s of seeds) {
      if (s.isSeries) continue;
      const id = s.features.meta?.movieId;
      if (id) byMovieId.set(id, s);
      const t = normaliseTitle(s.title);
      const y = s.features.year || s.features.meta?.year || '';
      byTitle.set(`${t}|${y}`, s);
      if (!byTitle.has(`${t}|`)) byTitle.set(`${t}|`, s);
    }

    lbStats = { films: lbFilms.length, added: 0, overlap: 0, extraWatches: 0, estimatedSeconds: 0 };
    for (const film of lbFilms) {
      const meta = cachedMeta(film) ?? null;
      const year = film.year || meta?.year || undefined;
      const title = normaliseTitle(film.name);
      const match =
        (meta?.movieId ? byMovieId.get(meta.movieId) : undefined) ??
        byTitle.get(`${title}|${year ?? ''}`) ??
        (meta ? byTitle.get(`${normaliseTitle(film.name)}|`) : undefined);
      const runtime = (meta?.runtimeMinutes ?? 0) * 60;
      for (const day of [...film.watchedDates, film.markedAt]) if (day) noteSince(parseDay(day));

      const countWatch = (day: string | undefined) => {
        totalSeconds += runtime;
        lbStats!.estimatedSeconds += runtime;
        if (day) {
          addActivity(parseDay(day), runtime);
          addFilmYear(day);
        }
      };

      if (match) {
        lbStats.overlap++;
        for (const day of film.watchedDates) {
          if (nearAny(day, match.watchDays)) continue;
          lbStats.extraWatches++;
          match.plays++;
          match.seconds += runtime;
          match.watchDays.add(day);
          countWatch(day);
        }
      } else {
        lbStats.added++;
        const days = film.watchedDates.length ? film.watchedDates : [undefined];
        days.forEach(countWatch);
        seeds.push({
          title: film.name,
          isSeries: false,
          features: { genres: meta?.genres ?? [], meta, year, kind: 'movie' },
          signal: 0,
          latest: 0,
          maxPercent: 1,
          completed: true,
          seconds: runtime * days.length,
          plays: days.length,
          watchDays: new Set(film.watchedDates),
        });
      }
    }

    const rated = lbFilms.filter((f) => f.rating != null);
    if (rated.length) {
      const buckets = Array.from({ length: 10 }, (_, i) => ({ stars: (i + 1) / 2, count: 0 }));
      const directors = new Map<string, { sum: number; films: number }>();
      let sum = 0;
      for (const f of rated) {
        const r = f.rating!;
        sum += r;
        buckets[Math.min(9, Math.max(0, Math.round(r * 2) - 1))].count++;
        const director = cachedMeta(f)?.director;
        if (director) {
          const d = directors.get(director) ?? { sum: 0, films: 0 };
          d.sum += r;
          d.films++;
          directors.set(director, d);
        }
      }
      ratings = {
        count: rated.length,
        average: sum / rated.length,
        buckets,
        directors: [...directors.entries()]
          .filter(([, d]) => d.films >= 2)
          .map(([name, d]) => ({ name, average: d.sum / d.films, films: d.films }))
          .sort((a, b) => b.average - a.average || b.films - a.films)
          .slice(0, 6),
      };
    }
  }

  // --- Taste aggregates over every title (library history + Letterboxd) ---
  const genres = new Map<string, number>();
  const decades = new Map<string, number>();
  const kinds = new Map<string, number>();
  const makers = new Map<string, { name: string; weight: number; titles: Set<string> }>();
  const actors = new Map<string, { name: string; weight: number; titles: Set<string> }>();
  let total = 0;

  const addPerson = (
    map: Map<string, { name: string; weight: number; titles: Set<string> }>,
    name: string,
    w: number,
    title: string,
  ) => {
    const key = name.toLowerCase();
    const p = map.get(key) ?? { name, weight: 0, titles: new Set<string>() };
    p.weight += w;
    p.titles.add(title);
    map.set(key, p);
  };

  for (const seed of seeds) {
    // Same dampening as the recommendations: a long binge counts, but not 40x.
    const w = Math.log2(1 + seed.plays);
    total += w;
    const { genres: g, meta, year, kind } = seed.features;
    for (const name of new Set(g)) genres.set(name, (genres.get(name) ?? 0) + w);
    const y = Number.parseInt(year || meta?.year || '', 10);
    if (y > 1900) {
      const d = `${Math.floor(y / 10) * 10}s`;
      decades.set(d, (decades.get(d) ?? 0) + w);
    }
    const kindLabel = kind === 'anime' ? 'Anime' : kind === 'series' ? 'TV' : 'Movies';
    kinds.set(kindLabel, (kinds.get(kindLabel) ?? 0) + w);
    if (meta?.director) addPerson(makers, meta.director, w * 2, seed.title);
    for (const c of meta?.creators ?? []) addPerson(makers, c, w * 2, seed.title);
    (meta?.cast ?? []).slice(0, 5).forEach((name, i) => addPerson(actors, name, w * (1 - i * 0.15), seed.title));
  }

  const seriesSeeds = seeds.filter((s) => s.isSeries);
  const movieSeeds = seeds.filter((s) => !s.isSeries);

  return {
    totalSeconds,
    titles: seeds.length,
    movies: movieSeeds.length,
    series: seriesSeeds.length,
    episodes: seriesSeeds.reduce((n, s) => n + s.plays, 0),
    finishedMovies: movieSeeds.filter((s) => s.completed).length,
    since,
    genres: rankShares(genres, total, 8),
    decades: [...decades.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, w]) => ({ label, share: total > 0 ? w / total : 0 })),
    kinds: rankShares(kinds, total, 3),
    makers: rankPeople(makers, 6),
    actors: rankPeople(actors, 8),
    topTitles: seeds
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, 6)
      .map((s) => ({ title: s.title, seconds: s.seconds, isSeries: s.isSeries, plays: s.plays, item: s.item })),
    activity,
    activityUnit: periods.unit,
    years: [...filmYears.entries()].sort((a, b) => a[0] - b[0]).map(([year, films]) => ({ year, films })),
    ratings,
    letterboxd: lbStats,
  };
}
