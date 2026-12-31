import { useState, useEffect, useCallback, useRef } from 'react';
import { ProfileImageCropModal } from './ProfileImageCropModal';
import { useProfileImageCropFlow } from '../hooks/useProfileImageCropFlow';
import type { AppUpdateInfo } from '../utils/appUpdate';
import { UpdateActionButton } from './UpdateAvailableNotice';
import { getBundledAppVersion, resolveAppVersion } from '../utils/appVersion';
import { X, Palette, Image as ImageIcon, MonitorPlay, ScreenShare, SlidersHorizontal, Check, User, Upload, Edit2, FolderOpen, Trash2, Plus, RefreshCw, ArrowUpRight, LayoutGrid, Info, AlertTriangle, Smartphone } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { ColorPickerPanel, HexInput, PROFILE_COLORS, SwatchColorPicker } from './ColorPicker';
import type { Profile } from './ProfilesScreen';
import {
  DEFAULT_TMDB_KEY_MASK,
  MAX_APP_NAME_LENGTH,
  isUsingDefaultTmdbApiKey,
  truncateAppName,
  DEFAULT_APP_NAME,
  uiZoom,
} from '../utils/settings';
import { normalizeStoredProfiles } from '../utils/profiles';
import {
  ThemedSelect,
  WATCHED_INDICATOR_OPTIONS,
  DETAIL_MODAL_ACTIONS_OPTIONS,
  HERO_ORDER_OPTIONS,
  WATCH_ONLINE_NAV_OPTIONS,
  DISCORD_ACTIVITY_STYLE_OPTIONS,
} from './ThemedSelect';
import { ConfirmDialog } from './ConfirmDialog';
import { networkCall } from '../hooks/useNetwork';
import { DevicesSettings } from './DevicesSettings';
import { BTN, BTN_GHOST, BTN_PRIMARY, Group, Row, Toggle } from './settingsParts';
import { AvatarGrid } from './AvatarGrid';
import { randomSmileyAvatar } from '../utils/avatarOptions';
import type { LocalFile } from './NetflixUI';
import { clearAllCache, clearUnusedCache, formatBytes, getCacheReport, type CacheReport } from '../utils/cacheManager';

export interface Settings {
  accentColor: string;
  wallpaperPath: string;
  overlayOpacity: number;
  appName: string;
  uiScale: number;
  useExternalPlayer: boolean;
  externalPlayerPath: string;
  movieFolders: string[];
  tvFolders: string[];
  /** TV library roots whose child folders are shows (not the root itself). */
  tvParentFolders?: string[];
  animeFolders?: string[];
  skipProfilePicker: boolean;
  defaultProfileId: string | null;
  autoSyncLibrary: boolean;
  customTmdbApiKey: string;
  watchedIndicatorMode: 'always' | 'hover' | 'never';
  /** Edit + Lists controls on the title detail hero. */
  detailModalActionsMode: 'icons' | 'menu';
  discordRpcEnabled?: boolean;
  discordActivityStyle?: 'media' | 'watching' | 'playing';
  watchOnlineNav?: 'text' | 'icon' | 'hidden';
  appIcon?: 'default' | 'alternate';
  hideHeaderIcon?: boolean;
  /** Evens out quiet film mixes. auto: only when listening in stereo (headphones, TV, PC speakers). */
  volumeLevelling?: 'auto' | 'always' | 'off';
  /** Thumbnail previews when hovering the player's progress bar. */
  scrubPreviews?: boolean;
  /** Title logo artwork instead of plain text on cards, the banner and info pages. */
  titleLogos?: boolean;
  /** Pause and ask after several episodes play on their own. */
  askStillWatching?: boolean;
  /** Skip Intro button (intros found from chapters, audio, or set by hand). */
  skipIntro?: boolean;
  /** What the home banner shows, in which order. */
  heroOrder?: 'random' | 'recommended' | 'newest' | 'alphabetical';
  /** Library sync button in the top bar, between Search and Settings. */
  headerSyncButton?: boolean;
  /** 2: uiScale is relative to the larger 1.15 base (v1.5.1+). */
  uiScaleVersion?: number;
}

const RECENT_COLORS = ['#E50914', '#003e8f', '#bc13fe', '#555555', '#7b4cff'];


export type SettingsTab = 'library' | 'appearance' | 'interface' | 'playback' | 'profiles' | 'devices' | 'advanced' | 'about';

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: typeof Palette }[] = [
  { id: 'library', label: 'Library', icon: FolderOpen },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'interface', label: 'Interface', icon: LayoutGrid },
  { id: 'playback', label: 'Playback', icon: MonitorPlay },
  { id: 'profiles', label: 'Profiles', icon: User },
  { id: 'devices', label: 'Devices', icon: Smartphone },
  { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
  { id: 'about', label: 'About', icon: Info },
];

const REPO_URL = 'https://github.com/LeRubix/Rubflix';
const ORIGINAL_REPO_URL = 'https://github.com/NekoIsUnavailable/Kudflix';

export function SettingsModal({ onClose, onSave, currentSettings, activeProfileId: _activeProfileId, initialTab = 'library', onScanLibrary, librarySyncing = false, appUpdateInfo = null, onCheckForUpdates, libraryFiles = [], onSyncNow }: { 
  onClose: () => void, 
  onSave: (settings: Settings) => void,
  currentSettings: Settings,
  activeProfileId?: string | null,
  initialTab?: SettingsTab,
  onScanLibrary?: () => void | Promise<void>,
  librarySyncing?: boolean,
  appUpdateInfo?: AppUpdateInfo | null,
  onCheckForUpdates?: () => Promise<AppUpdateInfo>,
  libraryFiles?: LocalFile[],
  onSyncNow?: (peerId: string) => Promise<void>,
}) {
  const [updateCheck, setUpdateCheck] = useState<'idle' | 'checking' | 'failed'>('idle');
  const runUpdateCheck = async () => {
    if (!onCheckForUpdates || updateCheck === 'checking') return;
    setUpdateCheck('checking');
    const info = await onCheckForUpdates().catch(() => null);
    setUpdateCheck(!info || info.status === 'unknown' ? 'failed' : 'idle');
  };
  const [settings, setSettings] = useState<Settings>({
    ...currentSettings,
    appName: truncateAppName(currentSettings.appName ?? DEFAULT_APP_NAME),
    movieFolders: currentSettings.movieFolders ?? [],
    tvFolders: currentSettings.tvFolders ?? [],
    tvParentFolders: currentSettings.tvParentFolders ?? [],
    animeFolders: currentSettings.animeFolders ?? [],
    skipProfilePicker: currentSettings.skipProfilePicker ?? false,
    defaultProfileId: currentSettings.defaultProfileId ?? null,
    autoSyncLibrary: currentSettings.autoSyncLibrary ?? true,
    customTmdbApiKey: currentSettings.customTmdbApiKey ?? '',
    watchedIndicatorMode: currentSettings.watchedIndicatorMode ?? 'always',
    detailModalActionsMode: currentSettings.detailModalActionsMode ?? 'menu',
    discordRpcEnabled: currentSettings.discordRpcEnabled ?? true,
    discordActivityStyle: currentSettings.discordActivityStyle ?? 'watching',
    watchOnlineNav: currentSettings.watchOnlineNav ?? 'text',
    appIcon: currentSettings.appIcon ?? 'default',
    hideHeaderIcon: currentSettings.hideHeaderIcon ?? false,
  });
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [folderNotice, setFolderNotice] = useState<{ type: 'movie' | 'tv' | 'anime'; text: string } | null>(null);
  const [missingFolders, setMissingFolders] = useState<Set<string>>(new Set());
  const [isDefaultTmdbKeyMode, setIsDefaultTmdbKeyMode] = useState(
    isUsingDefaultTmdbApiKey(currentSettings.customTmdbApiKey),
  );
  const [tmdbKeyInput, setTmdbKeyInput] = useState(
    currentSettings.customTmdbApiKey?.trim() || DEFAULT_TMDB_KEY_MASK,
  );
  const [tmdbKeyError, setTmdbKeyError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [editingProfile, setEditingProfile] = useState<Profile | null>(null);
  const [showAvatarGrid, setShowAvatarGrid] = useState(false);
  const [appVersion, setAppVersion] = useState(() => getBundledAppVersion());
  const [showResetDataConfirm, setShowResetDataConfirm] = useState(false);
  const [iconPreviews, setIconPreviews] = useState<{ default: string | null; alternate: string | null }>({
    default: null,
    alternate: null,
  });

  const onAvatarSaved = useCallback((url: string) => {
    setEditingProfile((current) => {
      if (!current) return current;
      const updated = { ...current, avatar: url };
      setProfiles((prev) => {
        const newProfiles = prev.map((p) => (p.id === updated.id ? updated : p));
        localStorage.setItem('netflix_profiles', JSON.stringify(newProfiles));
        return newProfiles;
      });
      setShowAvatarGrid(false);
      return updated;
    });
  }, []);

  const { cropImageSrc, pickProfileImage, cancelCrop, applyCrop } =
    useProfileImageCropFlow(onAvatarSaved);

  useEffect(() => {
    void resolveAppVersion().then(setAppVersion);
  }, []);

  useEffect(() => {
    const load = async () => {
      const api = window.electronAPI;
      if (!api?.getAppIconPath) return;
      const [defaultPath, alternatePath] = await Promise.all([
        api.getAppIconPath('default'),
        api.getAppIconPath('alternate'),
      ]);
      setIconPreviews({ default: defaultPath, alternate: alternatePath });
    };
    void load();
  }, []);

  const selectAppIcon = (variant: 'default' | 'alternate') => {
    setSettings({ ...settings, appIcon: variant });
  };

  // Changes apply as they're made (after a short pause, so sliders and colour
  // pickers don't save on every step). Only a custom TMDB key waits for "Save key",
  // since it's checked with TMDB first.
  const latestRef = useRef(settings);
  latestRef.current = settings;
  const appliedRef = useRef(settings);
  const applyNow = useCallback(() => {
    const next = latestRef.current;
    if (next === appliedRef.current) return;
    appliedRef.current = next;
    onSave({ ...next, appName: truncateAppName(next.appName) });
  }, [onSave]);
  useEffect(() => {
    const t = setTimeout(applyNow, 200);
    return () => clearTimeout(t);
  }, [settings, applyNow]);
  useEffect(() => () => applyNow(), [applyNow]);

  const handleClose = () => {
    applyNow();
    onClose();
  };

  useEffect(() => {
    const load = () => {
      const saved = localStorage.getItem('netflix_profiles');
      if (!saved) return;
      const parsed = JSON.parse(saved) as Profile[];
      const { profiles: normalized, changed } = normalizeStoredProfiles(parsed);
      if (changed) {
        localStorage.setItem('netflix_profiles', JSON.stringify(normalized));
      }
      setProfiles(normalized);
    };
    load();
    window.addEventListener('kudflix-profiles-changed', load); // one arrived from another PC
    return () => window.removeEventListener('kudflix-profiles-changed', load);
  }, []);

  const tmdbKeyPending =
    !isDefaultTmdbKeyMode &&
    tmdbKeyInput.trim() !== '' &&
    tmdbKeyInput !== DEFAULT_TMDB_KEY_MASK &&
    tmdbKeyInput.trim() !== (settings.customTmdbApiKey ?? '').trim();

  const saveTmdbKey = async () => {
    const key = tmdbKeyInput.trim();
    if (!key) return;
    if (navigator.onLine) {
      try {
        const res = await fetch(`https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(key)}`);
        if (res.status === 401) {
          setTmdbKeyError('Invalid API key. Check your key at themoviedb.org');
          return;
        }
      } catch {
        // offline: allow it
      }
    }
    setTmdbKeyError(null);
    setSettings((prev) => ({ ...prev, customTmdbApiKey: key }));
  };

  const handleTmdbKeyFocus = () => {
    if (isDefaultTmdbKeyMode) {
      setIsDefaultTmdbKeyMode(false);
      setTmdbKeyInput('');
    }
  };

  const handleResetTmdbKey = () => {
    setIsDefaultTmdbKeyMode(true);
    setTmdbKeyInput(DEFAULT_TMDB_KEY_MASK);
    setTmdbKeyError(null);
    setSettings({ ...settings, customTmdbApiKey: '' });
  };

  const pickWallpaper = async () => {
    if (!window.electronAPI?.selectWallpaperImage) return;
    const path = await window.electronAPI.selectWallpaperImage();
    if (path) setSettings({ ...settings, wallpaperPath: path });
  };

  const addFolders = async (type: 'movie' | 'tv' | 'anime') => {
    if (!window.electronAPI?.selectFolders) return;
    const selected = await window.electronAPI.selectFolders();
    if (!selected.length) return;
    const key = type === 'movie' ? 'movieFolders' : type === 'tv' ? 'tvFolders' : 'animeFolders';

    // A file must belong to exactly one library, so a folder can't repeat or
    // sit inside (or contain) another library folder, whatever its type.
    const existing = folderGroups.flatMap((g) => g.folders.map((folder) => ({ folder, title: g.title })));
    const added: string[] = [];
    const problems: string[] = [];
    for (const folder of selected) {
      const name = folderName(folder);
      const clash = [...existing, ...added.map((f) => ({ folder: f, title: '' }))].find(
        (e) => samePath(e.folder, folder) || isInside(folder, e.folder) || isInside(e.folder, folder),
      );
      if (!clash) {
        added.push(folder);
      } else if (samePath(clash.folder, folder)) {
        problems.push(`${name} is already in ${clash.title || 'this list'}.`);
      } else if (isInside(folder, clash.folder)) {
        problems.push(`${name} is inside ${folderName(clash.folder)}${clash.title ? ` (${clash.title})` : ''}, which already includes it.`);
      } else {
        problems.push(`${name} contains ${folderName(clash.folder)}${clash.title ? ` (${clash.title})` : ''}. Remove that first to add the whole folder.`);
      }
    }

    setFolderNotice(problems.length ? { type, text: problems.join(' ') } : null);
    if (added.length) setSettings((prev) => ({ ...prev, [key]: [...(prev[key] ?? []), ...added] }));
  };

  const allFolderKey = [...settings.movieFolders, ...settings.tvFolders, ...(settings.animeFolders ?? [])].join('\0');
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.pathExists) return;
    let cancelled = false;
    const folders = allFolderKey ? allFolderKey.split('\0') : [];
    void Promise.all(folders.map(async (f) => [f, await api.pathExists(f)] as const)).then((results) => {
      if (!cancelled) setMissingFolders(new Set(results.filter(([, ok]) => !ok).map(([f]) => f)));
    });
    return () => { cancelled = true; };
  }, [allFolderKey]);

  const removeFolder = (type: 'movie' | 'tv' | 'anime', folder: string) => {
    const key = type === 'movie' ? 'movieFolders' : type === 'tv' ? 'tvFolders' : 'animeFolders';
    const nextParents =
      type === 'tv'
        ? (settings.tvParentFolders ?? []).filter((p) => p !== folder)
        : settings.tvParentFolders;
    setSettings({
      ...settings,
      [key]: (settings[key] ?? []).filter((f) => f !== folder),
      tvParentFolders: nextParents,
    });
  };

  const toggleTvParentFolder = (folder: string) => {
    const current = settings.tvParentFolders ?? [];
    const next = current.includes(folder)
      ? current.filter((p) => p !== folder)
      : [...current, folder];
    setSettings({ ...settings, tvParentFolders: next });
  };

  const handleCustomAvatarUpload = () => {
    if (!editingProfile) return;
    void pickProfileImage();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || cropImageSrc || showResetDataConfirm) return;
      handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const folderGroups: { type: 'movie' | 'tv' | 'anime'; title: string; empty: string; folders: string[] }[] = [
    { type: 'movie', title: 'Movies', empty: 'No movie folders yet.', folders: settings.movieFolders },
    { type: 'tv', title: 'TV shows', empty: 'No TV folders yet.', folders: settings.tvFolders },
    {
      type: 'anime',
      title: 'Anime',
      empty: 'No anime folders yet. Titles in these folders use AniList for their info.',
      folders: settings.animeFolders ?? [],
    },
  ];

  const scale = uiZoom(currentSettings.uiScale || 1);

  return (
    <>
    {cropImageSrc && (
      <ProfileImageCropModal
        imageSrc={cropImageSrc}
        onCancel={cancelCrop}
        onApply={applyCrop}
      />
    )}
    <div
      className="fixed inset-0 z-[200] bg-black/75 flex items-center justify-center p-6"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      onMouseDown={(e) => { if (e.target === e.currentTarget) handleClose(); }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        className="w-full max-w-[880px] flex bg-[#141414] rounded-md shadow-2xl shadow-black/70 border border-white/10 overflow-hidden"
        // The app is zoomed by the UI scale, and vh inside a zoomed element is scaled too.
        style={{ height: `min(640px, calc(${100 / scale}vh - ${5 / scale}rem))` }}
      >
        {/* Sidebar */}
        <nav className="w-52 shrink-0 bg-black/40 border-r border-white/10 flex flex-col py-5 overflow-y-auto">
          <h2 className="px-5 mb-4 text-lg font-bold text-white">Settings</h2>
          {SETTINGS_TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => { setActiveTab(id); setEditingProfile(null); setShowAvatarGrid(false); }}
                className={`relative flex items-center gap-3 px-5 py-2.5 text-sm text-left transition-colors ${
                  active ? 'text-white font-semibold bg-white/[0.06]' : 'text-gray-400 hover:text-white'
                }`}
              >
                {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-accent" />}
                <Icon className="w-4 h-4 shrink-0" />
                {label}
              </button>
            );
          })}
        </nav>

        {/* Content */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="shrink-0 flex items-center justify-between px-8 pt-5 pb-4">
            <h3 className="text-xl font-bold text-white">{SETTINGS_TABS.find((t) => t.id === activeTab)?.label}</h3>
            <button
              type="button"
              onClick={handleClose}
              className="text-gray-400 hover:text-white transition p-1.5 rounded-full hover:bg-white/10"
              aria-label="Close settings"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-8 pb-8 min-h-0">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="space-y-7"
            >
          {activeTab === 'devices' && <DevicesSettings onSyncNow={onSyncNow} />}

          {activeTab === 'appearance' && (
            <>
              <Group title="Branding">
                <Row title="App name" description={`Shown in the top-left corner. ${settings.appName.length}/${MAX_APP_NAME_LENGTH} characters.`}>
                  <input
                    type="text"
                    value={settings.appName}
                    maxLength={MAX_APP_NAME_LENGTH}
                    onChange={(e) => setSettings({ ...settings, appName: e.target.value.slice(0, MAX_APP_NAME_LENGTH) })}
                    className={`${INPUT} w-48`}
                    placeholder="e.g. JOHNFLIX"
                  />
                </Row>
                <Row title="App icon" description="Window, taskbar, shortcuts and header logo.">
                  <div className="flex gap-2">
                    {(['default', 'alternate'] as const).map((variant) => {
                      const src = iconPreviews[variant];
                      const selected = (settings.appIcon ?? 'default') === variant;
                      return (
                        <button
                          key={variant}
                          type="button"
                          onClick={() => selectAppIcon(variant)}
                          title={variant === 'default' ? 'Default' : 'Alternate'}
                          className={`rounded-md p-0.5 border-2 transition ${selected ? 'border-white' : 'border-transparent opacity-60 hover:opacity-100'}`}
                        >
                          {src ? <img src={src} alt="" className="w-9 h-9 rounded object-cover" /> : <div className="w-9 h-9 rounded bg-gray-800" />}
                        </button>
                      );
                    })}
                  </div>
                </Row>
                <Row title="Show header logo" description="The icon next to the app name.">
                  <Toggle checked={!settings.hideHeaderIcon} onChange={(v) => setSettings({ ...settings, hideHeaderIcon: !v })} />
                </Row>
              </Group>

              <Group title="Colour">
                <Row title="Theme colour" description="Buttons, highlights and progress bars.">
                  <div className="flex items-center gap-2">
                    {RECENT_COLORS.map((color) => {
                      const selected = settings.accentColor.toLowerCase() === color.toLowerCase();
                      return (
                        <button
                          key={color}
                          type="button"
                          onClick={() => setSettings({ ...settings, accentColor: color })}
                          aria-label={color}
                          className={`w-7 h-7 rounded-full flex items-center justify-center transition ${selected ? 'ring-2 ring-white ring-offset-2 ring-offset-[#141414]' : 'hover:scale-110'}`}
                          style={{ backgroundColor: color }}
                        >
                          {selected && <Check className="w-3.5 h-3.5 text-white" />}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      title="Custom colour"
                      aria-expanded={showColorPicker}
                      onClick={() => setShowColorPicker((v) => !v)}
                      className={`w-7 h-7 rounded-full transition hover:scale-110 ${
                        showColorPicker || !RECENT_COLORS.some((c) => c.toLowerCase() === settings.accentColor.toLowerCase())
                          ? 'ring-2 ring-white ring-offset-2 ring-offset-[#141414]'
                          : ''
                      }`}
                      style={{ background: 'conic-gradient(#f43f5e, #f59e0b, #84cc16, #06b6d4, #6366f1, #d946ef, #f43f5e)' }}
                    />
                    <HexInput
                      value={settings.accentColor}
                      onChange={(hex) => setSettings({ ...settings, accentColor: hex })}
                      className={`${INPUT} w-[5.5rem] ml-1 text-center`}
                    />
                  </div>
                </Row>
                <AnimatePresence initial={false}>
                  {showColorPicker && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.2, ease: 'easeOut' }}
                      className="overflow-hidden"
                    >
                      <div className="p-4">
                        <ColorPickerPanel
                          value={settings.accentColor}
                          onChange={(hex) => setSettings((prev) => ({ ...prev, accentColor: hex }))}
                        />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </Group>

              <Group title="Background">
                <Row title="Wallpaper" description={settings.wallpaperPath ? settings.wallpaperPath.split(/[/\\]/).pop() : 'None'}>
                  <div className="flex items-center gap-2">
                    {settings.wallpaperPath && (
                      <button type="button" onClick={() => setSettings({ ...settings, wallpaperPath: '' })} className={BTN_GHOST}>
                        Remove
                      </button>
                    )}
                    <button type="button" onClick={pickWallpaper} className={BTN}>
                      <ImageIcon className="w-4 h-4" /> Choose
                    </button>
                  </div>
                </Row>
                <Row
                  title="Background darkness"
                  description={settings.wallpaperPath ? 'How much the wallpaper is dimmed.' : 'Choose a wallpaper to use this.'}
                  disabled={!settings.wallpaperPath}
                >
                  <Slider
                    value={settings.overlayOpacity}
                    min={0}
                    max={1}
                    step={0.1}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setSettings({ ...settings, overlayOpacity: v })}
                  />
                </Row>
              </Group>
            </>
          )}

          {activeTab === 'interface' && (
            <>
              <Group title="Display">
                <Row title="Interface size" description="Scales the whole app.">
                  <Slider
                    value={settings.uiScale}
                    min={0.5}
                    max={1.5}
                    step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setSettings({ ...settings, uiScale: v })}
                    applyOnRelease
                  />
                </Row>
              </Group>

              <Group title="Header">
                <Row title="Stream tab" description="How it appears next to Movies.">
                  <ThemedSelect
                    value={settings.watchOnlineNav ?? 'text'}
                    onChange={(v) => setSettings({ ...settings, watchOnlineNav: v })}
                    options={WATCH_ONLINE_NAV_OPTIONS}
                    className="w-56"
                    buttonClassName={SELECT}
                    menuZIndex={450}
                  />
                </Row>
                <Row title="Library sync button" description="Show a button next to Search that rescans your library folders.">
                  <Toggle
                    checked={settings.headerSyncButton === true}
                    onChange={(v) => setSettings({ ...settings, headerSyncButton: v })}
                  />
                </Row>
              </Group>

              <Group title="Banner">
                <Row title="Order" description="Which titles the large banner shows first.">
                  <ThemedSelect
                    value={settings.heroOrder ?? 'random'}
                    onChange={(v) => setSettings({ ...settings, heroOrder: v })}
                    options={HERO_ORDER_OPTIONS}
                    className="w-56"
                    buttonClassName={SELECT}
                    menuZIndex={450}
                  />
                </Row>
              </Group>

              <Group title="Titles">
                <Row
                  title="Title logos"
                  description="Show each title's logo artwork instead of plain text, where TMDB has one."
                >
                  <Toggle
                    checked={settings.titleLogos !== false}
                    onChange={(v) => setSettings({ ...settings, titleLogos: v })}
                  />
                </Row>
                <Row title="Watched indicator" description="The eye icon on watched thumbnails. Watched status is always tracked.">
                  <ThemedSelect
                    value={settings.watchedIndicatorMode}
                    onChange={(v) => setSettings({ ...settings, watchedIndicatorMode: v })}
                    options={WATCHED_INDICATOR_OPTIONS}
                    className="w-56"
                    buttonClassName={SELECT}
                    menuZIndex={450}
                  />
                </Row>
                <Row title="Edit and Lists buttons" description="On a title's info page: separate icons, or together in a ⋯ menu.">
                  <ThemedSelect
                    value={settings.detailModalActionsMode}
                    onChange={(v) => setSettings({ ...settings, detailModalActionsMode: v })}
                    options={DETAIL_MODAL_ACTIONS_OPTIONS}
                    className="w-56"
                    buttonClassName={SELECT}
                    menuZIndex={450}
                  />
                </Row>
              </Group>
            </>
          )}

          {activeTab === 'library' && (
            <>
              {folderGroups.map(({ type, title, empty, folders }) => (
                <Group key={type} title={title}>
                  {folders.length === 0 ? (
                    <p className="px-4 py-3.5 text-sm text-gray-500">{empty}</p>
                  ) : (
                    folders.map((folder) => {
                      const isParent = (settings.tvParentFolders ?? []).includes(folder);
                      return (
                        <div key={folder} className="flex items-center gap-3 px-4 py-2.5">
                          <FolderOpen className="w-4 h-4 text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-200 truncate flex-1" title={folder}>{folder}</span>
                          {missingFolders.has(folder) && (
                            <span
                              className="inline-flex items-center gap-1 text-xs text-amber-400 shrink-0"
                              title="This folder can't be found right now (e.g. an unplugged drive). Its titles and progress are kept."
                            >
                              <AlertTriangle className="w-3.5 h-3.5" /> Not found
                            </span>
                          )}
                          {type === 'tv' && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isParent}
                              onClick={() => toggleTvParentFolder(folder)}
                              title="Treat this as a folder of shows: each folder inside it is a series"
                              className={`text-xs font-semibold px-2.5 py-1 rounded-full border shrink-0 transition ${
                                isParent ? 'border-white bg-white text-black' : 'border-white/20 text-gray-400 hover:text-white hover:border-white/50'
                              }`}
                            >
                              Folder of shows
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeFolder(type, folder)}
                            aria-label={`Remove ${folder}`}
                            className="p-1.5 rounded-full text-gray-500 hover:text-white hover:bg-white/10 transition shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })
                  )}
                  <div className="px-4 py-2.5">
                    <button type="button" onClick={() => addFolders(type)} className={BTN_GHOST}>
                      <Plus className="w-4 h-4" /> Add folder
                    </button>
                    {folderNotice?.type === type && (
                      <p className="text-xs text-amber-400 mt-1.5 px-1">{folderNotice.text}</p>
                    )}
                  </div>
                </Group>
              ))}

              <Group title="Sync">
                <Row title="Auto-sync" description="Refresh the library when files are added or removed.">
                  <Toggle checked={settings.autoSyncLibrary} onChange={(v) => setSettings({ ...settings, autoSyncLibrary: v })} />
                </Row>
                {onScanLibrary && (
                  <Row title="Scan now" description="Look for new, changed and removed files.">
                    <button type="button" onClick={() => onScanLibrary()} disabled={librarySyncing} className={BTN}>
                      <RefreshCw className={`w-4 h-4 ${librarySyncing ? 'animate-spin' : ''}`} />
                      {librarySyncing ? 'Scanning…' : 'Scan'}
                    </button>
                  </Row>
                )}
              </Group>
            </>
          )}

          {activeTab === 'playback' && (
            <>
              <Group title="Player">
                <Row title="Use an external player" description="Open files in VLC, PotPlayer or similar instead of the built-in player.">
                  <Toggle checked={settings.useExternalPlayer} onChange={(v) => setSettings({ ...settings, useExternalPlayer: v })} />
                </Row>
                {settings.useExternalPlayer && (
                  <div className="px-4 py-3.5 space-y-2">
                    <p className="text-sm text-white">Player location</p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={settings.externalPlayerPath}
                        onChange={(e) => setSettings({ ...settings, externalPlayerPath: e.target.value })}
                        className={`${INPUT} flex-1 min-w-0`}
                        placeholder="C:\Program Files\VideoLAN\VLC\vlc.exe"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const path = await window.electronAPI.selectFile();
                          if (path) setSettings({ ...settings, externalPlayerPath: path });
                        }}
                        className={BTN}
                      >
                        Browse
                      </button>
                    </div>
                  </div>
                )}
                <Row
                  title="Progress bar previews"
                  description="A thumbnail of the scene as you hover over the progress bar. Off saves some CPU."
                >
                  <Toggle
                    checked={settings.scrubPreviews !== false}
                    onChange={(v) => setSettings({ ...settings, scrubPreviews: v })}
                  />
                </Row>
                <Row
                  title="Skip Intro"
                  description="Show a Skip Intro button during a show's opening. Kudflix finds intros by comparing episodes' audio in the background."
                >
                  <Toggle
                    checked={settings.skipIntro !== false}
                    onChange={(v) => setSettings({ ...settings, skipIntro: v })}
                  />
                </Row>
                <Row
                  title="Ask if I'm still watching"
                  description="After 3 episodes play on their own with no input, pause and check you're still there."
                >
                  <Toggle
                    checked={settings.askStillWatching !== false}
                    onChange={(v) => setSettings({ ...settings, askStillWatching: v })}
                  />
                </Row>
              </Group>

              <OpenSubtitlesGroup />

              <Group title="Sound">
                <Row
                  title="Volume levelling"
                  description={
                    (settings.volumeLevelling ?? 'auto') === 'auto'
                      ? 'Lifts quiet scenes and caps loud ones on headphones, TVs and PC speakers, keeping dialogue clear. Surround sound systems get the original mix.'
                      : settings.volumeLevelling === 'always'
                        ? 'Lifts quiet scenes and caps loud ones on every setup, surround sound systems included, with every channel kept. Good for late nights.'
                        : "Every film plays its original mix, untouched. Quiet films may need the volume boost."
                  }
                >
                  <ThemedSelect
                    value={settings.volumeLevelling ?? 'auto'}
                    onChange={(v) => setSettings({ ...settings, volumeLevelling: v })}
                    options={[
                      { value: 'auto', label: 'Stereo only' },
                      { value: 'always', label: 'Always' },
                      { value: 'off', label: 'Off' },
                    ]}
                    className="w-auto"
                    buttonClassName="w-auto min-w-[9rem]"
                  />
                </Row>
              </Group>

              <Group title="Discord">
                <Row title="Rich Presence" description="Show what you're watching on your Discord profile.">
                  <Toggle
                    checked={settings.discordRpcEnabled ?? true}
                    onChange={(v) => {
                      setSettings({ ...settings, discordRpcEnabled: v });
                      window.electronAPI?.setDiscordRpcEnabled?.(v);
                    }}
                  />
                </Row>
                {(settings.discordRpcEnabled ?? true) && (
                  <Row title="Status style" description="How the activity appears on your profile.">
                    <ThemedSelect
                      value={settings.discordActivityStyle ?? 'watching'}
                      onChange={(v) => {
                        setSettings({ ...settings, discordActivityStyle: v });
                        window.electronAPI?.setDiscordRpcActivityStyle?.(v);
                      }}
                      options={DISCORD_ACTIVITY_STYLE_OPTIONS}
                      className="w-56"
                      buttonClassName={SELECT}
                      menuZIndex={450}
                    />
                  </Row>
                )}
              </Group>

              <p className="flex items-start gap-2 text-xs text-gray-500">
                <ScreenShare className="w-4 h-4 shrink-0" />
                <span>
                  When screen sharing in Discord or OBS, share the <span className="text-gray-300">{settings.appName} Player</span> window
                  or your whole screen, not the main window.
                </span>
              </p>
            </>
          )}

          {activeTab === 'profiles' && (
            editingProfile && showAvatarGrid ? (
              <Group title={`Choose an avatar for ${editingProfile.name}`}>
                <div className="p-4">
                  <div className="mb-4">
                    <AvatarGrid
                      value={editingProfile.avatar}
                      onPick={(avatar) => {
                        const updated = { ...editingProfile, avatar };
                        setEditingProfile(updated);
                        const newProfiles = profiles.map((p) => (p.id === updated.id ? updated : p));
                        setProfiles(newProfiles);
                        localStorage.setItem('netflix_profiles', JSON.stringify(newProfiles));
                        setShowAvatarGrid(false);
                      }}
                      gridClassName="grid grid-cols-5 gap-3"
                      itemClassName={(selected) =>
                        `aspect-square rounded-md overflow-hidden border-2 transition hover:scale-105 ${selected ? 'border-white' : 'border-transparent hover:border-white/40'}`
                      }
                    />
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={handleCustomAvatarUpload} className={BTN}>
                      <Upload className="w-4 h-4" /> Upload your own
                    </button>
                    <button type="button" onClick={() => setShowAvatarGrid(false)} className={BTN_GHOST}>
                      Back
                    </button>
                  </div>
                </div>
              </Group>
            ) : editingProfile ? (
              <Group title={profiles.some((p) => p.id === editingProfile.id) ? 'Edit profile' : 'New profile'}>
                <div className="p-4 space-y-5">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => setShowAvatarGrid(true)}
                      className="w-20 h-20 rounded-md overflow-hidden relative group shrink-0"
                      aria-label="Change avatar"
                    >
                      <img src={editingProfile.avatar} className="w-full h-full object-cover" alt="" />
                      <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                        <Edit2 className="w-5 h-5 text-white" />
                      </span>
                    </button>
                    <div className="flex-1 space-y-3 min-w-0">
                      <input
                        type="text"
                        value={editingProfile.name}
                        onChange={(e) => setEditingProfile({ ...editingProfile, name: e.target.value })}
                        className={`${INPUT} w-full`}
                        aria-label="Profile name"
                      />
                      <div className="flex flex-col gap-2">
                        <span className="text-sm text-gray-400">Profile colour</span>
                        <SwatchColorPicker
                          value={editingProfile.color}
                          onChange={(color) => setEditingProfile({ ...editingProfile, color })}
                          offsetClass="ring-offset-[#1c1c1c]"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const exists = profiles.find((p) => p.id === editingProfile.id);
                        const newProfiles = exists
                          ? profiles.map((p) => (p.id === editingProfile.id ? editingProfile : p))
                          : [...profiles, editingProfile];
                        setProfiles(newProfiles);
                        localStorage.setItem('netflix_profiles', JSON.stringify(newProfiles));
                        setEditingProfile(null);
                      }}
                      className={BTN_PRIMARY}
                    >
                      Save
                    </button>
                    <button type="button" onClick={() => setEditingProfile(null)} className={BTN_GHOST}>
                      Cancel
                    </button>
                    {profiles.find((p) => p.id === editingProfile.id) && profiles.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const newProfiles = profiles.filter((p) => p.id !== editingProfile.id);
                          setProfiles(newProfiles);
                          localStorage.setItem('netflix_profiles', JSON.stringify(newProfiles));
                          if (settings.defaultProfileId === editingProfile.id) {
                            setSettings({
                              ...settings,
                              defaultProfileId: newProfiles[0]?.id ?? null,
                              skipProfilePicker: newProfiles.length > 0 && settings.skipProfilePicker,
                            });
                          }
                          setEditingProfile(null);
                        }}
                        className="ml-auto text-sm font-semibold text-red-400 hover:text-white hover:bg-red-600 border border-red-500/60 rounded px-4 py-1.5 transition"
                      >
                        Delete profile
                      </button>
                    )}
                  </div>
                </div>
              </Group>
            ) : (
              <>
                <Group title="Profiles">
                  {profiles.map((p) => {
                    const isDefault = settings.skipProfilePicker && settings.defaultProfileId === p.id;
                    return (
                      <div key={p.id} className="flex items-center gap-3 px-4 py-2.5">
                        <img src={p.avatar} alt="" className="w-9 h-9 rounded object-cover shrink-0" style={{ backgroundColor: p.color }} />
                        <span className="text-sm text-white font-semibold flex-1 truncate">{p.name}</span>
                        {isDefault && <span className="text-xs font-semibold text-gray-400">Opens on startup</span>}
                        <button type="button" onClick={() => setEditingProfile(p)} className={BTN_GHOST}>
                          Edit
                        </button>
                      </div>
                    );
                  })}
                  <div className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setEditingProfile({
                          id: Date.now().toString(),
                          name: 'New Profile',
                          color: PROFILE_COLORS[Math.floor(Math.random() * PROFILE_COLORS.length)],
                          avatar: randomSmileyAvatar(),
                        })
                      }
                      className={BTN_GHOST}
                    >
                      <Plus className="w-4 h-4" /> Add profile
                    </button>
                  </div>
                </Group>

                <Group title="Startup">
                  <Row title="Skip “Who's watching?”" description="Open straight into one profile.">
                    <Toggle
                      checked={settings.skipProfilePicker}
                      onChange={(next) => {
                        let defaultProfileId = settings.defaultProfileId;
                        if (next && !defaultProfileId && profiles.length > 0) defaultProfileId = profiles[0].id;
                        setSettings({ ...settings, skipProfilePicker: next, defaultProfileId });
                      }}
                    />
                  </Row>
                  {settings.skipProfilePicker && profiles.length > 0 && (
                    <Row title="Profile to open">
                      <ThemedSelect
                        value={settings.defaultProfileId ?? profiles[0].id}
                        onChange={(v) => setSettings({ ...settings, defaultProfileId: v })}
                        options={profiles.map((p) => ({ value: p.id, label: p.name }))}
                        className="w-56"
                        buttonClassName={SELECT}
                        menuZIndex={450}
                      />
                    </Row>
                  )}
                </Group>
              </>
            )
          )}

          {activeTab === 'advanced' && (
            <>
              <Group title="Metadata">
                <div className="px-4 py-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm text-white">TMDB API key</p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {isUsingDefaultTmdbApiKey(settings.customTmdbApiKey) && isDefaultTmdbKeyMode
                          ? 'Using the built-in key. '
                          : ''}
                        Get your own free key at{' '}
                        <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer" className="text-gray-300 underline hover:text-white">
                          themoviedb.org
                        </a>
                        .
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleResetTmdbKey}
                      disabled={isUsingDefaultTmdbApiKey(settings.customTmdbApiKey) && isDefaultTmdbKeyMode}
                      className={`${BTN_GHOST} disabled:opacity-40 disabled:pointer-events-none`}
                    >
                      Use built-in
                    </button>
                  </div>
                  <input
                    type={isDefaultTmdbKeyMode && !settings.customTmdbApiKey.trim() ? 'password' : 'text'}
                    value={tmdbKeyInput}
                    onFocus={handleTmdbKeyFocus}
                    onChange={(e) => {
                      setTmdbKeyInput(e.target.value);
                      setTmdbKeyError(null);
                      if (e.target.value.trim() && e.target.value !== DEFAULT_TMDB_KEY_MASK) setIsDefaultTmdbKeyMode(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveTmdbKey();
                    }}
                    className={`${INPUT} w-full font-mono`}
                    placeholder="Paste your TMDB API key"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {tmdbKeyPending && (
                    <button type="button" onClick={() => void saveTmdbKey()} className={`${BTN_PRIMARY} self-start px-4`}>
                      Save key
                    </button>
                  )}
                  {tmdbKeyError && <p className="text-xs text-red-400">{tmdbKeyError}</p>}
                </div>
              </Group>

              <CacheGroup libraryFiles={libraryFiles} />

              <Group title="Danger zone">
                <Row title="Reset all app data" description="Erases settings, profiles, history, lists and library data.">
                  <button
                    type="button"
                    onClick={() => setShowResetDataConfirm(true)}
                    className="text-sm font-semibold text-red-400 hover:text-white hover:bg-red-600 border border-red-500/60 rounded px-3 py-1.5 transition"
                  >
                    Reset
                  </button>
                </Row>
              </Group>
            </>
          )}

          {activeTab === 'about' && (
            <>
              <Group title="Version">
                <Row
                  title={`${settings.appName} ${appVersion}`}
                  description={
                    updateCheck === 'checking'
                      ? 'Checking for updates…'
                      : updateCheck === 'failed'
                        ? "Couldn't check for updates. Check your connection."
                        : appUpdateInfo?.status === 'update' && appUpdateInfo.latestVersion
                          ? `Version ${appUpdateInfo.latestVersion} is available.`
                          : appUpdateInfo?.status === 'current'
                            ? "You're up to date."
                            : undefined
                  }
                >
                  {appUpdateInfo?.status === 'update' && appUpdateInfo.latestVersion ? (
                    <UpdateActionButton
                      latestVersion={appUpdateInfo.latestVersion}
                      releaseUrl={appUpdateInfo.releaseUrl}
                      className={`${BTN_PRIMARY} disabled:opacity-60`}
                    />
                  ) : (
                    <div className="flex items-center gap-2">
                      {onCheckForUpdates && (
                        <button
                          type="button"
                          onClick={() => void runUpdateCheck()}
                          disabled={updateCheck === 'checking'}
                          className={`${BTN} disabled:opacity-60`}
                        >
                          <RefreshCw className={`w-4 h-4 ${updateCheck === 'checking' ? 'animate-spin' : ''}`} />
                          Check for updates
                        </button>
                      )}
                      <a href={REPO_URL} target="_blank" rel="noreferrer" className={BTN_GHOST}>
                        Release notes
                      </a>
                    </div>
                  )}
                </Row>
              </Group>

              <Group title="Credits">
                <Row
                  title="Active fork"
                  description="Rubflix by LeRubix · active development"
                >
                  <GitHubLink href={REPO_URL} label="Rubflix on GitHub" />
                </Row>
                <Row
                  title="Original project"
                  description="Kudflix by NekoIsUnavailable · the app this is built on"
                >
                  <GitHubLink href={ORIGINAL_REPO_URL} label="Kudflix on GitHub" />
                </Row>
                <div className="px-4 py-3.5 text-sm text-gray-400">
                  Playback powered by{' '}
                  <a href="https://mpv.io" target="_blank" rel="noreferrer" className="text-gray-200 underline hover:text-white">mpv</a> (LGPL-2.1).
                </div>
              </Group>
            </>
          )}
            </motion.div>
          </div>

          {/* Footer */}
          <div className="shrink-0 flex items-center justify-end gap-2 px-8 py-4 border-t border-white/10">
            <button type="button" onClick={handleClose} className={`${BTN_PRIMARY} px-6`}>
              Done
            </button>
          </div>
        </div>
      </motion.div>
    </div>
    <ConfirmDialog
      open={showResetDataConfirm}
      onClose={() => setShowResetDataConfirm(false)}
      onConfirm={() => {
        // Paired PCs would otherwise sync everything straight back.
        void networkCall('forgetAll').catch(() => {}).then(() => {
          localStorage.clear();
          window.location.reload();
        });
      }}
      title="Reset all app data?"
      confirmLabel="Reset everything"
      danger
      zIndex={500}
    >
      All settings, profiles, library data, and lists will be erased, and paired devices removed. The app will reload.
    </ConfirmDialog>
    </>
  );
}

// ---- Building blocks: every setting uses these, so they all look alike ----

/** Optional OpenSubtitles sign-in for more online subtitle downloads. Applies immediately. */
function OpenSubtitlesGroup() {
  const api = window.electronAPI;
  const [status, setStatus] = useState<OnlineSubtitlesStatus | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.onlineSubtitlesStatus?.().then(setStatus).catch(() => {});
  }, [api]);

  if (!status?.configured) return null;

  const signIn = async () => {
    if (!username.trim() || !password) return;
    setBusy(true);
    setError(null);
    const result = await api.onlineSubtitlesLogin?.(username.trim(), password);
    setBusy(false);
    if (!result?.ok) {
      setError(result && !result.ok ? result.error : 'Sign in failed');
      return;
    }
    setStatus(result);
    setFormOpen(false);
    setPassword('');
  };

  const signOut = async () => {
    setBusy(true);
    const result = await api.onlineSubtitlesLogout?.();
    setBusy(false);
    if (result?.ok) setStatus(result);
  };

  return (
    <Group title="Online subtitles">
      {status.username && status.needsSignIn ? (
        <Row
          title={`Sign in again as ${status.username}`}
          description="OpenSubtitles didn't accept the saved password, so you're on the 5-a-day limit until you sign in."
        >
          {!formOpen && (
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={signOut} className={BTN_GHOST}>
                Forget
              </button>
              <button
                type="button"
                onClick={() => {
                  setUsername(status.username ?? '');
                  setFormOpen(true);
                }}
                className={BTN}
              >
                Sign in
              </button>
            </div>
          )}
        </Row>
      ) : status.username ? (
        <Row
          title={`Signed in as ${status.username}`}
          description={`OpenSubtitles${status.allowedDownloads ? `: ${status.allowedDownloads} downloads a day` : ''}.`}
        >
          <button type="button" disabled={busy} onClick={signOut} className={BTN_GHOST}>
            Sign out
          </button>
        </Row>
      ) : (
        <Row
          title="OpenSubtitles account"
          description="Optional. Without one you get 5 downloads a day; a free account gives you 20."
        >
          {!formOpen && (
            <button type="button" onClick={() => setFormOpen(true)} className={BTN}>
              Sign in
            </button>
          )}
        </Row>
      )}
      {formOpen && (!status.username || status.needsSignIn) && (
        <form
          className="px-4 pb-4 pt-1 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void signIn();
          }}
        >
          <div className="flex gap-2">
            <input
              type="text"
              autoComplete="username"
              placeholder="Username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={`${INPUT} flex-1 min-w-0`}
            />
            <input
              type="password"
              autoComplete="current-password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${INPUT} flex-1 min-w-0`}
            />
          </div>
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy || !username.trim() || !password} className={BTN_PRIMARY}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <button type="button" onClick={() => { setFormOpen(false); setError(null); }} className={BTN_GHOST}>
              Cancel
            </button>
            {error && <span className="text-xs text-red-400 ml-1">{error}</span>}
            <a
              href="https://www.opensubtitles.com/en/users/sign_up"
              target="_blank"
              rel="noreferrer"
              className="ml-auto text-xs text-gray-400 hover:text-white underline"
            >
              Create a free account
            </a>
          </div>
          <p className="text-xs text-gray-500">Your password is stored encrypted by Windows for your user account only, and is only ever sent to opensubtitles.com.</p>
        </form>
      )}
    </Group>
  );
}

const INPUT =
  'bg-black/40 border border-white/15 rounded px-3 py-1.5 text-sm text-white outline-none focus:border-white/60 transition';
const SELECT = 'px-3 py-1.5 bg-black/40 border-white/15 text-sm w-full';
function GitHubLink({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label={label} title={label} className={`${BTN_GHOST} gap-1 px-2`}>
      <svg viewBox="0 0 16 16" className="w-5 h-5" fill="currentColor" aria-hidden>
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
      <ArrowUpRight className="w-3.5 h-3.5" />
    </a>
  );
}

function CacheGroup({ libraryFiles }: { libraryFiles: LocalFile[] }) {
  const [report, setReport] = useState<CacheReport | null>(null);
  const [busy, setBusy] = useState<'unused' | 'all' | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [freed, setFreed] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    const r = await getCacheReport();
    setReport(r);
    return r;
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearUnused = async () => {
    setBusy('unused');
    const before = report?.total ?? 0;
    try {
      await clearUnusedCache(libraryFiles);
      // Let batched writes land before measuring again.
      await new Promise((r) => setTimeout(r, 700));
      const after = await refresh();
      setFreed(Math.max(0, before - after.total));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Group title="Cache">
        <Row
          title={report ? `Using ${formatBytes(report.total)}` : 'Measuring…'}
          description={
            freed != null
              ? freed > 0
                ? `Freed ${formatBytes(freed)}.`
                : 'Nothing unused to clear.'
              : 'Data Kudflix saves to load faster. Clearing it is safe: it is rebuilt as needed. Clear unused removes data for files no longer in your library, except titles in your watch history, and refreshes downloaded artwork at a smaller size.'
          }
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy !== null || libraryFiles.length === 0}
              onClick={() => void clearUnused()}
              className={`${BTN} disabled:opacity-50`}
              title={libraryFiles.length === 0 ? 'Load your library first' : 'Removes cached data for files no longer in your library'}
            >
              {busy === 'unused' ? 'Clearing…' : 'Clear unused'}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => setConfirmAll(true)} className={`${BTN_GHOST} disabled:opacity-50`}>
              {busy === 'all' ? 'Clearing…' : 'Clear all'}
            </button>
          </div>
        </Row>
        {report?.items.map((item) => (
          <Row key={item.label} title={item.label} description={item.note}>
            <span className="text-sm text-gray-300 tabular-nums">{formatBytes(item.bytes)}</span>
          </Row>
        ))}
      </Group>
      <ConfirmDialog
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        onConfirm={() => {
          setConfirmAll(false);
          setBusy('all');
          void clearAllCache();
        }}
        title="Clear all cache?"
        confirmLabel="Clear cache"
        zIndex={500}
      >
        Kudflix will reload, then download artwork and details and make thumbnails again, which takes a while for a
        large library. Settings, profiles, history and lists are kept.
      </ConfirmDialog>
    </>
  );
}

function Slider({
  value, min, max, step, format, onChange, applyOnRelease = false,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  /** For values that resize the slider itself: applying mid-drag would move it under the pointer. */
  applyOnRelease?: boolean;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const dragged = useRef<number | null>(null);
  const shown = draft ?? value;
  const startDrag = () => {
    if (!applyOnRelease) return;
    dragged.current = value;
    setDraft(value);
    const end = () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      const v = dragged.current;
      dragged.current = null;
      setDraft(null);
      if (v != null && v !== value) onChange(v);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  return (
    <div className="flex items-center gap-3 w-56">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        onPointerDown={startDrag}
        onChange={(e) => {
          const v = parseFloat(e.target.value);
          if (dragged.current == null) return onChange(v);
          dragged.current = v;
          setDraft(v);
        }}
        className="flex-1 accent-accent"
      />
      <span className="w-11 text-right text-sm text-gray-300 tabular-nums">{format(shown)}</span>
    </div>
  );
}

const normFolder = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const samePath = (a: string, b: string) => normFolder(a) === normFolder(b);
/** True when `child` is strictly inside `parent`. */
const isInside = (child: string, parent: string) => normFolder(child).startsWith(`${normFolder(parent)}/`);
const folderName = (p: string) => `"${p.split(/[/\\]/).filter(Boolean).pop() ?? p}"`;
