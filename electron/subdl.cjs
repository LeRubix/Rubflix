/**
 * SubDL API v2: backup subtitle source for when OpenSubtitles can't help
 * (error, nothing found, or its daily downloads are used up).
 *
 * - One key for the whole app. Free keys get 2,000 searches and 50 downloads a
 *   day, shared by everyone using this build.
 * - Search results list each archive's files (unpack_files) with direct URLs,
 *   so the right episode can be fetched without unzipping anything.
 * Docs: https://subdl.com/developers
 */
const path = require('path');
const { app } = require('electron');

/** Key from subdl.com > Panel > API. Empty disables SubDL. */
const SUBDL_API_KEY = 'subdl_uWAw_9tU6LPzL9Y4yJ94tRV5fxlMwv8eJUhBycyIfRI';
const BASE = 'https://api.subdl.com';
const SUBTITLE_EXT = /\.(srt|ass|ssa|vtt|sub)$/i;

class SubdlError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const isConfigured = () => SUBDL_API_KEY.trim().length > 0;

/** OpenSubtitles-style codes (the picker's) to SubDL's. */
const LANGUAGE_MAP = { 'pt-pt': 'PT', 'pt-br': 'BR_PT', 'zh-cn': 'ZH', 'zh-tw': 'ZH_BG' };
const toSubdlLanguage = (code) => LANGUAGE_MAP[code.toLowerCase()] ?? code.toUpperCase();
const fromSubdlLanguage = (code) => {
  const hit = Object.entries(LANGUAGE_MAP).find(([, v]) => v === String(code).toUpperCase());
  return hit ? hit[0] : String(code || '').toLowerCase();
};

async function request(endpoint, { query, raw } = {}) {
  if (!isConfigured()) throw new SubdlError('SubDL is not set up in this build.', 0);
  const url = new URL(endpoint, BASE);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  url.searchParams.delete('api_key'); // sent as a header instead
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${SUBDL_API_KEY}`, 'User-Agent': `Kudflix v${app.getVersion()}` },
    });
  } catch {
    throw new SubdlError("Couldn't reach SubDL. Check your connection.", 0);
  }
  if (!res.ok) {
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const code = data?.error?.code;
    const message =
      code === 'quota_exceeded' || res.status === 429
        ? 'Kudflix has used up its SubDL downloads for today. Try again tomorrow.'
        : data?.error?.message || data?.message || `SubDL error ${res.status}`;
    throw new SubdlError(message, res.status);
  }
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

const numericId = (v) => {
  const n = Number.parseInt(String(v ?? '').replace(/^tt/i, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const tokens = (s) =>
  new Set(
    String(s ?? '')
      .toLowerCase()
      .replace(/\.[a-z0-9]{2,4}$/, '')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1),
  );

/** Share of the video file name's words found in the release name (0-1). */
function releaseSimilarity(videoName, release) {
  const a = tokens(videoName);
  if (!a.size) return 0;
  const b = tokens(release);
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / a.size;
}

/** The archive file to fetch for this lookup, or null when the archive doesn't cover it. */
function pickFile(sub, lookup, isEpisode) {
  const files = (sub.unpack_files ?? []).filter((f) => SUBTITLE_EXT.test(f.name || '') || f.format);
  if (!isEpisode) return files[0] ?? null;
  return (
    files.find((f) => Number(f.season) === lookup.season && Number(f.episode) === lookup.episode) ??
    // Single-episode archive tagged at the subtitle level.
    (files.length === 1 && Number(sub.season) === lookup.season && Number(sub.episode) === lookup.episode && !sub.episode_end
      ? files[0]
      : null)
  );
}

/** Same lookup/languages as the OpenSubtitles search; returns results in the same shape. */
async function search(lookup, languages) {
  const isEpisode = lookup.season != null && lookup.episode != null;
  const tmdbId = numericId(isEpisode ? lookup.parentTmdbId : lookup.tmdbId);
  const imdbRaw = isEpisode ? lookup.parentImdbId : lookup.imdbId;
  const imdbId = numericId(imdbRaw) ? `tt${String(numericId(imdbRaw)).padStart(7, '0')}` : undefined;
  const base = {
    languages: [...new Set((languages ?? []).map(toSubdlLanguage))].join(',') || undefined,
    type: isEpisode ? 'tv' : 'movie',
    season: isEpisode ? lookup.season : undefined,
    episode: isEpisode ? lookup.episode : undefined,
    subs_per_page: 30,
  };
  const attempts = [
    tmdbId && { ...base, tmdb_id: tmdbId },
    !tmdbId && imdbId && { ...base, imdb_id: imdbId },
    lookup.query && { ...base, film_name: lookup.query, year: isEpisode ? undefined : numericId(lookup.year) },
  ].filter(Boolean);

  let subtitles = [];
  for (const query of attempts) {
    const data = await request('/api/v2/subtitles/search', { query });
    subtitles = data?.subtitles ?? [];
    if (subtitles.length) break;
  }

  const videoName = path.basename(String(lookup.videoPath || ''));
  const year = numericId(lookup.year);
  return subtitles
    .map((sub) => {
      const file = pickFile(sub, lookup, isEpisode);
      if (!file?.url) return null;
      const release = sub.release_name || file.release_name || file.name;
      // SubDL sometimes files another film's subtitle under a title; drop ones naming a different year.
      if (!isEpisode && year) {
        const years = [...String(release).matchAll(/\b(19\d{2}|20\d{2})\b/g)].map((m) => Number(m[1]));
        if (years.length && !years.some((y) => Math.abs(y - year) <= 1)) return null;
      }
      const similarity = releaseSimilarity(videoName, release);
      return {
        id: `subdl:${sub.n_id}:${file.file_n_id ?? ''}`,
        source: 'subdl',
        fileId: file.url,
        fileName: path.basename(file.name || release),
        release,
        language: fromSubdlLanguage(file.language || sub.language),
        downloads: null,
        hearingImpaired: !!(file.hi ?? sub.hi),
        machineTranslated: false,
        aiTranslated: false,
        trusted: false,
        hashMatch: similarity >= 0.9,
        fps: Number(sub.fps) || null,
        uploaded: null,
        similarity,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.similarity - a.similarity)
    .map(({ similarity: _s, ...rest }) => rest);
}

/** Fetches one result's file (fileId is its direct URL from search). Returns the bytes. */
async function download(fileUrl) {
  if (!/^\/subtitle\//.test(String(fileUrl))) throw new SubdlError('Unknown SubDL file.', 0);
  return request(String(fileUrl), { raw: true });
}

module.exports = { search, download, isConfigured, SubdlError };
