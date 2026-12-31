import { useEffect, useState, useSyncExternalStore } from 'react';
import type { LocalFile } from '../components/NetflixUI';
import { isTmdbDisabled } from '../utils/mediaOverrides';
import { loadSettings, SETTINGS_SAVED_EVENT } from '../utils/settings';
import { fetchTitleLogo, getCachedLogo, type TitleLogo, type TMDBResult } from '../utils/tmdb';

// --- "Title logos" setting, readable outside the settings props ----------------

let logosEnabled: boolean | null = null;
const readEnabled = () => {
  if (logosEnabled === null) logosEnabled = loadSettings().titleLogos !== false;
  return logosEnabled;
};
const subscribeSettings = (fn: () => void) => {
  const onSave = () => {
    logosEnabled = null;
    fn();
  };
  window.addEventListener(SETTINGS_SAVED_EVENT, onSave);
  return () => window.removeEventListener(SETTINGS_SAVED_EVENT, onSave);
};

export function useTitleLogosEnabled(): boolean {
  return useSyncExternalStore(subscribeSettings, readEnabled);
}

// --- Logo measurement --------------------------------------------------------------
// Tone: near-black logos get a light glow so they read on dark artwork.
// Trim: where the artwork actually is inside the image. Many logo files have
// empty transparent margins, which made those logos look small next to others.

export type LogoTone = 'light' | 'dark';
/** Visible part of the image, as fractions of its width/height. */
export interface LogoTrim {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface LogoMeasure {
  tone: LogoTone;
  trim: LogoTrim | null;
}

const MEASURE_KEY = 'kudflix_logo_measure_v1';
let measures: Record<string, LogoMeasure> | null = null;
const measureCache = () => {
  if (!measures) {
    try {
      measures = JSON.parse(localStorage.getItem(MEASURE_KEY) || '{}');
    } catch {
      measures = {};
    }
  }
  return measures!;
};
let measureSaveTimer: ReturnType<typeof setTimeout> | null = null;
function rememberMeasure(url: string, m: LogoMeasure) {
  measureCache()[url] = m;
  if (measureSaveTimer) return;
  measureSaveTimer = setTimeout(() => {
    measureSaveTimer = null;
    try {
      localStorage.setItem(MEASURE_KEY, JSON.stringify(measureCache()));
    } catch {
      /* storage full: cheap to work out again */
    }
  }, 1000);
}

const measureInflight = new Map<string, Promise<LogoMeasure>>();
const FALLBACK: LogoMeasure = { tone: 'light', trim: null };

function measureLogo(url: string): Promise<LogoMeasure> {
  const known = measureCache()[url];
  if (known) return Promise.resolve(known);
  let p = measureInflight.get(url);
  if (p) return p;
  p = new Promise<LogoMeasure>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      let result = FALLBACK;
      try {
        const w = Math.max(1, Math.min(300, img.naturalWidth));
        const h = Math.max(1, Math.round((w * img.naturalHeight) / Math.max(1, img.naturalWidth)));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const { data } = ctx.getImageData(0, 0, w, h);
          // Tone: glow only for logos that would vanish on dark artwork, i.e.
          // mostly near-black (under ~2:1 contrast with the dark page).
          // Coloured logos (red, gold, blue...) read fine as they are.
          const lin = (c: number) => {
            const v = c / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          };
          let dark = 0;
          let count = 0;
          let minX = w;
          let minY = h;
          let maxX = -1;
          let maxY = -1;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4;
              const a = data[i + 3];
              if (a > 24) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
              if (a < 128) continue;
              const L = 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2]);
              if (L < 0.06) dark++;
              count++;
            }
          }
          const tone: LogoTone = count > 0 && dark / count > 0.6 ? 'dark' : 'light';
          let trim: LogoTrim | null = null;
          if (maxX >= minX && maxY >= minY) {
            // One pixel of slack so anti-aliased edges aren't cut.
            const x0 = Math.max(0, minX - 1);
            const y0 = Math.max(0, minY - 1);
            const x1 = Math.min(w, maxX + 2);
            const y1 = Math.min(h, maxY + 2);
            const t = { x: x0 / w, y: y0 / h, w: (x1 - x0) / w, h: (y1 - y0) / h };
            // Only bother when there is real empty margin.
            if (t.w < 0.97 || t.h < 0.97) trim = t;
          }
          result = { tone, trim };
        }
      } catch {
        /* unreadable pixels: show as is */
      }
      rememberMeasure(url, result);
      resolve(result);
    };
    img.onerror = () => resolve(FALLBACK);
    img.src = url;
  }).finally(() => measureInflight.delete(url));
  measureInflight.set(url, p);
  return p;
}

export interface ResolvedLogo extends TitleLogo {
  tone: LogoTone;
  trim: LogoTrim | null;
  /** Width / height of the visible artwork (the image's own aspect if untrimmed). */
  visibleAspect: number;
}

function resolve(logo: TitleLogo, m: LogoMeasure): ResolvedLogo {
  const visibleAspect = m.trim ? (logo.aspect * m.trim.w) / m.trim.h : logo.aspect;
  return { ...logo, tone: m.tone, trim: m.trim, visibleAspect };
}

/**
 * The title's logo once it's known and measured, or null (setting off, local
 * metadata only, no TMDB logo, or still loading: show the text title).
 */
export function useTitleLogo(video: LocalFile | null | undefined, tmdb: TMDBResult | null | undefined): ResolvedLogo | null {
  const enabled = useTitleLogosEnabled();
  const custom: TitleLogo | null = video?.art?.logo ? { url: video.art.logo, aspect: video.art.logoAspect || 1 } : null;
  const active = enabled && !!video && (!!custom || (!!tmdb && !isTmdbDisabled(video)));
  const initial = (): ResolvedLogo | null => {
    if (!active) return null;
    const logo = custom ?? getCachedLogo(tmdb);
    const m = logo ? measureCache()[logo.url] : undefined;
    return logo && m ? resolve(logo, m) : null;
  };
  const [logo, setLogo] = useState<ResolvedLogo | null>(initial);
  const key = active ? `${tmdb?.movieId ?? ''}|${tmdb?.tvId ?? ''}|${tmdb?.provider ?? ''}|${custom?.url ?? ''}` : '';

  useEffect(() => {
    if (!active) {
      setLogo(null);
      return;
    }
    let cancelled = false;
    setLogo(initial());
    (async () => {
      const found = custom ?? (await fetchTitleLogo(tmdb));
      if (!found || cancelled) {
        if (!cancelled) setLogo(null);
        return;
      }
      const m = await measureLogo(found.url);
      if (!cancelled) setLogo(resolve(found, m));
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return logo;
}
