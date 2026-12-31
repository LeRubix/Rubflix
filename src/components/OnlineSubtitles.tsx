import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, Download, Loader2, X } from 'lucide-react';
import { ThemedSelect } from './ThemedSelect';

/** Languages offered in the picker (OpenSubtitles codes). */
const LANGUAGES: { value: string; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'pt-pt', label: 'Portuguese' },
  { value: 'pt-br', label: 'Portuguese (Brazil)' },
  { value: 'nl', label: 'Dutch' },
  { value: 'sv', label: 'Swedish' },
  { value: 'da', label: 'Danish' },
  { value: 'no', label: 'Norwegian' },
  { value: 'fi', label: 'Finnish' },
  { value: 'pl', label: 'Polish' },
  { value: 'cs', label: 'Czech' },
  { value: 'hu', label: 'Hungarian' },
  { value: 'ro', label: 'Romanian' },
  { value: 'el', label: 'Greek' },
  { value: 'tr', label: 'Turkish' },
  { value: 'ru', label: 'Russian' },
  { value: 'uk', label: 'Ukrainian' },
  { value: 'ar', label: 'Arabic' },
  { value: 'he', label: 'Hebrew' },
  { value: 'hi', label: 'Hindi' },
  { value: 'id', label: 'Indonesian' },
  { value: 'vi', label: 'Vietnamese' },
  { value: 'th', label: 'Thai' },
  { value: 'ja', label: 'Japanese' },
  { value: 'ko', label: 'Korean' },
  { value: 'zh-cn', label: 'Chinese (Simplified)' },
  { value: 'zh-tw', label: 'Chinese (Traditional)' },
];

const LANGUAGE_KEY = 'kudflix_online_subtitle_language';

function initialLanguage(): string {
  const saved = localStorage.getItem(LANGUAGE_KEY);
  if (saved && LANGUAGES.some((l) => l.value === saved)) return saved;
  const nav = navigator.language.toLowerCase();
  return (
    LANGUAGES.find((l) => l.value === nav)?.value ??
    LANGUAGES.find((l) => l.value === nav.split('-')[0])?.value ??
    'en'
  );
}

const languageName = (code: string) => LANGUAGES.find((l) => l.value === code.toLowerCase())?.label ?? code.toUpperCase();

type SearchState =
  | { kind: 'loading' }
  | {
      kind: 'done';
      results: OnlineSubtitle[];
      signedIn: boolean;
      source: OnlineSubtitleSource;
      fallbackReason?: 'empty' | 'error' | 'limit' | null;
    }
  | { kind: 'error'; message: string };

/** Online subtitles view inside the Audio & Subtitles panel. */
export function OnlineSubtitlesView({
  lookup,
  onBack,
  onClose,
  onDownloaded,
}: {
  lookup: OnlineSubtitleLookup;
  onBack: () => void;
  onClose: () => void;
  /** Called with the saved file; the player adds and selects it. */
  onDownloaded: (path: string) => void;
}) {
  const api = window.electronAPI;
  const [language, setLanguage] = useState(initialLanguage);
  const [search, setSearch] = useState<SearchState>({ kind: 'loading' });
  const [downloading, setDownloading] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const run = useCallback(async () => {
    setSearch({ kind: 'loading' });
    const result = await api.onlineSubtitlesSearch?.(lookup, [language]);
    if (!result) return setSearch({ kind: 'error', message: 'Online subtitles are not available.' });
    if (!result.ok) return setSearch({ kind: 'error', message: result.error });
    setSearch({
      kind: 'done',
      results: result.results,
      signedIn: result.signedIn,
      source: result.source,
      fallbackReason: result.fallbackReason,
    });
  }, [api, lookup, language]);

  useEffect(() => {
    void run();
  }, [run]);

  const pickLanguage = (code: string) => {
    localStorage.setItem(LANGUAGE_KEY, code);
    setLanguage(code);
  };

  const get = async (sub: OnlineSubtitle) => {
    if (downloading) return;
    setDownloading(sub.id);
    setNotice(null);
    const result = await api.onlineSubtitlesDownload?.(sub, lookup.videoPath);
    setDownloading(null);
    if (!result?.ok) {
      // OpenSubtitles is out for today: search again, which now goes to SubDL
      // (the footer then says why).
      if (result && !result.ok && result.limitReached) return void run();
      setNotice({ text: result && !result.ok ? result.error : 'Download failed', error: true });
      return;
    }
    onDownloaded(result.path);
    if (result.remaining != null) {
      setNotice({ text: `Added. ${result.remaining} download${result.remaining === 1 ? '' : 's'} left today.` });
    }
  };

  const signedIn = search.kind === 'done' && search.signedIn;
  const source: OnlineSubtitleSource = search.kind === 'done' ? search.source : 'opensubtitles';
  const fallbackNote =
    search.kind === 'done' && search.source === 'subdl'
      ? search.fallbackReason === 'limit'
        ? "OpenSubtitles' daily downloads are used up, so these are from SubDL."
        : search.fallbackReason === 'empty'
          ? 'Nothing on OpenSubtitles, so these are from SubDL.'
          : search.fallbackReason === 'error'
            ? "OpenSubtitles isn't responding, so these are from SubDL."
            : null
      : null;

  return (
    <div className="flex flex-col w-[min(720px,calc(100vw/var(--ui-zoom)-11.5rem))] h-[min(520px,calc(70vh/var(--ui-zoom)))]">
      <div className="flex items-center gap-3 px-6 pt-5 pb-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="text-white/60 hover:text-white transition-colors p-1 -ml-1 rounded hover:bg-white/10"
        >
          <ArrowLeft className="w-6 h-6" />
        </button>
        <h3 className="text-xl font-bold text-white flex-1 min-w-0 truncate">Online subtitles</h3>
        <ThemedSelect
          value={language}
          onChange={pickLanguage}
          options={LANGUAGES}
          className="w-auto"
          buttonClassName="w-auto min-w-[10rem]"
          menuZIndex={2147483647}
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="text-white/60 hover:text-white transition-colors p-1 -mr-1 rounded hover:bg-white/10"
        >
          <X className="w-6 h-6" />
        </button>
      </div>
      <p className="px-6 -mt-1 pb-3 text-sm text-white/50 truncate">
        {lookup.query}
        {lookup.season != null && lookup.episode != null
          ? ` · S${String(lookup.season).padStart(2, '0')}E${String(lookup.episode).padStart(2, '0')}`
          : lookup.year
            ? ` (${lookup.year})`
            : ''}
      </p>

      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 player-scroll border-t border-white/10">
        {search.kind === 'loading' && (
          <div className="flex items-center justify-center gap-2 py-16 text-white/50">
            <Loader2 className="w-5 h-5 animate-spin" /> Searching…
          </div>
        )}
        {search.kind === 'error' && (
          <div className="py-14 px-6 text-center">
            <p className="text-white/80">{search.message}</p>
            <button
              type="button"
              onClick={() => void run()}
              className="mt-4 px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm font-semibold text-white transition"
            >
              Try again
            </button>
          </div>
        )}
        {search.kind === 'done' && search.results.length === 0 && (
          <p className="py-16 text-center text-white/60">No {languageName(language)} subtitles found.</p>
        )}
        {search.kind === 'done' &&
          search.results.map((sub) => {
            const busy = downloading === sub.id;
            const flags = [
              sub.hashMatch && 'Matches your file',
              sub.hearingImpaired && 'SDH',
              (sub.machineTranslated || sub.aiTranslated) && 'Auto-translated',
              sub.trusted && 'Trusted',
            ].filter(Boolean) as string[];
            return (
              <button
                key={sub.id}
                type="button"
                disabled={!!downloading}
                onClick={() => void get(sub)}
                className="group w-full flex items-center gap-3 px-4 py-2.5 text-left rounded transition-colors hover:bg-white/5 disabled:cursor-wait"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-white leading-snug truncate" title={sub.release}>
                    {sub.release}
                  </span>
                  <span className="block text-xs text-white/45 truncate">
                    {[languageName(sub.language), sub.downloads != null && `${sub.downloads.toLocaleString()} downloads`]
                      .filter(Boolean)
                      .join(' · ')}
                    {flags.map((f) => (
                      <span key={f} className={f === 'Matches your file' ? 'text-green-400' : ''}>
                        {' · '}
                        {f}
                      </span>
                    ))}
                  </span>
                </span>
                <span className="shrink-0 text-white/40 group-hover:text-white transition-colors">
                  {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
                </span>
              </button>
            );
          })}
      </div>

      <div className="shrink-0 border-t border-white/10 px-6 py-3 flex items-center gap-2 text-xs">
        {notice ? (
          <span className={`flex items-center gap-1.5 ${notice.error ? 'text-red-400' : 'text-white/70'}`}>
            {!notice.error && <Check className="w-4 h-4" />}
            {notice.text}
          </span>
        ) : fallbackNote ? (
          <span className="text-white/45">{fallbackNote}</span>
        ) : source === 'subdl' ? (
          <span className="text-white/45">Results from SubDL.</span>
        ) : (
          <span className="text-white/45">
            {signedIn
              ? 'Signed in to OpenSubtitles.'
              : 'Without an OpenSubtitles account you get 5 downloads a day. Sign in under Settings → Playback for more.'}
          </span>
        )}
        <span className="ml-auto text-white/30 shrink-0">{source === 'subdl' ? 'subdl.com' : 'opensubtitles.com'}</span>
      </div>
    </div>
  );
}
