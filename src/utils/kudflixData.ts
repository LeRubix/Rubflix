import { getWatchHistorySnapshot, mergeWatchHistoryEntries } from './watchHistory';
import { getLetterboxd, restoreLetterboxd } from './letterboxd';

/**
 * A profile's stats data as one file: its watch history and its Letterboxd
 * import. Version 1 files (the History page's export) hold history only and
 * can be imported too.
 */
const DATA_VERSION = 2;

function profileName(profileId: string): string | null {
  try {
    const profiles = JSON.parse(localStorage.getItem('netflix_profiles') || '[]') as { id: string; name?: string }[];
    return profiles.find((p) => p.id === profileId)?.name ?? null;
  } catch {
    return null;
  }
}

export async function exportKudflixData(profileId: string): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  const watchHistory = getWatchHistorySnapshot(profileId).map(({ thumbnailKey: _thumb, ...rest }) => rest);
  const name = profileName(profileId);
  const content = JSON.stringify(
    {
      app: 'kudflix',
      kind: 'profile-data',
      version: DATA_VERSION,
      exportedAt: new Date().toISOString(),
      profile: name ? { name } : undefined,
      watchHistory,
      letterboxd: getLetterboxd(profileId),
    },
    null,
    2,
  );
  const slug = (name ?? 'profile').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'profile';
  const day = new Date().toISOString().slice(0, 10);
  const result = await window.electronAPI?.saveTextFile?.({
    content,
    defaultPath: `kudflix-data-${slug}-${day}.json`,
    filters: [{ name: 'Kudflix data', extensions: ['json'] }],
  });
  return result ?? { ok: false, error: 'Saving files is not available' };
}

export interface KudflixDataImportResult {
  historyAdded: number;
  historyExisting: number;
  /** Films restored from the file's Letterboxd import; null if none, or the one here is newer. */
  letterboxdFilms: number | null;
}

export async function importKudflixData(profileId: string, file: File): Promise<KudflixDataImportResult> {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("That file isn't a Kudflix data export.");
  }
  if (!data || data.app !== 'kudflix') throw new Error("That file isn't a Kudflix data export.");
  const history = Array.isArray(data.watchHistory) ? data.watchHistory : Array.isArray(data.entries) ? data.entries : null;
  if (!history && !data.letterboxd) throw new Error('That file has no watch history or Letterboxd data in it.');

  const merged = history ? mergeWatchHistoryEntries(profileId, history) : { added: 0, existing: 0 };
  const letterboxdFilms = data.letterboxd ? restoreLetterboxd(profileId, data.letterboxd) : null;
  return { historyAdded: merged.added, historyExisting: merged.existing, letterboxdFilms };
}
