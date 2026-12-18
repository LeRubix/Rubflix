/**
 * "Are you still watching?": after several episodes play on their own with
 * nobody touching anything, pause the next one and ask, so a sleeping viewer
 * doesn't burn through a season (and lose their place).
 *
 * Lives outside the player because the player remounts for every episode.
 */

/** Episodes started automatically in a row before asking. */
export const AUTO_EPISODES_BEFORE_ASKING = 3;
/** Or: this long with no input, once at least one episode started on its own. */
export const IDLE_MS_BEFORE_ASKING = 90 * 60 * 1000;

let lastActivityAt = Date.now();
let autoPlaysSinceActivity = 0;
let pendingAutoPlay = false;
let lastPointer: { x: number; y: number } | null = null;

/** Any real input in the player: key, click, wheel. */
export function noteActivity() {
  lastActivityAt = Date.now();
  autoPlaysSinceActivity = 0;
}

/**
 * Mouse movement counts only when the pointer actually moved: Chromium also
 * fires mousemove when the page under a still cursor changes (a new episode).
 */
export function notePointer(x: number, y: number) {
  if (lastPointer && Math.abs(lastPointer.x - x) + Math.abs(lastPointer.y - y) < 4) return;
  const first = lastPointer === null;
  lastPointer = { x, y };
  if (!first) noteActivity();
}

/** The current episode ended and the next one is starting by itself. */
export function noteAutoAdvance() {
  pendingAutoPlay = true;
}

let lastDecision: { path: string; ask: boolean; at: number } | null = null;

/** Called when an episode starts (repeat calls for the same file give the same answer). True: ask first. */
export function shouldAskOnStart(path: string): boolean {
  // React runs effects twice in development; the same start within a few seconds is one start.
  if (lastDecision?.path === path && Date.now() - lastDecision.at < 5000) return lastDecision.ask;
  const ask = decide();
  lastDecision = { path, ask, at: Date.now() };
  return ask;
}

function decide(): boolean {
  if (!pendingAutoPlay) {
    // Started by hand (Play, Next Episode button, a new title).
    noteActivity();
    return false;
  }
  pendingAutoPlay = false;
  autoPlaysSinceActivity++;
  return (
    autoPlaysSinceActivity >= AUTO_EPISODES_BEFORE_ASKING ||
    Date.now() - lastActivityAt >= IDLE_MS_BEFORE_ASKING
  );
}
