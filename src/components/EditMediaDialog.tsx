import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { Check, Image as ImageIcon, Link2, Loader2, RotateCcw, Search, Upload, X } from 'lucide-react';
import type { LocalFile } from './NetflixUI';
import { ImageCropModal } from './ProfileImageCropModal';
import { Toggle } from './settingsParts';
import { getMediaOverride, type MediaOverride } from '../utils/mediaOverrides';
import { formatTimeField, parseSkipSecondsField, parseTimeField } from '../utils/showSkip';
import { downloadArtwork, imageAspect, saveArtwork, type ArtKind, type CustomArt } from '../utils/artwork';
import { cardArtwork, searchTitles, type TMDBResult, type TitleMatch } from '../utils/tmdb';

type Tab = 'details' | 'images' | 'match' | 'playback';
type Provider = 'tmdb' | 'anilist';

const FIELD =
  'w-full bg-white/[0.06] border border-white/10 rounded-md px-3 py-2 text-sm text-white placeholder:text-gray-500 outline-none focus:border-white/50 transition';
const SMALL_BTN =
  'inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold text-gray-200 bg-white/10 hover:bg-white/20 disabled:opacity-50 transition';

function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="block text-xs font-semibold text-gray-400 mb-1.5">{label}</span>
      {children}
      {hint && <span className="block text-xs text-gray-500 mt-1.5 leading-snug">{hint}</span>}
    </label>
  );
}

function ToggleRow({ title, description, checked, onChange }: { title: string; description?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-6 rounded-md bg-white/[0.04] px-4 py-3">
      <div>
        <p className="text-sm text-white">{title}</p>
        {description && <p className="text-xs text-gray-400 mt-0.5">{description}</p>}
      </div>
      <Toggle checked={checked} onChange={onChange} />
    </div>
  );
}

const ART: { kind: ArtKind; label: string; note: string; box: string; fit: string; aspect?: number }[] = [
  { kind: 'backdrop', label: 'Background', note: 'Cards, banner and info page', box: 'aspect-video', fit: 'object-cover', aspect: 16 / 9 },
  { kind: 'logo', label: 'Logo', note: 'Shown instead of the title', box: 'aspect-video', fit: 'object-contain p-4' },
  { kind: 'poster', label: 'Poster', note: 'Phone remote', box: 'aspect-[2/3]', fit: 'object-cover', aspect: 2 / 3 },
];

/** One image: drop a file on it, browse for one, or paste a link, then crop it. */
function ArtSlot({ slot, current, custom, onChange, onCropping }: {
  slot: (typeof ART)[number];
  current?: string;
  custom: boolean;
  onChange: (art: CustomArt | null) => void;
  onCropping: (open: boolean) => void;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [crop, setCrop] = useState<{ blob: Blob; src: string; aspect: number } | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  const openCrop = async (blob: Blob) => {
    const src = URL.createObjectURL(blob);
    try {
      // Logos come in any shape, so theirs keeps its own.
      const natural = await imageAspect(src);
      setCrop({ blob, src, aspect: slot.aspect ?? natural });
      onCropping(true);
    } catch (err) {
      URL.revokeObjectURL(src);
      throw err;
    }
  };
  const closeCrop = () => {
    if (crop) URL.revokeObjectURL(crop.src);
    setCrop(null);
    onCropping(false);
  };
  const useFile = (file?: File) => {
    if (file) void run(() => openCrop(file));
  };

  return (
    <div className={slot.kind === 'poster' ? 'w-36 shrink-0' : 'flex-1 min-w-0'}>
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); useFile(e.dataTransfer.files[0]); }}
        aria-label={`Choose a ${slot.label.toLowerCase()} image`}
        className={`group relative w-full ${slot.box} rounded-md overflow-hidden border transition ${over ? 'border-white bg-white/10' : 'border-white/10 bg-black/40 hover:border-white/40'}`}
      >
        {current ? (
          <img src={current} alt="" className={`w-full h-full ${slot.fit}`} />
        ) : (
          <ImageIcon className="w-6 h-6 text-gray-600 absolute inset-0 m-auto" />
        )}
        <span className="absolute inset-0 flex items-center justify-center gap-2 bg-black/60 text-xs font-semibold text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition">
          <Upload className="w-4 h-4" /> Choose or drop
        </span>
        {busy && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/70">
            <Loader2 className="w-5 h-5 animate-spin text-white" />
          </span>
        )}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => { useFile(e.target.files?.[0]); e.target.value = ''; }}
      />
      <p className="mt-2 text-sm text-white">{slot.label}</p>
      <p className="text-xs text-gray-500">{slot.note}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => setLinkOpen(!linkOpen)} aria-expanded={linkOpen}>
          <Link2 className="w-3.5 h-3.5" /> Link
        </button>
        {custom && (
          <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => onChange(null)}>
            <RotateCcw className="w-3.5 h-3.5" /> Default
          </button>
        )}
      </div>
      {linkOpen && (
        <input
          type="url"
          autoFocus
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            e.stopPropagation();
            if (link.trim()) void run(async () => openCrop(await downloadArtwork(link)));
          }}
          placeholder="Paste a link, press Enter"
          aria-label={`${slot.label} image link`}
          className={`${FIELD} mt-2 text-xs`}
        />
      )}
      {error && <p className="mt-2 text-xs text-red-400" role="alert">{error}</p>}
      {crop && createPortal(
        <div className="relative z-[700]" style={{ zoom: 'var(--ui-zoom)' }}>
          <ImageCropModal
            title={`Crop ${slot.label.toLowerCase()}`}
            imageSrc={crop.src}
            aspect={crop.aspect}
            onCancel={closeCrop}
            onApply={(area) => run(async () => {
              onChange(await saveArtwork(slot.kind, crop.blob, area));
              setLinkOpen(false);
              setLink('');
            }).finally(closeCrop)}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}

/** An id typed or pasted as a TMDB / AniList link, else null. */
function idFromText(text: string, provider: Provider): string | null {
  const t = text.trim();
  if (/^\d+$/.test(t)) return t;
  const m = provider === 'tmdb' ? t.match(/themoviedb\.org\/(?:movie|tv)\/(\d+)/i) : t.match(/anilist\.co\/anime\/(\d+)/i);
  return m?.[1] ?? null;
}

function MatchTab({ isShow, provider, id, initialQuery, onPick, onProvider }: {
  isShow: boolean;
  provider: Provider;
  id: string;
  initialQuery: string;
  onPick: (id: string) => void;
  onProvider: (p: Provider) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<TitleMatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const typedId = idFromText(query, provider);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const found = await searchTitles(typedId ? { id: typedId } : { query: q }, provider, isShow ? 'tv' : 'movie').catch(() => null);
      if (cancelled) return;
      setFailed(found === null);
      setResults(found ?? []);
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, typedId, provider, isShow]);

  return (
    <div>
      <div className="flex gap-2">
        <div className="flex rounded-md bg-white/[0.06] p-0.5" role="group" aria-label="Look up on">
          {(['tmdb', 'anilist'] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={provider === p}
              onClick={() => { setResults(null); onProvider(p); }}
              className={`px-3 rounded text-xs font-semibold transition ${provider === p ? 'bg-white text-black' : 'text-gray-400 hover:text-white'}`}
            >
              {p === 'tmdb' ? 'TMDB' : 'AniList'}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title, or paste a link or ID"
            aria-label="Search for the right title"
            className={`${FIELD} pl-9`}
          />
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-1">
        <button
          type="button"
          onClick={() => onPick('')}
          className={`flex items-center gap-3 rounded-md border p-2 text-left transition ${!id ? 'border-white bg-white/10' : 'border-white/10 hover:border-white/40'}`}
        >
          <span className="w-10 h-[60px] shrink-0 rounded bg-white/10 flex items-center justify-center">
            <RotateCcw className="w-4 h-4 text-gray-300" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm text-white">Automatic</span>
            <span className="block text-xs text-gray-500">Match by title and year</span>
          </span>
          {!id && <Check className="w-4 h-4 text-white shrink-0" />}
        </button>
        {results?.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onPick(String(r.id))}
            className={`flex items-center gap-3 rounded-md border p-2 text-left transition ${id === String(r.id) ? 'border-white bg-white/10' : 'border-white/10 hover:border-white/40'}`}
          >
            {r.poster ? (
              <img src={r.poster} alt="" className="w-10 h-[60px] shrink-0 rounded object-cover" />
            ) : (
              <span className="w-10 h-[60px] shrink-0 rounded bg-white/10" />
            )}
            <span className="flex-1 min-w-0">
              <span className="block text-sm text-white line-clamp-2">{r.title}</span>
              <span className="block text-xs text-gray-500">{r.year || 'Year unknown'}</span>
            </span>
            {id === String(r.id) && <Check className="w-4 h-4 text-white shrink-0" />}
          </button>
        ))}
      </div>
      {results?.length === 0 && query.trim() && (
        <p className="mt-3 text-sm text-gray-500">
          {failed ? "Couldn't search right now. Check your connection." : 'Nothing found. Try a shorter title.'}
        </p>
      )}
    </div>
  );
}

export function EditMediaDialog({ video, tmdb, onSave, onReset, onClose }: {
  video: LocalFile;
  tmdb: TMDBResult | null;
  onSave: (override: MediaOverride) => void;
  onReset?: () => void;
  onClose: () => void;
}) {
  const isShow = !!video.isFolder;
  const [saved] = useState(() => getMediaOverride(video.path) ?? {});
  const [initial] = useState(() => {
    const online = saved.disableTmdb ? null : tmdb;
    const wasEdited = (f: 'description' | 'genre') => saved.edited?.includes(f);
    return {
      title: video.meta?.title || video.name,
      year: video.meta?.year || online?.year || '',
      genre: (wasEdited('genre') && saved.genre) || online?.genres?.join(', ') || video.meta?.genre || '',
      description: (wasEdited('description') && saved.description) || online?.synopsis || video.meta?.description || '',
    };
  });
  const [form, setForm] = useState(initial);
  const [tab, setTab] = useState<Tab>('details');
  const [art, setArt] = useState<CustomArt>(saved.art ?? {});
  const [provider, setProvider] = useState<Provider>(saved.provider ?? (video.category === 'anime' ? 'anilist' : 'tmdb'));
  const [ids, setIds] = useState({ tmdb: saved.tmdbId ?? '', anilist: saved.anilistId ?? '' });
  const [localOnly, setLocalOnly] = useState(saved.disableTmdb ?? false);
  const [seriesThumb, setSeriesThumb] = useState(saved.useSeriesThumbnailForEpisodes ?? false);
  const [outro, setOutro] = useState(saved.outroSkipSeconds != null ? String(saved.outroSkipSeconds) : '');
  const [introStart, setIntroStart] = useState(formatTimeField(saved.introStartSeconds));
  const [introEnd, setIntroEnd] = useState(formatTimeField(saved.introEndSeconds));
  const [error, setError] = useState<string | null>(null);

  const [cropping, setCropping] = useState(false);
  useEffect(() => {
    if (cropping) return; // Escape is the crop popup's
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault(); // only this dialog, not the info page under it
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, cropping]);

  const fail = (where: Tab, message: string) => {
    setTab(where);
    setError(message);
  };

  const save = () => {
    const override: MediaOverride = {
      art: Object.values(art).some(Boolean) ? art : undefined,
      provider,
      tmdbId: ids.tmdb,
      anilistId: ids.anilist,
      disableTmdb: localOnly,
    };
    // Only what was changed, so everything else keeps following TMDB.
    const edited = new Set(saved.edited ?? []);
    for (const field of ['title', 'year', 'genre', 'description'] as const) {
      const value = form[field].trim();
      if (value === initial[field].trim()) continue;
      override[field] = value || undefined;
      if (field === 'genre' || field === 'description') {
        if (value) edited.add(field);
        else edited.delete(field);
      }
    }
    override.edited = edited.size ? [...edited] : undefined;
    if (isShow) {
      const outroSkip = parseSkipSecondsField(outro);
      if (outro.trim() && outroSkip === undefined) return fail('playback', 'Next Episode needs a number of seconds.');
      const start = parseTimeField(introStart);
      const end = parseTimeField(introEnd);
      if (introStart.trim() || introEnd.trim()) {
        if (start === undefined || end === undefined || Number.isNaN(start) || Number.isNaN(end)) {
          return fail('playback', 'Set both intro times, like 0:45 and 1:30, or leave both empty.');
        }
        if (end <= start) return fail('playback', 'The intro has to end after it starts.');
      }
      Object.assign(override, {
        useSeriesThumbnailForEpisodes: seriesThumb,
        outroSkipSeconds: outroSkip,
        introStartSeconds: start,
        introEndSeconds: end,
      });
    }
    onSave(override);
    onClose();
  };

  const setArtKind = (kind: ArtKind, next: CustomArt | null) =>
    setArt((a) => ({ ...a, [kind]: undefined, ...(kind === 'logo' && { logoAspect: undefined }), ...next }));
  const online = localOnly ? null : tmdb;
  const defaults: Record<ArtKind, string | undefined> = {
    backdrop: cardArtwork(online?.backdrop) || video.localFanart || video.thumbnail || undefined,
    logo: undefined,
    poster: online?.poster || video.localPoster || undefined,
  };

  const tabs: [Tab, string][] = [['details', 'Details'], ['images', 'Images'], ['match', 'Match'], ...(isShow ? [['playback', 'Playback'] as [Tab, string]] : [])];

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[650] bg-black/70 flex items-center justify-center p-4"
      style={{ zoom: 'var(--ui-zoom)', WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.form
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${initial.title}`}
        initial={{ y: 12, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 8, opacity: 0 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        onSubmit={(e) => { e.preventDefault(); save(); }}
        className="w-full max-w-2xl max-h-[calc(100vh/var(--ui-zoom)-2rem)] flex flex-col rounded-lg bg-[#181818] border border-white/10 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5">
          <h3 className="text-lg font-bold text-white truncate">{initial.title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 -m-1 text-gray-400 hover:text-white transition">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div role="tablist" className="flex gap-5 px-6 mt-3 border-b border-white/10">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => { setTab(id); setError(null); }}
              className={`pb-2.5 -mb-px text-sm font-semibold border-b-2 transition ${tab === id ? 'text-white border-accent' : 'text-gray-400 border-transparent hover:text-white'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="px-6 py-5 min-h-[22rem] overflow-y-auto">
          {tab === 'details' && (
            <div className="space-y-4">
              <div className="flex gap-4">
                <Field label="Title" className="flex-1">
                  <input autoFocus className={FIELD} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
                </Field>
                <Field label="Year" className="w-24">
                  <input className={FIELD} inputMode="numeric" maxLength={4} value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} />
                </Field>
              </div>
              <Field label="Genres">
                <input className={FIELD} value={form.genre} placeholder="Action, Drama" onChange={(e) => setForm({ ...form, genre: e.target.value })} />
              </Field>
              <Field label="Description">
                <textarea className={`${FIELD} resize-none leading-relaxed`} rows={6} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </Field>
            </div>
          )}

          {tab === 'images' && (
            <div className="space-y-5">
              <div className="flex gap-4 items-start">
                {ART.map((slot) => (
                  <ArtSlot
                    key={slot.kind}
                    slot={slot}
                    current={art[slot.kind] || defaults[slot.kind]}
                    custom={!!art[slot.kind]}
                    onChange={(next) => setArtKind(slot.kind, next)}
                    onCropping={setCropping}
                  />
                ))}
              </div>
              {isShow && (
                <ToggleRow title="Use this background for every episode" checked={seriesThumb} onChange={setSeriesThumb} />
              )}
            </div>
          )}

          {tab === 'match' && (
            <div className="space-y-4">
              {!localOnly && (
                <MatchTab
                  key={provider}
                  isShow={isShow}
                  provider={provider}
                  id={ids[provider]}
                  initialQuery={initial.title}
                  onPick={(id) => setIds({ ...ids, [provider]: id })}
                  onProvider={setProvider}
                />
              )}
              <ToggleRow
                title="Use local info only"
                description="Don't look this title up online"
                checked={localOnly}
                onChange={setLocalOnly}
              />
            </div>
          )}

          {tab === 'playback' && (
            <div className="space-y-5">
              <div>
                <div className="flex gap-4">
                  <Field label="Intro starts" className="flex-1">
                    <input className={FIELD} value={introStart} placeholder="0:45" onChange={(e) => setIntroStart(e.target.value)} />
                  </Field>
                  <Field label="Intro ends" className="flex-1">
                    <input className={FIELD} value={introEnd} placeholder="1:30" onChange={(e) => setIntroEnd(e.target.value)} />
                  </Field>
                </div>
                <p className="text-xs text-gray-500 mt-1.5">Only if Skip Intro gets this show wrong. Empty finds it automatically.</p>
              </div>
              <Field label="Show Next Episode" hint="Seconds before the end. Empty uses 20.">
                <input className={`${FIELD} max-w-40`} inputMode="numeric" value={outro} placeholder="20" onChange={(e) => setOutro(e.target.value)} />
              </Field>
            </div>
          )}
          {error && <p className="mt-4 text-sm text-red-400" role="alert">{error}</p>}
        </div>

        <div className="flex items-center gap-2 px-6 py-4 border-t border-white/10">
          {onReset && (
            <button type="button" onClick={onReset} className="mr-auto text-sm font-semibold text-gray-400 hover:text-white transition">
              Reset to default
            </button>
          )}
          <button type="button" onClick={onClose} className="ml-auto rounded px-4 py-2 text-sm font-semibold text-gray-300 hover:text-white hover:bg-white/10 transition">
            Cancel
          </button>
          <button type="submit" className="rounded px-5 py-2 text-sm font-bold bg-white text-black hover:bg-white/85 transition">
            Save
          </button>
        </div>
      </motion.form>
    </motion.div>,
    document.body,
  );
}
