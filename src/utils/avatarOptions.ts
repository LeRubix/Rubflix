/** Built-in avatars, shown as pages in the avatar picker. */
export const SMILEY_AVATARS = Array.from({ length: 9 }, (_, i) => `./avatars/smile${i + 1}.svg`);
export const CHARACTER_AVATARS = Array.from({ length: 9 }, (_, i) => `./avatars/key${i + 1}.jpg`);

export const AVATAR_PAGES = [
  { label: 'Default', avatars: SMILEY_AVATARS },
  { label: 'Anime', avatars: CHARACTER_AVATARS },
];

/** Picker page that holds `avatar` (the first page for uploads). */
export function avatarPageOf(avatar: string | undefined): number {
  const i = AVATAR_PAGES.findIndex((p) => avatar && p.avatars.includes(avatar));
  return i < 0 ? 0 : i;
}

export function randomSmileyAvatar(): string {
  return SMILEY_AVATARS[Math.floor(Math.random() * SMILEY_AVATARS.length)];
}
