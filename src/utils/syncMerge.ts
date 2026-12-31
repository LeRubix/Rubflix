/**
 * The merge behind syncing two PCs. A profile's data is a flat set of records:
 *
 *   p|<title>       resume point { t: seconds, at: ms }
 *   w|<title>       marked watched / unwatched by hand
 *   h|<entry id>    watch-history entry
 *   l|<list id>     list { name, kind, order }
 *   i|<list id>|<title>   title in a list
 *   b               Letterboxd import
 *   a               avatar: a built-in one's path, or a photo as a data URL
 *
 * Each side is compared with what both had after the last sync (`base`), which is
 * what tells "deleted here" from "never had it there".
 */
export type Records = Record<string, unknown>;

/** Equal apart from `f`, the file name, which may differ between the PCs. */
export function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return stable(a) === stable(b);
}
function stable(v: unknown): string {
  return JSON.stringify(v, (key, value) => {
    if (key === 'f') return undefined;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)));
    }
    return value;
  });
}

/** Both sides changed the same record: the later one, and never a deletion. */
function resolveConflict(key: string, mine: unknown, theirs: unknown): unknown {
  if (mine === undefined) return theirs;
  if (theirs === undefined) return mine;
  const field = (v: unknown, name: string) => (v as Record<string, unknown>)?.[name];
  const later = (name: string, parse: (v: unknown) => number) =>
    (parse(field(theirs, name)) || 0) > (parse(field(mine, name)) || 0) ? theirs : mine;
  switch (key[0]) {
    case 'p':
      if (field(mine, 'at') === field(theirs, 'at')) return later('t', Number);
      return later('at', Number);
    case 'w':
      return mine === true || theirs === true;
    case 'h':
      return later('watchedAt', (v) => Date.parse(String(v)));
    case 'b':
      return later('importedAt', (v) => Date.parse(String(v)));
    case 'a': // a photo beats a built-in picture
      return String(theirs).startsWith('data:') && !String(mine).startsWith('data:') ? theirs : mine;
    default:
      return mine;
  }
}

export function mergeRecords(base: Records, mine: Records, theirs: Records): Records {
  const out: [string, unknown][] = [];
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const [b, m, t] = [own(base, key), own(mine, key), own(theirs, key)];
    const value = sameRecord(m, t) ? m : sameRecord(m, b) ? t : sameRecord(t, b) ? m : resolveConflict(key, m, t);
    if (value !== undefined) out.push([key, value]);
  }
  // A list deleted on one PC takes the titles added to it on the other with it.
  const lists = new Set(out.filter(([k]) => k.startsWith('l|')).map(([k]) => k.slice(2)));
  return Object.fromEntries(out.filter(([k]) => !k.startsWith('i|') || lists.has(k.split('|')[1])));
}

const own = (r: Records, key: string) => (Object.hasOwn(r, key) ? r[key] : undefined);

/** The title a resume point, watched mark or list entry is about; null for other records. */
export function titleOf(key: string): string | null {
  const [kind, ...rest] = key.split('|');
  return kind === 'i' ? rest.slice(1).join('|') : kind === 'p' || kind === 'w' ? rest.join('|') : null;
}

/**
 * `mine` plus the records from `base` about titles this PC doesn't have, or didn't
 * have last time (`held`). Missing here only means there was nothing to attach them
 * to, not that they were deleted.
 */
export function carryUnknown(base: Records, mine: Records, isKnown: (titleKey: string) => boolean, held: Set<string> = new Set()): Records {
  const out: [string, unknown][] = Object.entries(mine);
  for (const [key, value] of Object.entries(base)) {
    if (Object.hasOwn(mine, key)) continue;
    const title = titleOf(key);
    if (title === null || (isKnown(title) && !held.has(key))) continue;
    if (key[0] === 'i' && !Object.hasOwn(mine, `l|${key.split('|')[1]}`)) continue; // the list itself was deleted
    out.push([key, value]);
  }
  return Object.fromEntries(out);
}
