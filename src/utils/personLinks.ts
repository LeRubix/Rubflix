export type PersonRole = 'actor' | 'director' | 'creator';

/** Letterboxd names its pages after the person: "Chloë Grace Moretz" -> /actor/chloe-grace-moretz/. */
export function letterboxdPersonUrl(name: string, role: PersonRole): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’.]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  // No page type for show creators, and nothing left of a name in another script.
  if (role === 'creator' || !slug) return `https://letterboxd.com/search/cast-crew/${encodeURIComponent(name)}/`;
  return `https://letterboxd.com/${role}/${slug}/`;
}
