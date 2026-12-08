const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { app } = require('electron');

const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.ass', '.ssa', '.sub'];

const BUNDLED_DIR = () => (app.isPackaged
  ? path.join(process.resourcesPath, 'mpv')
  : path.join(__dirname, 'bin', 'mpv'));

/** Finds an executable on PATH (Windows tries PATHEXT), so it can run without a shell. */
function findOnPath(name) {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE').split(';').filter(Boolean)
    : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), name + ext.toLowerCase());
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

let ffprobePath; // undefined = not looked up yet, null = not installed
function getFfprobePath() {
  if (ffprobePath !== undefined) return ffprobePath;
  const bundled = path.join(BUNDLED_DIR(), 'ffprobe.exe');
  const fixed = 'C:\\ffmpeg\\bin\\ffprobe.exe';
  ffprobePath = fs.existsSync(bundled)
    ? bundled
    : findOnPath('ffprobe') || (process.platform === 'win32' && fs.existsSync(fixed) ? fixed : null);
  return ffprobePath;
}

/** The console build of the bundled mpv (mpv.exe doesn't print when piped on Windows). */
function getMpvConsolePath() {
  const dir = BUNDLED_DIR();
  for (const name of ['mpv.com', 'mpv.exe']) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function runTool(file, args) {
  // No shell: arguments (file paths with spaces, brackets, &) are passed verbatim.
  const options = { timeout: 12000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 };
  return new Promise((resolve) => {
    execFile(file, args, options, (err, stdout) => {
      if (err && !stdout) return resolve(null);
      resolve(stdout || '');
    });
  });
}

function runFfprobe(args) {
  const ffprobe = getFfprobePath();
  return ffprobe ? runTool(ffprobe, args) : Promise.resolve(null);
}

async function probeMediaDuration(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || videoPath.startsWith('http://') || videoPath.startsWith('https://')) {
    return null;
  }
  const stdout = await runFfprobe([
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ]);

  const seconds = parseFloat((stdout || '').trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds;
}

const parseSize = (text) => {
  const match = /(\d+)x(\d+)/.exec(text || '');
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
};

/**
 * Width and height of the main video stream, or null. Uses ffprobe when it's
 * installed, otherwise the bundled mpv (reads the header and one frame, ~0.5 s).
 */
async function probeMediaResolution(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || /^https?:\/\//.test(videoPath)) return null;

  const fromFfprobe = parseSize(await runFfprobe([
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=s=x:p=0',
    videoPath,
  ]));
  if (fromFfprobe) return fromFfprobe;

  const mpv = getMpvConsolePath();
  if (!mpv) return null;
  const out = await runTool(mpv, [
    '--no-config', '--vo=null', '--ao=null', '--frames=1', '--quiet',
    '--term-playing-msg=KUDFLIX_RES=${current-tracks/video/demux-w}x${current-tracks/video/demux-h}',
    '--', videoPath,
  ]);
  const line = /KUDFLIX_RES=(\d+x\d+)/.exec(out || '');
  return line ? parseSize(line[1]) : null;
}

async function probeMediaAudio(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || videoPath.startsWith('http://') || videoPath.startsWith('https://')) {
    return { audioCodec: null, hasAudio: true };
  }
  const stdout = await runFfprobe([
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ]);

  const codec = (stdout || '').trim().toLowerCase();
  return { audioCodec: codec || null, hasAudio: codec ? true : null };
}

async function probeTracks(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || videoPath.startsWith('http://') || videoPath.startsWith('https://')) {
    return { audio: [], subtitles: [] };
  }
  const stdout = await runFfprobe([
    '-v', 'error',
    '-show_entries', 'stream=index,codec_type,codec_name:stream_tags=language,title',
    '-of', 'json',
    videoPath,
  ]);

  if (!stdout) {
    return { audio: [], subtitles: [] };
  }

  try {
    const data = JSON.parse(stdout);
    const streams = data.streams || [];

    const audio = streams
      .filter((s) => s.codec_type === 'audio')
      .map((s, i) => ({
        index: s.index,
        mpvId: i + 1,
        codec: s.codec_name || 'unknown',
        language: s.tags?.language || '',
        title: s.tags?.title || '',
        label: formatTrackLabel('audio', s, i),
      }));

    const subtitles = streams
      .filter((s) => s.codec_type === 'subtitle')
      .map((s, i) => ({
        index: s.index,
        mpvId: i + 1,
        codec: s.codec_name || 'unknown',
        language: s.tags?.language || '',
        title: s.tags?.title || '',
        label: formatTrackLabel('subtitle', s, i),
        embedded: true,
      }));

    return { audio, subtitles };
  } catch {
    return { audio: [], subtitles: [] };
  }
}

function formatTrackLabel(type, stream, order) {
  const lang = stream.tags?.language || '';
  const title = stream.tags?.title || '';
  const codec = (stream.codec_name || '').toUpperCase();

  const parts = [];
  if (lang) parts.push(lang.toUpperCase());
  if (title) parts.push(title);
  if (codec) parts.push(codec);
  if (parts.length === 0) {
    return type === 'audio' ? `Audio ${order + 1}` : `Subtitle ${order + 1}`;
  }
  return parts.join(' · ');
}

function findSubtitleFiles(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || videoPath.startsWith('http://') || videoPath.startsWith('https://')) {
    return [];
  }
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));

  if (!fs.existsSync(dir)) return [];

  const files = fs.readdirSync(dir);
  const matches = [];

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (!SUBTITLE_EXTENSIONS.includes(ext)) continue;

    const fileBase = path.basename(file, ext);
    const normalizedBase = fileBase.toLowerCase();
    const normalizedVideo = base.toLowerCase();

    // Exact match: movie.srt for movie.mkv
    // Language suffix: movie.en.srt, movie.eng.srt
    if (
      normalizedBase === normalizedVideo ||
      normalizedBase.startsWith(normalizedVideo + '.') ||
      normalizedBase.startsWith(normalizedVideo + '_')
    ) {
      const fullPath = path.join(dir, file);
      const langMatch = fileBase.slice(base.length).replace(/^[\._-]+/, '');
      matches.push({
        path: fullPath,
        name: file,
        language: langMatch || '',
        embedded: false,
        label: langMatch ? `${langMatch} (${ext.slice(1).toUpperCase()})` : path.basename(file),
      });
    }
  }

  // Prefer English, then alphabetical
  matches.sort((a, b) => {
    const aEn = /^(en|eng|english)/i.test(a.language) ? 0 : 1;
    const bEn = /^(en|eng|english)/i.test(b.language) ? 0 : 1;
    if (aEn !== bEn) return aEn - bEn;
    return a.name.localeCompare(b.name);
  });

  return matches;
}

module.exports = {
  probeMediaAudio,
  probeMediaDuration,
  probeMediaResolution,
  probeTracks,
  findSubtitleFiles,
  SUBTITLE_EXTENSIONS,
};
