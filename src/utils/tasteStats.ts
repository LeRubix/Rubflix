import type { LocalFile } from '../components/NetflixUI';
import type { WatchHistoryEntry } from './watchHistory';
import { collectSeeds, entrySeconds } from './recommendations';

/**
 * What the profile's history says about its viewing, for the Stats page. Built
 * from the same grouping the recommendations use, so what the user sees here is
 * what drives "Recommended for You".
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

export interface WeekStat {
  start: Date;
  seconds: number;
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
  weeks: WeekStat[];
}

const WEEKS = 12;
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfWeek(d: Date): Date {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); // Monday
  return s;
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

export function buildTasteStats(
  movies: LocalFile[],
  series: LocalFile[],
  history: WatchHistoryEntry[],
  filter: StatsFilter = 'all',
): TasteStats {
  const local = history.filter(
    (e) =>
      !/^https?:/i.test(e.path) &&
      (filter === 'all' || (filter === 'series') === (e.mediaType === 'episode')),
  );
  const seeds = [...collectSeeds(movies, series, local).values()].filter(
    (s) => filter === 'all' || (filter === 'series') === s.isSeries,
  );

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

  // Weekly activity, Monday-start weeks, oldest first.
  const thisWeek = startOfWeek(new Date());
  const weeks: WeekStat[] = Array.from({ length: WEEKS }, (_, i) => ({
    start: new Date(thisWeek.getTime() - (WEEKS - 1 - i) * 7 * DAY_MS),
    seconds: 0,
  }));
  let since: Date | null = null;
  let totalSeconds = 0;
  for (const e of local) {
    const at = new Date(e.watchedAt);
    if (Number.isNaN(at.getTime())) continue;
    if (!since || at < since) since = at;
    const secs = entrySeconds(e);
    totalSeconds += secs;
    const idx = Math.floor((startOfWeek(at).getTime() - weeks[0].start.getTime()) / (7 * DAY_MS));
    if (idx >= 0 && idx < WEEKS) weeks[idx].seconds += secs;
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
    weeks,
  };
}
