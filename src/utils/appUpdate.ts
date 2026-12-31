const CACHE_KEY = 'kudflix_update_check_v2';
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const GITHUB_LATEST =
  'https://api.github.com/repos/LeRubix/Rubflix/releases/latest';
export const RELEASES_URL = 'https://github.com/LeRubix/Rubflix/releases/latest';

export type AppUpdateInfo =
  | { status: 'update'; latestVersion: string; releaseUrl: string | null }
  | { status: 'current' }
  | { status: 'unknown' };

const DISMISS_PREFIX = 'kudflix_update_dismissed_';

export function isUpdateNoticeDismissed(latestVersion: string): boolean {
  try {
    return localStorage.getItem(`${DISMISS_PREFIX}${latestVersion}`) === '1';
  } catch {
    return false;
  }
}

export function dismissUpdateNotice(latestVersion: string): void {
  try {
    localStorage.setItem(`${DISMISS_PREFIX}${latestVersion}`, '1');
  } catch {
    // ignore
  }
}

type CachedPayload = {
  checkedAt: number;
  latestVersion: string | null;
  releaseUrl: string | null;
};

function parseVersionParts(v: string): number[] {
  return v
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number.parseInt(part.replace(/[^\d].*$/, ''), 10))
    .map((n) => (Number.isFinite(n) ? n : 0));
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersionParts(latest);
  const b = parseVersionParts(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

function readCache(): CachedPayload | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as CachedPayload) : null;
  } catch {
    return null;
  }
}

function writeCache(payload: CachedPayload): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

async function fetchLatestRelease(): Promise<{ version: string; url: string | null } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(GITHUB_LATEST, {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    const tag = data.tag_name?.trim();
    if (!tag) return null;
    return { version: tag.replace(/^v/i, ''), url: data.html_url ?? null };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** `force` skips the 12-hour cache (the "Check for updates" button). */
export async function checkForAppUpdate(currentVersion: string, force = false): Promise<AppUpdateInfo> {
  const now = Date.now();
  const cached = readCache();
  if (!force && cached && now - cached.checkedAt < CACHE_TTL_MS && cached.latestVersion) {
    return isNewerVersion(cached.latestVersion, currentVersion)
      ? {
          status: 'update',
          latestVersion: cached.latestVersion,
          releaseUrl: cached.releaseUrl,
        }
      : { status: 'current' };
  }

  const latest = await fetchLatestRelease();
  if (!latest) return { status: 'unknown' };

  writeCache({
    checkedAt: now,
    latestVersion: latest.version,
    releaseUrl: latest.url,
  });

  if (isNewerVersion(latest.version, currentVersion)) {
    return {
      status: 'update',
      latestVersion: latest.version,
      releaseUrl: latest.url,
    };
  }
  return { status: 'current' };
}

export function scheduleAppUpdateCheck(
  currentVersion: string,
  onResult: (info: AppUpdateInfo) => void,
): void {
  const run = () => {
    void checkForAppUpdate(currentVersion).then(onResult);
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => run(), { timeout: 3000 });
  } else {
    setTimeout(run, 0);
  }
}

// --- Installing an update ------------------------------------------------------

export type UpdateInstallState =
  | { phase: 'idle' }
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'ready' }
  | { phase: 'installing' }
  | { phase: 'error'; message: string };

let installState: UpdateInstallState = { phase: 'idle' };
const installListeners = new Set<() => void>();

function setInstallState(next: UpdateInstallState) {
  installState = next;
  installListeners.forEach((l) => l());
}

export function getUpdateInstallState(): UpdateInstallState {
  return installState;
}

export function subscribeUpdateInstall(listener: () => void): () => void {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

/** True when this build can download and run the installer itself. */
export function canInstallUpdates(): boolean {
  return Boolean(window.electronAPI?.appUpdateDownload && window.electronAPI?.appUpdateInstall);
}

/** Downloads the release's installer (checked against GitHub's checksum). */
export async function downloadAppUpdate(version: string): Promise<void> {
  const api = window.electronAPI;
  if (!api?.appUpdateDownload) return;
  if (installState.phase === 'downloading' || installState.phase === 'ready' || installState.phase === 'installing') return;
  setInstallState({ phase: 'downloading', received: 0, total: 0 });
  const off = api.onAppUpdateProgress?.((p) => {
    if (installState.phase === 'downloading') setInstallState({ phase: 'downloading', received: p.received, total: p.total });
  });
  try {
    const res = await api.appUpdateDownload(version);
    setInstallState(res.ok ? { phase: 'ready' } : { phase: 'error', message: res.error || 'The download failed.' });
  } catch (err) {
    setInstallState({ phase: 'error', message: err instanceof Error ? err.message : 'The download failed.' });
  } finally {
    off?.();
  }
}

/** Closes Kudflix, installs the downloaded update and reopens it. */
export async function installAppUpdate(): Promise<void> {
  const api = window.electronAPI;
  if (!api?.appUpdateInstall || installState.phase !== 'ready') return;
  setInstallState({ phase: 'installing' });
  const res = await api.appUpdateInstall();
  if (!res.ok) setInstallState({ phase: 'error', message: res.error || "The update couldn't be started." });
}
