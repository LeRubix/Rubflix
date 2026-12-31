import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, X, Clock, Film, Tv, CheckCircle2, ShieldCheck, Upload, Loader2, Star, Database, Download, FileUp, Eraser, ChevronDown } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import type { LocalFile } from './NetflixUI';
import { useWatchHistory } from '../hooks/useWatchHistory';
import { buildTasteStats, type PersonStat, type RatingStats, type StatBar, type StatsFilter, type ActivityUnit, type CustomRange, type StatsRange, type TasteStats, type YearStat } from '../utils/tasteStats';
import { LETTERBOXD_DATA_VERSION, importLetterboxdFiles, matchLetterboxdFilms, removeLetterboxd, useLetterboxd, useLetterboxdMatching } from '../utils/letterboxd';
import { DateRangePicker } from './DateRangePicker';
import { ConfirmDialog } from './ConfirmDialog';
import { exportKudflixData, importKudflixData } from '../utils/kudflixData';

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

const FILTERS = [['all', 'All'], ['movies', 'Movies'], ['series', 'Series']] as const;
const RANGES = [['7d', '7d'], ['30d', '30d'], ['90d', '90d'], ['1y', '1y'], ['all', 'All time']] as const;
const RANGE_TITLES = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '1y': 'Last year', all: 'Last 12 weeks' };

/** Activity chart wording per column size. `prefix` goes before a column's date. */
const UNITS: Record<ActivityUnit, { prefix: string; current: string; format: Intl.DateTimeFormatOptions }> = {
  day: { prefix: 'on', current: 'Today', format: { day: 'numeric', month: 'short' } },
  week: { prefix: 'week of', current: 'This week', format: { day: 'numeric', month: 'short' } },
  month: { prefix: 'in', current: 'This month', format: { month: 'short', year: 'numeric' } },
  year: { prefix: 'in', current: 'This year', format: { year: 'numeric' } },
};

function formatRange({ from, to }: CustomRange): string {
  const thisYear = new Date().getFullYear();
  const year = from.getFullYear() !== thisYear || to.getFullYear() !== thisYear ? ('numeric' as const) : undefined;
  const fmt = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year });
  return from.getTime() === to.getTime() ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
}

function PillTabs<T extends string>({ label, value, onChange, options }: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly (readonly [T, string])[];
}) {
  return (
    <div role="tablist" aria-label={label} className="flex rounded-full bg-white/[0.06] p-0.5">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={`relative px-3.5 py-1.5 text-sm font-semibold rounded-full whitespace-nowrap transition-colors ${
            value === id ? 'text-black' : 'text-gray-300 hover:text-white'
          }`}
        >
          {value === id && (
            <motion.span layoutId={`stats-pill-${label}`} className="absolute inset-0 rounded-full bg-white" transition={{ duration: 0.2, ease: 'easeOut' }} />
          )}
          <span className="relative">{text}</span>
        </button>
      ))}
    </div>
  );
}

/** Preset time ranges, plus "Custom" with a calendar. */
function RangeControl({ value, onChange }: { value: StatsRange; onChange: (value: StatsRange) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const custom = typeof value === 'object' ? value : null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <PillTabs
        label="Time range"
        value={typeof value === 'object' ? 'custom' : value}
        options={[...RANGES, ['custom', custom ? formatRange(custom) : 'Custom']]}
        onChange={(id) => {
          setOpen(id === 'custom' && !open);
          if (id !== 'custom') onChange(id);
        }}
      />
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="absolute right-0 top-full mt-2 z-50"
          >
            <DateRangePicker
              value={custom}
              onChange={(next) => {
                onChange(next);
                setOpen(false);
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Viewing per day, week, month or year with a hover readout. */
function ActivityChart({ periods, unit, toNow, accent }: { periods: TasteStats['activity']; unit: ActivityUnit; toNow: boolean; accent: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...periods.map((w) => w.seconds), 1);
  const { prefix, current, format } = UNITS[unit];
  const fmt = (d: Date) => d.toLocaleDateString(undefined, format);
  const total = periods.reduce((n, w) => n + w.seconds, 0);
  return (
    <div>
      <div className="text-xs text-gray-400 mb-3 h-4">
        {hover == null ? (
          <>
            <span className="text-white font-semibold tabular-nums">{formatHours(total)}</span> in total
          </>
        ) : (
          <>
            <span className="text-white font-semibold tabular-nums">{formatHours(periods[hover].seconds)}</span> {prefix}{' '}
            {fmt(periods[hover].start)}
          </>
        )}
      </div>
      <div className="flex items-end gap-1.5 h-32 border-b border-white/[0.08]" onMouseLeave={() => setHover(null)}>
        {periods.map((w, i) => (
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
        <span>{fmt(periods[0].start)}</span>
        {(toNow || periods.length > 1) && <span>{toNow ? current : fmt(periods[periods.length - 1].start)}</span>}
      </div>
    </div>
  );
}

/** Half-star rating distribution, Letterboxd style. */
function RatingChart({ ratings, accent }: { ratings: RatingStats; accent: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...ratings.buckets.map((b) => b.count), 1);
  const stars = (n: number) => `${n % 1 ? n.toFixed(1) : n} star${n === 1 ? '' : 's'}`;
  return (
    <div>
      <div className="text-xs text-gray-400 mb-3 h-4">
        {hover == null ? (
          <>
            <span className="text-white font-semibold tabular-nums">{ratings.average.toFixed(1)}</span> average across{' '}
            {ratings.count} rated film{ratings.count === 1 ? '' : 's'}
          </>
        ) : (
          <>
            <span className="text-white font-semibold tabular-nums">{ratings.buckets[hover].count}</span> rated{' '}
            {stars(ratings.buckets[hover].stars)}
          </>
        )}
      </div>
      <div className="flex items-end gap-1.5 h-28 border-b border-white/[0.08]" onMouseLeave={() => setHover(null)}>
        {ratings.buckets.map((b, i) => (
          <div key={b.stars} className="flex-1 h-full flex items-end cursor-default" onMouseEnter={() => setHover(i)}>
            <motion.div
              className="w-full rounded-t"
              style={{ backgroundColor: accent, opacity: hover == null || hover === i ? 1 : 0.45 }}
              initial={{ height: 0 }}
              animate={{ height: b.count > 0 ? `${Math.max(3, (b.count / max) * 100)}%` : '0%' }}
              transition={{ duration: 0.5, ease: 'easeOut', delay: i * 0.02 }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between items-center text-[11px] text-gray-500 mt-1.5">
        <span className="flex items-center gap-0.5"><Star className="w-3 h-3 fill-current" /> ½</span>
        <span className="flex items-center gap-0.5">5 <Star className="w-3 h-3 fill-current" /></span>
      </div>
      {ratings.directors.length > 0 && (
        <div className="mt-5">
          <div className="text-xs text-gray-500 mb-1">Highest-rated directors</div>
          <ul className="divide-y divide-white/[0.06]">
            {ratings.directors.map((d) => (
              <li key={d.name} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                <span className="text-gray-200 truncate">{d.name}</span>
                <span className="text-xs text-gray-500 tabular-nums shrink-0">
                  {d.average.toFixed(1)} avg · {d.films} films
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Films watched per calendar year (the last ten with any). */
function YearsChart({ years, accent }: { years: YearStat[]; accent: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = years.slice(-10);
  const max = Math.max(...shown.map((y) => y.films), 1);
  return (
    <div>
      <div className="text-xs text-gray-400 mb-3 h-4">
        {hover == null ? (
          <>
            <span className="text-white font-semibold tabular-nums">{shown.reduce((n, y) => n + y.films, 0)}</span> film watches
          </>
        ) : (
          <>
            <span className="text-white font-semibold tabular-nums">{shown[hover].films}</span> in {shown[hover].year}
          </>
        )}
      </div>
      <div className="flex items-end gap-1.5 h-28 border-b border-white/[0.08]" onMouseLeave={() => setHover(null)}>
        {shown.map((y, i) => (
          <div key={y.year} className="flex-1 h-full flex items-end cursor-default" onMouseEnter={() => setHover(i)}>
            <motion.div
              className="w-full rounded-t"
              style={{ backgroundColor: accent, opacity: hover == null || hover === i ? 1 : 0.45 }}
              initial={{ height: 0 }}
              animate={{ height: `${Math.max(3, (y.films / max) * 100)}%` }}
              transition={{ duration: 0.5, ease: 'easeOut', delay: i * 0.02 }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-gray-500 mt-1.5">
        <span>{shown[0].year}</span>
        <span>{shown[shown.length - 1].year}</span>
      </div>
    </div>
  );
}

type DataMenuItem = { label: string; hint: string; icon: typeof Download; onClick: () => void; danger?: boolean };

/** "Data" dropdown: export / import this profile's Kudflix data, clear the Letterboxd import. */
function DataMenu({ items, busy }: { items: (DataMenuItem | 'divider')[]; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold text-gray-200 transition ${
          open ? 'bg-white/[0.14]' : 'bg-white/[0.06] hover:bg-white/[0.12]'
        }`}
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
        Data
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            style={{ transformOrigin: 'top right' }}
            className="absolute right-0 top-full mt-2 w-72 z-50 rounded-md border border-white/10 bg-[#181818]/95 backdrop-blur-md shadow-2xl shadow-black/60 overflow-hidden py-1"
          >
            {items.map((item, i) =>
              item === 'divider' ? (
                <div key={`d${i}`} className="my-1 border-t border-white/10" />
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                  className={`w-full flex items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/10 ${
                    item.danger ? 'text-red-300 hover:text-red-200' : 'text-gray-300 hover:text-white'
                  }`}
                >
                  <item.icon className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="min-w-0">
                    <span className="block text-sm">{item.label}</span>
                    <span className="block text-xs text-gray-500">{item.hint}</span>
                  </span>
                </button>
              ),
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Letterboxd import (with matching progress) and the Data menu. */
function StatsDataControls({ profileId }: { profileId: string }) {
  const data = useLetterboxd(profileId);
  const matching = useLetterboxdMatching();
  const letterboxdInput = useRef<HTMLInputElement>(null);
  const dataInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // Pick up where matching left off (new films, app restarted mid-way).
  useEffect(() => {
    if (data) void matchLetterboxdFilms(profileId);
  }, [data, profileId]);

  useEffect(() => {
    if (!message || message.error) return;
    const t = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(t);
  }, [message]);

  const outdated = data != null && (data.version ?? 1) < LETTERBOXD_DATA_VERSION;

  const run = async (task: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await task();
      if (text) setMessage({ text });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Something went wrong', error: true });
    } finally {
      setBusy(false);
    }
  };

  const onLetterboxdFiles = (list: FileList | null) => {
    const picked = list ? [...list] : [];
    if (letterboxdInput.current) letterboxdInput.current.value = '';
    if (picked.length === 0) return;
    void run(async () => {
      const { films } = await importLetterboxdFiles(profileId, picked);
      return `Imported ${films} film${films === 1 ? '' : 's'} from Letterboxd`;
    });
  };

  const onDataFile = (list: FileList | null) => {
    const file = list?.[0];
    if (dataInput.current) dataInput.current.value = '';
    if (!file) return;
    void run(async () => {
      const r = await importKudflixData(profileId, file);
      const parts = [
        r.historyAdded > 0
          ? `Added ${r.historyAdded} history entr${r.historyAdded === 1 ? 'y' : 'ies'}`
          : r.historyExisting > 0
            ? 'History was already up to date'
            : null,
        r.letterboxdFilms != null ? `restored ${r.letterboxdFilms} Letterboxd films` : null,
      ].filter(Boolean);
      return parts.length ? parts.join(', ') : 'Nothing new in that file';
    });
  };

  const exportData = () =>
    void run(async () => {
      const result = await exportKudflixData(profileId);
      if (result.canceled) return null;
      if (!result.ok) throw new Error(result.error || 'Export failed');
      return 'Exported your Kudflix data';
    });

  const pct = matching.total ? Math.round((matching.done / matching.total) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      {message && (
        <span className={`text-xs max-w-xs truncate ${message.error ? 'text-red-400' : 'text-gray-400'}`} title={message.text}>
          {message.text}
        </span>
      )}
      {!message && outdated && (
        <span className="text-xs text-amber-400 max-w-xs truncate" title="An earlier version also counted films on your watchlist. Import your export again to fix your stats.">
          Import again to fix: watchlist was counted
        </span>
      )}
      {!message && !outdated && matching.running && (
        <span className="flex items-center gap-1.5 text-xs text-gray-400 tabular-nums" title="Looking up genres, credits and runtimes">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Matching films {pct}%
        </span>
      )}
      <input
        ref={letterboxdInput}
        type="file"
        accept=".zip,.csv,application/zip,text/csv"
        multiple
        className="hidden"
        onChange={(e) => onLetterboxdFiles(e.target.files)}
      />
      <input ref={dataInput} type="file" accept=".json,application/json" className="hidden" onChange={(e) => onDataFile(e.target.files)} />
      <DataMenu
        busy={busy}
        items={[
          {
            label: data ? 'Update Letterboxd' : 'Import Letterboxd',
            hint: data
              ? `${data.films.length} films from ${new Date(data.importedAt).toLocaleDateString()}. Pick a newer export to replace them.`
              : 'The .zip from letterboxd.com > Settings > Data, or the CSVs inside it',
            icon: Upload,
            onClick: () => letterboxdInput.current?.click(),
          },
          'divider',
          { label: 'Export Kudflix data', hint: 'Save your watch history and Letterboxd import to a file', icon: Download, onClick: exportData },
          { label: 'Import Kudflix data', hint: 'Add history from an export; nothing is duplicated', icon: FileUp, onClick: () => dataInput.current?.click() },
          ...(data
            ? [
                'divider' as const,
                {
                  label: 'Clear Letterboxd data',
                  hint: `Remove the ${data.films.length} imported films. Your Kudflix history stays.`,
                  icon: Eraser,
                  danger: true,
                  onClick: () => setConfirmClear(true),
                },
              ]
            : []),
        ]}
      />
      <ConfirmDialog
        open={confirmClear}
        title="Clear Letterboxd data?"
        confirmLabel="Clear Letterboxd data"
        danger
        onConfirm={() => {
          removeLetterboxd(profileId);
          setConfirmClear(false);
          setMessage({ text: 'Letterboxd data cleared' });
        }}
        onClose={() => setConfirmClear(false)}
      >
        Only the films imported from Letterboxd are removed from these stats. Your Kudflix watch history isn't touched, and
        you can import from Letterboxd again any time.
      </ConfirmDialog>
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
  const [range, setRange] = useState<StatsRange>('all');
  const letterboxd = useLetterboxd(profileId);
  const { tick } = useLetterboxdMatching();
  const stats = useMemo(
    () => buildTasteStats(movies, series, history, filter, letterboxd?.films, range),
    // tick: TMDB matches for imported films landed in the cache.
    [movies, series, history, filter, letterboxd, range, tick],
  );
  const accent = accentColor || '#E50914';
  const empty = stats.titles === 0;
  const showYears = range === 'all' && stats.years.length > 1;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25, ease: 'easeOut' }}
      className="fixed top-20 left-0 right-0 bottom-0 z-40 bg-[#141414] flex flex-col"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-6 md:px-10 py-4 shrink-0 border-b border-gray-800/50">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-5 h-5 text-gray-400" />
          <h2 className="text-lg font-bold text-white">Your stats</h2>
          {range === 'all' && stats.since && (
            <span className="text-sm text-gray-500">
              since {stats.since.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <StatsDataControls profileId={profileId} />
          <RangeControl value={range} onChange={setRange} />
          <PillTabs label="Show stats for" value={filter} onChange={setFilter} options={FILTERS} />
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
            <p className="text-white font-semibold">{range === 'all' ? 'Nothing to show yet' : 'Nothing watched in this period'}</p>
            <p className="text-sm mt-1 max-w-sm">
              {range !== 'all'
                ? 'Pick another time range to see more.'
                : filter === 'movies'
                ? 'Watch a few films and your movie stats will appear here.'
                : filter === 'series'
                  ? 'Watch a few episodes and your series stats will appear here.'
                  : 'Watch a few films or episodes and your stats and interests will appear here.'}
            </p>
            {range === 'all' && filter !== 'series' && !letterboxd && (
              <p className="text-xs mt-3 text-gray-500">Use Letterboxd? Import your diary above to include films you watched elsewhere.</p>
            )}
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
              <Section
                title={typeof range === 'object' ? formatRange(range) : RANGE_TITLES[range]}
                hint={`Time spent watching each ${stats.activityUnit}`}
              >
                {/* Keyed: a hovered column mustn't outlive a shorter range. */}
                <ActivityChart
                  key={typeof range === 'object' ? formatRange(range) : range}
                  periods={stats.activity}
                  unit={stats.activityUnit}
                  toNow={typeof range === 'string'}
                  accent={accent}
                />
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

            {(stats.ratings || showYears) && (
              <div className="grid lg:grid-cols-2 gap-4">
                {stats.ratings && (
                  <Section title="Your ratings" hint="From your Letterboxd ratings">
                    <RatingChart ratings={stats.ratings} accent={accent} />
                  </Section>
                )}
                {showYears && (
                  <Section title="Films per year" hint="Each logged watch, rewatches included">
                    <YearsChart years={stats.years} accent={accent} />
                  </Section>
                )}
              </div>
            )}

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
              {stats.letterboxd && (
                <>
                  {' '}
                  Includes {stats.letterboxd.films} films from Letterboxd ({stats.letterboxd.added} only there,{' '}
                  {stats.letterboxd.overlap} also watched here and counted once
                  {stats.letterboxd.extraWatches > 0 && `, plus ${stats.letterboxd.extraWatches} rewatch${stats.letterboxd.extraWatches === 1 ? '' : 'es'} elsewhere`}
                  ); their time is estimated from runtimes.
                </>
              )}
            </p>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
