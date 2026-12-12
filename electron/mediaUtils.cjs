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

const channelsOf = (count, layout) => {
  const named = typeof layout === 'string' ? layout.replace(/\(.*\)$/, '') : '';
  if (/^\d\.\d(\.\d)?$/.test(named)) return named;
  if (named === 'stereo' || count === 2) return 'stereo';
  if (named === 'mono' || count === 1) return 'mono';
  if (count === 6) return '5.1';
  if (count === 8) return '7.1';
  return count > 0 ? `${count}ch` : null;
};

/**
 * What the playback badges show: resolution, HDR format and the main audio
 * track's format. ffprobe when installed, otherwise the bundled mpv (no HDR10+).
 *
 * { width, height, hdr: 'dolby-vision' | 'hdr10+' | 'hdr10' | 'hlg' | null,
 *   dvProfile?, hdr10Plus?, audio: { codec, profile, channels } | null }
 */
async function probeMediaFormat(videoPath) {
  if (!videoPath || typeof videoPath !== 'string' || /^https?:\/\//.test(videoPath)) return null;

  const json = await runFfprobe([
    '-v', 'error',
    '-show_entries',
    'stream=index,codec_type,codec_name,profile,width,height,channels,channel_layout,color_transfer:' +
      'stream_disposition=default,attached_pic:stream_side_data=side_data_type,dv_profile',
    '-of', 'json',
    videoPath,
  ]);
  let streams = null;
  try {
    streams = json ? JSON.parse(json).streams : null;
  } catch {
    streams = null;
  }

  if (Array.isArray(streams)) {
    const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const audios = streams.filter((s) => s.codec_type === 'audio');
    const audio = audios.find((s) => s.disposition?.default) ?? audios[0];
    if (!video?.width) return null;

    const dovi = (video.side_data_list || []).find((d) => /DOVI/i.test(d.side_data_type || ''));
    let hdr = null;
    let hdr10Plus = false;
    if (video.color_transfer === 'smpte2084') {
      // HDR10+ is per-frame metadata: check the first frame (~0.1 s).
      const frame = await runFfprobe([
        '-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1',
        '-show_entries', 'frame_side_data=side_data_type', '-of', 'csv=p=0', videoPath,
      ]);
      hdr10Plus = /HDR10\+|SMPTE2094-40/i.test(frame || '');
      hdr = hdr10Plus ? 'hdr10+' : 'hdr10';
    } else if (video.color_transfer === 'arib-std-b67') {
      hdr = 'hlg';
    }
    if (dovi) hdr = 'dolby-vision';

    return {
      width: video.width,
      height: video.height,
      hdr,
      ...(dovi?.dv_profile != null && { dvProfile: dovi.dv_profile }),
      ...(hdr10Plus && { hdr10Plus: true }),
      audio: audio
        ? {
            codec: audio.codec_name || null,
            profile: audio.profile && audio.profile !== 'unknown' ? audio.profile : null,
            channels: channelsOf(audio.channels, audio.channel_layout),
          }
        : null,
    };
  }

  // No ffprobe: the bundled mpv reads the header and one frame (~0.5 s).
  const mpv = getMpvConsolePath();
  if (!mpv) return null;
  const sep = '|~|';
  const out = await runTool(mpv, [
    '--no-config', '--vo=null', '--ao=null', '--frames=1', '--quiet',
    `--term-playing-msg=KUDFLIX_FMT=${[
      '${current-tracks/video/demux-w}x${current-tracks/video/demux-h}',
      '${current-tracks/video/dolby-vision-profile:}',
      '${video-params/gamma:}',
      '${current-tracks/audio/codec:}',
      '${current-tracks/audio/codec-profile:}',
      '${current-tracks/audio/demux-channel-count:0}',
      '${current-tracks/audio/demux-channels:}',
    ].join(sep)}`,
    '--', videoPath,
  ]);
  const line = /KUDFLIX_FMT=([^\r\n]*)/.exec(out || '');
  if (!line) return null;
  const [size, dvProfile, gamma, codec, profile, count, layout] = line[1].split(sep);
  const dims = parseSize(size);
  if (!dims) return null;
  const hdr = dvProfile ? 'dolby-vision' : gamma === 'pq' ? 'hdr10' : gamma === 'hlg' ? 'hlg' : null;
  return {
    ...dims,
    hdr,
    ...(dvProfile && { dvProfile: Number(dvProfile) }),
    audio: codec
      ? { codec, profile: profile || null, channels: channelsOf(Number(count), layout) }
      : null,
  };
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
  probeMediaFormat,
  probeTracks,
  findSubtitleFiles,
  SUBTITLE_EXTENSIONS,
};
