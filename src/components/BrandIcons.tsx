import { useId } from 'react';

/**
 * Letterboxd's mark: three overlapping circles with the overlaps cut out
 * (transparent, so it sits on any background).
 */
export function LetterboxdIcon() {
  const id = useId().replace(/:/g, '');
  return (
    <svg width="28" height="10.3" viewBox="0 0 380 140" className="block" aria-hidden>
      <defs>
        <clipPath id={`${id}-o`}><circle cx="70" cy="70" r="70" /></clipPath>
        <clipPath id={`${id}-b`}><circle cx="310" cy="70" r="70" /></clipPath>
      </defs>
      <circle cx="70" cy="70" r="70" fill="#FF8000" />
      <circle cx="190" cy="70" r="70" fill="#00E054" />
      <circle cx="310" cy="70" r="70" fill="#40BCF4" />
      {/* Where neighbours overlap, the lens is white. */}
      <circle cx="190" cy="70" r="70" fill="#FFFFFF" clipPath={`url(#${id}-o)`} />
      <circle cx="190" cy="70" r="70" fill="#FFFFFF" clipPath={`url(#${id}-b)`} />
    </svg>
  );
}

/** IMDb's yellow badge. */
export function ImdbIcon() {
  return (
    <svg width="28" height="14" viewBox="0 0 56 28" className="block" aria-hidden>
      <rect width="56" height="28" rx="4" fill="#F5C518" />
      <text x="28" y="22" textAnchor="middle" textLength="44" lengthAdjust="spacingAndGlyphs" fontFamily="Impact, sans-serif" fontSize="21" fill="#000">IMDb</text>
    </svg>
  );
}
