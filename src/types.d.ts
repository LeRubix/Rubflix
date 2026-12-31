export {};

declare global {
  interface MpvTrack {
    id: number;
    type: 'video' | 'audio' | 'sub' | string;
    title?: string;
    lang?: string;
    codec?: string;
    selected?: boolean;
    external?: boolean;
    'external-filename'?: string;
    'demux-channel-count'?: number;
    'audio-channels'?: number;
    default?: boolean;
  }

  interface PlayerState {
    timePos: number;
    duration: number;
    pause: boolean;
    volume: number;
    mute: boolean;
    speed: number;
    buffering: boolean;
    seeking: boolean;
    eof: boolean;
    loaded: boolean;
    videoReady: boolean;
    error: string | null;
    tracks: MpvTrack[];
    /** File chapters (some releases mark the intro). */
    chapters?: { title: string; time: number }[];
    audioId: number | null;
  }

  interface PlayerSession {
    path: string;
    /** An episode of a show (Skip Intro only applies to these). */
    isShowEpisode?: boolean;
    /** Episode paths of this season, in order: Skip Intro compares them. */
    introSeason?: string[];
    /** Intro times set by hand for the show, in seconds. */
    introOverride?: { start: number; end: number };
    title: string;
    subtitle?: string;
    thumbnail?: string | null;
    profileId: string;
    startTime: number;
    prev?: { path: string; title: string; subtitle?: string; thumbnail?: string } | null;
    next: { path: string; title: string; subtitle?: string; thumbnail?: string } | null;
    /** Per-show next-episode window before end (seconds); 0 = default 20s. */
    outroSkipSeconds?: number;
    /** Release year shown in Discord presence (films only). */
    year?: string;
    /** IMDb title page for the Discord presence button. */
    imdbUrl?: string;
    /** Names the player window so it is recognisable in screen-share pickers. */
    appName?: string;
    /** For searching subtitles online. */
    subtitleLookup?: OnlineSubtitleLookup;
  }

  /** What to search OpenSubtitles for: ids when known, else the title. */
  interface OnlineSubtitleLookup {
    videoPath: string;
    query: string;
    year?: string;
    tmdbId?: number;
    imdbId?: string;
    parentTmdbId?: number;
    parentImdbId?: string;
    season?: number;
    episode?: number;
  }

  type OnlineSubtitleSource = 'opensubtitles' | 'subdl';

  interface OnlineSubtitle {
    id: string;
    source: OnlineSubtitleSource;
    /** OpenSubtitles file id, or the SubDL file URL. */
    fileId: number | string;
    fileName: string;
    release: string;
    language: string;
    /** Null when the source doesn't report it (SubDL). */
    downloads: number | null;
    hearingImpaired: boolean;
    machineTranslated: boolean;
    aiTranslated: boolean;
    trusted: boolean;
    /** Made for this exact file (moviehash match). */
    hashMatch: boolean;
    fps: number | null;
    uploaded: string | null;
  }

  interface OnlineSubtitlesStatus {
    configured: boolean;
    username: string | null;
    allowedDownloads: number | null;
    level: string | null;
    /** The saved sign-in stopped working (e.g. the password was changed). */
    needsSignIn?: boolean;
  }

  type OnlineSubtitlesResult<T> =
    | ({ ok: true } & T)
    | { ok: false; error: string; status: number; limitReached?: boolean };

  interface PlayerExitPayload {
    path: string;
    position: number;
    duration: number;
  }

  interface ProbeTrack {
    index: number;
    mpvId: number;
    codec: string;
    language: string;
    title: string;
    label: string;
  }

  interface ExternalSubtitleFile {
    path: string;
    name: string;
    language: string;
    label: string;
  }

  interface OnlineVideo {
    id: string;
    url: string;
    title: string;
    channel: string;
    duration: number;
    thumbnail: string | null;
    viewCount: number | null;
    description: string;
  }

  interface SubtitleStyleOptions {
    scale?: number;
    fontSize?: number;
    color?: string;
    marginY?: number;
    borderSize?: number;
    backColor?: string;
    shadowOffset?: number;
  }

  interface PlayerOpenOptions {
    volume?: number;
    mute?: boolean;
    startTime?: number;
    audioId?: number;
    subtitleId?: number | 'no';
    externalSubtitle?: string;
    subtitleStyle?: SubtitleStyleOptions;
    volumeLevelling?: 'auto' | 'always' | 'off';
    /** false: don't generate progress bar previews. */
    scrubPreviews?: boolean;
  }

  interface NetworkPeer {
    id: string;
    name: string;
    online: boolean;
    /** The other PC removed this one. */
    unpaired: boolean;
    /** Their library's version; null when they don't share it. */
    rev: string | null;
    /** This PC is the one that starts syncs between the two. */
    initiates: boolean;
    sync: boolean;
    share: boolean;
    show: boolean;
    synced?: number;
    syncError?: string;
  }

  interface NetworkStatus {
    enabled: boolean;
    running: boolean;
    error: string | null;
    name: string;
    phones: { id: string; name: string; seen: number; connected: boolean }[];
    peers: NetworkPeer[];
    pairing: null | { code: string; name: string; confirmed: boolean } | { done: { ok: boolean; name?: string; error?: string } };
  }

  interface Window {
    electronAPI: {
      scanDirectory: (dirPath: string) => Promise<{name: string, path: string, relativePath?: string, folderName?: string, localPoster?: string | null, localFanart?: string | null, localNfoContent?: string | null, mtimeMs?: number, size?: number}[] | null>;
      setAppIcon: (variant: 'default' | 'alternate') => Promise<{ ok: boolean; shortcutsUpdated: boolean }>;
      getAppIconPath: (variant: 'default' | 'alternate') => Promise<string | null>;
      updateLibraryWatch: (folders: string[]) => Promise<{ ok: boolean }>;
      onLibraryChanged: (callback: () => void) => () => void;
      onLibraryPathsRemoved: (callback: (paths: string[]) => void) => () => void;
      pathExists: (filePath: string) => Promise<boolean>;
      showInExplorer: (filePath: string) => Promise<{ ok: boolean }>;
      selectFolder: () => Promise<string | null>;
      selectFolders: () => Promise<string[]>;
      selectFile: () => Promise<string | null>;
      cacheProfileImage: () => Promise<string | null>;
      pickProfileImage: () => Promise<string | null>;
      readProfileImage: (fileUrl: string) => Promise<string | null>;
      saveProfileImage: (dataUrl: string) => Promise<string | null>;
      artworkDownload: (url: string) => Promise<{ ok: true; bytes: Uint8Array; type: string } | { ok: false; error: string }>;
      artworkSave: (bytes: Uint8Array) => Promise<string | null>;
      getAppVersion: () => Promise<string>;
      appUpdateDownload?: (version: string) => Promise<{ ok: boolean; error?: string }>;
      appUpdateInstall?: () => Promise<{ ok: boolean; error?: string }>;
      cacheInfo?: () => Promise<{ web: number; code: number; intro: number; shaders: number }>;
      cachePrune?: (keepPaths: string[], keepArtwork: string[]) => Promise<boolean>;
      cacheClearAll?: () => Promise<boolean>;
      onAppUpdateProgress?: (callback: (p: { received: number; total: number }) => void) => () => void;
      selectWallpaperImage: () => Promise<string | null>;
      playInExternalPlayer: (playerPath: string, videoPath: string) => Promise<void>;
      probeMedia: (videoPath: string) => Promise<{ audioCodec: string | null; hasAudio: boolean | null }>;
      probeMediaDuration: (videoPath: string) => Promise<number | null>;
      probeMediaFormat: (videoPath: string) => Promise<import('./utils/mediaCache').MediaFormat | null>;
      probeTracks: (videoPath: string) => Promise<{ audio: ProbeTrack[]; subtitles: ProbeTrack[] }>;
      findSubtitleFiles: (videoPath: string) => Promise<ExternalSubtitleFile[]>;
      selectSubtitleFile: () => Promise<string | null>;
      saveTextFile: (payload: {
        content: string;
        defaultPath?: string;
        filters?: { name: string; extensions: string[] }[];
      }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
      onlineSubtitlesStatus?: () => Promise<OnlineSubtitlesStatus>;
      introGet?: (target: string, season: string[]) => Promise<{ start: number; end: number } | null>;
      onlineSubtitlesSearch?: (
        lookup: OnlineSubtitleLookup,
        languages: string[],
      ) => Promise<
        OnlineSubtitlesResult<{
          results: OnlineSubtitle[];
          signedIn: boolean;
          source: OnlineSubtitleSource;
          /** Why SubDL was used instead of OpenSubtitles. */
          fallbackReason?: 'empty' | 'error' | 'limit' | null;
        }>
      >;
      onlineSubtitlesDownload?: (
        sub: OnlineSubtitle,
        videoPath: string,
      ) => Promise<
        OnlineSubtitlesResult<{ path: string; remaining: number | null; resetTime: string | null; source: OnlineSubtitleSource }>
      >;
      onlineSubtitlesLogin?: (username: string, password: string) => Promise<OnlineSubtitlesResult<OnlineSubtitlesStatus>>;
      onlineSubtitlesLogout?: () => Promise<OnlineSubtitlesResult<OnlineSubtitlesStatus>>;
      setDiscordRpcEnabled: (enabled: boolean) => Promise<{ ok: boolean }>;
      setDiscordRpcClientId: (clientId: string) => Promise<{ ok: boolean }>;
      setDiscordRpcActivityStyle?: (style: 'media' | 'watching' | 'playing') => Promise<{ ok: boolean }>;
      searchOnline?: (query: string) => Promise<{ ok: boolean; results?: OnlineVideo[]; error?: string }>;

      playerStart: (session: PlayerSession) => Promise<{ ok: boolean }>;
      onPlayerExited: (callback: (payload: PlayerExitPayload | null) => void) => () => void;
      onPlayerRequestNext: (callback: (targetPath: string | null) => void) => () => void;
      onPlayerRequestPrev: (callback: (targetPath: string | null) => void) => () => void;

      playerGetSession: () => Promise<PlayerSession | null>;
      onPlayerSession: (callback: (session: PlayerSession) => void) => () => void;
      playerOpen: (filePath: string, options?: PlayerOpenOptions) => Promise<{ ok: boolean; error?: string; state?: PlayerState }>;
      playerCommand: (action: string, value?: unknown) => Promise<{ ok: boolean; error?: string }>;
      /** Keyframe preview for the scrub bar: the exact one when ready, else the nearest made so far. */
      playerThumbnail?: (time: number) => Promise<{ url: string; time: number; exact: boolean } | null>;
      playerToggleFullscreen: () => Promise<boolean>;
      playerSetFullscreen: (fullscreen: boolean) => Promise<boolean>;
      playerRequestNext: (targetPath?: string) => Promise<{ ok: boolean }>;
      playerRequestPrev: (targetPath?: string) => Promise<{ ok: boolean }>;
      playerExit: (payload: PlayerExitPayload | null) => Promise<{ ok: boolean }>;
      onPlayerState: (callback: (state: PlayerState) => void) => () => void;
      onPlayerFullscreen: (callback: (fullscreen: boolean) => void) => () => void;
      onPlayerRequestExit: (callback: () => void) => () => void;
      onPlayerRemoteCommand?: (callback: (command: { action: string; value?: number | boolean | null }) => void) => () => void;
      networkStatus?: () => Promise<NetworkStatus | null>;
      networkCall?: (method: string, ...args: unknown[]) => Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
      onNetworkChanged?: (callback: (status: NetworkStatus) => void) => () => void;
      onNetworkNudge?: (callback: (peerId: string) => void) => () => void;
      onNetworkAsk?: (callback: (kind: string, payload: never) => unknown) => () => void;
      syncBaseGet?: (peerId: string) => Promise<unknown>;
      syncBaseSet?: (peerId: string, base: unknown) => Promise<void>;
      windowMinimize: () => Promise<void>;
      windowToggleMaximize: () => Promise<boolean>;
      windowNativeDrag?: () => Promise<boolean>;
      windowClose: () => Promise<void>;
      windowState: () => Promise<{ maximized: boolean; fullscreen: boolean }>;
      onWindowMaximized: (callback: (maximized: boolean) => void) => () => void;
      windowDragStart: () => Promise<void>;
      windowDragEnd: () => Promise<void>;
    }
  }
}
