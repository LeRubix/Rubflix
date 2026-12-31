import { useState } from 'react';
import { AVATAR_PAGES, avatarPageOf } from '../utils/avatarOptions';

/** Avatar choices in pages (Default smileys, then Anime). */
export function AvatarGrid({
  value,
  onPick,
  gridClassName,
  itemClassName,
}: {
  value: string | undefined;
  onPick: (avatar: string) => void;
  gridClassName: string;
  itemClassName: (selected: boolean) => string;
}) {
  const [page, setPage] = useState(() => avatarPageOf(value));
  return (
    <div>
      <div role="tablist" aria-label="Avatar sets" className="flex justify-center gap-1 mb-4">
        {AVATAR_PAGES.map((p, i) => (
          <button
            key={p.label}
            type="button"
            role="tab"
            aria-selected={page === i}
            onClick={() => setPage(i)}
            className={`px-4 py-1.5 rounded-full text-sm font-semibold transition ${page === i ? 'bg-white text-black' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className={gridClassName}>
        {AVATAR_PAGES[page].avatars.map((avatar, i) => (
          <button key={avatar} type="button" onClick={() => onPick(avatar)} className={itemClassName(value === avatar)}>
            <img src={avatar} alt={`${AVATAR_PAGES[page].label} avatar ${i + 1}`} className="w-full h-full object-cover" />
          </button>
        ))}
      </div>
    </div>
  );
}
