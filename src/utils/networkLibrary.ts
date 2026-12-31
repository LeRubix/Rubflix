import type { LocalFile } from '../components/NetflixUI';
import { getLibraryDisplayTitle } from './displayTitle';
import { resolveEpisodeNumbers } from './episodeParsing';
import { cardProgress, getSeriesRoot, getSeriesRootFromFile } from './grouping';
import { applyMediaOverride, isTmdbDisabled } from './mediaOverrides';
import { basenameFromPath, getEpisodeDisplayTitle, resolveFileMeta } from './metadata';
import { getCachedForVideo } from './tmdb';
import { fileKey, isPeerPath } from './titleKey';
import { isWatched } from './watched';

/** A video's address for a <video> element. */
export const videoSrc = (f: LocalFile) => f.streamUrl ?? `file:///${f.path.replace(/\\/g, '/')}`;

const isLocalImage = (url?: string | null) => !!url && /^(data:|file:)/.test(url);
const phonePoster = (v: LocalFile) => v.art?.poster || v.localPoster || (isLocalImage(v.thumbnail) ? v.thumbnail : undefined);

/** Answers the main process when a phone or PC wants a picture. */
export function artFor(want: 'poster' | 'thumbnail', path: string, titles: LocalFile[], files: LocalFile[]): string | null {
  const v = (want === 'poster' ? titles : files).find((f) => f.path === path);
  return (v && (want === 'poster' ? phonePoster(v) : v.thumbnail)) || null;
}

/** What phones can browse, and the video files other PCs can open. */
export function describeLibrary(input: {
  titles: LocalFile[];
  files: LocalFile[];
  resume: LocalFile[];
  progresses: Record<string, number>;
  profileId: string | null;
  info: { name: string; accent: string };
}) {
  const { titles, files, resume, progresses, profileId, info } = input;
  const items = titles.map((v) => {
    const tmdb = isTmdbDisabled(v) ? null : getCachedForVideo(v);
    const online = v.art?.poster || !tmdb?.poster ? undefined : tmdb.poster.replace(/\/t\/p\/w\d+\//, '/t/p/w342/');
    return {
      path: v.path,
      title: getLibraryDisplayTitle(v),
      year: v.meta?.year || tmdb?.year || undefined,
      label: v.isFolder ? `${v.folderFiles!.length} episode${v.folderFiles!.length === 1 ? '' : 's'}` : undefined,
      art: online ?? (phonePoster(v) ? 'local' : undefined),
      progress: profileId ? Math.round((cardProgress(v, progresses) || 0) * 100) / 100 : 0,
      episodes: v.folderFiles?.map((ep) => {
        const n = resolveEpisodeNumbers(ep.name, ep.relativePath);
        const title = getEpisodeDisplayTitle(ep);
        return {
          path: ep.path,
          label: n ? `S${n.season}:E${n.episode}` : '',
          title: n && /^S\d+\s*E\d+$/i.test(title) ? `Episode ${n.episode}` : title,
          watched: isWatched(ep, progresses, profileId),
          progress: ep.duration ? Math.round(((progresses[ep.path] ?? 0) / ep.duration) * 100) / 100 : 0,
        };
      }),
    };
  }).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  return {
    items,
    resume: profileId ? resume.map((v) => v.path) : [],
    info,
    files: files.filter((f) => !isPeerPath(f.path)).map((f) => ({
      path: f.path,
      name: f.name,
      category: f.category,
      relativePath: sharedRelativePath(f),
      title: f.category === 'movie' ? f.meta?.title : undefined,
      year: f.category === 'movie' ? f.meta?.year : undefined,
      duration: f.duration,
      size: f.size,
      dateModified: f.dateModified,
      thumb: isLocalImage(f.thumbnail),
    })),
  };
}

/** `Show/Season 1/file.mkv`: enough to group it, without the folders above. */
function sharedRelativePath(f: LocalFile): string {
  const name = basenameFromPath(f.path);
  if (f.category === 'movie') return name;
  const root = getSeriesRootFromFile(f) || getSeriesRoot(f.relativePath);
  if (!root) return name;
  const parts = (f.relativePath ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  const at = parts.indexOf(root);
  return at >= 0 && at < parts.length - 1 ? parts.slice(at).join('/') : `${root}/${name}`;
}

const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 1000) : undefined);
const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** Another PC's file as a library item. */
export function toRemoteFile(raw: unknown, pcName: string): LocalFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const [path, name] = [text(r.path), text(r.name)];
  if (!path || !name || !isPeerPath(path)) return null;
  const category = r.category === 'tv' || r.category === 'anime' ? r.category : 'movie';
  const meta = resolveFileMeta({ name, path }, category);
  return {
    name,
    path,
    category,
    relativePath: text(r.relativePath),
    meta: category === 'movie' ? { ...meta, title: text(r.title) || meta.title, year: text(r.year) || meta.year } : meta,
    thumbnail: text(r.thumbnail),
    duration: positive(r.duration) ?? 0,
    size: positive(r.size),
    dateModified: positive(r.dateModified),
    streamUrl: text(r.streamUrl),
    pcName,
  };
}

/** This library plus the titles only other PCs have. Their episodes join shows that are also here. */
export function mergeRemoteFiles(local: LocalFile[], remote: LocalFile[]): LocalFile[] {
  if (remote.length === 0) return local;
  const here = new Set<string>();
  const roots = new Map<string, string>();
  const showOf = (key: string) => (key[0] === 'e' || key[0] === 'f' ? key.split('|')[1] : null);
  const noteRoot = (f: LocalFile, key: string) => {
    const show = showOf(key);
    const root = show && (getSeriesRootFromFile(f) || getSeriesRoot(f.relativePath));
    if (show && root && !roots.has(show)) roots.set(show, root);
  };
  for (const f of local) {
    const key = fileKey(f);
    here.add(key);
    noteRoot(f, key);
  }
  const added: LocalFile[] = [];
  for (const f of remote) {
    const key = fileKey(f);
    if (here.has(key)) continue;
    here.add(key);
    noteRoot(f, key);
    const root = roots.get(showOf(key) ?? '');
    const parts = f.relativePath?.split('/') ?? [];
    added.push(applyMediaOverride(root && parts.length > 1 ? { ...f, relativePath: [root, ...parts.slice(1)].join('/') } : f));
  }
  return added.length ? [...local, ...added] : local;
}
