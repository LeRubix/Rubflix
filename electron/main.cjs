const { app, BrowserWindow, ipcMain, net, powerSaveBlocker, protocol, screen } = require('electron');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { MpvController } = require('./mpvController.cjs');
const { probeMediaAudio, probeMediaDuration, probeMediaFormat, probeTracks, findSubtitleFiles } = require('./mediaUtils.cjs');
const { LibraryWatcher } = require('./libraryWatcher.cjs');
const { Thumbnailer } = require('./thumbnailer.cjs');
const openSubtitles = require('./opensubtitles.cjs');
const onlineSubtitles = require('./onlineSubtitles.cjs');
const introDetect = require('./introDetect.cjs');
const { enableNativeFrame, startNativeDrag, setNativeMaximized, isNativeMaximized } = require('./windowFrame.cjs');
const appIcon = require('./appIcon.cjs');
const appUpdater = require('./appUpdater.cjs');
const { discordRpc } = require('./discordRpc.cjs');
const { searchOnline } = require('./onlineSearch.cjs');
const { createNetwork } = require('./network/network.cjs');

const isDev = !app.isPackaged;

let mainWindow = null;
let playerSession = null;
const mpvController = new MpvController();
let thumbnailer = null; // created once the app is ready (needs the temp path)

let currentIconVariant = 'default';

function applyAppIcon(variant) {
  currentIconVariant = variant;
  if (!mainWindow || mainWindow.isDestroyed()) return false;

  const image = appIcon.loadWindowIcon(variant);
  if (!image) {
    console.error('[icon] failed to load', appIcon.getIconPath(variant));
    return false;
  }

  mainWindow.setIcon(image);
  return true;
}

// --- Local network: phone remote and other PCs (see network/network.cjs) ----------
let network = null;
const isPeerPath = (p) => typeof p === 'string' && p.startsWith('kudflix-peer://');
/** What a player or probe can open for a library path. */
const resolveMedia = (p) => (isPeerPath(p) ? network.resolvePath(p) : p);

/** Asks the library UI something and waits for its answer (null when it can't). */
const asked = new Map();
let askId = 0;
function askRenderer(kind, payload) {
  return new Promise((resolve) => {
    const id = ++askId;
    const timer = setTimeout(() => settle(null), 30000);
    const settle = (value) => {
      clearTimeout(timer);
      asked.delete(id);
      resolve(value ?? null);
    };
    asked.set(id, settle);
    sendToRenderer('network-ask', { id, kind, payload });
  });
}
ipcMain.handle('network-answer', (_event, id, value) => { asked.get(id)?.(value); });

/** What phones show about the player. */
function remotePlayerState() {
  const s = mpvController.getState();
  if (!playerSession) return { playing: null, time: 0 };
  const label = (t, i) => [t.lang?.toUpperCase(), t.title].filter(Boolean).join(' · ') || `Track ${i + 1}`;
  const tracks = (type) => s.tracks.filter((t) => t.type === type).map((t, i) => ({ id: t.id, label: label(t, i), selected: !!t.selected }));
  const { title, subtitle, thumbnail, prev, next } = playerSession;
  return {
    playing: { title, subtitle, art: /^https:/.test(thumbnail || '') ? thumbnail : undefined, prev: !!prev, next: !!next },
    pause: s.pause, time: s.timePos, duration: s.duration, volume: s.volume, mute: s.mute,
    audio: tracks('audio'), subtitles: tracks('sub'),
  };
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const REMOTE_COMMANDS = {
  toggle: () => true, prev: () => true, next: () => true, fullscreen: () => true, stop: () => true,
  seek: (v) => num(v) && Math.abs(v) <= 600,
  seekTo: (v) => num(v) && v >= 0,
  volume: (v) => num(v) && v >= 0 && v <= 100,
  mute: (v) => typeof v === 'boolean',
  audio: (v) => Number.isInteger(v),
  subtitle: (v) => v === null || Number.isInteger(v),
};

function startNetwork() {
  let blocker = null;
  let changedTimer = null;
  network = createNetwork({
    dir: app.getPath('userData'),
    tempDir: path.join(app.getPath('temp'), 'kudflix-subs'),
    seal: openSubtitles.encrypt,
    unseal: openSubtitles.decrypt,
    changed() {
      changedTimer ??= setTimeout(() => {
        changedTimer = null;
        sendToRenderer('network-changed', network.status());
      }, 50);
    },
    ask: askRenderer,
    // Through the player page, so its volume slider, saved tracks etc. stay right.
    command: async (action, value) => {
      if (!playerSession || !Object.hasOwn(REMOTE_COMMANDS, action) || !REMOTE_COMMANDS[action](value)) return;
      sendToRenderer('player-remote-command', { action, value });
    },
    play: async (target) => {
      if ((await askRenderer('play', { path: target })) !== true) return false;
      if (mainWindow?.isMinimized()) mainWindow.restore();
      return true;
    },
    playerState: remotePlayerState,
    subtitles: async (target) => findSubtitleFiles(target),
    nudge: (peerId) => sendToRenderer('network-nudge', peerId),
    // Don't let this PC fall asleep while another one is watching from it.
    streaming(active) {
      if (active) blocker ??= powerSaveBlocker.start('prevent-app-suspension');
      else if (blocker !== null) {
        powerSaveBlocker.stop(blocker);
        blocker = null;
      }
    },
  });
  void network.start();
}

ipcMain.handle('network-status', () => network?.status() ?? null);
const NETWORK_CALLS = new Set([
  'setEnabled', 'setName', 'newPhoneCode', 'cancelPhoneCode', 'removePhone', 'openPairing', 'closePairing', 'findPcs',
  'pairWith', 'confirmPairing', 'setPeer', 'removePeer', 'setLibrary', 'fetchLibrary', 'sync', 'nudge', 'checkPeers', 'forgetAll',
]);
ipcMain.handle('network-call', async (_event, method, ...args) => {
  try {
    if (!network || !NETWORK_CALLS.has(method)) throw new Error('Not available');
    const value = await network[method](...args);
    if (method === 'removePeer') await fs.promises.rm(syncBaseFile(args[0]), { force: true });
    if (method === 'forgetAll') await fs.promises.rm(path.join(app.getPath('userData'), 'sync'), { recursive: true, force: true });
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err?.message || 'Something went wrong' };
  }
});

// What both PCs had after their last sync, one file per PC: tells an edit from a deletion.
const syncBaseFile = (peerId) => {
  if (!/^[\w-]{8,64}$/.test(peerId)) throw new Error('Bad id');
  return path.join(app.getPath('userData'), 'sync', `${peerId}.json`);
};
ipcMain.handle('sync-base-get', async (_event, peerId) => {
  try {
    return JSON.parse(await fs.promises.readFile(syncBaseFile(peerId), 'utf8'));
  } catch {
    return null; // first sync, or unreadable: the merge then only adds
  }
});
ipcMain.handle('sync-base-set', async (_event, peerId, base) => {
  const file = syncBaseFile(peerId);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(`${file}.tmp`, JSON.stringify(base));
  await fs.promises.rename(`${file}.tmp`, file);
});

const libraryWatcher = new LibraryWatcher(
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library-changed');
    }
  },
  (paths) => {
    if (mainWindow && !mainWindow.isDestroyed() && Array.isArray(paths) && paths.length > 0) {
      mainWindow.webContents.send('library-paths-removed', paths);
    }
  },
);

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/**
 * Playback happens inside mainWindow. The window is transparent, mpv draws into
 * it as a child HWND via --wid, and while playing the renderer hides the library
 * UI so Chromium paints transparent pixels over the video and opaque controls
 * on top of it. (An opaque window would overwrite the mpv child with grey.)
 */
function getVideoHwnd() {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Main window is not open');
  const handle = mainWindow.getNativeWindowHandle();
  return handle.length >= 8 ? handle.readBigInt64LE(0).toString() : String(handle.readInt32LE(0));
}

// Maximize is tracked here, not by Windows: on transparent frameless windows
// Electron's maximize() can just size the window to the screen and leave
// isMaximized() false, so "restore" did nothing. We fill the work area
// ourselves and keep the size to go back to.
let winMaximized = false;
let restoreBounds = null;
// With a resizable frame (windowFrame.cjs) Windows' own maximize works, which
// also gives snapping and drag-down-to-restore. The manual version is the fallback.
let nativeFrame = false;

function isWinMaximized() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (nativeFrame && isNativeMaximized(mainWindow)) return true;
  return winMaximized || mainWindow.isMaximized();
}

function maximizeWin() {
  if (!mainWindow || mainWindow.isDestroyed() || isWinMaximized()) return;
  if (nativeFrame && setNativeMaximized(mainWindow, true) && isNativeMaximized(mainWindow)) {
    sendToRenderer('window-maximized', true);
    return;
  }
  const bounds = mainWindow.getBounds();
  const work = screen.getDisplayMatching(bounds).workArea;
  // Already covering the screen (e.g. left over from the old bug): keep a sane size to restore to.
  const fills = bounds.width >= work.width - 2 && bounds.height >= work.height - 2;
  restoreBounds = fills
    ? { width: 1440, height: 810, x: work.x + Math.round((work.width - 1440) / 2), y: work.y + Math.round((work.height - 810) / 2) }
    : bounds;
  winMaximized = true;
  mainWindow.setBounds(work);
  sendToRenderer('window-maximized', true);
}

function restoreWin() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (nativeFrame && isNativeMaximized(mainWindow)) {
    setNativeMaximized(mainWindow, false);
    sendToRenderer('window-maximized', false);
    return;
  }
  const nativeMax = mainWindow.isMaximized();
  if (nativeMax) mainWindow.unmaximize();
  if (winMaximized || nativeMax) {
    const work = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const current = mainWindow.getBounds();
    const usable = (b) =>
      b && b.width < work.width - 2 && b.height < work.height - 2 && b.width > 800 && b.height > 400;
    const centred = {
      width: Math.min(1440, work.width - 80),
      height: Math.min(810, work.height - 80),
    };
    centred.x = work.x + Math.round((work.width - centred.width) / 2);
    centred.y = work.y + Math.round((work.height - centred.height) / 2);
    const target = winMaximized && usable(restoreBounds) ? restoreBounds : usable(current) ? current : centred;
    winMaximized = false;
    restoreBounds = null;
    mainWindow.setBounds(target);
  }
  sendToRenderer('window-maximized', false);
}

function toggleMaximizeWin() {
  if (isWinMaximized()) restoreWin();
  else maximizeWin();
  return isWinMaximized();
}

// Player fullscreen is our own borderless fullscreen: Electron's setFullScreen
// is unreliable for transparent windows on Windows (isFullScreen() goes stale,
// so toggling can't leave it, and bounds aren't restored). Covering the whole
// monitor with the focused frameless window also makes Windows hide the taskbar.
let playerFullscreen = false;
let preFullscreenPlacement = null;

function setPlayerFullscreen(fullscreen) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (fullscreen === playerFullscreen) return playerFullscreen;

  if (fullscreen) {
    const maximized = isWinMaximized();
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    if (maximized) restoreWin();
    preFullscreenPlacement = { bounds: mainWindow.getBounds(), maximized };
    mainWindow.setBounds(display.bounds);
  } else {
    const placement = preFullscreenPlacement;
    preFullscreenPlacement = null;
    if (placement) {
      mainWindow.setBounds(placement.bounds);
      if (placement.maximized) maximizeWin();
    }
  }

  playerFullscreen = fullscreen;
  mainWindow.focus();
  sendToRenderer('player-fullscreen', fullscreen);
  return fullscreen;
}

mpvController.onStateChange = (state) => {
  sendToRenderer('player-state', state);
  if (playerSession) {
    discordRpc.updatePlayback(playerSession, state);
  }
  network?.playerChanged();
};

// Downloaded artwork: least recently used goes first past this (Chromium's own limit is far higher).
app.commandLine.appendSwitch('disk-cache-size', String(150 * 1024 * 1024));

// Allow unmuted autoplay
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let exiting = false;
// Closing the window mid-playback first lets the player exit normally, so the
// final position and the watch-history entry get saved.
let closeAfterPlayerExit = false;
let allowClose = false;

function closeMainWindowNow() {
  allowClose = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
}

async function exitPlayer(payload) {
  if (exiting) return;
  exiting = true;
  try {
    playerSession = null;
    network?.playerChanged();
    discordRpc.clear();
    thumbnailer?.stop();
    await mpvController.close();
    if (mainWindow && !mainWindow.isDestroyed()) {
      setPlayerFullscreen(false);
      mainWindow.webContents.send('player-exited', payload ?? null);
    }
  } finally {
    exiting = false;
    // Give the renderer a moment to write progress/history before closing.
    if (closeAfterPlayerExit) setTimeout(closeMainWindowNow, 500);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 810,
    minWidth: 800,
    minHeight: 400,
    // Transparent so mpv's --wid child window shows through during playback.
    // Electron can't toggle this after creation, and transparent windows can't
    // use titleBarOverlay, so the caption buttons are drawn by the renderer.
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false // allow loading local files
    },
    icon: appIcon.loadWindowIcon(currentIconVariant) || appIcon.getIconPath('default'),
  });

  // Windows can reset the taskbar icon while the window is being shown
  mainWindow.once('ready-to-show', () => applyAppIcon(currentIconVariant));
  nativeFrame = enableNativeFrame(mainWindow);

  // target="_blank" links (Letterboxd, TMDB, GitHub...) open in the default
  // browser instead of a bare Electron window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('maximize', () => sendToRenderer('window-maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('window-maximized', false));
  // Snapping / drag-to-restore change the state without Electron's events on
  // transparent windows, so keep the Maximize/Restore button in step by size.
  let lastMaxSent = null;
  mainWindow.on('resize', () => {
    const m = isWinMaximized();
    if (m !== lastMaxSent) {
      lastMaxSent = m;
      sendToRenderer('window-maximized', m);
    }
  });
  // Resizing a maximized window by its edge makes it a normal window again.
  mainWindow.on('resized', () => {
    if (!winMaximized || playerFullscreen) return;
    const b = mainWindow.getBounds();
    const work = screen.getDisplayMatching(b).workArea;
    if (b.width !== work.width || b.height !== work.height) {
      winMaximized = false;
      restoreBounds = null;
      sendToRenderer('window-maximized', false);
    }
  });

  mainWindow.on('close', (event) => {
    if (playerSession && !allowClose) {
      event.preventDefault();
      if (closeAfterPlayerExit) return;
      closeAfterPlayerExit = true;
      sendToRenderer('player-request-exit');
      // Don't let a stuck renderer keep the window open.
      setTimeout(closeMainWindowNow, 3000);
      return;
    }
    stopWindowDrag();
    mpvController.close();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    libraryWatcher.stop();
  });
}

app.on('before-quit', () => {
  introDetect.stop();
  thumbnailer?.stop();
  mpvController.close();
  libraryWatcher.stop();
  network?.stop();
});

app.whenReady().then(() => {
  currentIconVariant = appIcon.loadVariant(app);

  // Register custom protocol to load local video files
  protocol.registerFileProtocol('local', (request, callback) => {
    const url = request.url.replace('local://', '');
    try {
      return callback(decodeURIComponent(url));
    } catch (error) {
      console.error('Failed to register protocol', error);
    }
  });

  discordRpc.init();
  createWindow();
  startNetwork();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});

const { dialog, shell } = require('electron');

ipcMain.handle('save-text-file', async (event, payload = {}) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(parent ?? undefined, {
    defaultPath: payload.defaultPath || 'export.json',
    filters: Array.isArray(payload.filters) && payload.filters.length
      ? payload.filters
      : [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(result.filePath, String(payload.content ?? ''), 'utf8');
    return { ok: true, path: result.filePath };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not save file' };
  }
});

// IPC Handler to select folder natively
ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// IPC Handler to select multiple folders
ipcMain.handle('select-folders', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'multiSelections']
  });
  if (result.canceled) return [];
  return result.filePaths;
});

function pickProfileImagePath() {
  return dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] }],
  });
}

function ensureAvatarsDir() {
  const avatarsDir = path.join(app.getPath('userData'), 'avatars');
  if (!fs.existsSync(avatarsDir)) {
    fs.mkdirSync(avatarsDir, { recursive: true });
  }
  return avatarsDir;
}

ipcMain.handle('get-app-version', () => app.getVersion());
// --- Cache management ---------------------------------------------------------
function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch { /* gone */ } }
    }
  };
  walk(dir);
  return total;
}
const codeCacheDir = () => path.join(app.getPath('userData'), 'Code Cache');
const shaderCacheDir = () => path.join(app.getPath('userData'), 'mpv-cache');

ipcMain.handle('cache-info', async () => {
  const ses = mainWindow?.webContents.session;
  return {
    web: ses ? await ses.getCacheSize() : 0,
    code: dirSize(codeCacheDir()),
    intro: introDetect.cacheSize(),
    shaders: dirSize(shaderCacheDir()),
  };
});
ipcMain.handle('cache-prune', async (_event, keepPaths, keepArtwork) => {
  if (!Array.isArray(keepPaths)) return false;
  introDetect.prune(keepPaths.filter((p) => typeof p === 'string'));
  if (Array.isArray(keepArtwork)) {
    const keep = new Set(keepArtwork);
    for (const f of await fs.promises.readdir(artworkDir()).catch(() => [])) {
      if (!keep.has(f)) await fs.promises.rm(path.join(artworkDir(), f), { force: true });
    }
  }
  // Chromium can't say which title a download belongs to, so drop them all; what's
  // still in the library downloads again when shown. Offline, keep the artwork.
  const ses = mainWindow?.webContents.session;
  if (ses) {
    if (net.isOnline()) await ses.clearCache();
    await ses.clearCodeCaches({});
  }
  return true;
});
ipcMain.handle('cache-clear-all', async () => {
  const ses = mainWindow?.webContents.session;
  if (ses) {
    await ses.clearCache();
    await ses.clearCodeCaches({});
  }
  introDetect.clearAll();
  try {
    for (const f of fs.readdirSync(shaderCacheDir())) fs.rmSync(path.join(shaderCacheDir(), f), { force: true, recursive: true });
  } catch { /* none */ }
  return true;
});

ipcMain.handle('app-update-download', async (event, version) => {
  try {
    await appUpdater.downloadUpdate(version, (p) => {
      if (!event.sender.isDestroyed()) event.sender.send('app-update-progress', p);
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
ipcMain.handle('app-update-install', () => {
  try {
    appUpdater.installUpdate();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.handle('pick-profile-image', async () => {
  const result = await pickProfileImagePath();
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('save-profile-image', async (_event, dataUrl) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  const match = dataUrl.match(/^data:image\/\w+;base64,(.+)$/);
  if (!match) return null;

  const avatarsDir = ensureAvatarsDir();
  const destPath = path.join(avatarsDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.jpg`);
  fs.writeFileSync(destPath, Buffer.from(match[1], 'base64'));
  return `file:///${destPath.replace(/\\/g, '/')}`;
});

// A profile photo as a JPEG data URL, for syncing. Only files in the avatars folder.
ipcMain.handle('read-profile-image', async (_event, fileUrl) => {
  try {
    const file = path.resolve(decodeURIComponent(String(fileUrl).replace(/^file:\/\/\//, '')));
    if (path.dirname(file) !== path.resolve(ensureAvatarsDir())) return null;
    let data = await fs.promises.readFile(file);
    // Small JPEGs go as they are, so both PCs end up with the same bytes.
    if (data.length > 1024 * 1024 || data[0] !== 0xff || data[1] !== 0xd8) {
      const image = require('electron').nativeImage.createFromBuffer(data);
      if (image.isEmpty()) return null;
      data = image.resize({ width: 512 }).toJPEG(88);
    }
    return `data:image/jpeg;base64,${data.toString('base64')}`;
  } catch {
    return null;
  }
});

// IPC Handler to pick and cache a profile image in userData (legacy, no crop)
ipcMain.handle('cache-profile-image', async () => {
  const result = await pickProfileImagePath();
  if (result.canceled) return null;

  const sourcePath = result.filePaths[0];
  const avatarsDir = ensureAvatarsDir();
  const ext = path.extname(sourcePath).toLowerCase() || '.jpg';
  const destPath = path.join(avatarsDir, `${Date.now()}${ext}`);
  fs.copyFileSync(sourcePath, destPath);

  return `file:///${destPath.replace(/\\/g, '/')}`;
});

// --- Custom artwork: one resized copy per image, named by its content -----------
const artworkDir = () => path.join(app.getPath('userData'), 'artwork');
const ARTWORK_MAX_DOWNLOAD = 30 * 1024 * 1024;

ipcMain.handle('artwork-download', async (_event, url) => {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return { ok: false, error: "That isn't a valid link." }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, error: 'Use a link that starts with https://.' };
  try {
    const res = await net.fetch(parsed.href, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) });
    if (!res.ok) return { ok: false, error: `The site refused the download (error ${res.status}).` };
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/') && type !== 'application/octet-stream') {
      return { ok: false, error: "That link opens a page, not an image. Copy the image's own address." };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > ARTWORK_MAX_DOWNLOAD) return { ok: false, error: 'That image is over 30 MB.' };
      chunks.push(chunk);
    }
    return { ok: true, bytes: Buffer.concat(chunks), type };
  } catch (err) {
    return { ok: false, error: err?.name === 'TimeoutError' ? 'The download took too long.' : "Couldn't download that image." };
  }
});

ipcMain.handle('artwork-save', async (_event, bytes) => {
  const data = Buffer.from(bytes);
  if (data.length > 20 * 1024 * 1024 || data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WEBP') return null;
  const file = path.join(artworkDir(), `${crypto.createHash('sha256').update(data).digest('hex').slice(0, 32)}.webp`);
  await fs.promises.mkdir(artworkDir(), { recursive: true });
  if (!fs.existsSync(file)) await fs.promises.writeFile(file, data);
  return toFileUrl(file);
});

ipcMain.handle('select-wallpaper-image', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] }],
  });
  if (result.canceled) return null;

  const sourcePath = result.filePaths[0];
  const wallpapersDir = path.join(app.getPath('userData'), 'wallpapers');
  if (!fs.existsSync(wallpapersDir)) {
    fs.mkdirSync(wallpapersDir, { recursive: true });
  }

  const ext = path.extname(sourcePath).toLowerCase() || '.jpg';
  const destPath = path.join(wallpapersDir, `${Date.now()}${ext}`);
  fs.copyFileSync(sourcePath, destPath);

  return destPath;
});

ipcMain.handle('set-app-icon', async (_event, variant) => {
  const resolved = appIcon.normalizeVariant(variant);
  const windowIconOk = applyAppIcon(resolved);
  appIcon.saveVariant(app, resolved);

  const shortcutsUpdated = await appIcon.queueShortcutUpdate(app, resolved);

  return { ok: windowIconOk, shortcutsUpdated };
});

ipcMain.handle('get-app-icon-path', async (_event, variant) => {
  const iconPath = appIcon.getIconPath(appIcon.normalizeVariant(variant));
  if (!fs.existsSync(iconPath)) return null;
  return `file:///${iconPath.replace(/\\/g, '/')}`;
});

ipcMain.handle('update-library-watch', async (_event, folders) => {
  libraryWatcher.updateFolders(Array.isArray(folders) ? folders : []);
  return { ok: true };
});

ipcMain.handle('path-exists', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return fs.existsSync(path.resolve(filePath));
  } catch {
    return false;
  }
});

ipcMain.handle('show-in-explorer', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return { ok: false };
  try {
    const resolved = path.resolve(filePath);
    if (fs.existsSync(resolved)) {
      if (fs.statSync(resolved).isDirectory()) {
        await shell.openPath(resolved);
      } else {
        shell.showItemInFolder(resolved);
      }
      return { ok: true };
    }
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent)) {
      await shell.openPath(parent);
      return { ok: true };
    }
    return { ok: false };
  } catch (err) {
    console.error('show-in-explorer failed:', err);
    return { ok: false };
  }
});

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.m4v']);
// Hidden folders and Windows system folders (drive roots) are never media.
const SKIPPED_DIR = /^(\.|\$recycle\.bin$|system volume information$)/i;

/**
 * Walks a library root and returns its video files together with the lower-cased
 * file names of their folder, so artwork/NFO lookups need no extra disk calls.
 * Unreadable sub-folders are skipped rather than failing the whole scan.
 */
async function collectVideoFiles(root) {
  const found = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const siblings = new Set();
    const subdirs = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIR.test(entry.name)) subdirs.push(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        siblings.add(entry.name.toLowerCase());
        if (VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          found.push({ file: entry.name, dir, siblings });
        }
      }
    }
    for (const sub of subdirs) await walk(sub);
  };
  await walk(root);
  return found;
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const toFileUrl = (p) => `file:///${p.replace(/\\/g, '/')}`;

function isSeasonFolderName(segment) {
  if (!segment) return false;
  const s = segment.trim();
  const extras =
    /^(featurettes?|bonus(es)?|bonus\s*discs?|special(\s*features?)?|deleted\s*scenes?|behind\s*the\s*scenes|interviews?|trailers?|teasers?|shorts?|clips?|osts?|soundtracks?|galleries?|others?|misc(ellaneous)?|samples?|promos?|home\s*releases?)$/i.test(s);
  const endsWithSeason =
    !/s\d{1,2}\s*[-–—]\s*s\d{1,2}/i.test(s) &&
    /(?:^|[\s._-])(?:s\d{1,2}|season\s*\d{1,2})$/i.test(s);
  return (
    extras ||
    endsWithSeason ||
    /^(season\s*\d+|season\d+|s\d+|specials?|extras?|ovas?|part\s*\d+|cour\s*\d+)$/i.test(s) ||
    /^(season|s|series)\s*\d+/i.test(s)
  );
}

/**
 * Scans one library root. Returns null when the root itself is unavailable
 * (e.g. an unplugged drive) so the renderer can keep those titles instead of
 * treating them as deleted.
 */
ipcMain.handle('scan-directory', async (_event, dirPath) => {
  try {
    const fullPath = path.resolve(dirPath);
    try {
      if (!(await fs.promises.stat(fullPath)).isDirectory()) return null;
    } catch {
      return null;
    }

    const scanRootName = path.basename(fullPath);
    const videos = await collectVideoFiles(fullPath);

    return await mapLimit(videos, 32, async ({ file, dir, siblings }) => {
      const filepath = path.join(dir, file);
      let mtimeMs = 0;
      let size = 0;
      try {
        const st = await fs.promises.stat(filepath);
        mtimeMs = st.mtimeMs;
        size = st.size;
      } catch {
        // keep defaults
      }

      // Strip release-group tags like [AnimePahe], the extension, and _/. separators.
      let cleanName = file.replace(/\[.*?\]/g, '').trim();
      cleanName = path.basename(cleanName, path.extname(cleanName));
      cleanName = cleanName.replace(/[_\.]+/g, ' ').trim();
      cleanName = cleanName.replace(/^[-\s]+/, '');

      // Offline artwork/metadata next to the file.
      const baseNoExt = path.basename(file, path.extname(file));
      const localPoster = siblings.has('poster.jpg') ? toFileUrl(path.join(dir, 'poster.jpg')) : null;
      const localFanart = siblings.has('fanart.jpg') ? toFileUrl(path.join(dir, 'fanart.jpg')) : null;
      const nfoName = siblings.has(`${baseNoExt}.nfo`.toLowerCase())
        ? `${baseNoExt}.nfo`
        : siblings.has('movie.nfo') ? 'movie.nfo' : null;
      let localNfoContent = null;
      if (nfoName) {
        try {
          localNfoContent = await fs.promises.readFile(path.join(dir, nfoName), 'utf8');
        } catch {
          // unreadable NFO: ignore
        }
      }

      const rel = path.relative(fullPath, filepath).replace(/\\/g, '/');
      const firstSegment = rel.includes('/') ? rel.split('/')[0] : '';
      const relativePath = !rel.includes('/') || isSeasonFolderName(firstSegment)
        ? `${scanRootName}/${rel}`
        : rel;

      return {
        name: cleanName || file, // fall back to the raw name if cleaning empties it
        path: filepath,
        relativePath,
        folderName: dir !== fullPath ? path.basename(dir) : undefined,
        localPoster,
        localFanart,
        localNfoContent,
        mtimeMs,
        size,
      };
    });
  } catch (error) {
    console.error('Error scanning directory:', error);
    return null;
  }
});

ipcMain.handle('select-file', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Executables', extensions: ['exe'] }]
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('play-in-external-player', async (event, playerPath, videoPath) => {
  const { execFile } = require('child_process');
  
  // Custom arguments for VLC and PotPlayer to make them borderless/fullscreen
  let args = [resolveMedia(videoPath)];
  const playerLower = playerPath.toLowerCase();
  
  if (playerLower.includes('vlc.exe')) {
    args.push('--fullscreen', '--no-video-title-show', '--play-and-exit');
  } else if (playerLower.includes('potplayer')) {
    args.push('/fullscreen', '/close');
  }

  return new Promise((resolve, reject) => {
    execFile(playerPath, args, (error) => {
      if (error) {
        console.error('Failed to launch external player:', error);
        reject(error);
      } else {
        resolve();
      }
    });
  });
});

// Probe audio codec via ffprobe
ipcMain.handle('probe-media', async (event, videoPath) => {
  return probeMediaAudio(resolveMedia(videoPath));
});

ipcMain.handle('probe-media-format', async (_event, videoPath) => probeMediaFormat(resolveMedia(videoPath)));

ipcMain.handle('probe-media-duration', async (event, videoPath) => {
  return probeMediaDuration(resolveMedia(videoPath));
});

// Probe all audio and subtitle tracks
ipcMain.handle('probe-tracks', async (event, videoPath) => {
  return probeTracks(resolveMedia(videoPath));
});

// Find external subtitle files matching a video
ipcMain.handle('find-subtitle-files', async (event, videoPath) => {
  return isPeerPath(videoPath) ? network.peerSubtitles(videoPath) : findSubtitleFiles(videoPath);
});

// Native subtitle file picker
ipcMain.handle('select-subtitle-file', async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(parent, {
    properties: ['openFile'],
    filters: [{
      name: 'Subtitles',
      extensions: ['srt', 'vtt', 'ass', 'ssa', 'sub'],
    }],
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// ---- Window controls (frameless transparent window) ----
ipcMain.handle('window-minimize', () => { mainWindow?.minimize(); });
ipcMain.handle('window-toggle-maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return toggleMaximizeWin();
});
ipcMain.handle('window-close', () => { mainWindow?.close(); });
// Library top bar: hand the press to Windows' own move loop, which gives
// snapping, Snap Layouts and drag-down-to-restore like any window.
ipcMain.handle('window-native-drag', () => {
  if (!mainWindow || mainWindow.isDestroyed() || playerFullscreen) return false;
  return startNativeDrag(mainWindow);
});

// Custom title-bar drag for the player strip. CSS app-region drag swallows mouse
// events (so the auto-hiding controls think the pointer went idle), ignores
// double-click on transparent windows, and moves a "maximized" transparent
// window without restoring it. Here the main process follows the cursor instead.
const DRAG_THRESHOLD = 4;
let windowDrag = null;

function stopWindowDrag() {
  if (!windowDrag) return;
  clearInterval(windowDrag.timer);
  windowDrag = null;
}

function stepWindowDrag() {
  if (!windowDrag || !mainWindow || mainWindow.isDestroyed()) return stopWindowDrag();
  if (Date.now() - windowDrag.startedAt > 60000) return stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const drag = windowDrag;
  if (!drag.moved) {
    if (Math.abs(cursor.x - drag.startCursor.x) < DRAG_THRESHOLD &&
        Math.abs(cursor.y - drag.startCursor.y) < DRAG_THRESHOLD) return;
    drag.moved = true;
    if (isWinMaximized()) {
      // Like Windows: restore to the normal size, keeping the cursor at the same
      // relative spot along the bar.
      const max = mainWindow.getBounds();
      const fraction = (drag.startCursor.x - max.x) / Math.max(1, max.width);
      restoreWin();
      const normal = mainWindow.getBounds();
      drag.offset = {
        x: Math.round(normal.width * fraction),
        y: Math.min(drag.startCursor.y - max.y, normal.height - 1),
      };
    }
  }
  mainWindow.setPosition(cursor.x - drag.offset.x, cursor.y - drag.offset.y);
}

ipcMain.handle('window-drag-start', () => {
  if (!mainWindow || mainWindow.isDestroyed() || playerFullscreen) return;
  stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  windowDrag = {
    startCursor: cursor,
    offset: { x: cursor.x - bounds.x, y: cursor.y - bounds.y },
    moved: false,
    timer: setInterval(stepWindowDrag, 1000 / 120),
    // Failsafe (see stepWindowDrag) in case the release is never reported.
    startedAt: Date.now(),
  };
});

ipcMain.handle('window-drag-end', () => {
  const drag = windowDrag;
  if (drag) stepWindowDrag();
  stopWindowDrag();
  if (!drag?.moved || !mainWindow || mainWindow.isDestroyed()) return;
  // Dropping at the top edge of a screen maximizes, like Aero Snap.
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  if (cursor.y <= display.bounds.y + 1) maximizeWin();
});
ipcMain.handle('window-state', () => ({
  maximized: isWinMaximized(),
  fullscreen: playerFullscreen,
}));

// ---- Player ----
// Library UI: player-start / onPlayerExited / onPlayerRequestNext
// Player root (same window): player-get-session / player-open / player-command / player-exit / ...

ipcMain.handle('player-start', async (event, session) => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  playerSession = session;
  discordRpc.updatePlayback(session, mpvController.getState());
  network?.playerChanged();
  sendToRenderer('player-session', session);
  return { ok: true };
});

ipcMain.handle('player-get-session', async () => playerSession);

// Online subtitles (OpenSubtitles). Errors come back as { ok: false, error }.
const subtitleCall = (fn) => async (_event, ...args) => {
  try {
    return { ok: true, ...(await fn(...args)) };
  } catch (err) {
    return { ok: false, error: err?.message || 'Something went wrong', status: err?.status ?? 0, limitReached: !!err?.limitReached };
  }
};
ipcMain.handle('intro-get', async (_e, target, season) => {
  try {
    return await introDetect.getIntro(target, season);
  } catch {
    return null;
  }
});
ipcMain.handle('subtitles-online-status', async () => onlineSubtitles.status());
ipcMain.handle('subtitles-online-search', subtitleCall((lookup, languages) => onlineSubtitles.search(lookup, languages)));
ipcMain.handle('subtitles-online-download', subtitleCall((sub, videoPath) => onlineSubtitles.download(sub, videoPath)));
ipcMain.handle('subtitles-online-login', subtitleCall((username, password) => openSubtitles.login(String(username), String(password)).then(({ token: _t, host: _h, ...rest }) => rest)));
ipcMain.handle('subtitles-online-logout', subtitleCall(() => openSubtitles.logout()));

ipcMain.handle('player-thumbnail', async (_event, time) => thumbnailer?.request(Number(time)) ?? null);

ipcMain.handle('player-open', async (event, filePath, options) => {
  try {
    const source = resolveMedia(filePath);
    await mpvController.open(getVideoHwnd(), source, options || {});
    if (options?.scrubPreviews === false) {
      thumbnailer?.stop();
    } else {
      thumbnailer ??= new Thumbnailer();
      thumbnailer.start(source);
    }
    return { ok: true, state: mpvController.getState() };
  } catch (err) {
    console.error('[player-open]', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('player-command', async (event, action, value) => {
  try {
    await mpvController.run(action, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('player-toggle-fullscreen', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return setPlayerFullscreen(!playerFullscreen);
});

ipcMain.handle('player-set-fullscreen', async (event, fullscreen) => {
  return setPlayerFullscreen(Boolean(fullscreen));
});

ipcMain.handle('player-request-next', async (event, targetPath) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player-request-next', targetPath || playerSession?.path || null);
  }
  return { ok: true };
});

ipcMain.handle('player-request-prev', async (event, targetPath) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player-request-prev', targetPath || playerSession?.path || null);
  }
  return { ok: true };
});

ipcMain.handle('player-exit', async (event, payload) => {
  await exitPlayer(payload);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-enabled', (event, enabled) => {
  discordRpc.setEnabled(enabled);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-client-id', (event, clientId) => {
  discordRpc.setClientId(clientId);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-activity-style', (event, style) => {
  discordRpc.setActivityStyle(style);
  return { ok: true };
});

ipcMain.handle('online-search', async (_event, query) => {
  return searchOnline(query);
});
