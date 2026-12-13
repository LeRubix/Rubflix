/**
 * Online subtitles: OpenSubtitles first, SubDL as the backup.
 *
 * SubDL is used when OpenSubtitles fails, finds nothing, or has no downloads
 * left today (it only allows 5-20 a day). Downloads are saved in the app's
 * data folder, one folder per video, never beside the user's files.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const openSubtitles = require('./opensubtitles.cjs');
const subdl = require('./subdl.cjs');

const subtitlesDir = () => path.join(app.getPath('userData'), 'subtitles');
const safeName = (name) => name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').slice(0, 150);

/** When OpenSubtitles' daily downloads run out: until when (ms), so searches go to SubDL meanwhile. */
let openSubtitlesOutUntil = 0;
const nextUtcMidnight = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};
const openSubtitlesOut = () => Date.now() < openSubtitlesOutUntil;

function status() {
  const os = openSubtitles.status();
  return { ...os, configured: os.configured || subdl.isConfigured() };
}

/** Returns { results, signedIn, source, fallbackReason? }. */
async function search(lookup, languages) {
  const account = openSubtitles.status();
  const signedIn = account.username != null && !account.needsSignIn;
  let fallbackReason = null;
  if (openSubtitles.isConfigured() && !openSubtitlesOut()) {
    try {
      const os = await openSubtitles.search(lookup, languages);
      if (os.results.length || !subdl.isConfigured()) return { ...os, source: 'opensubtitles' };
      fallbackReason = 'empty';
    } catch (err) {
      if (!subdl.isConfigured()) throw err;
      fallbackReason = 'error';
    }
  } else if (openSubtitlesOut()) {
    fallbackReason = 'limit';
  }
  if (!subdl.isConfigured()) return { results: [], signedIn, source: 'opensubtitles' };
  const results = await subdl.search(lookup, languages);
  return { results, signedIn, source: 'subdl', fallbackReason };
}

function save(videoPath, name, content) {
  const folder = path.join(
    subtitlesDir(),
    crypto.createHash('sha1').update(String(videoPath).toLowerCase()).digest('hex').slice(0, 16),
  );
  fs.mkdirSync(folder, { recursive: true });
  let fileName = safeName(name || 'subtitle.srt');
  if (!/\.(srt|ass|ssa|vtt|sub)$/i.test(fileName)) fileName += '.srt';
  const target = path.join(folder, fileName);
  fs.writeFileSync(target, content);
  return target;
}

/**
 * sub: a search result. Returns { path, remaining, resetTime, source }.
 * When OpenSubtitles is out of downloads the error carries `limitReached`,
 * and the next search goes to SubDL.
 */
async function download(sub, videoPath) {
  if (sub?.source === 'subdl') {
    const content = await subdl.download(sub.fileId);
    return { path: save(videoPath, sub.fileName, content), remaining: null, resetTime: null, source: 'subdl' };
  }
  try {
    const got = await openSubtitles.download(sub.fileId);
    if (got.remaining === 0) openSubtitlesOutUntil = got.resetAt || nextUtcMidnight();
    return {
      path: save(videoPath, got.fileName || sub.fileName, got.content),
      remaining: got.remaining,
      resetTime: got.resetTime,
      source: 'opensubtitles',
    };
  } catch (err) {
    if (err?.quota) {
      openSubtitlesOutUntil = nextUtcMidnight();
      if (subdl.isConfigured()) {
        err.limitReached = true;
        err.message = "OpenSubtitles' daily downloads are used up. Showing results from SubDL instead.";
      }
    }
    throw err;
  }
}

module.exports = { search, download, status };
