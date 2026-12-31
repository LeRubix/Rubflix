const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('electronAPI', {
  scanDirectory: (dirPath) => ipcRenderer.invoke('scan-directory', dirPath),
  setAppIcon: (variant) => ipcRenderer.invoke('set-app-icon', variant),
  getAppIconPath: (variant) => ipcRenderer.invoke('get-app-icon-path', variant),
  updateLibraryWatch: (folders) => ipcRenderer.invoke('update-library-watch', folders),
  onLibraryChanged: (callback) => subscribe('library-changed', callback),
  onLibraryPathsRemoved: (callback) => subscribe('library-paths-removed', callback),
  pathExists: (filePath) => ipcRenderer.invoke('path-exists', filePath),
  showInExplorer: (filePath) => ipcRenderer.invoke('show-in-explorer', filePath),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectFolders: () => ipcRenderer.invoke('select-folders'),
  selectFile: () => ipcRenderer.invoke('select-file'),
  cacheProfileImage: () => ipcRenderer.invoke('cache-profile-image'),
  pickProfileImage: () => ipcRenderer.invoke('pick-profile-image'),
  readProfileImage: (fileUrl) => ipcRenderer.invoke('read-profile-image', fileUrl),
  saveProfileImage: (dataUrl) => ipcRenderer.invoke('save-profile-image', dataUrl),
  artworkDownload: (url) => ipcRenderer.invoke('artwork-download', url),
  artworkSave: (bytes) => ipcRenderer.invoke('artwork-save', bytes),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  appUpdateDownload: (version) => ipcRenderer.invoke('app-update-download', version),
  appUpdateInstall: () => ipcRenderer.invoke('app-update-install'),
  cacheInfo: () => ipcRenderer.invoke('cache-info'),
  cachePrune: (keepPaths, keepArtwork) => ipcRenderer.invoke('cache-prune', keepPaths, keepArtwork),
  cacheClearAll: () => ipcRenderer.invoke('cache-clear-all'),
  onAppUpdateProgress: (callback) => subscribe('app-update-progress', callback),
  selectWallpaperImage: () => ipcRenderer.invoke('select-wallpaper-image'),
  playInExternalPlayer: (playerPath, videoPath) => ipcRenderer.invoke('play-in-external-player', playerPath, videoPath),
  probeMedia: (videoPath) => ipcRenderer.invoke('probe-media', videoPath),
  probeMediaDuration: (videoPath) => ipcRenderer.invoke('probe-media-duration', videoPath),
  probeMediaFormat: (videoPath) => ipcRenderer.invoke('probe-media-format', videoPath),
  probeTracks: (videoPath) => ipcRenderer.invoke('probe-tracks', videoPath),
  findSubtitleFiles: (videoPath) => ipcRenderer.invoke('find-subtitle-files', videoPath),
  selectSubtitleFile: () => ipcRenderer.invoke('select-subtitle-file'),
  saveTextFile: (payload) => ipcRenderer.invoke('save-text-file', payload),
  onlineSubtitlesStatus: () => ipcRenderer.invoke('subtitles-online-status'),
  introGet: (target, season) => ipcRenderer.invoke('intro-get', target, season),
  onlineSubtitlesSearch: (lookup, languages) => ipcRenderer.invoke('subtitles-online-search', lookup, languages),
  onlineSubtitlesDownload: (sub, videoPath) => ipcRenderer.invoke('subtitles-online-download', sub, videoPath),
  onlineSubtitlesLogin: (username, password) => ipcRenderer.invoke('subtitles-online-login', username, password),
  onlineSubtitlesLogout: () => ipcRenderer.invoke('subtitles-online-logout'),
  setDiscordRpcEnabled: (enabled) => ipcRenderer.invoke('discord-rpc-set-enabled', enabled),
  setDiscordRpcClientId: (id) => ipcRenderer.invoke('discord-rpc-set-client-id', id),
  setDiscordRpcActivityStyle: (style) => ipcRenderer.invoke('discord-rpc-set-activity-style', style),
  searchOnline: (query) => ipcRenderer.invoke('online-search', query),

  // Window controls (the window is frameless and transparent)
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window-toggle-maximize'),
  windowNativeDrag: () => ipcRenderer.invoke('window-native-drag'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  windowState: () => ipcRenderer.invoke('window-state'),
  onWindowMaximized: (callback) => subscribe('window-maximized', callback),
  windowDragStart: () => ipcRenderer.invoke('window-drag-start'),
  windowDragEnd: () => ipcRenderer.invoke('window-drag-end'),

  // Library UI
  playerStart: (session) => ipcRenderer.invoke('player-start', session),
  onPlayerExited: (callback) => subscribe('player-exited', callback),
  onPlayerRequestNext: (callback) => subscribe('player-request-next', callback),
  onPlayerRequestPrev: (callback) => subscribe('player-request-prev', callback),

  // Player root (same window)
  playerGetSession: () => ipcRenderer.invoke('player-get-session'),
  onPlayerSession: (callback) => subscribe('player-session', callback),
  playerOpen: (filePath, options) => ipcRenderer.invoke('player-open', filePath, options),
  playerCommand: (action, value) => ipcRenderer.invoke('player-command', action, value),
  playerThumbnail: (time) => ipcRenderer.invoke('player-thumbnail', time),
  playerToggleFullscreen: () => ipcRenderer.invoke('player-toggle-fullscreen'),
  playerSetFullscreen: (fullscreen) => ipcRenderer.invoke('player-set-fullscreen', fullscreen),
  playerRequestNext: (targetPath) => ipcRenderer.invoke('player-request-next', targetPath),
  playerRequestPrev: (targetPath) => ipcRenderer.invoke('player-request-prev', targetPath),
  playerExit: (payload) => ipcRenderer.invoke('player-exit', payload),
  onPlayerState: (callback) => subscribe('player-state', callback),
  onPlayerFullscreen: (callback) => subscribe('player-fullscreen', callback),
  onPlayerRequestExit: (callback) => subscribe('player-request-exit', callback),
  onPlayerRemoteCommand: (callback) => subscribe('player-remote-command', callback),

  // Phone remote and other PCs
  networkStatus: () => ipcRenderer.invoke('network-status'),
  networkCall: (method, ...args) => ipcRenderer.invoke('network-call', method, ...args),
  onNetworkChanged: (callback) => subscribe('network-changed', callback),
  onNetworkNudge: (callback) => subscribe('network-nudge', callback),
  /** The callback's (awaited) result goes back to the main process. */
  onNetworkAsk: (callback) => subscribe('network-ask', async ({ id, kind, payload }) => {
    const value = await Promise.resolve().then(() => callback(kind, payload)).catch((err) => console.error('[network]', kind, err));
    ipcRenderer.invoke('network-answer', id, value ?? null);
  }),
  syncBaseGet: (peerId) => ipcRenderer.invoke('sync-base-get', peerId),
  syncBaseSet: (peerId, base) => ipcRenderer.invoke('sync-base-set', peerId, base),
});
