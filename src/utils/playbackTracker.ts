/**
 * Counts how much of each file was actually played this session, so watch
 * history only records real viewing (not a file opened for a few seconds, or
 * skipped straight to the end).
 *
 * The player root and the library root share this module (same renderer), so
 * the player feeds it and the library reads it when a file is left.
 */

interface Tracked {
  /** Seconds of content played, seeks excluded. */
  watched: number;
  lastPos: number | null;
  position: number;
  duration: number;
}

const tracked = new Map<string, Tracked>();

/** Largest time-pos step counted as playback; anything bigger is a seek. */
const MAX_STEP_S = 5;

export function notePlayback(path: string, timePos: number, duration: number, playing: boolean): void {
  let t = tracked.get(path);
  if (!t) {
    t = { watched: 0, lastPos: null, position: 0, duration: 0 };
    tracked.set(path, t);
  }
  if (playing && t.lastPos != null) {
    const step = timePos - t.lastPos;
    if (step > 0 && step <= MAX_STEP_S) t.watched += step;
  }
  t.lastPos = playing ? timePos : null;
  if (timePos > 0) t.position = timePos;
  if (duration > 0) t.duration = duration;
}

/** Removes and returns what was played of `path` since it was opened. */
export function takePlayback(path: string): { watchedSeconds: number; position: number; duration: number } | null {
  const t = tracked.get(path);
  if (!t) return null;
  tracked.delete(path);
  return { watchedSeconds: Math.round(t.watched), position: t.position, duration: t.duration };
}

/**
 * Seconds of real viewing before a play counts as "watched" for history:
 * 10% of the runtime, at least a minute (half of very short clips), at most 5 min.
 */
export function historyThresholdSeconds(duration: number): number {
  if (!(duration > 0)) return 120;
  return Math.min(300, Math.max(Math.min(60, duration * 0.5), duration * 0.1));
}
