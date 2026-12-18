const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

const STATE_EMIT_INTERVAL_MS = 200;
/** Playing but time-pos stuck this long = stalled; nudge mpv with a re-sync seek. */
const STALL_MS = 2500;
const STALL_KICK_COOLDOWN_MS = 8000;
const MPV_VOLUME_MAX = 150;

function clampMpvVolume(value) {
  return Math.max(0, Math.min(MPV_VOLUME_MAX, Math.round(Number(value) || 0)));
}

/** Scene/Plex-style release names: `.DV.HEVC`, `.DoVi.HDR`, etc. */
function isDolbyVisionRelease(filePath) {
  const name = path.basename(filePath || '');
  return /\.(?:DV|DoVi)(?:\.|[._-]|$)/i.test(name);
}

/** VO / hwdec flags tuned for embedded --wid playback (Windows compositing is picky). */
function mpvRenderArgs(filePath) {
  // gpu-next (libplacebo) handles HDR10 / Dolby Vision tone mapping; legacy gpu + DV often tints green.
  const args = ['--vo=gpu-next'];
  if (process.platform === 'win32') {
    args.push('--gpu-context=d3d11');
    const forceSw =
      process.env.KUDFLIX_MPV_HWDEC === 'no' || isDolbyVisionRelease(filePath);
    // D3D11 VA on some HEVC DV rips skips RPU reshaping → green/purple; SW decode fixes that.
    args.push(forceSw ? '--hwdec=no' : '--hwdec=d3d11va-copy');
  } else {
    args.push('--hwdec=auto-copy');
  }
  return args;
}

/** Map HDR / DV (e.g. NF WEB-DL HEVC) to SDR for the non-HDR Electron player surface. */
function mpvSdrOutputArgs(filePath) {
  const dolbyVision = isDolbyVisionRelease(filePath);
  const peakOverride = process.env.KUDFLIX_MPV_TARGET_PEAK;
  const targetPeak =
    peakOverride && /^\d+$/.test(peakOverride) ? peakOverride : '203';

  const args = [
    // bt.2446a can tint DV P5 green; spline holds contrast well on other HDR.
    dolbyVision ? '--tone-mapping=bt.2390' : '--tone-mapping=spline',
    '--hdr-compute-peak=yes',
    '--hdr-contrast-recovery=0.45',
    '--tone-mapping-max-boost=1.15',
    // Tone-map luminance to SDR; squeezing into bt.709 gamut reads flat/washed on most rips.
    '--gamut-mapping-mode=clip',
    '--target-prim=bt.2020',
    '--target-trc=bt.1886',
    `--target-peak=${targetPeak}`,
    '--target-colorspace-hint=auto',
    '--target-colorspace-hint-mode=target',
    // Full-range SDR plays nicer with DWM + embedded rgba swap chains than TV limited.
    '--video-output-levels=full',
    '--inverse-tone-mapping=no',
    '--sdr-adjust-gamma=auto',
  ];
  return args;
}

/** Scaling, banding, and display calibration (after SDR/color args so tone map settings win). */
function mpvQualityArgs() {
  return [
    '--profile=high-quality',
    '--deband',
    '--deband-iterations=2',
    '--icc-profile-auto',
    // Default (fruit) dither. error-diffusion rebuilds a compute pass for every new
    // output size, which drops ~5 frames each time the window is maximized/resized.
  ];
}

/**
 * Compiled shaders + ICC 3D LUTs. With --no-config mpv keeps no cache, so every
 * play recompiled ~0.5 s of shaders (HDR peak detection alone ~270 ms) before
 * the first frame. Cached, the first frame shows in roughly a third of the time.
 */
function mpvCacheArgs() {
  try {
    const dir = path.join(app.getPath('userData'), 'mpv-cache');
    fs.mkdirSync(dir, { recursive: true });
    return [`--gpu-shader-cache-dir=${dir}`, `--icc-cache-dir=${dir}`];
  } catch {
    return [];
  }
}

// --- Volume levelling ---
// Film mixes are made for cinemas and home theatres: dialogue sits around
// -27..-32 LUFS with 10+ dB of unused headroom, and the standard downmix puts
// the centre (dialogue) channel at -3 dB. On stereo outputs that means
// reaching for the volume boost. Levelling fixes this without touching
// surround playback by default:
//   - stereo/mono output: downmix with the centre at full level, then a gentle
//     channel-linked compressor (1.5:1 above -26 dB, +7 dB make-up) and a
//     -1 dBFS limiter. Measured: about +8 dB on quiet mixes, loudness range
//     trimmed only ~10-15%, limiter rarely active.
//   - surround output: left alone ('auto'), or the same compressor on every
//     channel with the layout kept ('always').
const LEVEL_DOWNMIX = 'aresample=ochl=stereo:clev=1:rematrix_maxval=1000';
const LEVEL_COMPRESS =
  'acompressor=threshold=-26dB:ratio=1.5:attack=25:release=400:knee=6:makeup=7dB:link=maximum:detection=rms,' +
  'alimiter=limit=-1dB:attack=5:release=100:level=disabled';
const LEVEL_LABEL = '@kudlevel';

/**
 * Filter for the current audio, or '' for none. `deviceChannels` is what the
 * output takes natively (null until learnt from a multichannel track).
 */
function levellingFilter(mode, sourceChannels, deviceChannels) {
  if (mode === 'off' || !sourceChannels) return '';
  if (sourceChannels <= 2) return `${LEVEL_LABEL}:lavfi=[${LEVEL_COMPRESS}]`;
  if (deviceChannels == null) return ''; // learn what the output takes first
  if (deviceChannels <= 2) return `${LEVEL_LABEL}:lavfi=[${LEVEL_DOWNMIX},${LEVEL_COMPRESS}]`;
  return mode === 'always' ? `${LEVEL_LABEL}:lavfi=[${LEVEL_COMPRESS}]` : '';
}

const OBSERVED_PROPERTIES = [
  'time-pos',
  'duration',
  'pause',
  'volume',
  'mute',
  'speed',
  'paused-for-cache',
  'seeking',
  'eof-reached',
  'track-list',
  'chapter-list',
  'aid',
  'audio-params',
  'audio-out-params',
];

function getMpvExecutablePath() {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'mpv', 'mpv.exe')
    : path.join(__dirname, 'bin', 'mpv', 'mpv.exe');
  return fs.existsSync(bundled) ? bundled : 'mpv';
}

function getYtDlpExecutablePath() {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'mpv', 'yt-dlp.exe')
    : path.join(__dirname, 'bin', 'mpv', 'yt-dlp.exe');
  return fs.existsSync(bundled) ? bundled : null;
}

function initialState() {
  return {
    timePos: 0,
    duration: 0,
    pause: false,
    volume: 100,
    mute: false,
    speed: 1,
    buffering: true,
    seeking: false,
    eof: false,
    loaded: false,
    // True once mpv is showing frames at the start/resume position. The window
    // is transparent, so the renderer keeps it covered until then.
    videoReady: false,
    error: null,
    tracks: [],
    chapters: [],
    audioId: null,
  };
}

class MpvController {
  constructor() {
    this.process = null;
    this.socket = null;
    this.requestId = 0;
    this.pending = new Map();
    this.buffer = '';
    this.state = initialState();
    this.onStateChange = null;
    this.lastEmit = 0;
    this.emitTimer = null;
    this.expectingExit = false;
    this.resumeAfterLoad = null;
    this.currentHwnd = null;
    this.lastProgressAt = 0;
    this.lastStallKick = 0;
    this.stallTimer = null;
    this.levellingMode = 'auto';
    /** Channels the audio output takes natively; kept across files for this app session. */
    this.deviceChannels = null;
    this.sourceChannels = 0;
    this.appliedFilter = '';
  }

  /** Any state change that legitimately stops time-pos resets the stall clock. */
  noteProgress() {
    this.lastProgressAt = Date.now();
  }

  startStallWatch() {
    if (this.stallTimer) return;
    this.noteProgress();
    this.stallTimer = setInterval(() => {
      const s = this.state;
      if (!this.socket || !s.loaded || s.pause || s.buffering || s.seeking || s.eof || !(s.duration > 0)) {
        this.noteProgress();
        return;
      }
      const now = Date.now();
      if (now - this.lastProgressAt < STALL_MS || now - this.lastStallKick < STALL_KICK_COOLDOWN_MS) return;
      this.lastStallKick = now;
      console.warn(`[mpv] playback stalled at ${s.timePos.toFixed(2)}s; re-syncing`);
      this.command(['seek', 0, 'relative+exact']).catch(() => {});
    }, 1000);
  }

  stopStallWatch() {
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.stallTimer = null;
  }

  emit(immediate = false) {
    if (!this.onStateChange) return;
    const now = Date.now();
    const elapsed = now - this.lastEmit;

    if (immediate || elapsed >= STATE_EMIT_INTERVAL_MS) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.lastEmit = now;
      this.onStateChange({ ...this.state });
      return;
    }

    if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        this.lastEmit = Date.now();
        this.onStateChange?.({ ...this.state });
      }, STATE_EMIT_INTERVAL_MS - elapsed);
    }
  }

  async open(hwnd, filePath, options = {}) {
    // If mpv is already running in this window, switch to the new file via IPC
    // without destroying and respawning the process/HWND/swapchain.
    if (this.process && this.socket && !this.socket.destroyed && this.currentHwnd === hwnd) {
      try {
        this.fileLoadFinished = false;
        this.resumeAfterLoad =
          options.startTime && options.startTime > 0 ? options.startTime : null;
        this.state.loaded = false;
        this.state.videoReady = false;
        this.readyBaseline = null;
        this.state.buffering = true;
        this.state.timePos = 0;
        this.state.duration = 0;
        this.state.eof = false;
        this.state.error = null;
        this.emit(true);

        if (options.subtitleId === 'no') {
          await this.setProperty('sid', 'no').catch(() => {});
        } else if (typeof options.subtitleId === 'number') {
          await this.setProperty('sid', options.subtitleId).catch(() => {});
        }

        if (options.volumeLevelling) this.levellingMode = options.volumeLevelling;
        await this.command(['loadfile', filePath, 'replace']);
        void this.applyLevelling();

        // loadfile can reset volume; apply after replace, including boost (>100).
        if (options.volume != null) {
          const vol = clampMpvVolume(options.volume);
          this.state.volume = vol;
          await this.setProperty('volume', vol).catch(() => {});
        }
        if (options.mute != null) {
          await this.setProperty('mute', Boolean(options.mute)).catch(() => {});
        }

        setTimeout(async () => {
          try {
            const dur = await this.getProperty('duration');
            if (typeof dur === 'number' && dur > 0) {
              this.state.duration = dur;
              void this.finishFileLoad();
            }
          } catch {
            // will fire via property change or file-loaded
          }
        }, 50);

        return;
      } catch (err) {
        console.warn('[mpv] fast loadfile failed, falling back to full spawn:', err);
      }
    }

    await this.close();

    this.currentHwnd = hwnd;
    this.state = initialState();
    this.state.volume = options.volume ?? 100;
    if (options.volumeLevelling) this.levellingMode = options.volumeLevelling;
    this.sourceChannels = 0;
    this.appliedFilter = '';
    this.expectingExit = false;
    this.fileLoadFinished = false;
    this.resumeAfterLoad =
      options.startTime && options.startTime > 0 ? options.startTime : null;

    const pipeName = `\\\\.\\pipe\\kudflix-mpv-${process.pid}-${Date.now()}`;
    const args = [
      `--wid=${hwnd}`,
      '--no-config',
      '--no-osc',
      '--no-osd-bar',
      '--osd-level=0',
      '--no-input-default-bindings',
      '--input-vo-keyboard=no',
      '--no-input-cursor',
      '--cursor-autohide=no',
      '--keep-open=yes',
      '--idle=yes',
      '--force-window=yes',
      ...mpvRenderArgs(filePath),
      ...mpvSdrOutputArgs(filePath),
      ...mpvQualityArgs(),
      ...mpvCacheArgs(),
      '--background-color=#000000',
      '--hr-seek=yes',
      '--cache=yes',
      '--demuxer-max-bytes=150MiB',
      // Netflix-like subtitle styling; force overrides embedded ASS/SRT styles
      '--sub-ass-override=force',
      '--sub-font=Arial',
      '--sub-font-size=36',
      '--sub-bold=yes',
      '--sub-border-size=2.5',
      '--sub-border-color=#FF000000',
      '--sub-shadow-offset=1.5',
      '--sub-shadow-color=#99000000',
      '--sub-margin-y=48',
      '--sub-auto=no',
      `--input-ipc-server=${pipeName}`,
      `--volume-max=${MPV_VOLUME_MAX}`,
      `--volume=${clampMpvVolume(options.volume ?? 100)}`,
    ];

    // Debugging: KUDFLIX_MPV_LOG=<file> writes mpv's verbose log there.
    if (process.env.KUDFLIX_MPV_LOG) {
      args.push(`--log-file=${process.env.KUDFLIX_MPV_LOG}`);
    }

    const ytDlpPath = getYtDlpExecutablePath();
    if (ytDlpPath) {
      args.push(`--script-opts=ytdl_hook-ytdl_path=${ytDlpPath}`);
    }

    if (options.mute) {
      args.push('--mute=yes');
    }
    if (options.startTime && options.startTime > 0) {
      args.push(`--start=${options.startTime.toFixed(2)}`);
    }
    if (options.subtitleId === 'no') {
      args.push('--sid=no');
    } else if (typeof options.subtitleId === 'number') {
      args.push(`--sid=${options.subtitleId}`);
    }

    args.push('--', filePath);

    const mpvPath = getMpvExecutablePath();
    const child = spawn(mpvPath, args, { windowsHide: true, stdio: 'ignore' });
    this.process = child;

    child.on('error', (err) => {
      console.error('[mpv] spawn error:', err);
      this.state.error = mpvPath === 'mpv'
        ? 'mpv was not found. Run "npm run setup-mpv" to download it.'
        : `Could not start mpv: ${err.message}`;
      this.emit(true);
    });

    child.on('exit', (code) => {
      if (this.process === child) {
        this.process = null;
        this.socket = null;
        if (!this.expectingExit) {
          this.state.error = `The player stopped unexpectedly (code ${code}).`;
          this.emit(true);
        }
      }
    });

    await this.connect(pipeName, child);

    if (options.subtitleStyle) {
      await this.applySubtitleStyle(options.subtitleStyle).catch(() => {});
    }

    let id = 1;
    for (const prop of OBSERVED_PROPERTIES) {
      this.command(['observe_property', id++, prop]).catch(() => {});
    }

    // Guard against race condition: if file already loaded before IPC connection completed
    try {
      const dur = await this.command(['get_property', 'duration']).catch(() => null);
      if (typeof dur === 'number' && dur > 0 && !this.fileLoadFinished) {
        void this.finishFileLoad();
      }
    } catch {
      // file-loaded or onProperty will catch it
    }

    this.emit(true);
  }

  connect(pipeName, child) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + 8000;

      const attempt = () => {
        if (this.process !== child) {
          reject(new Error('Player was closed while starting'));
          return;
        }
        const socket = net.connect(pipeName);
        socket.once('connect', () => {
          socket.setEncoding('utf8');
          socket.on('data', (chunk) => this.onData(chunk));
          socket.on('error', () => {});
          socket.on('close', () => {
            if (this.socket === socket) this.socket = null;
          });
          this.socket = socket;
          resolve();
        });
        socket.once('error', () => {
          socket.destroy();
          if (Date.now() > deadline) {
            reject(new Error('Timed out connecting to mpv'));
          } else {
            setTimeout(attempt, 50);
          }
        });
      };

      attempt();
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      try {
        this.onMessage(JSON.parse(line));
      } catch {
        // ignore malformed line
      }
    }
  }

  onMessage(msg) {
    if (msg.request_id !== undefined && this.pending.has(msg.request_id)) {
      const { resolve, reject, timer } = this.pending.get(msg.request_id);
      clearTimeout(timer);
      this.pending.delete(msg.request_id);
      if (msg.error === 'success') resolve(msg.data);
      else reject(new Error(msg.error || 'mpv command failed'));
      return;
    }

    if (msg.event === 'property-change') {
      this.onProperty(msg.name, msg.data);
    } else if (msg.event === 'file-loaded') {
      void this.finishFileLoad();
    } else if (msg.event === 'playback-restart') {
      // Fires when playback resumes after the load or a seek (incl. resume seek).
      this.markVideoReady();
    } else if (msg.event === 'end-file' && msg.reason === 'error') {
      this.state.error = 'This file could not be played.';
      this.emit(true);
    }
  }

  async finishFileLoad() {
    if (this.fileLoadFinished) return;
    this.fileLoadFinished = true;

    const resume = this.resumeAfterLoad;
    this.resumeAfterLoad = null;

    try {
      if (resume != null && resume > 0) {
        // CLI --start can leave embedded video (wid) stuck on a still frame until a seek;
        // re-seek after load refreshes decoding and A/V sync.
        await this.command(['seek', resume, 'absolute+exact']);
      } else {
        const pos = await this.getProperty('time-pos').catch(() => 0);
        if (typeof pos === 'number' && pos > 2) {
          await this.command(['seek', 0, 'absolute+exact']);
        }
      }
      await this.setProperty('pause', false);
      await this.setProperty('volume', clampMpvVolume(this.state.volume ?? 100)).catch(() => {});
    } catch (err) {
      console.warn('[mpv] post-load resume failed:', err);
    }

    this.state.loaded = true;
    this.noteProgress();
    this.startStallWatch();
    this.state.buffering = false;
    this.readyBaseline = null;
    this.emit(true);
  }

  /**
   * mpv has painted video at the right position: the (resume) seek finished and
   * playback restarted. Before that its child window has nothing on it.
   */
  markVideoReady() {
    if (this.state.videoReady || !this.state.loaded) return;
    this.state.videoReady = true;
    this.emit(true);
  }

  onProperty(name, value) {
    const s = this.state;
    let immediate = true;

    switch (name) {
      case 'time-pos':
        if (typeof value === 'number' && Number.isFinite(value)) {
          if (value !== s.timePos) this.noteProgress();
          s.timePos = value;
          if (!this.fileLoadFinished && value > 0) void this.finishFileLoad();
          // Fallback if playback-restart came before we were listening: time
          // advancing on its own after load means frames are being shown.
          if (s.loaded && !s.videoReady && !s.seeking) {
            // Only small forward steps count; a big jump is the resume seek landing.
            const delta = this.readyBaseline == null ? null : value - this.readyBaseline;
            if (delta == null || Math.abs(delta) >= 2) this.readyBaseline = value;
            else if (delta > 0.25) this.markVideoReady();
          }
        }
        immediate = false;
        break;
      case 'duration':
        if (typeof value === 'number' && Number.isFinite(value)) {
          s.duration = value;
          if (!this.fileLoadFinished && value > 0) void this.finishFileLoad();
        }
        break;
      case 'pause':
        this.noteProgress();
        s.pause = Boolean(value);
        break;
      case 'volume':
        if (typeof value === 'number') s.volume = value;
        break;
      case 'mute':
        s.mute = Boolean(value);
        break;
      case 'speed':
        if (typeof value === 'number') s.speed = value;
        break;
      case 'paused-for-cache':
        this.noteProgress();
        s.buffering = Boolean(value);
        break;
      case 'seeking':
        this.noteProgress();
        s.seeking = Boolean(value);
        break;
      case 'eof-reached':
        s.eof = Boolean(value);
        break;
      case 'track-list':
        if (Array.isArray(value)) s.tracks = value;
        break;
      case 'chapter-list':
        s.chapters = Array.isArray(value)
          ? value
              .filter((c) => c && typeof c.time === 'number')
              .map((c) => ({ title: typeof c.title === 'string' ? c.title : '', time: c.time }))
          : [];
        break;
      case 'audio-params':
      case 'audio-out-params':
        this.onAudioParams(name, value);
        immediate = false;
        break;
      case 'aid':
        if (typeof value === 'number' && Number.isFinite(value)) {
          s.audioId = value;
        } else if (value === 'no' || value === null || value === undefined) {
          s.audioId = null;
        }
        break;
      default:
        return;
    }
    this.emit(immediate);
  }

  command(cmd) {
    if (!this.socket) return Promise.reject(new Error('Player is not running'));
    const requestId = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('mpv did not respond'));
      }, 5000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.socket.write(JSON.stringify({ command: cmd, request_id: requestId }) + '\n');
    });
  }

  setProperty(name, value) {
    return this.command(['set_property', name, value]);
  }

  getProperty(name) {
    return this.command(['get_property', name]);
  }

  async switchAudioTrack(id) {
    const trackId = Number(id);
    if (!Number.isFinite(trackId)) {
      throw new Error('Invalid audio track id');
    }
    const audioTracks = (this.state.tracks || []).filter((t) => t.type === 'audio');
    if (!audioTracks.some((t) => t.id === trackId)) {
      throw new Error('Audio track is not available');
    }
    // Setting aid to the current track still makes mpv seek to refresh audio.
    const current = await this.getProperty('aid').catch(() => null);
    if (current === trackId) return undefined;
    await this.setProperty('aid', trackId);
    try {
      await this.setProperty('audio-channels', 'auto');
    } catch {
      // optional recovery
    }
    await this.setProperty('mute', false);
    await this.setProperty('volume', clampMpvVolume(this.state.volume ?? 100));
    return undefined;
  }

  async run(action, value) {
    switch (action) {
      case 'toggle-pause': return this.command(['cycle', 'pause']);
      case 'play': return this.setProperty('pause', false);
      case 'pause': return this.setProperty('pause', true);
      case 'seek': return this.command(['seek', value, 'relative+exact']);
      case 'seek-absolute': return this.command(['seek', value, 'absolute+exact']);
      case 'volume': return this.setProperty('volume', clampMpvVolume(value));
      case 'mute': return this.setProperty('mute', Boolean(value));
      case 'speed': return this.setProperty('speed', value);
      case 'audio-track': return this.switchAudioTrack(value);
      case 'subtitle-track': return this.setProperty('sid', value === null ? 'no' : value);
      case 'add-subtitle': return this.command(['sub-add', value.path, value.select ? 'select' : 'auto']);
      case 'subtitle-style': return this.applySubtitleStyle(value);
      case 'volume-levelling':
        this.levellingMode = value === 'always' || value === 'off' ? value : 'auto';
        return this.applyLevelling();
      default: throw new Error(`Unknown player action: ${action}`);
    }
  }

  onAudioParams(name, value) {
    const channels = Number(value?.['channel-count']) || 0;
    if (name === 'audio-params') {
      // Decoder output: changes with the file or audio track.
      if (channels && channels !== this.sourceChannels) {
        this.sourceChannels = channels;
        void this.applyLevelling();
      }
      return;
    }
    // What reaches the device says what it takes, but only while nothing of
    // ours downmixes, and only for a multichannel source (a stereo track plays
    // as stereo on any output).
    if (!channels || this.appliedFilter.includes('ochl=') || this.sourceChannels <= 2) return;
    const learnt = channels > 2 ? channels : 2;
    if (learnt !== this.deviceChannels) {
      this.deviceChannels = learnt;
      void this.applyLevelling();
    }
  }

  async applyLevelling() {
    const filter = levellingFilter(this.levellingMode, this.sourceChannels, this.deviceChannels);
    if (filter === this.appliedFilter) return undefined;
    try {
      if (this.appliedFilter) await this.command(['af', 'remove', LEVEL_LABEL]).catch(() => {});
      if (filter) await this.command(['af', 'add', filter]);
      this.appliedFilter = filter;
    } catch (err) {
      // A filter mpv can't build must never cost the user their audio.
      console.warn('[mpv] volume levelling unavailable:', err);
      await this.command(['af', 'remove', LEVEL_LABEL]).catch(() => {});
      this.appliedFilter = '';
    }
    return undefined;
  }

  async applySubtitleStyle(style = {}) {
    // Default mpv override mode ("scale") ignores most runtime style changes
    await this.setProperty('sub-ass-override', 'force');
    if (style.scale != null) await this.setProperty('sub-scale', style.scale);
    await this.setProperty('sub-font-size', style.fontSize ?? 36);
    await this.setProperty('sub-color', style.color ?? '#FFFFFFFF');
    await this.setProperty('sub-margin-y', style.marginY ?? 48);
    await this.setProperty('sub-border-size', style.borderSize ?? 2.5);
    await this.setProperty('sub-border-color', '#FF000000');
    await this.setProperty('sub-back-color', style.backColor ?? '#00000000');
    if (style.shadowOffset != null) await this.setProperty('sub-shadow-offset', style.shadowOffset);
    return undefined;
  }

  getState() {
    return { ...this.state };
  }

  async close() {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('Player closed'));
    }
    this.pending.clear();
    this.buffer = '';

    this.stopStallWatch();
    const child = this.process;
    if (!child) return;

    this.expectingExit = true;
    const exited = new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(resolve, 1500);
    });

    if (this.socket) {
      this.socket.write(JSON.stringify({ command: ['quit'] }) + '\n');
    } else {
      child.kill();
    }

    await exited;
    if (child.exitCode === null) child.kill();

    this.socket?.destroy();
    this.socket = null;
    this.process = null;
    this.resumeAfterLoad = null;
    this.readyBaseline = null;
    this.currentHwnd = null;
    this.state = initialState();
  }
}

module.exports = { MpvController, getMpvExecutablePath };
