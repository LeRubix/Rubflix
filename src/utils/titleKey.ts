import type { LocalFile } from '../components/NetflixUI';
import { isStrictSeasonFolderName, resolveEpisodeNumbers } from './episodeParsing';
import { getSeriesRoot, getSeriesRootFromFile } from './grouping';
import { basenameFromPath, parseFilenameMeta, parseSeriesFolderName } from './metadata';

/**
 * A name for a title that is the same on every PC, whatever folder or drive it's in:
 * `m|dune part two|2024`, `e|severance|1|3`, `s|severance`. Worked out from the path
 * alone, so it doesn't change when a file is moved, edited or (for a while) missing.
 *
 * shortcut: shows match by title without the year, so two remakes with one name share
 * resume points; add the year if someone keeps both.
 */
const plain = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const isPeerPath = (path: string) => path.startsWith('kudflix-peer://');
/** History of something this PC doesn't have, received from another one. */
const SYNCED = 'kudflix-sync://';
export const syncedPath = (key: string, fileName: string) => `${SYNCED}${encodeURIComponent(key)}/${fileName}`;

const showKey = (root: string) => `s|${plain(parseSeriesFolderName(root).title || root)}`;

const cache = new Map<string, string>();

/** `path`: a full path, or for another PC's file its path relative to that library. */
function keyFromPath(path: string): string {
  const hit = cache.get(path);
  if (hit) return hit;
  const name = basenameFromPath(path);
  const dirs = path.replace(/\\/g, '/').split('/').slice(0, -1);
  const isEpisode =
    /\bs\d{1,2}\s*e\d{1,3}\b|\b\d{1,2}x\d{1,2}\b/i.test(name.replace(/_/g, ' ')) || isStrictSeasonFolderName(dirs[dirs.length - 1]);
  let key: string;
  const root = isEpisode ? getSeriesRootFromFile({ path }) : null;
  if (root) {
    const nums = resolveEpisodeNumbers(name, `${dirs.slice(-1)[0]}/${name}`);
    const show = showKey(root).slice(2);
    key = nums ? `e|${show}|${nums.season}|${nums.episode}` : `f|${show}|${plain(name)}`;
  } else {
    const { title, year } = parseFilenameMeta(name);
    key = `m|${plain(title) || plain(name)}|${year}`;
  }
  cache.set(path, key);
  return key;
}

export const fileKey = (f: Pick<LocalFile, 'path' | 'relativePath'>) =>
  keyFromPath(isPeerPath(f.path) ? f.relativePath || f.path : f.path);

export interface TitleIndex {
  /** Null for a file on another PC that isn't connected. */
  keyOf: (path: string) => string | null;
  pathsOf: (key: string) => string[];
}

/** `files`: this PC's first, then other PCs', so a title here is preferred. */
export function buildTitleIndex(files: LocalFile[]): TitleIndex {
  const paths = new Map<string, string[]>();
  const remote = new Map<string, string>();
  const add = (key: string, path: string) => {
    const list = paths.get(key);
    if (!list) paths.set(key, [path]);
    else if (!list.includes(path)) list.push(path);
  };
  for (const f of files) {
    const key = fileKey(f);
    add(key, f.path);
    if (isPeerPath(f.path)) remote.set(f.path, key);
    if (f.category !== 'movie') {
      const root = getSeriesRootFromFile(f) || getSeriesRoot(f.relativePath);
      if (root) add(showKey(root), `folder://${root}`);
    }
  }
  return {
    pathsOf: (key) => paths.get(key) ?? [],
    keyOf: (path) => {
      if (path.startsWith('folder://')) return showKey(path.slice(9));
      if (isPeerPath(path)) return remote.get(path) ?? null;
      if (path.startsWith(SYNCED)) {
        try {
          return decodeURIComponent(path.slice(SYNCED.length).split('/')[0]);
        } catch {
          return null;
        }
      }
      return keyFromPath(path);
    },
  };
}
