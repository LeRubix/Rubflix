import type { LocalFile } from '../components/NetflixUI';
import { getSeriesRootFromFile } from './grouping';
import { getMediaOverride } from './mediaOverrides';

export const DEFAULT_OUTRO_WINDOW_SECONDS = 20;

export function seriesOverridePathForVideo(
  video: Pick<LocalFile, 'path' | 'isFolder' | 'relativePath' | 'folderName'>,
): string | null {
  if (video.isFolder) return video.path;
  const root = getSeriesRootFromFile(video);
  return root ? `folder://${root}` : null;
}

export function getShowSkipSettings(
  video: Pick<LocalFile, 'path' | 'isFolder' | 'relativePath' | 'folderName'>,
): { outroSkipSeconds: number; intro: { start: number; end: number } | null } {
  const key = seriesOverridePathForVideo(video);
  const override = key ? getMediaOverride(key) : undefined;
  const outro = override?.outroSkipSeconds;
  const start = override?.introStartSeconds;
  const end = override?.introEndSeconds;
  return {
    outroSkipSeconds: typeof outro === 'number' && outro > 0 ? outro : 0,
    intro: typeof start === 'number' && typeof end === 'number' && end > start ? { start, end } : null,
  };
}

/** "1:30", "90" or "1:02:03" -> seconds. Empty -> undefined; invalid -> NaN. */
export function parseTimeField(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (!/^\d+(:\d{1,2}){0,2}$/.test(t)) return NaN;
  return t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

export function formatTimeField(seconds: number | undefined): string {
  if (seconds == null) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Chapter names that mark an opening in many releases (anime, Blu-ray rips). */
const INTRO_CHAPTER = /^\s*(intro|introduction|opening( credits| titles| theme)?|op|op\s*\d*|title sequence|main titles?|theme song|credits? \(opening\))\s*$/i;

/** The intro from the file's chapters, if one is clearly named. */
export function introFromChapters(
  chapters: { title: string; time: number }[] | undefined,
  duration: number,
): { start: number; end: number } | null {
  if (!chapters?.length) return null;
  const sorted = [...chapters].sort((a, b) => a.time - b.time);
  const i = sorted.findIndex((c) => INTRO_CHAPTER.test(c.title));
  if (i < 0) return null;
  const start = sorted[i].time;
  const end = sorted[i + 1]?.time ?? duration;
  // Sanity: a real opening is short and near the start.
  if (!(end > start) || end - start < 10 || end - start > 240 || start > Math.max(900, duration * 0.4)) return null;
  return { start, end };
}

export function resolveOutroWindowSeconds(outroSkipSeconds: number): number {
  return outroSkipSeconds > 0 ? outroSkipSeconds : DEFAULT_OUTRO_WINDOW_SECONDS;
}

/** Parse seconds from edit form; empty clears override. */
export function parseSkipSecondsField(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return n;
}
