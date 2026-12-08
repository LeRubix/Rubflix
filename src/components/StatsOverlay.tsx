import { useMemo, useState } from 'react';
import { BarChart3, X, Clock, Film, Tv, CheckCircle2, ShieldCheck } from 'lucide-react';
import { motion } from 'framer-motion';
import type { LocalFile } from './NetflixUI';
import { useWatchHistory } from '../hooks/useWatchHistory';
import { buildTasteStats, type PersonStat, type StatBar, type StatsFilter, type TasteStats } from '../utils/tasteStats';

function formatHours(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m}m`;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function Section({ title, hint, children, className = '' }: { title: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg bg-white/[0.03] border border-white/[0.06] p-5 ${className}`}>
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        {hint && <p className="text-xs text-gray-500 mt-0.5">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Tile({ icon: Icon, label, value, detail }: { icon: typeof Clock; label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-5">
      <div className="flex items-center gap-2 text-xs text-gray-400">
        <Icon className="w-4 h-4" />
        {label}
      </div>
      <div className="mt-2 text-3xl font-bold text-white tabular-nums">{value}</div>
      {detail && <div className="mt-1 text-xs text-gray-500">{detail}</div>}
    </div>
  );
}

/** Horizontal share bars: label, bar, percentage. Bars are scaled to the largest. */
function ShareBars({ bars, accent }: { bars: StatBar[]; accent: string }) {
  const max = Math.max(...bars.map((b) => b.share), 0.0001);
  return (
    <ul className="space-y-2.5">
      {bars.map((b) => (
        <li key={b.label} className="grid grid-cols-[7.5rem_1fr_3rem] items-center gap-3 text-sm" title={`${b.label}: in ${Math.round(b.share * 100)}% of what you watch`}>
          <span className="text-gray-300 truncate">{b.label}</span>
          <span className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
            <motion.span
              className="block h-full rounded-full"
              style={{ backgroundColor: accent }}
              initial={{ width: 0 }}
              animate={{ width: `${(b.share / max) * 100}%` }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
            />
          </span>
          <span className="text-right text-gray-400 tabular-nums">{Math.round(b.share * 100)}%</span>
        </li>
      ))}
    </ul>
  );
}

function PeopleList({ people }: { people: PersonStat[] }) {
  return (
    <ul className="divide-y divide-white/[0.06]">
      {people.map((p) => (
        <li key={p.name} className="flex items-baseline justify-between gap-4 py-2 text-sm">
          <span className="text-gray-200 truncate">{p.name}</span>
          <span className="text-xs text-gray-500 truncate text-right" title={p.titles.join(', ')}>
            {p.titles.length > 1 ? `${p.titles.length} titles` : p.titles[0]}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Weekly viewing columns with a hover readout. */
function WeeklyChart({ weeks, accent }: { weeks: TasteStats['weeks']; accent: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...weeks.map((w) => w.seconds), 1);
  const fmt = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const total = weeks.reduce((n, w) => n + w.seconds, 0);
  return (
    <div>
      <div className="text-xs text-gray-400 mb-3 h-4">
        {hover == null ? (
          <>
            <span className="text-white font-semibold tabular-nums">{formatHours(total)}</span> in total
          </>
        ) : (
          <>
            <span className="text-white font-semibold tabular-nums">{formatHours(weeks[hover].seconds)}</span> week of{' '}
            {fmt(weeks[hover].start)}
          </>
        )}
      </div>
      <div className="flex items-end gap-1.5 h-32 border-b border-white/[0.08]" onMouseLeave={() => setHover(null)}>
        {weeks.map((w, i) => (
          <div key={i} className="flex-1 h-full flex items-end cursor-default" onMouseEnter={() => setHover(i)}>
            <motion.div
              className="w-full rounded-t"
              style={{ backgroundColor: accent, opacity: hover == null || hover === i ? 1 : 0.45 }}
              initial={{ height: 0 }}
              animate={{ height: w.seconds > 0 ? `${Math.max(3, (w.seconds / max) * 100)}%` : '0%' }}
              transition={{ duration: 0.5, ease: 'easeOut', delay: i * 0.02 }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-gray-500 mt-1.5">
        <span>{fmt(weeks[0].start)}</span>
        <span>This week</span>
      </div>
    </div>
  );
}

export function StatsOverlay({
  profileId,
  movies,
  series,
  accentColor,
  onClose,
  onInfo,
}: {
  profileId: string;
  movies: LocalFile[];
  series: LocalFile[];
  accentColor: string;
  onClose: () => void;
  onInfo: (video: LocalFile) => void;
}) {
  const history = useWatchHistory(profileId);
  const [filter, setFilter] = useState<StatsFilter>('all');
  const stats = useMemo(() => buildTasteStats(movies, series, history, filter), [movies, series, history, filter]);
  const accent = accentColor || '#E50914';
  const empty = stats.titles === 0;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25, ease: 'easeOut' }}
      className="fixed top-20 left-0 right-0 bottom-0 z-40 bg-[#141414] flex flex-col"
    >
      <div className="flex items-center justify-between gap-4 px-6 md:px-10 py-4 shrink-0 border-b border-gray-800/50">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-5 h-5 text-gray-400" />
          <h2 className="text-lg font-bold text-white">Your stats</h2>
          {stats.since && (
            <span className="text-sm text-gray-500">
              since {stats.since.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div role="tablist" aria-label="Show stats for" className="flex rounded-full bg-white/[0.06] p-0.5">
            {([['all', 'All'], ['movies', 'Movies'], ['series', 'Series']] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={filter === value}
                onClick={() => setFilter(value)}
                className={`relative px-4 py-1.5 text-sm font-semibold rounded-full transition-colors ${
                  filter === value ? 'text-black' : 'text-gray-300 hover:text-white'
                }`}
              >
                {filter === value && (
                  <motion.span layoutId="stats-filter-pill" className="absolute inset-0 rounded-full bg-white" transition={{ duration: 0.2, ease: 'easeOut' }} />
                )}
                <span className="relative">{label}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-full hover:bg-white/10 transition" aria-label="Close stats">
            <X className="w-5 h-5 text-white" />
          </button>
        </div>
      </div>

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: 'easeOut' }}
        className="flex-1 min-h-0 overflow-y-auto px-6 md:px-10 py-6"
      >
        {empty ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-gray-400">
            <BarChart3 className="w-10 h-10 mb-3 text-gray-600" />
            <p className="text-white font-semibold">Nothing to show yet</p>
            <p className="text-sm mt-1 max-w-sm">
              {filter === 'movies'
                ? 'Watch a few films and your movie stats will appear here.'
                : filter === 'series'
                  ? 'Watch a few episodes and your series stats will appear here.'
                  : 'Watch a few films or episodes and your stats and interests will appear here.'}
            </p>
          </div>
        ) : (
          <div className="max-w-6xl mx-auto space-y-4">
            <div className={`grid grid-cols-2 gap-4 ${filter === 'all' ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
              <Tile icon={Clock} label="Time watched" value={formatHours(stats.totalSeconds)} />
              {filter !== 'series' && (
                <Tile icon={Film} label="Movies" value={String(stats.movies)} detail={`${stats.finishedMovies} finished`} />
              )}
              {filter !== 'movies' && (
                <Tile
                  icon={Tv}
                  label="Series"
                  value={String(stats.series)}
                  detail={filter === 'all' ? `${stats.episodes} episode${stats.episodes === 1 ? '' : 's'}` : 'started'}
                />
              )}
              {filter === 'all' ? (
                <Tile icon={CheckCircle2} label="Titles" value={String(stats.titles)} detail="movies and series" />
              ) : filter === 'movies' ? (
                <Tile icon={CheckCircle2} label="Finished" value={String(stats.finishedMovies)} detail={`of ${stats.movies} started`} />
              ) : (
                <Tile icon={CheckCircle2} label="Episodes" value={String(stats.episodes)} detail={`across ${stats.series} series`} />
              )}
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              <Section title="Last 12 weeks" hint="Time spent watching each week">
                <WeeklyChart weeks={stats.weeks} accent={accent} />
              </Section>
              <Section title="Most watched" hint="By time spent">
                <ul className="divide-y divide-white/[0.06]">
                  {stats.topTitles.map((t) => (
                    <li key={t.title} className="flex items-center justify-between gap-4 py-2 text-sm">
                      {t.item ? (
                        <button type="button" onClick={() => onInfo(t.item!)} className="text-gray-200 hover:text-white hover:underline underline-offset-2 truncate text-left">
                          {t.title}
                        </button>
                      ) : (
                        <span className="text-gray-200 truncate">{t.title}</span>
                      )}
                      <span className="text-xs text-gray-500 shrink-0 tabular-nums">
                        {formatHours(t.seconds)}
                        {t.isSeries && ` · ${t.plays} ep${t.plays === 1 ? '' : 's'}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              <Section title="Favourite genres" hint="How much of what you watch includes each genre">
                {stats.genres.length > 0 ? <ShareBars bars={stats.genres} accent={accent} /> : <p className="text-sm text-gray-500">No genre info yet.</p>}
              </Section>
              <div className="grid gap-4">
                {filter === 'all' && (
                  <Section title="Movies vs TV">
                    <ShareBars bars={stats.kinds} accent={accent} />
                  </Section>
                )}
                {stats.decades.length > 0 && (
                  <Section title="Decades">
                    <ShareBars bars={stats.decades} accent={accent} />
                  </Section>
                )}
              </div>
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              <Section title="Directors and creators" hint="Behind what you watch most">
                {stats.makers.length > 0 ? <PeopleList people={stats.makers} /> : <p className="text-sm text-gray-500">Open a title's info to load its credits.</p>}
              </Section>
              <Section title="Actors" hint="Who you see most">
                {stats.actors.length > 0 ? <PeopleList people={stats.actors} /> : <p className="text-sm text-gray-500">Open a title's info to load its credits.</p>}
              </Section>
            </div>

            <p className="flex items-start gap-2 text-xs text-gray-500 pt-2 pb-4">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              Built from this profile's watch history and the titles' public info (genres, credits, year). It stays on this
              device and is what powers your recommendations. Removing entries from your history removes them here too.
            </p>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
