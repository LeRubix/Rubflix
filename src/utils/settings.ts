import type { Settings } from '../components/SettingsModal';

export const MAX_APP_NAME_LENGTH = 50;
export const DEFAULT_TMDB_API_KEY = '4f9f2f84e320ca3494c1fe586f3a5318';
export const DEFAULT_TMDB_KEY_MASK = '••••••••••••••••••••••••••••••••';

export function isUsingDefaultTmdbApiKey(customKey?: string): boolean {
  return !customKey?.trim();
}

export function getEffectiveTmdbApiKey(customKey?: string): string {
  const key = customKey?.trim();
  return key || DEFAULT_TMDB_API_KEY;
}

/** Read the active TMDB key from persisted settings. */
export function getActiveTmdbApiKey(): string {
  try {
    const saved = localStorage.getItem('netflix_settings');
    if (saved) {
      const parsed = JSON.parse(saved);
      return getEffectiveTmdbApiKey(parsed.customTmdbApiKey);
    }
  } catch {
    // ignore
  }
  return DEFAULT_TMDB_API_KEY;
}

export function truncateAppName(name: string): string {
  return name.slice(0, MAX_APP_NAME_LENGTH);
}

export const DEFAULT_APP_NAME = 'Kudflix';

/** 100% interface size is drawn at this zoom (it used to be 1.0, which looked small). */
export const UI_ZOOM_BASE = 1.15;

/** CSS zoom for an interface size setting. */
export function uiZoom(uiScale: number): number {
  return (uiScale || 1) * UI_ZOOM_BASE;
}

/** Older settings: keep the look for anyone who had already enlarged to 115% or more. */
function migrateUiScale(scale: number, version: unknown): number {
  if (version === 2 || scale < UI_ZOOM_BASE - 0.001) return scale;
  return Math.max(0.5, Math.round(scale / UI_ZOOM_BASE / 0.05) * 0.05);
}

const DEFAULT_SETTINGS: Settings = {
  accentColor: '#E50914',
  wallpaperPath: '',
  overlayOpacity: 0.5,
  appName: DEFAULT_APP_NAME,
  uiScale: 1.0,
  useExternalPlayer: false,
  externalPlayerPath: '',
  movieFolders: [],
  tvFolders: [],
  tvParentFolders: [],
  animeFolders: [],
  skipProfilePicker: false,
  defaultProfileId: null,
  autoSyncLibrary: true,
  customTmdbApiKey: '',
  watchedIndicatorMode: 'always' as const,
  detailModalActionsMode: 'menu' as const,
  discordRpcEnabled: true,
  discordActivityStyle: 'watching' as const,
  watchOnlineNav: 'text' as const,
  appIcon: 'default' as const,
  hideHeaderIcon: false,
  volumeLevelling: 'auto' as const,
  scrubPreviews: true,
  titleLogos: true,
  askStillWatching: true,
  skipIntro: true,
  headerSyncButton: false,
  heroOrder: 'random' as const,
  uiScaleVersion: 2,
};

export function loadSettings(): Settings {
  try {
    const saved = localStorage.getItem('netflix_settings');
    const legacyLibrary = localStorage.getItem('netflix_library');

    if (saved) {
      const parsed = JSON.parse(saved);
      const movieFolders = parsed.movieFolders?.length
        ? parsed.movieFolders
        : legacyLibrary ? [legacyLibrary] : [];

      const accentColor = parsed.accentColor ?? DEFAULT_SETTINGS.accentColor;

      return {
        accentColor: accentColor === '#cf3f4c' ? '#E50914' : accentColor,
        wallpaperPath: parsed.wallpaperPath ?? '',
        overlayOpacity: parsed.overlayOpacity ?? DEFAULT_SETTINGS.overlayOpacity,
        appName: truncateAppName(
          parsed.appName === 'Kudflix' ? DEFAULT_APP_NAME : (parsed.appName ?? DEFAULT_SETTINGS.appName),
        ),
        uiScale: migrateUiScale(parsed.uiScale ?? DEFAULT_SETTINGS.uiScale, parsed.uiScaleVersion),
        uiScaleVersion: 2,
        useExternalPlayer: parsed.useExternalPlayer ?? false,
        externalPlayerPath: parsed.externalPlayerPath ?? '',
        movieFolders,
        tvFolders: parsed.tvFolders ?? [],
        tvParentFolders: Array.isArray(parsed.tvParentFolders)
          ? parsed.tvParentFolders.filter((p: unknown): p is string => typeof p === 'string')
          : [],
        animeFolders: parsed.animeFolders ?? [],
        skipProfilePicker: parsed.skipProfilePicker ?? false,
        defaultProfileId: parsed.defaultProfileId ?? null,
        autoSyncLibrary: parsed.autoSyncLibrary ?? DEFAULT_SETTINGS.autoSyncLibrary,
        customTmdbApiKey: parsed.customTmdbApiKey ?? '',
        watchedIndicatorMode:
          parsed.watchedIndicatorMode === 'hover' || parsed.watchedIndicatorMode === 'never'
            ? parsed.watchedIndicatorMode
            : 'always',
        detailModalActionsMode: parsed.detailModalActionsMode === 'icons' ? 'icons' : 'menu',
        discordRpcEnabled: parsed.discordRpcEnabled ?? true,
        discordActivityStyle:
          parsed.discordActivityStyle === 'media' || parsed.discordActivityStyle === 'playing'
            ? parsed.discordActivityStyle
            : 'watching',
        watchOnlineNav:
          parsed.watchOnlineNav === 'icon' || parsed.watchOnlineNav === 'hidden' || parsed.watchOnlineNav === 'text'
            ? parsed.watchOnlineNav
            : parsed.hideWatchOnlineTab
              ? 'hidden'
              : parsed.watchOnlineAsIcon
                ? 'icon'
                : 'text',
        appIcon: parsed.appIcon === 'alternate' ? 'alternate' : 'default',
        hideHeaderIcon: parsed.hideHeaderIcon === true,
        volumeLevelling:
          parsed.volumeLevelling === 'always' || parsed.volumeLevelling === 'off' ? parsed.volumeLevelling : 'auto',
        scrubPreviews: parsed.scrubPreviews !== false,
        titleLogos: parsed.titleLogos !== false,
        askStillWatching: parsed.askStillWatching !== false,
        skipIntro: parsed.skipIntro !== false,
        headerSyncButton: parsed.headerSyncButton === true,
        heroOrder: ['recommended', 'newest', 'alphabetical'].includes(parsed.heroOrder) ? parsed.heroOrder : 'random',
      };
    }

    if (legacyLibrary) {
      return { ...DEFAULT_SETTINGS, movieFolders: [legacyLibrary] };
    }
  } catch {
    // fall through to defaults
  }

  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(settings: Settings): void {
  const json = JSON.stringify(settings);
  if (localStorage.getItem('netflix_settings') === json) return;
  localStorage.setItem('netflix_settings', json);
  window.dispatchEvent(new Event(SETTINGS_SAVED_EVENT));
}

/** Fired after settings are saved, for code that reads them outside React props. */
export const SETTINGS_SAVED_EVENT = 'kudflix-settings-saved';
