import { useState, useEffect, useMemo, useRef, useCallback, useDeferredValue, startTransition } from 'react';
import { Search, Shuffle, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { CollectionViewToggle, VideoCollection, useCollectionView, type LocalFile } from './NetflixUI';
import type { Settings } from './SettingsModal';
import { SearchFilterSidebar } from './SearchFilterSidebar';
import { SortControl } from './SortControl';
import { useRecommendationVersion } from '../utils/recommendations';
import { sortVideos, type SearchSortField, type SortState } from '../utils/sorting';

const SEARCH_SORT_FIELDS: SearchSortField[] = ['relevance', 'recommended', 'score', 'title', 'year', 'added', 'length', 'size'];
import {
  applyCatalogFilters,
  collectGenres,
  getItemSearchGenres,
  DEFAULT_CATALOG_FILTERS,
  type CatalogFilters,
  type MediaTypeFilter,
} from '../utils/catalogFilters';

/** Best match: title starts with the query, then title contains it, then anything else. */
function relevanceRank(file: LocalFile, q: string): number {
  const title = (file.meta?.title || file.name).toLowerCase();
  if (title === q) return 0;
  if (title.startsWith(q)) return 1;
  if (title.includes(q)) return 2;
  return 3;
}

function getSearchText(file: LocalFile): string {
  const episodeText = file.folderFiles
    ? file.folderFiles.flatMap((ep) => [ep.name, ep.meta?.title, ep.relativePath]).filter(Boolean).join(' ')
    : '';
  const genreText = getItemSearchGenres(file).join(' ');
  return [
    file.meta?.title,
    file.name,
    file.meta?.genre,
    genreText,
    file.meta?.description,
    file.meta?.year,
    file.folderName,
    file.relativePath,
    episodeText,
  ].filter(Boolean).join(' ').toLowerCase();
}

export function SearchOverlay({
  files,
  onClose,
  onPlay,
  onInfo,
  progresses = {},
  activeProfileId,
  watchedIndicatorMode = 'always',
  initialMediaType = 'all',
  initialFilters,
  modalOpen = false,
}: {
  files: LocalFile[];
  onClose: () => void;
  onInfo: (v: LocalFile) => void;
  onPlay: (v: LocalFile) => void;
  progresses?: Record<string, number>;
  activeProfileId?: string | null;
  watchedIndicatorMode?: Settings['watchedIndicatorMode'];
  /** Match Movies / TV tab when opening search so the grid and Play random stay in sync. */
  initialMediaType?: MediaTypeFilter;
  /** Filters to open with (a genre, year or person clicked on an info page). */
  initialFilters?: Partial<CatalogFilters>;
  /** An info modal is open on top: Escape closes that first, not the search. */
  modalOpen?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState<SearchSortField>>({ field: 'relevance', dir: 'desc' });
  const [view, setView] = useCollectionView();
  const [filters, setFilters] = useState<CatalogFilters>(() => ({
    ...DEFAULT_CATALOG_FILTERS,
    mediaType: initialMediaType,
    ...initialFilters,
  }));
  const inputRef = useRef<HTMLInputElement>(null);
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  // Once, on opening: onClose changes on every App render, and refocusing then
  // would steal typing from the sidebar's fields.
  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The player shares this window; its Escape shouldn't close library overlays.
      if (document.documentElement.classList.contains('playing')) return;
      if (e.key === 'Escape' && !modalOpenRef.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const availableGenres = useMemo(() => collectGenres(files), [files]);
  /** Built once per library change instead of for every file on every keystroke. */
  const searchTexts = useMemo(() => new Map(files.map((f) => [f.path, getSearchText(f)])), [files]);

  // The grid follows the input/filters a beat behind, so typing and clicking
  // filters stay responsive while the results re-render.
  const deferredQuery = useDeferredValue(query);
  const deferredFilters = useDeferredValue(filters);
  const deferredSort = useDeferredValue(sort);
  const recVersion = useRecommendationVersion();

  /** Same list rendered in the grid (search text + sidebar filters). */
  const displayedVideos = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    let list = q ? files.filter((f) => (searchTexts.get(f.path) ?? '').includes(q)) : files;
    list = applyCatalogFilters(list, deferredFilters, progresses, activeProfileId);
    if (deferredSort.field !== 'relevance') return sortVideos(list, deferredSort.field, deferredSort.dir);
    if (!q) return list;
    return list
      .map((f, i) => ({ f, i, r: relevanceRank(f, q) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.f);
  }, [files, searchTexts, deferredQuery, deferredFilters, progresses, activeProfileId, deferredSort, recVersion]);

  // Mount the first rows with the opening animation; the rest render right after
  // as interruptible work so the fade-in doesn't stutter.
  const [renderAll, setRenderAll] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => startTransition(() => setRenderAll(true)));
    return () => cancelAnimationFrame(id);
  }, []);
  const visibleVideos = useMemo(() => {
    const list = renderAll ? displayedVideos : displayedVideos.slice(0, 12);
    // Key by path so filtering/sorting moves cards instead of remounting them
    // (overlapping library folders can list a file twice, hence the counter).
    const seen = new Map<string, number>();
    return list.map((video) => {
      const n = seen.get(video.path) ?? 0;
      seen.set(video.path, n + 1);
      return { video, key: n ? `${video.path}#${n}` : video.path };
    });
  }, [displayedVideos, renderAll]);

  // Stable card callbacks so memoized cards don't all re-render on every change.
  const handlersRef = useRef({ onClose, onPlay, onInfo });
  handlersRef.current = { onClose, onPlay, onInfo };
  // Search stays open behind the player, so closing the player returns here.
  const playCard = useCallback((v: LocalFile) => handlersRef.current.onPlay(v), []);
  const infoCard = useCallback((v: LocalFile) => handlersRef.current.onInfo(v), []);

  const playRandom = () => {
    if (displayedVideos.length === 0) return;
    const pick = displayedVideos[Math.floor(Math.random() * displayedVideos.length)];
    onPlay(pick);
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25, ease: 'easeOut' }}
        className="fixed top-20 left-0 right-0 bottom-0 z-40 bg-[#141414] flex flex-col"
      >
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.3, ease: [0.25, 0.1, 0.25, 1] }}
          className="flex flex-col flex-1 min-h-0"
        >
          {/* Search bar below header */}
          <div className="flex items-center justify-end px-6 md:px-10 py-4 shrink-0 border-b border-gray-800/50">
            <div className="flex items-center gap-2 bg-[#181818] border border-gray-700 rounded-full px-4 py-2 w-full max-w-md">
              <Search className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search titles, genres..."
                className="flex-1 bg-transparent text-white text-sm outline-none placeholder:text-gray-500 min-w-0"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="p-0.5 text-gray-400 hover:text-white transition flex-shrink-0"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {displayedVideos.length > 0 && (
              <button
                type="button"
                onClick={playRandom}
                className="ml-3 flex items-center gap-2 bg-white text-black px-3 py-2 rounded font-bold text-sm hover:bg-white/80 transition shrink-0"
              >
                <Shuffle className="w-4 h-4" /> Play random
              </button>
            )}
            <button
              onClick={onClose}
              className="ml-3 p-2 text-gray-400 hover:text-white transition flex-shrink-0"
              aria-label="Close search"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Main: sidebar + grid */}
          <div className="flex flex-1 min-h-0">
            <SearchFilterSidebar filters={filters} onChange={setFilters} genres={availableGenres} defaultExpanded={!!initialFilters} />

            <div className="flex-1 overflow-y-auto px-6 md:px-10 pl-10 md:pl-14 pb-10 pt-4 min-h-0 overscroll-contain">
              {displayedVideos.length === 0 ? (
                <p className="text-gray-500 text-lg mt-8">
                  {query ? `No results for "${query}"` : 'No titles match your filters'}
                </p>
              ) : (
                <>
                <div className="flex items-end justify-between gap-4 pt-12 pb-1">
                <p className="text-sm text-gray-400 font-medium tracking-wide">
                  {query.trim() ? (
                    <>
                      <span className="text-gray-300">{displayedVideos.length}</span>
                      {' '}result{displayedVideos.length !== 1 ? 's' : ''} for &ldquo;{query.trim()}&rdquo;
                    </>
                  ) : (
                    <>
                      Showing <span className="text-gray-300">{displayedVideos.length}</span>
                      {' '}title{displayedVideos.length !== 1 ? 's' : ''}
                    </>
                  )}
                </p>
                <div className="flex items-stretch gap-2 shrink-0">
                  <SortControl fields={SEARCH_SORT_FIELDS} value={sort} onChange={setSort} />
                  <CollectionViewToggle value={view} onChange={setView} />
                </div>
                </div>
                <VideoCollection
                  videos={visibleVideos.map((v) => v.video)}
                  keyOf={(_, i) => visibleVideos[i].key}
                  view={view}
                  onPlay={playCard}
                  onInfo={infoCard}
                  progresses={progresses}
                  activeProfileId={activeProfileId}
                  watchedIndicatorMode={watchedIndicatorMode}
                />
                </>
              )}
            </div>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
