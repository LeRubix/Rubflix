import { useEffect, useState } from 'react';

const DURATION_KEY = 'netflix_duration_cache_v1';
// v2: v1 stored permanent failures from a broken probe.
const RESOLUTION_KEY = 'netflix_resolution_cache_v2';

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
  return {
    get: (k: string): T | undefined => read()[k],
    set: (k: string, value: T) => {
      read()[k] = value;
      try {
        localStorage.setItem(key, JSON.stringify(data));
      } catch {
        // storage full: keep the in-memory value
      }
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

/** Probed sizes are saved; failures are only remembered for this session, so they're retried next launch. */
const resolutions = persistedRecord<[number, number]>(RESOLUTION_KEY);
const failed = new Set<string>();
const inflight = new Map<string, Promise<Resolution | null>>();

export function getResolution(path: string): Promise<Resolution | null> {
  const cached = resolutions.get(path);
  if (cached) return Promise.resolve({ width: cached[0], height: cached[1] });
  if (failed.has(path)) return Promise.resolve(null);
  const api = window.electronAPI;
  if (!api?.probeMediaResolution || /^https?:\/\//.test(path)) return Promise.resolve(null);

  let pending = inflight.get(path);
  if (!pending) {
    pending = api
      .probeMediaResolution(path)
      .catch(() => null)
      .then((res) => {
        if (res) resolutions.set(path, [res.width, res.height]);
        else failed.add(path);
        inflight.delete(path);
        return res;
      });
    inflight.set(path, pending);
  }
  return pending;
}

export function useResolution(path: string | undefined): Resolution | null {
  const [res, setRes] = useState<Resolution | null>(null);
  useEffect(() => {
    setRes(null);
    if (!path) return;
    let cancelled = false;
    void getResolution(path).then((r) => {
      if (!cancelled) setRes(r);
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return res;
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
