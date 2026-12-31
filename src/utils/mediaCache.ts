import { useEffect, useState } from 'react';

const DURATION_KEY = 'netflix_duration_cache_v1';
/** Resolution, HDR and audio format per file (replaces the resolution-only cache). */
const FORMAT_KEY = 'kudflix_media_format_v1';
try {
  localStorage.removeItem('netflix_resolution_cache_v2'); // superseded by FORMAT_KEY
} catch {
  // ignore
}

/** A localStorage-backed record, parsed once and kept in memory. */
function persistedRecord<T>(key: string) {
  let data: Record<string, T> | null = null;
  const read = () => {
    if (!data) {
      try {
        data = JSON.parse(localStorage.getItem(key) || '{}');
      } catch {
        data = {};
      }
    }
    return data!;
  };
  // Writes are batched: a library scan probes hundreds of files, and writing the
  // whole record after each one made that quadratic.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!data) return;
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      // storage full: keep the in-memory value
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('beforeunload', flush);
  return {
    get: (k: string): T | undefined => read()[k],
    set: (k: string, value: T) => {
      read()[k] = value;
      if (!timer) timer = setTimeout(flush, 1000);
    },
    /** Keeps only entries for these paths. Returns how many were removed. */
    prune: (keep: Set<string>): number => {
      const all = read();
      let removed = 0;
      for (const k of Object.keys(all)) {
        if (!keep.has(k)) {
          delete all[k];
          removed++;
        }
      }
      if (removed) flush();
      return removed;
    },
    clear: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      data = {};
      localStorage.removeItem(key);
    },
  };
}

const durations = persistedRecord<number>(DURATION_KEY);

export function getCachedDuration(path: string): number | undefined {
  const d = durations.get(path);
  return d && d > 0 ? d : undefined;
}

export function setCachedDuration(path: string, duration: number): void {
  if (!duration || duration <= 0) return;
  durations.set(path, duration);
}

export type Resolution = { width: number; height: number };

export type HdrFormat = 'dolby-vision' | 'hdr10+' | 'hdr10' | 'hlg';

export interface MediaFormat extends Resolution {
  hdr: HdrFormat | null;
  dvProfile?: number;
  /** Dolby Vision with an HDR10+ layer too. */
  hdr10Plus?: boolean;
  /** The track that plays by default. */
  audio: { codec: string | null; profile: string | null; channels: string | null } | null;
}

/** Probed formats are saved; failures are only remembered for this session, so they're retried next launch. */
const formats = persistedRecord<MediaFormat>(FORMAT_KEY);
const failed = new Set<string>();
const inflight = new Map<string, Promise<MediaFormat | null>>();

export function getMediaFormat(path: string): Promise<MediaFormat | null> {
  const cached = formats.get(path);
  if (cached) return Promise.resolve(cached);
  if (failed.has(path)) return Promise.resolve(null);
  const api = window.electronAPI;
  if (!api?.probeMediaFormat || /^https?:\/\//.test(path)) return Promise.resolve(null);

  let pending = inflight.get(path);
  if (!pending) {
    pending = api
      .probeMediaFormat(path)
      .catch(() => null)
      .then((format) => {
        if (format) formats.set(path, format);
        else failed.add(path);
        inflight.delete(path);
        return format;
      });
    inflight.set(path, pending);
  }
  return pending;
}

export function useMediaFormat(path: string | undefined): MediaFormat | null {
  const [format, setFormat] = useState<MediaFormat | null>(() => (path ? formats.get(path) ?? null : null));
  useEffect(() => {
    setFormat(path ? formats.get(path) ?? null : null);
    if (!path) return;
    let cancelled = false;
    void getMediaFormat(path).then((f) => {
      if (!cancelled) setFormat(f);
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return format;
}

export interface FormatBadge {
  /** Always shown. */
  label: string;
  /** Revealed on hover. */
  detail?: string;
  /** Shown with the Dolby mark in place of the word "Dolby". */
  dolby?: boolean;
}

/** Dolby Vision / HDR10+ / HDR10 / HLG. */
export function hdrBadge(format: MediaFormat): FormatBadge | null {
  switch (format.hdr) {
    case 'dolby-vision': {
      const parts = [format.dvProfile != null ? `Profile ${format.dvProfile}` : null, format.hdr10Plus ? 'HDR10+' : null];
      const detail = parts.filter(Boolean).join(' · ');
      return { label: 'Vision', dolby: true, detail: detail || undefined };
    }
    case 'hdr10+':
      return { label: 'HDR10+', detail: 'Dynamic HDR' };
    case 'hdr10':
      return { label: 'HDR10' };
    case 'hlg':
      return { label: 'HLG', detail: 'Broadcast HDR' };
    default:
      return null;
  }
}

const CHANNEL_NAMES: Record<string, string> = { mono: 'Mono', stereo: 'Stereo' };
const CODEC_NAMES: Record<string, string> = {
  aac: 'AAC', flac: 'FLAC', opus: 'Opus', vorbis: 'Vorbis', mp3: 'MP3', mp2: 'MP2', alac: 'ALAC', wmav2: 'WMA',
};

/** Atmos, DTS:X, DTS-HD MA, TrueHD, DD+, DD... or for plain codecs the channel layout. */
export function audioBadge(format: MediaFormat): FormatBadge | null {
  const a = format.audio;
  if (!a?.codec) return null;
  const channels = a.channels ? CHANNEL_NAMES[a.channels] ?? a.channels : null;
  const profile = a.profile ?? '';
  const codec = a.codec.toLowerCase();
  const withChannels = (name: string) => [name, channels].filter(Boolean).join(' ');

  if (/atmos/i.test(profile)) {
    return { label: 'Atmos', dolby: true, detail: withChannels(codec === 'truehd' ? 'TrueHD' : 'Digital+') };
  }
  if (codec === 'dts') {
    if (/DTS:X/i.test(profile)) return { label: 'DTS:X', detail: withChannels(/MA/.test(profile) ? 'DTS-HD MA' : 'DTS') };
    if (/MA/.test(profile)) return { label: 'DTS-HD MA', detail: channels ?? undefined };
    if (/HD|HRA/.test(profile)) return { label: 'DTS-HD', detail: channels ?? undefined };
    return { label: 'DTS', detail: channels ?? undefined };
  }
  if (codec === 'truehd') return { label: 'TrueHD', dolby: true, detail: channels ?? undefined };
  if (codec === 'eac3') return { label: 'Digital+', dolby: true, detail: channels ?? undefined };
  if (codec === 'ac3') return { label: 'Digital', dolby: true, detail: channels ?? undefined };
  if (codec.startsWith('pcm')) return { label: channels ?? 'PCM', detail: channels ? 'PCM' : undefined };
  const name = CODEC_NAMES[codec] ?? codec.toUpperCase();
  return channels ? { label: channels, detail: name } : { label: name };
}

/** Badge text for a resolution: 4K, HD or SD (judged on either side, for widescreen crops). */
export function resolutionBadge({ width, height }: Resolution): '4K' | 'HD' | 'SD' {
  if (width >= 3200 || height >= 2000) return '4K';
  if (width >= 1200 || height >= 700) return 'HD';
  return 'SD';
}

/** The resolution's common name, e.g. "1080p" (cropped widescreen still counts by its width). */
export function describeResolution({ width, height }: Resolution): string {
  const lines = [
    [7680, 4320], [3840, 2160], [2560, 1440], [1920, 1080], [1280, 720], [854, 480], [640, 360],
  ] as const;
  const named = lines.find(([w, h]) => width >= w * 0.95 || height >= h * 0.95);
  return `${named ? named[1] : height}p`;
}

/** Drops probed durations and formats for files that aren't in `keep`. */
export function pruneMediaRecords(keep: Set<string>): number {
  return durations.prune(keep) + formats.prune(keep);
}

export function clearMediaRecords(): void {
  durations.clear();
  formats.clear();
}
