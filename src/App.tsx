import { useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect } from 'react';
import { findSeriesResumeEpisode, loadLastWatched } from './utils/seriesResume';
import {
  enrichLibraryInBackground,
  mergeEnrichedFiles,
  buildOptimizedEnrichQueue,
} from './utils/libraryLoader';
import { scanAllFolders, diffLibrary, mergeLibrarySync, pruneRemovedPaths, isUnderAnyRoot } from './utils/librarySync';
import { runInitialScanOnce, resetScanSession } from './utils/scanSession';
import { Play, Info, FolderSearch, Settings as SettingsIcon, Search, Volume2, VolumeX, RefreshCw } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { ContentRow, DetailModal } from './components/NetflixUI';
import type { LocalFile } from './components/NetflixUI';
import {
  applyMediaOverride,
  clearMediaOverride,
  saveMediaOverride,
  type MediaOverride,
} from './utils/mediaOverrides';
import { parseEpisodeFilename, resolveFileMeta } from './utils/metadata';
import { getPlayerDisplayTitle } from './utils/displayTitle';
import { getAdjacentEpisodes, getSeasonEpisodes } from './utils/episodeNavigation';
import { resolveEpisodeNumbers, parseEpisodeFromText } from './utils/episodeParsing';
import { getShowSkipSettings } from './utils/showSkip';
import { loadSettings, saveSettings, uiZoom } from './utils/settings';
import { DevicesIntro } from './components/DevicesIntro';
import { StartupScreen } from './components/StartupScreen';
import { ProfilesScreen } from './components/ProfilesScreen';
import { ProfileMenu } from './components/ProfileMenu';
import { StatsOverlay } from './components/StatsOverlay';
import { SearchOverlay } from './components/SearchOverlay';
import {
  buildSeriesFolders,
  buildContinueWatchingAll,
  buildContinueWatchingMovies,
  buildContinueWatchingSeries,
  buildTop10,
  buildSearchCatalog,
  buildHeroCatalog,
  buildGenreRows,
  getSeriesRoot,
  getSeriesRootFromFile,
  setTvParentFolders,
  resolvePlayTarget,
  resolveShowDetailTarget,
} from './utils/grouping';
import {
  clearTmdbCaches,
  getTMDBLookupOptions,
  invalidateTmdbForVideo,
  invalidateTmdbSession,
  prefetchTMDBCatalog,
  prefetchTMDBDetailsCatalog,
  tmdbArtwork,
  tmdbSrcSet,
  recheckMovieMatches,
  getCachedForVideo,
} from './utils/tmdb';
import { useTMDB } from './hooks/useTMDB';
import { useTitleLogo } from './hooks/useTitleLogo';
import { TitleLogoImage } from './components/TitleLogo';
import { useTitleBarPress } from './components/WindowControls';
import { isTmdbDisabled } from './utils/mediaOverrides';
import { setManualWatched } from './utils/watched';
import {
  dismissUpdateNotice,
  isUpdateNoticeDismissed,
  scheduleAppUpdateCheck,
  checkForAppUpdate,
  type AppUpdateInfo,
} from './utils/appUpdate';
import { UpdateAvailableNotice } from './components/UpdateAvailableNotice';
import { getAudioCodec } from './utils/mediaProbe';
import { isBrowserSupportedAudio } from './utils/audioCodecs';
import { resolveAppVersion } from './utils/appVersion';
import { useUserLists } from './hooks/useUserLists';
import { DEFAULT_SORT_DIR, sortVideos } from './utils/sorting';
import { pruneLists, resolveListVideos } from './utils/userLists';
import type { CatalogFilters } from './utils/catalogFilters';
import { ManageListsModal } from './components/ManageListsModal';
import { WatchHistoryOverlay } from './components/WatchHistoryOverlay';
import { cancelEnrich } from './utils/enrichCancel';
import { releaseVideoForPath } from './utils/thumbnail';
import { appendWatchHistory, episodeCodeFromFile } from './utils/watchHistory';
import { takePlayback } from './utils/playbackTracker';
import { buildRecommendations } from './utils/recommendations';
import { useWatchHistory } from './hooks/useWatchHistory';
import { useNetworkLibrary, useNetworkStatus, useRemoteLibraries } from './hooks/useNetwork';
import { mergeRemoteFiles, videoSrc } from './utils/networkLibrary';

/** Writes the watch-history entry for a file the player has just left. */
function logPlayback(profileId: string, video: LocalFile, exit: PlayerExitPayload | null) {
  const played = takePlayback(video.path);
  if (!played) return;
  void appendWatchHistory(
    profileId,
    video,
    {
      position: exit?.position ?? played.position,
      duration: exit?.duration || played.duration,
      watchedSeconds: played.watchedSeconds,
    },
    episodeCodeFromFile(video),
  );
}
import { OnlineWatchView } from './components/OnlineWatchView';
import kudLogo from './assets/logo.png';

function WatchOnlineIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <rect
        x="2.5"
        y="5.5"
        width="19"
        height="13"
        rx="3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path d="M10 9.15v5.7L15.4 12 10 9.15z" fill="currentColor" />
    </svg>
  );
}

export default function App() {
  const titleBarPress = useTitleBarPress();
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  
  const [activeTab, setActiveTab] = useState<'home' | 'tv' | 'movies' | 'online'>('home');

  /** This PC's own files. `files` also has the titles only paired PCs have. */
  const [localFiles, setFiles] = useState<LocalFile[]>([]);
  const network = useNetworkStatus();
  const { files: remoteFiles, complete: remoteComplete } = useRemoteLibraries(network);
  const [loading, setLoading] = useState(false);
  const [librarySyncing, setLibrarySyncing] = useState(false);
  const [playingVideo, setPlayingVideo] = useState<LocalFile | null>(null);
  const playingVideoRef = useRef<LocalFile | null>(null);
  const [infoVideo, setInfoVideo] = useState<LocalFile | null>(null);
  const [infoInitialSubfolder, setInfoInitialSubfolder] = useState<string | undefined>(undefined);
  const [showStartup, setShowStartup] = useState(true);
  
  // Settings State
  const [showSettings, setShowSettings] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  /** Filters the search opens with, from an info page; `id` remounts an open search. */
  const [searchPreset, setSearchPreset] = useState<{ id: number; filters: Partial<CatalogFilters> } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [devicesIntroSeen, setDevicesIntroSeen] = useState(() => localStorage.getItem('kudflix_devices_intro_seen') === '1');
  const dismissDevicesIntro = () => {
    localStorage.setItem('kudflix_devices_intro_seen', '1');
    setDevicesIntroSeen(true);
  };
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('library');
  const [settings, setSettings] = useState(loadSettings);
  const hasWallpaper = Boolean(settings.wallpaperPath);
  const [headerIconUrl, setHeaderIconUrl] = useState<string | null>(kudLogo);

  const enrichGenRef = useRef(0);
  const tmdbPrefetchGenRef = useRef(0);
  const prevTmdbKeyRef = useRef(settings.customTmdbApiKey);
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;
  const filesRef = useRef<LocalFile[]>([]);
  const [progresses, setProgresses] = useState<Record<string, number>>({});
  const [overrideTick, setOverrideTick] = useState(0);
  const files = useMemo(() => mergeRemoteFiles(localFiles, remoteFiles), [localFiles, remoteFiles, overrideTick]);
  filesRef.current = files;
  const [watchedTick, setWatchedTick] = useState(0);
  const [tmdbCacheTick, setTmdbCacheTick] = useState(0);
  const [appUpdateInfo, setAppUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateNoticeDismissed, setUpdateNoticeDismissed] = useState(false);
  const [showManageLists, setShowManageLists] = useState(false);
  const [manageListsKind, setManageListsKind] = useState<'movie' | 'tv'>('movie');

  const userLists = useUserLists(activeProfile);

  useEffect(() => {
    let cancelled = false;
    void resolveAppVersion().then((version) => {
      if (cancelled) return;
      scheduleAppUpdateCheck(version, (info) => {
        if (!cancelled) setAppUpdateInfo(info);
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const checkUpdatesNow = useCallback(async () => {
    const version = await resolveAppVersion();
    const info = await checkForAppUpdate(version, true);
    setAppUpdateInfo(info);
    return info;
  }, []);

  const showUpdateNotice =
    !showStartup &&
    !playingVideo &&
    appUpdateInfo?.status === 'update' &&
    appUpdateInfo.latestVersion &&
    !updateNoticeDismissed &&
    !isUpdateNoticeDismissed(appUpdateInfo.latestVersion);

  const handleDismissUpdateNotice = useCallback(() => {
    if (appUpdateInfo?.status === 'update' && appUpdateInfo.latestVersion) {
      dismissUpdateNotice(appUpdateInfo.latestVersion);
    }
    setUpdateNoticeDismissed(true);
  }, [appUpdateInfo]);

  const handleWatchedChange = useCallback(() => {
    setWatchedTick((t) => t + 1);
  }, []);

  const getInProgressPaths = (profileId: string | null): Set<string> => {
    if (!profileId) return new Set();
    try {
      const prog = JSON.parse(localStorage.getItem(`netflix_progress_${profileId}`) || '{}') as Record<string, number>;
      return new Set(Object.entries(prog).filter(([, v]) => v > 5).map(([p]) => p));
    } catch {
      return new Set();
    }
  };

  useEffect(() => {
    if (activeProfile) {
      const savedProg = localStorage.getItem(`netflix_progress_${activeProfile}`);
      if (savedProg) {
        setProgresses(JSON.parse(savedProg));
      } else {
        setProgresses({});
      }
    }
  }, [activeProfile]);

  // Enrich continue-watching episode thumbnails when a profile is selected
  useEffect(() => {
    if (!activeProfile) return;
    const paths = getInProgressPaths(activeProfile);
    if (paths.size === 0) return;

    const queue = filesRef.current
      .filter((f) => !f.streamUrl && f.category && paths.has(f.path) && (!f.thumbnail || !f.duration))
      .map((f) => ({
        file: {
          name: f.name,
          path: f.path,
          relativePath: f.relativePath,
          folderName: f.folderName,
          localPoster: f.localPoster,
          localFanart: f.localFanart,
          localNfoContent: f.localNfoContent,
          mtimeMs: f.dateModified,
          size: f.size,
        },
        category: f.category as 'movie' | 'tv',
      }));
    if (queue.length === 0) return;

    const gen = ++enrichGenRef.current;
    enrichLibraryInBackground(queue, (batch) => {
      if (gen !== enrichGenRef.current) return;
      setFiles((prev) => mergeEnrichedFiles(prev, batch));
    }).catch((err) => console.error('Priority enrich failed:', err));
  }, [activeProfile]);

  const tryAutoSignIn = () => {
    if (!settings.skipProfilePicker || !settings.defaultProfileId) return false;
    try {
      const profiles = JSON.parse(localStorage.getItem('netflix_profiles') || '[]');
      if (profiles.some((p: { id: string }) => p.id === settings.defaultProfileId)) {
        setActiveProfile(settings.defaultProfileId);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  };

  const handleStartupComplete = () => {
    setShowStartup(false);
    tryAutoSignIn();
  };

  // Apply Settings to CSS Variables
  useEffect(() => {
    document.documentElement.style.setProperty('--theme-accent', settings.accentColor);
    document.documentElement.style.setProperty('--theme-overlay-opacity', settings.overlayOpacity.toString());
    
    if (settings.wallpaperPath) {
      const wp = settings.wallpaperPath;
      const formattedPath = wp.startsWith('file://')
        ? wp
        : `file:///${wp.replace(/\\/g, '/')}`;
      document.documentElement.style.setProperty('--theme-wallpaper', `url("${encodeURI(formattedPath).replace(/#/g, '%23')}")`);
      document.documentElement.classList.add('has-wallpaper');
    } else {
      document.documentElement.style.removeProperty('--theme-wallpaper');
      document.documentElement.classList.remove('has-wallpaper');
    }
    
    if (prevTmdbKeyRef.current !== settings.customTmdbApiKey) {
      clearTmdbCaches();
      invalidateTmdbSession();
      setTmdbCacheTick((t) => t + 1);
      prevTmdbKeyRef.current = settings.customTmdbApiKey;
    }

    saveSettings(settings);
    setTvParentFolders(settings.tvParentFolders);
    window.electronAPI?.setAppIcon?.(settings.appIcon ?? 'default');
    window.electronAPI?.setDiscordRpcEnabled?.(settings.discordRpcEnabled ?? true);
    window.electronAPI?.setDiscordRpcActivityStyle?.(settings.discordActivityStyle ?? 'watching');
  }, [settings]);

  useEffect(() => {
    if (settings.watchOnlineNav === 'hidden' && activeTab === 'online') {
      setActiveTab('home');
    }
  }, [settings.watchOnlineNav, activeTab]);

  useEffect(() => {
    let cancelled = false;
    const variant = settings.appIcon ?? 'default';
    void window.electronAPI?.getAppIconPath?.(variant).then((url) => {
      if (!cancelled) setHeaderIconUrl(url || kudLogo);
    });
    return () => {
      cancelled = true;
    };
  }, [settings.appIcon]);

  useEffect(() => {
    // No watcher at all when auto-sync is off; it would only cost disk handles.
    window.electronAPI?.updateLibraryWatch?.(
      settings.autoSyncLibrary
        ? [...settings.movieFolders, ...settings.tvFolders, ...(settings.animeFolders || [])]
        : [],
    );
  }, [settings.movieFolders, settings.tvFolders, settings.animeFolders, settings.autoSyncLibrary]);

  const refreshVideoFromLibrary = (file: LocalFile): LocalFile => {
    const meta = resolveFileMeta(
      {
        name: file.name,
        path: file.path,
        localNfoContent: file.localNfoContent,
      },
      file.category,
    );
    const { tmdbDisabled: _removed, art: _art, ...rest } = file;
    return applyMediaOverride({ ...rest, meta });
  };

  const handleUpdateVideo = (path: string, override: MediaOverride) => {
    const previous = files.find((f) => f.path === path) ?? infoVideo;
    const prevLookup = previous ? getTMDBLookupOptions(previous) : undefined;

    saveMediaOverride(path, override);
    setOverrideTick((t) => t + 1);

    setFiles((prev) =>
      prev.map((f) => {
        if (f.path !== path) return f;
        const updated = refreshVideoFromLibrary(f);
        invalidateTmdbForVideo(updated, prevLookup);
        return updated;
      }),
    );

    setInfoVideo((prev) => {
      if (prev?.path !== path) return prev;
      const updated = applyMediaOverride(prev);
      invalidateTmdbForVideo(updated, prevLookup);
      return updated;
    });

    invalidateTmdbSession();
    setTmdbCacheTick((t) => t + 1);
  };

  const handleResetVideo = (path: string) => {
    const previous = files.find((f) => f.path === path) ?? infoVideo;
    const prevLookup = previous ? getTMDBLookupOptions(previous) : undefined;

    clearMediaOverride(path);
    setOverrideTick((t) => t + 1);
    setTmdbCacheTick((t) => t + 1);

    const resetOne = (f: LocalFile): LocalFile => {
      if (f.path !== path) return f;
      const refreshed = refreshVideoFromLibrary(f);
      invalidateTmdbForVideo(refreshed, prevLookup);
      return refreshed;
    };

    setFiles((prev) => prev.map(resetOne));
    setInfoVideo((prev) => (prev?.path === path ? resetOne(prev) : prev));
  };

  const handleEpisodeEnriched = useCallback((batch: LocalFile[]) => {
    setFiles((prev) => mergeEnrichedFiles(prev, batch));
    setInfoVideo((prev) => {
      if (!prev?.isFolder || !prev.folderFiles) return prev;
      const updates = new Map(batch.map((f) => [f.path, f]));
      const folderFiles = prev.folderFiles.map((f) => updates.get(f.path) ?? f);
      return { ...prev, folderFiles };
    });
  }, []);

  const scanLibrary = useCallback(async (incremental = false) => {
    const hasFolders =
      settings.movieFolders.length > 0 || settings.tvFolders.length > 0 || (settings.animeFolders?.length ?? 0) > 0;
    if (!hasFolders) return;

    if (!window.electronAPI) {
      return;
    }

    const execute = async () => {
      setLoading(true);
      setLibrarySyncing(true);
      const gen = ++enrichGenRef.current;

      try {
        const { basicFiles, enrichQueue, offlineRoots } = await scanAllFolders(settings);
        const priorityPaths = getInProgressPaths(activeProfileRef.current);

        if (incremental) {
          setFiles((prev) => {
            const diff = diffLibrary(prev, basicFiles);
            if (diff.added.length === 0 && diff.removedPaths.length === 0) {
              return prev;
            }
            // Files on an unavailable drive are hidden but their progress is kept.
            pruneRemovedPaths(diff.removedPaths.filter((p) => !isUnderAnyRoot(p, offlineRoots)));
            const merged = mergeLibrarySync(prev, diff.added, diff.removedPaths);
            const addedPaths = new Set(diff.added.map((f) => f.path));
            const newEnrichQueue = enrichQueue.filter((item) => addedPaths.has(item.file.path));
            const optimized = buildOptimizedEnrichQueue(newEnrichQueue, priorityPaths, merged);
            if (optimized.length > 0) {
              enrichLibraryInBackground(optimized, (batch) => {
                if (gen !== enrichGenRef.current) return;
                setFiles((current) => mergeEnrichedFiles(current, batch));
              }).catch((err) => console.error('Background enrich failed:', err));
            }
            return merged;
          });
        } else {
          setFiles(basicFiles);
          const optimized = buildOptimizedEnrichQueue(enrichQueue, priorityPaths, basicFiles);
          enrichLibraryInBackground(optimized, (batch) => {
            if (gen !== enrichGenRef.current) return;
            setFiles((prev) => mergeEnrichedFiles(prev, batch));
          }).catch((err) => console.error('Background enrich failed:', err));
        }
      } catch (err) {
        console.error(err);
        if (!incremental) setFiles([]);
      } finally {
        setLoading(false);
        setLibrarySyncing(false);
      }
    };

    if (incremental) return execute();
    const folderKey = settings.movieFolders.join('\0') + '\0' + settings.tvFolders.join('\0') + '\0' + (settings.animeFolders || []).join('\0');
    return runInitialScanOnce(folderKey, execute);
  }, [settings]);

  const openLibrarySettings = () => {
    setSettingsTab('library');
    setShowSettings(true);
  };

  const hasLibrary = settings.movieFolders.length > 0 || settings.tvFolders.length > 0 || (settings.animeFolders?.length ?? 0) > 0;
  const libraryFolderKey = settings.movieFolders.join('\0') + '\0' + settings.tvFolders.join('\0') + '\0' + (settings.animeFolders || []).join('\0');
  const loadedLibraryKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!hasLibrary) {
      setFiles([]);
      loadedLibraryKeyRef.current = null;
      resetScanSession();
      return;
    }

    // Scan once per folder configuration; start before profile pick so thumbnails load in background
    if (loadedLibraryKeyRef.current === libraryFolderKey) return;
    loadedLibraryKeyRef.current = libraryFolderKey;
    enrichGenRef.current += 1;
    scanLibrary(false);
  }, [libraryFolderKey, hasLibrary, scanLibrary]);

  useEffect(() => {
    if (!window.electronAPI?.onLibraryChanged) return;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    return window.electronAPI.onLibraryChanged(() => {
      if (!settings.autoSyncLibrary) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => scanLibrary(true), 500);
    });
  }, [settings.autoSyncLibrary, scanLibrary]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onLibraryPathsRemoved) return;
    return api.onLibraryPathsRemoved((paths) => {
      if (!paths?.length) return;
      cancelEnrich(paths);
      for (const p of paths) releaseVideoForPath(p);
    });
  }, []);

  const playInExternal = (video: LocalFile) => {
    if (settings.externalPlayerPath && window.electronAPI?.playInExternalPlayer) {
      window.electronAPI.playInExternalPlayer(settings.externalPlayerPath, video.path);
      return true;
    }
    return false;
  };


  const episodeLabel = (video: LocalFile) => {
    const parsed = resolveEpisodeNumbers(video.name, video.relativePath);
    if (parsed) {
      return `S${parsed.season}:E${parsed.episode}`;
    }
    const epNum = parseEpisodeFromText(video.name);
    if (epNum != null) {
      return `Episode ${epNum}`;
    }
    return undefined;
  };

  const buildSession = (video: LocalFile, opts?: { startAt?: 'progress' | 'beginning' }): PlayerSession | null => {
    if (!activeProfile) return null;
    const progress = JSON.parse(localStorage.getItem(`netflix_progress_${activeProfile}`) || '{}');
    let startTime = opts?.startAt === 'beginning' ? 0 : (progress[video.path] || 0);
    // Restart finished items from the beginning
    if (video.duration && startTime > video.duration - 30) startTime = 0;
    const allKnown = filesRef.current.length > 0 ? filesRef.current : files;
    const { prev, next } = getAdjacentEpisodes(allKnown, video);
    const { outroSkipSeconds, intro: introOverride } = getShowSkipSettings(video);
    // Skip Intro is for shows only: films (even with chapters named "Main Title") never get it.
    const isShowEpisode = video.category === 'tv' || video.category === 'anime';
    const introSeason = isShowEpisode ? getSeasonEpisodes(allKnown, video).filter((e) => !e.streamUrl).map((e) => e.path) : [];

    const httpsArt = (...urls: (string | null | undefined)[]): string | undefined => {
      for (const c of urls) {
        if (typeof c === 'string' && /^https?:\/\//i.test(c)) return c;
      }
      return undefined;
    };

    const resolveOnlineImage = (target?: LocalFile): string | undefined => {
      if (!target) return undefined;
      const cached = getCachedForVideo(target);
      const art = tmdbArtwork(cached, target);
      return httpsArt(cached?.poster, cached?.backdrop, art, target.meta?.poster, target.thumbnail);
    };

    let onlineThumbnail = resolveOnlineImage(video);

    const seriesRoot = getSeriesRootFromFile(video) || getSeriesRoot(video.relativePath);
    const seriesParent = seriesRoot
      ? allKnown.find(
          (f) => f.isFolder && (f.relativePath === seriesRoot || f.folderName === seriesRoot || f.path === `folder://${seriesRoot}`)
        )
      : undefined;
    if (!onlineThumbnail) onlineThumbnail = resolveOnlineImage(seriesParent);

    // Discord presence: the film's year and an IMDb link (the show's, for episodes).
    // A film in its own folder also has a "series root", so check the category too.
    const isEpisode = isShowEpisode && Boolean(seriesRoot);
    const ownMeta = getCachedForVideo(video);
    const imdbSource = isEpisode && seriesParent ? getCachedForVideo(seriesParent) : ownMeta;
    const year = isEpisode ? undefined : video.meta?.year || ownMeta?.year || undefined;
    const imdbUrl = imdbSource?.imdbId
      ? `https://www.imdb.com/title/${imdbSource.imdbId}/`
      : !isEpisode
        ? `https://www.imdb.com/find/?s=tt&q=${encodeURIComponent(`${getPlayerDisplayTitle(video)} ${year ?? ''}`.trim())}`
        : undefined;

    // Online subtitle search: TMDB / IMDb ids when known, else the title.
    const fileName = video.path.split(/[\\/]/).pop() ?? '';
    // A film in its own folder also has a "series root", so go by the file name.
    const parsedEpisode = isEpisode ? parseEpisodeFilename(fileName) : null;
    const searchAsEpisode = parsedEpisode?.season != null && parsedEpisode.episode != null;
    const seriesMeta = searchAsEpisode && seriesParent ? getCachedForVideo(seriesParent) : null;
    const filmYear = video.meta?.year || ownMeta?.year || undefined;
    const subtitleLookup: OnlineSubtitleLookup = searchAsEpisode
      ? {
          videoPath: video.path,
          query: (seriesParent ? getPlayerDisplayTitle(seriesParent) : seriesRoot) || getPlayerDisplayTitle(video),
          parentTmdbId: seriesMeta?.provider !== 'anilist' ? seriesMeta?.tvId : undefined,
          parentImdbId: seriesMeta?.imdbId,
          season: parsedEpisode?.season,
          episode: parsedEpisode?.episode,
        }
      : {
          videoPath: video.path,
          query: video.meta?.title || getPlayerDisplayTitle(video),
          year: filmYear ? String(filmYear) : undefined,
          tmdbId: ownMeta?.provider !== 'anilist' ? ownMeta?.movieId : undefined,
          imdbId: ownMeta?.imdbId,
        };

    return {
      path: video.path,
      title: getPlayerDisplayTitle(video),
      subtitleLookup,
      subtitle: episodeLabel(video),
      thumbnail: onlineThumbnail,
      profileId: activeProfile,
      startTime,
      outroSkipSeconds: outroSkipSeconds > 0 ? outroSkipSeconds : undefined,
      introSeason: introSeason.length > 1 ? introSeason : undefined,
      introOverride: isShowEpisode ? introOverride ?? undefined : undefined,
      isShowEpisode,
      year: year ? String(year) : undefined,
      imdbUrl,
      prev: prev
        ? {
            path: prev.path,
            title: getPlayerDisplayTitle(prev),
            subtitle: episodeLabel(prev),
            thumbnail: resolveOnlineImage(prev) || onlineThumbnail,
          }
        : null,
      next: next
        ? {
            path: next.path,
            title: getPlayerDisplayTitle(next),
            subtitle: episodeLabel(next),
            thumbnail: resolveOnlineImage(next) || onlineThumbnail,
          }
        : null,
      appName: settings.appName,
    };
  };

  const handlePlayVideo = (video: LocalFile, opts?: { startAt?: 'progress' | 'beginning' }) => {
    // A series without a set resume episode plays where you left off: the last
    // episode you watched (at its saved position), or the next one if finished.
    const seriesResume =
      video.isFolder && !video.resumeEpisode
        ? findSeriesResumeEpisode(
            video,
            JSON.parse(localStorage.getItem(`netflix_progress_${activeProfile}`) || '{}'),
            activeProfile,
          )
        : null;
    const target = seriesResume ?? resolvePlayTarget(video);
    if (activeProfile) {
      const counts = JSON.parse(localStorage.getItem(`netflix_playcounts_${activeProfile}`) || '{}');
      counts[target.path] = (counts[target.path] || 0) + 1;
      localStorage.setItem(`netflix_playcounts_${activeProfile}`, JSON.stringify(counts));
    }

    if (settings.useExternalPlayer && playInExternal(target)) return;

    const session = buildSession(target, opts);
    if (!session || !window.electronAPI?.playerStart) return;
    // Next / previous episode: the file being left gets its history entry now.
    const leaving = playingVideoRef.current;
    if (leaving && activeProfile && leaving.path !== target.path) logPlayback(activeProfile, leaving, null);
    playingVideoRef.current = target;
    setPlayingVideo(target);
    window.dispatchEvent(new Event('kudflix-player-start'));
    window.electronAPI.playerStart(session);
  };

  const handlePlayOnlineVideo = (video: OnlineVideo) => {
    const session: PlayerSession = {
      path: video.url,
      title: video.title,
      subtitle: video.channel || 'YouTube',
      thumbnail: video.thumbnail || undefined,
      profileId: activeProfile || '',
      startTime: 0,
      prev: null,
      next: null,
      appName: settings.appName,
    };

    if (!window.electronAPI?.playerStart) return;

    const onlineFile: LocalFile = {
      name: video.title,
      path: video.url,
      meta: {
        title: video.title,
        description: video.description,
        poster: video.thumbnail || undefined,
      },
      thumbnail: video.thumbnail || undefined,
      duration: video.duration,
    };

    playingVideoRef.current = onlineFile;
    setPlayingVideo(onlineFile);
    window.electronAPI.playerStart(session);
  };

  const handleOpenInfo = useCallback(
    (video: LocalFile) => {
      const resolved = resolveShowDetailTarget(files, video);
      if (resolved) {
        setInfoVideo(resolved.show);
        setInfoInitialSubfolder(resolved.seasonKey);
      } else {
        setInfoVideo(video);
        setInfoInitialSubfolder(undefined);
      }
    },
    [files],
  );

  const closeInfo = useCallback(() => {
    setInfoVideo(null);
    setInfoInitialSubfolder(undefined);
  }, []);

  const searchFor = useCallback((filters: Partial<CatalogFilters>) => {
    closeInfo();
    setShowHistory(false);
    setShowStats(false);
    setSearchPreset({ id: Date.now(), filters: { mediaType: 'all', ...filters } });
    setShowSearch(true);
  }, [closeInfo]);

  // Escape closes the info modal (and only that, if search is open behind it).
  useEffect(() => {
    if (!infoVideo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.documentElement.classList.contains('playing')) return;
      // Let the modal's own text fields (metadata editing) use Escape; the search
      // box behind the modal can still have focus, so it doesn't count.
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typing && t.closest('[data-detail-modal]')) return;
      closeInfo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [infoVideo, closeInfo]);

  // Keep handlers fresh for the IPC listeners below without re-subscribing
  const playerHandlersRef = useRef({ handlePlayVideo, files });
  playerHandlersRef.current = { handlePlayVideo, files };

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onPlayerExited) return;

    const offExited = api.onPlayerExited((payload) => {
      const watchedFile = playingVideoRef.current;
      playingVideoRef.current = null;
      setPlayingVideo(null);
      if (activeProfile) {
        setProgresses(JSON.parse(localStorage.getItem(`netflix_progress_${activeProfile}`) || '{}'));
        if (payload?.duration && payload.duration > 0 && payload.position / payload.duration >= 0.9) {
          setManualWatched(activeProfile, payload.path, true);
          setWatchedTick((t) => t + 1);
        }
        if (watchedFile) logPlayback(activeProfile, watchedFile, payload?.path === watchedFile.path ? payload : null);
      }
    });

    const norm = (p: string) => {
      try {
        return decodeURIComponent(p).replace(/\\/g, '/').toLowerCase();
      } catch {
        return p.replace(/\\/g, '/').toLowerCase();
      }
    };

    const offNext = api.onPlayerRequestNext((targetOrCurrentPath) => {
      if (!targetOrCurrentPath) return;
      const { files: list, handlePlayVideo: play } = playerHandlersRef.current;
      const allKnown = list.length > 0 ? list : filesRef.current;
      const matched = allKnown.find((f) => norm(f.path) === norm(targetOrCurrentPath));
      const currentPlaying = playingVideoRef.current;

      if (matched && (!currentPlaying || norm(matched.path) !== norm(currentPlaying.path))) {
        play(matched, { startAt: 'beginning' });
      } else {
        const reference = matched || currentPlaying;
        const { next } = getAdjacentEpisodes(allKnown, reference ?? null);
        if (next) play(next, { startAt: 'beginning' });
      }
    });

    const offPrev = api.onPlayerRequestPrev?.((targetOrCurrentPath) => {
      if (!targetOrCurrentPath) return;
      const { files: list, handlePlayVideo: play } = playerHandlersRef.current;
      const allKnown = list.length > 0 ? list : filesRef.current;
      const matched = allKnown.find((f) => norm(f.path) === norm(targetOrCurrentPath));
      const currentPlaying = playingVideoRef.current;

      if (matched && (!currentPlaying || norm(matched.path) !== norm(currentPlaying.path))) {
        play(matched, { startAt: 'beginning' });
      } else {
        const reference = matched || currentPlaying;
        const { prev } = getAdjacentEpisodes(allKnown, reference ?? null);
        if (prev) play(prev, { startAt: 'beginning' });
      }
    });

    return () => {
      offExited();
      offNext();
      offPrev?.();
    };
  }, [activeProfile]);

  // Grouping for rows
  const {
    movies,
    folders,
    animeCatalog,
    top10,
    continueWatchingAll,
    continueWatchingMovies,
    continueWatchingTv,
    movieGenreRows,
    tvGenreRows,
    searchCatalog,
    heroCatalog,
  } = useMemo(() => {
    const shows = files.filter(f => f.category === 'tv' || f.category === 'anime');
    const movies = files.filter(f => f.category === 'movie');
    const folders = buildSeriesFolders(shows);
    const animeShows = folders.filter(f => f.category === 'anime' || f.folderFiles?.some(ep => ep.category === 'anime'));
    const animeMovies = movies.filter(f => f.category === 'anime');
    const animeCatalog = [...animeShows, ...animeMovies];

    const playCounts = JSON.parse(localStorage.getItem(`netflix_playcounts_${activeProfile}`) || '{}');
    const top10 = buildTop10(movies, shows, playCounts, folders);
    const continueWatchingMovies = buildContinueWatchingMovies(movies, progresses);
    const lastWatched = loadLastWatched(activeProfile);
    const continueWatchingTv = buildContinueWatchingSeries(shows, progresses, folders, lastWatched);
    const continueWatchingAll = buildContinueWatchingAll(movies, shows, progresses, folders, lastWatched);
    const movieGenreRows = buildGenreRows(movies);
    const tvGenreRows = buildGenreRows(folders);
    const searchCatalog = buildSearchCatalog(movies, folders);
    const heroCatalog = buildHeroCatalog(movies, folders);

    return {
      movies,
      folders,
      animeCatalog,
      top10,
      continueWatchingAll,
      continueWatchingMovies,
      continueWatchingTv,
      movieGenreRows,
      tvGenreRows,
      searchCatalog,
      heroCatalog,
    };
  }, [files, progresses, activeProfile, overrideTick, tmdbCacheTick, settings.tvParentFolders]);

  const { movieListRows, tvListRows } = useMemo(() => {
    const movieCatalog = movies;
    const tvCatalog = folders;
    const movieListRows = userLists
      .filter((l) => l.kind === 'movie')
      .map((list) => ({ list, videos: resolveListVideos(list, movieCatalog) }));
    const tvListRows = userLists
      .filter((l) => l.kind === 'tv')
      .map((list) => ({ list, videos: resolveListVideos(list, tvCatalog) }));
    return { movieListRows, tvListRows };
  }, [userLists, movies, folders]);

  useEffect(() => {
    if (!activeProfile) return;
    if (loading || librarySyncing || !remoteComplete) return;
    if (hasLibrary && localFiles.length === 0) return;
    const valid = new Set([
      ...movies.map((m) => m.path),
      ...folders.map((f) => f.path),
    ]);
    pruneLists(activeProfile, valid);
  }, [activeProfile, movies, folders, files.length, loading, librarySyncing, hasLibrary, remoteComplete, localFiles.length]);

  const watchHistory = useWatchHistory(activeProfile);
  // Recomputed when history, progress or cached metadata changes; cheap (local only).
  const recommendations = useMemo(
    () => buildRecommendations(movies, folders, watchHistory, progresses, activeProfile),
    [movies, folders, watchHistory, progresses, activeProfile, watchedTick, tmdbCacheTick],
  );

  const [profilesTick, setProfilesTick] = useState(0);
  useEffect(() => {
    const bump = () => setProfilesTick((t) => t + 1);
    window.addEventListener('kudflix-profiles-changed', bump);
    return () => window.removeEventListener('kudflix-profiles-changed', bump);
  }, []);
  // Settings can change the profile too, so it's read again when that closes.
  const activeProfileInfo = useMemo(() => {
    const profiles = JSON.parse(localStorage.getItem('netflix_profiles') || '[]') as { id: string; name?: string; avatar?: string; color?: string }[];
    const p = profiles.find((x) => x.id === activeProfile);
    const avatar =
      !p?.avatar || p.avatar.includes('api.dicebear.com') || p.avatar.includes('./avatars/avatar') ? './avatars/smile1.svg' : p.avatar;
    return { avatar, name: p?.name, color: p?.color };
  }, [activeProfile, profilesTick, showSettings]);

  const titles = useMemo(() => [...movies, ...folders], [movies, folders]);
  const syncWith = useNetworkLibrary(
    network,
    {
      localFiles,
      remoteFiles,
      titles,
      resume: continueWatchingAll,
      progresses,
      profileId: activeProfile,
      info: { name: settings.appName, accent: settings.accentColor },
      ready: !loading && !librarySyncing && (!hasLibrary || localFiles.length > 0),
      onPlay: (path) => {
        const video = titles.find((v) => v.path === path) ?? files.find((f) => f.path === path);
        if (!activeProfile || !video) return false;
        handlePlayVideo(video);
        return true;
      },
      onSynced: () => {
        if (activeProfile) setProgresses(JSON.parse(localStorage.getItem(`netflix_progress_${activeProfile}`) || '{}'));
        setWatchedTick((t) => t + 1);
      },
    },
    [progresses, watchedTick, watchHistory, userLists, activeProfileInfo.avatar],
  );

  // Dynamic Hero Banner
  // One pass through the catalog at a time, so nothing repeats until everything has
  // had a turn. Random order shuffles each pass and starts somewhere new each launch.
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const heroOrder = useRef<number[]>([]);
  const heroCatalogRef = useRef(heroCatalog);
  heroCatalogRef.current = heroCatalog;
  const nextHeroIndex = useCallback((count: number, current: number | null) => {
    if (count <= 1) return 0;
    if (heroOrder.current.length === 0 || heroOrder.current.some((i) => i >= count)) {
      if (settings.heroOrder && settings.heroOrder !== 'random') {
        const field = ({ recommended: 'recommended', newest: 'added', alphabetical: 'title' } as const)[settings.heroOrder];
        const catalog = heroCatalogRef.current;
        const position = new Map(catalog.map((v, i) => [v, i]));
        heroOrder.current = sortVideos(catalog, field, DEFAULT_SORT_DIR[field]).map((v) => position.get(v)!).reverse(); // taken from the end
        return heroOrder.current.pop()!;
      }
      const order = Array.from({ length: count }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      // Don't show the same title twice in a row across passes.
      if (order[order.length - 1] === current) [order[0], order[order.length - 1]] = [order[order.length - 1], order[0]];
      heroOrder.current = order;
    }
    return heroOrder.current.pop()!;
  }, [settings.heroOrder]);
  const heroCount = heroCatalog.length;
  useEffect(() => {
    heroOrder.current = [];
    setFeaturedIndex(nextHeroIndex(heroCount, null));
  }, [heroCount, nextHeroIndex, activeProfile]);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [delayOver, setDelayOver] = useState(false);
  const [isHeroMuted, setIsHeroMuted] = useState(true);
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  // React only applies `muted` when the element is created, so keep it in sync by hand.
  useEffect(() => {
    if (heroVideoRef.current) heroVideoRef.current.muted = isHeroMuted;
  }, [isHeroMuted]);
  
  const featured = heroCatalog.length > 0 ? heroCatalog[featuredIndex % heroCatalog.length] : null;
  const featuredLocalOnly = isTmdbDisabled(featured);
  const featuredTmdb = useTMDB(featured);
  const featuredLogo = useTitleLogo(featured, featuredTmdb);
  const featuredPlayTarget = featured ? resolvePlayTarget(featured) : null;
  // Chromium can't decode Dolby / DTS audio, so those previews are silent.
  const [heroAudioCodec, setHeroAudioCodec] = useState<{ path: string; codec: string | null } | null>(null);
  const featuredPlayPath = featuredPlayTarget?.path ?? null;
  useEffect(() => {
    if (!featuredPlayPath) return;
    let cancelled = false;
    void getAudioCodec(featuredPlayPath).then((codec) => {
      if (!cancelled) setHeroAudioCodec({ path: featuredPlayPath, codec });
    });
    return () => {
      cancelled = true;
    };
  }, [featuredPlayPath]);
  const heroSoundBlocked =
    heroAudioCodec?.path === featuredPlayPath && !isBrowserSupportedAudio(heroAudioCodec?.codec);
  const featuredImageSrc = featured
    ? (tmdbArtwork(featuredLocalOnly ? null : featuredTmdb, featured) || featured.localFanart || featured.localPoster || featured.thumbnail)
    : undefined;

  useEffect(() => {
    if (files.length === 0 || loading || librarySyncing) return;

    const movies = files.filter((f) => f.category === 'movie');
    const seriesFolders = buildSeriesFolders(files.filter((f) => f.category === 'tv' || f.category === 'anime'));
    const priority = [...heroCatalog, ...top10, ...continueWatchingAll];
    const gen = ++tmdbPrefetchGenRef.current;

    const timer = setTimeout(async () => {
      if (gen !== tmdbPrefetchGenRef.current) return;
      // Whole library: recommendations need every title's genres and credits.
      // Both passes skip anything already cached, so after the first run they
      // make no requests; the shared rate limiter paces the first run.
      prefetchTMDBCatalog([...movies, ...seriesFolders], priority, Infinity);
      await new Promise((r) => setTimeout(r, 4000));
      if (gen !== tmdbPrefetchGenRef.current) return;
      await prefetchTMDBDetailsCatalog([...movies, ...seriesFolders], priority, Infinity);
      if (gen === tmdbPrefetchGenRef.current) {
        setTmdbCacheTick((t) => t + 1);
      }
      // Once: re-match films matched before the year-either-side fix.
      if ((await recheckMovieMatches()) > 0) {
        setTmdbCacheTick((t) => t + 1);
        await prefetchTMDBDetailsCatalog([...movies, ...seriesFolders], priority, Infinity);
        setTmdbCacheTick((t) => t + 1);
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [files, libraryFolderKey, loading, librarySyncing, heroCatalog, top10, continueWatchingAll]);

  // 1. Initial 3s delay on image
  useEffect(() => {
    if (!featured) return;
    
    setDelayOver(false);
    setIsVideoPlaying(false);
    
    const t = setTimeout(() => {
      setDelayOver(true);
    }, 3000);
    
    return () => clearTimeout(t);
  }, [featuredIndex, heroCatalog.length, featured?.path]);

  // 2. Play when mounted
  useEffect(() => {
    if (delayOver && heroVideoRef.current) {
      heroVideoRef.current.play().catch(e => {
        console.error("Play failed:", e);
      });
    }
  }, [delayOver]);

  const handleHeroTimeUpdate = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const video = e.currentTarget;
    
    // Safety fallback: if video is advancing, it is playing
    if (video.currentTime > 0.1 && !isVideoPlaying) {
      setIsVideoPlaying(true);
    }
    
    if (video.currentTime >= 15) {
      // End of preview
      setDelayOver(false);
      setIsVideoPlaying(false);
      
      // Wait 5s on image, then cycle
      setTimeout(() => {
        setFeaturedIndex((prev) => nextHeroIndex(heroCatalog.length, prev));
      }, 5000);
    }
  };


  // For what's drawn outside this root: the player, full-page grids, dialogs.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--ui-zoom', String(uiZoom(settings.uiScale)));
  }, [settings.uiScale]);

  return (
    // @ts-ignore - zoom works in electron
    <div 
      className={`text-white selection:bg-accent selection:text-white pb-20 flex flex-col min-h-screen ${hasWallpaper ? '' : 'bg-[#141414]'} overflow-x-hidden relative`} 
      style={{ zoom: uiZoom(settings.uiScale), minHeight: `${100 / uiZoom(settings.uiScale)}vh` }}
    >
      
      {/* Startup Screen */}
      {showStartup && (
        <StartupScreen 
          onComplete={handleStartupComplete}
          appName={settings.appName} 
          accentColor={settings.accentColor} 
        />
      )}

      {/* Profiles Screen */}
      {!showStartup && !activeProfile && (
        <ProfilesScreen
          onSelect={setActiveProfile}
          skipProfilePicker={settings.skipProfilePicker}
          defaultProfileId={settings.defaultProfileId}
          onProfileSettingsChange={(update) => setSettings(prev => ({ ...prev, ...update }))}
        />
      )}

      {/* Main App Body (Only render if profile selected) */}
      {activeProfile && (
        <>
          {/* Top Navbar */}
            {/* The bar moves the window: empty parts of it (the bar and the
                data-drag-area gaps) start a Windows drag; double-click maximizes. */}
            <nav 
              className="fixed top-0 w-full z-50 bg-gradient-to-b from-black/90 via-black/50 to-transparent px-10 py-4 flex items-center justify-between transition-all duration-300 origin-top"
              style={{ zoom: 1.15 }}
              onPointerDown={titleBarPress}
            >
              <div className="flex items-center gap-8" data-drag-area>
                <div className="flex items-center gap-2.5 pointer-events-auto" data-drag-area>
                  {!settings.hideHeaderIcon && (
                    <img src={headerIconUrl || kudLogo} alt="" className="w-7 h-7 rounded-md object-cover shadow-sm drop-shadow-md" />
                  )}
                  <h1 className="text-accent font-black text-2xl tracking-tighter shadow-black drop-shadow-md">{settings.appName}</h1>
                </div>
                <ul className="hidden md:flex items-center gap-8 text-base font-semibold text-gray-200 pointer-events-auto" data-drag-area>
                  <li onClick={() => { setShowSearch(false); setShowHistory(false); setShowStats(false); setActiveTab('home'); }} className={`drop-shadow-md cursor-pointer transition ${activeTab === 'home' && !showSearch && !showHistory && !showStats ? 'text-white' : 'hover:text-gray-300'}`}>Home</li>
                  <li onClick={() => { setShowSearch(false); setShowHistory(false); setShowStats(false); setActiveTab('tv'); }} className={`drop-shadow-md cursor-pointer transition ${activeTab === 'tv' && !showSearch && !showHistory && !showStats ? 'text-white' : 'hover:text-gray-300'}`}>TV Shows</li>
                  <li onClick={() => { setShowSearch(false); setShowHistory(false); setShowStats(false); setActiveTab('movies'); }} className={`drop-shadow-md cursor-pointer transition ${activeTab === 'movies' && !showSearch && !showHistory && !showStats ? 'text-white' : 'hover:text-gray-300'}`}>Movies</li>
                  {settings.watchOnlineNav !== 'hidden' && (
                    <li
                      onClick={() => { setShowSearch(false); setShowHistory(false); setShowStats(false); setActiveTab('online'); }}
                      className={`drop-shadow-md cursor-pointer transition ${activeTab === 'online' && !showSearch && !showHistory && !showStats ? 'text-white' : 'hover:text-gray-300'}`}
                      aria-label={settings.watchOnlineNav === 'icon' ? 'Stream' : undefined}
                      title={settings.watchOnlineNav === 'icon' ? 'Stream' : undefined}
                    >
                      {settings.watchOnlineNav === 'icon' ? (
                        <WatchOnlineIcon className="w-5 h-5" />
                      ) : (
                        'Stream'
                      )}
                    </li>
                  )}
                </ul>
              </div>
            
            <div className="pointer-events-auto flex items-center gap-6 pr-40" data-drag-area>
              <button
                onClick={() => {
                  setShowHistory(false);
                  setShowStats(false);
                  setSearchPreset(null);
                  setShowSearch((s) => !s);
                }}
                className={`flex items-center group relative p-1 hover:bg-white/10 rounded-full transition ${showSearch ? 'bg-white/10' : ''}`}
                aria-label="Search library"
              >
                <Search className="w-5 h-5 text-white" />
              </button>
              {settings.headerSyncButton && hasLibrary && (
                <button
                  onClick={() => { if (!librarySyncing) void scanLibrary(true); }}
                  className="p-2 hover:bg-white/10 rounded-full transition disabled:opacity-60"
                  aria-label={librarySyncing ? 'Syncing library' : 'Sync library'}
                  title={librarySyncing ? 'Syncing library…' : 'Sync library'}
                  disabled={librarySyncing}
                >
                  <RefreshCw className={`w-5 h-5 text-white ${librarySyncing ? 'animate-spin' : ''}`} />
                </button>
              )}
              <button 
                onClick={openLibrarySettings}
                className="p-2 hover:bg-white/10 rounded-full transition"
                aria-label="Settings"
              >
                <SettingsIcon className="w-5 h-5 text-white" />
              </button>
              <ProfileMenu
                avatar={activeProfileInfo.avatar}
                name={activeProfileInfo.name}
                color={activeProfileInfo.color}
                onHistory={() => { setShowSearch(false); setShowStats(false); setShowHistory(true); }}
                onStats={() => { setShowSearch(false); setShowHistory(false); setShowStats(true); }}
                onSwitchProfile={() => { setShowHistory(false); setShowStats(false); setActiveProfile(null); }}
              />
            </div>
          </nav>

      {activeTab === 'online' ? (
        <OnlineWatchView
          onPlayVideo={handlePlayOnlineVideo}
          accentColor={settings.accentColor}
        />
      ) : !hasLibrary && files.length === 0 ? (
        <div className="flex-grow flex flex-col items-center justify-center text-center px-4 relative z-10 pt-20">
          <h2 className="text-2xl font-bold mb-2">Set up your library</h2>
          <p className="text-gray-400 mb-6 max-w-md">Choose one or more folders for movies and TV shows. You can pick different folders for each section.</p>
          <button 
            onClick={openLibrarySettings}
            className="mt-2 flex items-center justify-center gap-2 bg-accent text-white px-8 py-4 rounded font-bold text-xl hover:bg-red-700 transition shadow-lg hover:scale-105 active:scale-95"
          >
            <FolderSearch className="w-6 h-6" />
            Select Library Folders
          </button>
        </div>
      ) : loading ? (
        <div className="flex-grow flex items-center justify-center">
          <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-accent border-solid shadow-lg"></div>
        </div>
      ) : files.length === 0 ? (
        <div className="flex-grow flex flex-col items-center justify-center text-center px-4 relative z-10 pt-20">
          <div className="w-24 h-24 mb-6 rounded-full bg-gray-800 flex items-center justify-center">
            <Search className="w-10 h-10 text-gray-500" />
          </div>
          <h2 className="text-3xl font-bold mb-2">No videos found</h2>
          <p className="text-gray-400 mb-8 max-w-md">
            We couldn't find any supported video files (.mp4, .mkv, .avi, etc.) in your selected folders.
          </p>
          <button 
            onClick={openLibrarySettings}
            className="border border-white/20 hover:bg-white/10 text-white px-6 py-2 rounded font-semibold transition"
          >
            Manage library folders
          </button>
        </div>
      ) : (
        <>
          {/* Hero Banner with Ken Burns, hidden while search is open */}
          {featured && !showSearch && !showHistory && !showStats && (
            <div
              className="relative w-full overflow-hidden"
              style={{
                height: `${85 / uiZoom(settings.uiScale)}vh`,
                ...(hasWallpaper && {
                  maskImage: 'linear-gradient(to bottom, #000 60%, transparent)',
                  WebkitMaskImage: 'linear-gradient(to bottom, #000 60%, transparent)',
                }),
              }}
            >
                  {/* Image and Video Wrapper */}
                  <div className="absolute inset-0 w-full h-full bg-gray-900">
                    {/* Static Image */}
                    <div 
                      className={`absolute inset-0 w-full h-full transition-opacity duration-1000 ${isVideoPlaying ? 'opacity-0' : 'opacity-100'}`}
                    >
                      {featuredImageSrc ? (
                        <img 
                          src={featuredImageSrc} 
                          srcSet={tmdbSrcSet(featuredImageSrc)}
                          sizes="100vw"
                          alt={featured.meta?.title || featured.name}
                          className="w-full h-full object-cover opacity-80 animate-ken-burns scale-110"
                        />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-tr from-gray-900 to-gray-800" />
                      )}
                    </div>
  
                    {/* Video Preview */}
                    <div 
                      className={`absolute inset-0 w-full h-full transition-opacity duration-1000 ${isVideoPlaying ? 'opacity-100' : 'opacity-0'}`}
                    >
                      {delayOver && !playingVideo && featuredPlayTarget && (
                        <video
                          ref={heroVideoRef}
                          src={videoSrc(featuredPlayTarget)}
                          autoPlay
                          muted={isHeroMuted}
                          onPlay={() => setIsVideoPlaying(true)}
                          onTimeUpdate={handleHeroTimeUpdate}
                          onEnded={() => setIsVideoPlaying(false)}
                          className="w-full h-full object-cover opacity-80"
                        />
                      )}
                    </div>
                  </div>
              
              <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/40 to-transparent" />
              {!hasWallpaper && (
                <>
                  <div className="absolute inset-0 bg-gradient-to-t from-[#141414] via-transparent to-transparent" />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#141414] via-transparent to-transparent" />
                </>
              )}
              
                <div className="absolute bottom-[25%] left-10 right-10 z-10 flex justify-between items-end">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={featured.path}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                      transition={{ duration: 0.5 }}
                      className="max-w-2xl"
                    >
                      {featuredLogo ? (
                        <h1 className="mb-5">
                          <TitleLogoImage
                            logo={featuredLogo}
                            title={featured.meta?.title || featured.name}
                            fit={{ area: 100, maxWidth: 24, maxHeight: 8.25 }}
                            className="max-w-[36vw]"
                          />
                        </h1>
                      ) : (
                        <h1 className="text-4xl md:text-6xl font-bold mb-3 drop-shadow-[0_4px_10px_rgba(0,0,0,0.8)]">
                          {featured.meta?.title || featured.name}
                        </h1>
                      )}
                      <p className="max-w-[26rem] text-[0.95rem] md:text-[1.0625rem] leading-snug text-gray-200 mb-6 drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)] line-clamp-3 font-medium">
                        {(featuredLocalOnly ? featured.meta?.description : (featuredTmdb?.synopsis || featured.meta?.description)) || 'A local media file from your personal collection.'}
                      </p>
                      <div className="flex gap-4">
                        <button 
                          onClick={() => handlePlayVideo(featured)}
                          className="flex items-center gap-2 bg-white text-black px-7 py-2.5 rounded text-lg font-bold hover:bg-white/80 transition"
                        >
                          <Play className="w-6 h-6 fill-black" /> Play
                        </button>
                        <button 
                          onClick={() => handleOpenInfo(featured)}
                          className="flex items-center gap-2 bg-gray-500/70 text-white px-7 py-2.5 rounded text-lg font-bold hover:bg-gray-500/50 transition"
                        >
                          <Info className="w-6 h-6" /> More Info
                        </button>
                      </div>
                    </motion.div>
                  </AnimatePresence>
                  
                  {/* Mute Toggle Button */}
                  <button 
                    onClick={() => { if (!heroSoundBlocked) setIsHeroMuted((m) => !m); }}
                    className={`p-2.5 border-2 rounded-full border-white bg-black/40 transition text-white mb-8 ${heroSoundBlocked ? 'opacity-40 cursor-default' : 'hover:bg-white/20'}`}
                    aria-label={heroSoundBlocked ? 'No preview sound' : isHeroMuted ? 'Unmute preview' : 'Mute preview'}
                    title={heroSoundBlocked ? `This file's audio (${heroAudioCodec?.codec?.toUpperCase()}) can't play in previews. It plays normally in the player.` : undefined}
                  >
                    {isHeroMuted || heroSoundBlocked ? <VolumeX className="w-5 h-5" strokeWidth={2.5} /> : <Volume2 className="w-5 h-5" strokeWidth={2.5} />}
                  </button>
                </div>
            </div>
          )}

          {/* Carousel Rows, hidden while search is open */}
          <div className={`px-2 relative z-10 flex-grow pb-20 ${showSearch || showHistory || showStats ? 'hidden' : featured ? '-mt-32' : ''}`}>
            {(activeTab === 'movies' || activeTab === 'tv') && !showSearch && !showHistory && !showStats && (
              <div className="flex justify-end px-8 mb-2">
                <button
                  type="button"
                  onClick={() => {
                    setManageListsKind(activeTab === 'tv' ? 'tv' : 'movie');
                    setShowManageLists(true);
                  }}
                  className="text-sm font-semibold text-gray-400 hover:text-white transition pointer-events-auto"
                >
                  Manage lists
                </button>
              </div>
            )}
            {activeTab === 'home' && top10.length > 0 && (
              <ContentRow title="Top 10 in Your House Today" videos={top10} onPlay={handlePlayVideo} onInfo={handleOpenInfo} isTop10={true} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            {activeTab === 'home' && continueWatchingAll.length > 0 && (
              <ContentRow title="Continue Watching" videos={continueWatchingAll} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            {activeTab === 'tv' && continueWatchingTv.length > 0 && (
              <ContentRow title="Continue Watching" videos={continueWatchingTv} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            {activeTab === 'movies' && continueWatchingMovies.length > 0 && (
              <ContentRow title="Continue Watching" videos={continueWatchingMovies} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            {activeTab === 'tv' && recommendations.series.length > 0 && (
              <ContentRow title="Recommended Series" videos={recommendations.series} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}

            {activeTab === 'movies' && recommendations.movies.length > 0 && (
              <ContentRow title="Recommended Movies" videos={recommendations.movies} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}

            {activeTab === 'home' && recommendations.rows.map((row) => (
              <ContentRow key={row.key} title={row.title} videos={row.videos} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            ))}
            {activeTab === 'movies' && movieListRows.map(({ list, videos }) => (
              <ContentRow
                key={`user-list-${list.id}`}
                title={list.name}
                videos={videos}
                onPlay={handlePlayVideo}
                onInfo={handleOpenInfo}
                progresses={progresses}
                expandable
                mediaType="movie"
                activeProfileId={activeProfile}
                watchedIndicatorMode={settings.watchedIndicatorMode}
                userListId={list.id}
                bulkAddCatalog={movies}
              />
            ))}
            {activeTab === 'tv' && tvListRows.map(({ list, videos }) => (
              <ContentRow
                key={`user-list-${list.id}`}
                title={list.name}
                videos={videos}
                onPlay={handlePlayVideo}
                onInfo={handleOpenInfo}
                progresses={progresses}
                expandable
                mediaType="tv"
                activeProfileId={activeProfile}
                watchedIndicatorMode={settings.watchedIndicatorMode}
                userListId={list.id}
                bulkAddCatalog={folders}
              />
            ))}
            
            {activeTab === 'home' && heroCatalog.length > 0 && (
              <ContentRow title="Home" videos={heroCatalog} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} expandable activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            
            {(activeTab === 'home' || activeTab === 'tv') && folders.length > 0 && (
              <ContentRow title={activeTab === 'tv' ? 'All Series' : 'Series'} mediaType="tv" videos={folders} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} expandable activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}

            {activeTab === 'home' && animeCatalog.length > 0 && (
              <ContentRow title="Anime" videos={animeCatalog} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} expandable activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}
            
            {(activeTab === 'home' || activeTab === 'movies') && movies.length > 0 && (
              <ContentRow title={activeTab === 'movies' ? 'All Movies' : 'Movies'} mediaType="movie" videos={movies} onPlay={handlePlayVideo} onInfo={handleOpenInfo} progresses={progresses} expandable activeProfileId={activeProfile} watchedIndicatorMode={settings.watchedIndicatorMode} />
            )}

            {activeTab === 'movies' && movieGenreRows.map((row) => (
              <ContentRow
                key={`movie-genre-${row.title}`}
                title={row.title}
                videos={row.videos}
                onPlay={handlePlayVideo}
                onInfo={handleOpenInfo}
                progresses={progresses}
                expandable
                mediaType="movie"
                activeProfileId={activeProfile}
                watchedIndicatorMode={settings.watchedIndicatorMode}
              />
            ))}

            {activeTab === 'tv' && tvGenreRows.map((row) => (
              <ContentRow
                key={`tv-genre-${row.title}`}
                title={row.title}
                videos={row.videos}
                onPlay={handlePlayVideo}
                onInfo={handleOpenInfo}
                progresses={progresses}
                expandable
                mediaType="tv"
                activeProfileId={activeProfile}
                watchedIndicatorMode={settings.watchedIndicatorMode}
              />
            ))}
          </div>
        </>
      )}

      {showManageLists && activeProfile && (
        <ManageListsModal
          profileId={activeProfile}
          defaultKind={manageListsKind}
          onClose={() => setShowManageLists(false)}
        />
      )}

      {/* Detail Modal */}
      {infoVideo && (
        <DetailModal
          key={infoVideo.path}
          video={infoVideo}
          watchedRevision={watchedTick}
          initialSubfolder={infoInitialSubfolder}
          onClose={closeInfo}
          onPlay={(v) => handlePlayVideo(v)}
          onUpdate={handleUpdateVideo}
          onReset={handleResetVideo}
          onSearch={searchFor}
          onEpisodeEnriched={handleEpisodeEnriched}
          progresses={progresses}
          activeProfileId={activeProfile}
          onWatchedChange={handleWatchedChange}
          watchedIndicatorMode={settings.watchedIndicatorMode}
          detailModalActionsMode={settings.detailModalActionsMode}
        />
      )}

        </>
      )}

      {/* Search Overlay */}
      {showSearch && activeProfile && (
        <SearchOverlay
          key={searchPreset?.id}
          initialFilters={searchPreset?.filters}
          files={searchCatalog}
          onClose={() => setShowSearch(false)}
          onPlay={handlePlayVideo}
          onInfo={handleOpenInfo}
          modalOpen={!!infoVideo}
          progresses={progresses}
          activeProfileId={activeProfile}
          watchedIndicatorMode={settings.watchedIndicatorMode}
          initialMediaType={
            activeTab === 'movies' ? 'movie' : activeTab === 'tv' ? 'tv' : 'all'
          }
        />
      )}

      <AnimatePresence>
        {showStats && activeProfile && (
          <StatsOverlay
            key="stats"
            profileId={activeProfile}
            movies={movies}
            series={folders}
            accentColor={settings.accentColor}
            onClose={() => setShowStats(false)}
            onInfo={handleOpenInfo}
          />
        )}
      </AnimatePresence>

      {showHistory && activeProfile && (
        <WatchHistoryOverlay
          profileId={activeProfile}
          files={files}
          progresses={progresses}
          onClose={() => setShowHistory(false)}
          onPlay={handlePlayVideo}
          onInfo={handleOpenInfo}
        />
      )}

      <AnimatePresence>
        {showUpdateNotice && appUpdateInfo?.status === 'update' && (
          <UpdateAvailableNotice
            latestVersion={appUpdateInfo.latestVersion}
            releaseUrl={appUpdateInfo.releaseUrl}
            onDismiss={handleDismissUpdateNotice}
          />
        )}
      </AnimatePresence>

      <DevicesIntro
        open={
          !devicesIntroSeen && network?.enabled === false && files.length > 0 && !showStartup && !!activeProfile &&
          !playingVideo && !infoVideo && !showSettings && !showSearch && !showHistory && !showStats && !showUpdateNotice
        }
        appName={settings.appName}
        onClose={dismissDevicesIntro}
        onSetUp={() => {
          dismissDevicesIntro();
          setSettingsTab('devices');
          setShowSettings(true);
        }}
      />

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal 
          currentSettings={settings}
          initialTab={settingsTab}
          appUpdateInfo={appUpdateInfo}
          onCheckForUpdates={checkUpdatesNow}
          libraryFiles={files}
          onScanLibrary={() => scanLibrary(true)}
          librarySyncing={librarySyncing}
          onSave={setSettings}
          onSyncNow={syncWith}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* Global Styles */}
      <style>{`
        .hide-scrollbar::-webkit-scrollbar {
          display: none;
        }
        .hide-scrollbar {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
        @keyframes kenBurns {
          0% { transform: scale(1.1); }
          50% { transform: scale(1.15) translate(-1%, -1%); }
          100% { transform: scale(1.1); }
        }
        .animate-ken-burns {
          animation: kenBurns 20s ease-in-out infinite alternate;
        }
      `}</style>
    </div>
  );
}
