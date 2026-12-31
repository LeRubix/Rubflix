/**
 * OpenSubtitles.com REST API: search and download subtitles for the playing file.
 *
 * - One API key for the whole app is mandatory (apps that make users bring their
 *   own key get banned), so it lives in OPENSUBTITLES_API_KEY below.
 * - Without signing in, a key allows 5 downloads per IP a day. Signing in with an
 *   opensubtitles.com account raises that (20 a day for free accounts). The
 *   password and token are kept encrypted with the OS (safeStorage) so the
 *   24-hour token can be renewed without asking again, and are only ever sent
 *   to opensubtitles.com hosts.
 * Docs: https://opensubtitles.stoplight.io/docs/opensubtitles-api
 */
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

/** Consumer key from opensubtitles.com > Profile > API consumers. Empty disables the feature. */
const OPENSUBTITLES_API_KEY = 'YWcPX9Vj5DrHvlGOEKW1y03p7Oq9wASv';

const DEFAULT_HOST = 'api.opensubtitles.com';
const TOKEN_LIFETIME_MS = 23 * 60 * 60 * 1000; // tokens last 24 h; renew a little early
const MIN_REQUEST_GAP_MS = 250; // API allows 5 requests a second per IP

const accountFile = () => path.join(app.getPath('userData'), 'opensubtitles.json');

function userAgent() {
  return `Kudflix v${app.getVersion()}`;
}

function isConfigured() {
  return OPENSUBTITLES_API_KEY.trim().length > 0;
}

// --- account ---------------------------------------------------------------

// The password and token are only ever stored encrypted with the OS
// (DPAPI on Windows, Keychain on macOS, the keyring on Linux). With no secure
// store available nothing secret is written: you stay signed in for one day.

/** True when safeStorage gives real OS-backed encryption (not Linux's plain-text fallback). */
function canEncrypt() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend = safeStorage.getSelectedStorageBackend?.();
    return backend !== 'basic_text';
  } catch {
    return false;
  }
}

const encrypt = (value) => (value && canEncrypt() ? safeStorage.encryptString(value).toString('base64') : null);

function decrypt(value) {
  if (!value) return null;
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  } catch {
    return null; // copied from another PC / user, or the OS key changed
  }
}

function readAccount() {
  try {
    const account = JSON.parse(fs.readFileSync(accountFile(), 'utf8'));
    return account && typeof account.username === 'string' ? account : null;
  } catch {
    return null;
  }
}

function writeAccount(account) {
  if (!account) {
    fs.rmSync(accountFile(), { force: true });
    return;
  }
  // Written to a temp file then renamed, so a crash never leaves half a file.
  const tmp = `${accountFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(account), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, accountFile());
}

/** Only the official API hosts ever get the account's token. */
const TRUSTED_HOST = /^([a-z0-9-]+\.)*opensubtitles\.com$/i;
const trustedHost = (host) => {
  const h = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return TRUSTED_HOST.test(h) ? h.toLowerCase() : DEFAULT_HOST;
};

// --- requests --------------------------------------------------------------

let lastRequestAt = 0;
async function throttle() {
  const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(method, endpoint, { query, body, token, host } = {}) {
  if (!isConfigured()) throw new ApiError('Online subtitles are not set up in this build.', 0);
  await throttle();
  let url = `https://${trustedHost(host)}/api/v1${endpoint}`;
  if (query) {
    // Sorted, lowercase, "+" for spaces: avoids redirects (API best practices).
    const parts = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()])
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%20/g, '+')}`);
    if (parts.length) url += `?${parts.join('&')}`;
  }
  const headers = {
    Accept: '*/*',
    'Api-Key': OPENSUBTITLES_API_KEY,
    'User-Agent': userAgent(),
  };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'follow' });
  } catch {
    throw new ApiError("Couldn't reach OpenSubtitles. Check your connection.", 0);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      (res.status === 401 && endpoint === '/login' ? 'Wrong username or password.' : null) ||
      ((res.status === 401 || res.status === 403) && endpoint !== '/login' && /consume|api.?key/i.test(data?.message || '')
        ? "OpenSubtitles didn't accept this app's API key."
        : null) ||
      data?.message ||
      (Array.isArray(data?.errors) ? data.errors.join(' ') : null) ||
      (res.status === 429 ? 'Too many requests. Try again in a moment.' : `OpenSubtitles error ${res.status}`);
    throw new ApiError(message, res.status);
  }
  return data;
}

/** After a failed automatic re-login (network), wait before trying again. */
const RELOGIN_RETRY_MS = 15 * 60 * 1000;
let reloginBlockedUntil = 0;
/** This run's token, for when it can't be stored encrypted. */
let liveToken = null;

/**
 * Valid token for the signed-in account (logging in again once a day), or null.
 * A rejected password marks the account "needs sign-in" and never retries on
 * its own, so a changed password can't trip OpenSubtitles' login limits.
 */
async function sessionToken() {
  const account = readAccount();
  if (!account || account.needsSignIn) return null;
  const token = account.token
    ? decrypt(account.token)
    : liveToken?.username === account.username
      ? liveToken.token
      : null;
  if (token && account.tokenAt && Date.now() - account.tokenAt < TOKEN_LIFETIME_MS) {
    return { token, host: trustedHost(account.host) };
  }
  const password = decrypt(account.password);
  if (!password) {
    writeAccount({ ...account, token: null, password: null, needsSignIn: true });
    return null;
  }
  if (Date.now() < reloginBlockedUntil) return null;
  try {
    const result = await login(account.username, password);
    return { token: result.token, host: result.host };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      writeAccount({ ...account, token: null, password: null, needsSignIn: true });
    } else {
      reloginBlockedUntil = Date.now() + RELOGIN_RETRY_MS;
    }
    return null;
  }
}

async function login(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new ApiError('Enter a username and password.', 0);
  username = username.trim();
  if (!username || !password || username.length > 100 || password.length > 200) {
    throw new ApiError('Enter a username and password.', 0);
  }
  const data = await request('POST', '/login', { body: { username, password } });
  if (!data?.token) throw new ApiError('OpenSubtitles did not sign you in. Try again.', 0);
  reloginBlockedUntil = 0;
  liveToken = { username, token: data.token };
  const host = trustedHost(data.base_url);
  writeAccount({
    username,
    password: encrypt(password),
    token: encrypt(data.token),
    tokenAt: Date.now(),
    host,
    allowedDownloads: data.user?.allowed_downloads ?? null,
    level: data.user?.level ?? null,
    needsSignIn: false,
  });
  return { token: data.token, host, ...status() };
}

async function logout() {
  const account = readAccount();
  const token = decrypt(account?.token) || liveToken?.token || null;
  liveToken = null;
  writeAccount(null);
  if (token) {
    await request('DELETE', '/logout', { token, host: trustedHost(account?.host) }).catch(() => {});
  }
  return status();
}

function status() {
  const account = readAccount();
  return {
    configured: isConfigured(),
    username: account?.username ?? null,
    allowedDownloads: account?.allowedDownloads ?? null,
    level: account?.level ?? null,
    needsSignIn: !!account?.needsSignIn,
  };
}

// --- moviehash -------------------------------------------------------------

/** OpenSubtitles hash: file size plus the 64-bit little-endian sums of the first and last 64 KB. */
async function movieHash(filePath) {
  const CHUNK = 64 * 1024;
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    if (size < CHUNK * 2) return null;
    const head = Buffer.alloc(CHUNK);
    const tail = Buffer.alloc(CHUNK);
    await handle.read(head, 0, CHUNK, 0);
    await handle.read(tail, 0, CHUNK, size - CHUNK);
    let hash = BigInt(size);
    const MASK = (1n << 64n) - 1n;
    for (const buf of [head, tail]) {
      for (let i = 0; i < CHUNK; i += 8) hash = (hash + buf.readBigUInt64LE(i)) & MASK;
    }
    return hash.toString(16).padStart(16, '0');
  } finally {
    await handle.close();
  }
}

// --- search & download -------------------------------------------------------

const numericId = (v) => {
  const n = Number.parseInt(String(v ?? '').replace(/^tt/i, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/**
 * lookup: { videoPath, query, year?, tmdbId?, imdbId?, parentTmdbId?, parentImdbId?, season?, episode? }
 * languages: e.g. ['en', 'fr']
 */
async function search(lookup, languages) {
  const hash = lookup.videoPath && fs.existsSync(lookup.videoPath) ? await movieHash(lookup.videoPath).catch(() => null) : null;
  const langs = [...new Set((languages ?? []).map((l) => l.toLowerCase()))].sort().join(',') || undefined;
  const isEpisode = lookup.season != null && lookup.episode != null;
  const base = { languages: langs, moviehash: hash ?? undefined };

  // Ids are precise; fall back to the title when nothing has ids or they find nothing.
  const byId = isEpisode
    ? (numericId(lookup.parentTmdbId) || numericId(lookup.parentImdbId)) && {
        ...base,
        parent_tmdb_id: numericId(lookup.parentTmdbId),
        parent_imdb_id: numericId(lookup.parentTmdbId) ? undefined : numericId(lookup.parentImdbId),
        season_number: lookup.season,
        episode_number: lookup.episode,
      }
    : (numericId(lookup.tmdbId) || numericId(lookup.imdbId)) && {
        ...base,
        tmdb_id: numericId(lookup.tmdbId),
        imdb_id: numericId(lookup.tmdbId) ? undefined : numericId(lookup.imdbId),
      };
  const byTitle = lookup.query && {
    ...base,
    query: lookup.query,
    type: isEpisode ? 'episode' : 'movie',
    year: isEpisode ? undefined : numericId(lookup.year),
    season_number: isEpisode ? lookup.season : undefined,
    episode_number: isEpisode ? lookup.episode : undefined,
  };

  const session = await sessionToken();
  let data = null;
  for (const query of [byId, byTitle].filter(Boolean)) {
    data = await request('GET', '/subtitles', { query, token: session?.token, host: session?.host });
    if (data?.data?.length) break;
  }

  const results = (data?.data ?? [])
    .map((item) => {
      const a = item.attributes ?? {};
      const file = a.files?.[0];
      if (!file?.file_id) return null;
      return {
        id: String(item.id),
        source: 'opensubtitles',
        fileId: file.file_id,
        fileName: file.file_name || a.release || 'subtitle',
        release: a.release || file.file_name || '',
        language: a.language || '',
        downloads: a.download_count ?? 0,
        hearingImpaired: !!a.hearing_impaired,
        machineTranslated: !!a.machine_translated,
        aiTranslated: !!a.ai_translated,
        trusted: !!a.from_trusted,
        hashMatch: !!a.moviehash_match,
        fps: a.fps || null,
        uploaded: a.upload_date || null,
      };
    })
    .filter(Boolean)
    // Exact file matches first, then the most downloaded.
    .sort((a, b) => Number(b.hashMatch) - Number(a.hashMatch) || b.downloads - a.downloads);
  return { results, signedIn: !!session };
}

/** Fetches one result's file. Returns its bytes, name and the remaining daily downloads. */
async function download(fileId) {
  const session = await sessionToken();
  let data;
  try {
    data = await request('POST', '/download', {
      body: { file_id: Number(fileId) },
      token: session?.token,
      host: session?.host,
    });
  } catch (err) {
    // 406: this IP / account has used its downloads for the day.
    if (err instanceof ApiError && (err.status === 406 || /allowed|quota|limit/i.test(err.message))) err.quota = true;
    throw err;
  }
  if (!data?.link) throw new ApiError(data?.message || 'OpenSubtitles did not return a file.', 0);

  let res;
  try {
    res = await fetch(data.link, { headers: { 'User-Agent': userAgent() } });
  } catch {
    throw new ApiError("Couldn't download the subtitle file.", 0);
  }
  if (!res.ok) throw new ApiError(`Couldn't download the subtitle file (${res.status}).`, res.status);
  return {
    content: Buffer.from(await res.arrayBuffer()),
    fileName: data.file_name || null,
    remaining: typeof data.remaining === 'number' ? data.remaining : null,
    resetTime: data.reset_time || null,
    resetAt: data.reset_time_utc ? Date.parse(data.reset_time_utc) || null : null,
  };
}

module.exports = { encrypt, decrypt, search, download, login, logout, status, isConfigured, ApiError };
