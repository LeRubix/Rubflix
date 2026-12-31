import { SMILEY_AVATARS } from './avatarOptions';

/** A smiley avatar picked from the name, so the same name gets the same one. */
export function generateLocalAvatar(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return SMILEY_AVATARS[Math.abs(hash) % SMILEY_AVATARS.length];
}
