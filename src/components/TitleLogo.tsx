import { useState } from 'react';
import type { ResolvedLogo } from '../hooks/useTitleLogo';

/** Shadows that keep a logo readable on any artwork: dark logos glow, light ones get a dark edge. */
const FILTER = {
  light: 'drop-shadow(0 1px 2px rgba(0,0,0,0.85)) drop-shadow(0 0 10px rgba(0,0,0,0.45))',
  // Soft halo, just enough to lift near-black lettering off dark artwork.
  dark: 'drop-shadow(0 0 1px rgba(255,255,255,0.35)) drop-shadow(0 0 10px rgba(255,255,255,0.22))',
} as const;

/** Size by area (rem²), so wide and tall logos look equally big; then cap width and height (rem). */
export interface LogoFit {
  area: number;
  maxWidth: number;
  maxHeight: number;
}

/**
 * Width of a logo on a 16:9 card, as a % of the card. Sized by area so square
 * badges and long single-line wordmarks look about as big as each other: a
 * plain width/height box made both of those look small.
 */
export function cardLogoWidthPercent(aspect: number): number {
  const CARD = 9 / 16; // card height / width
  const a = Math.max(0.2, Math.min(aspect, 12));
  // Long wordmarks are thin, so give them a bit more area.
  const area = a >= 3 ? 0.15 : 0.13; // share of the card
  let w = Math.sqrt(area * CARD * a);
  w = Math.min(w, 0.72); // never wider than ~70% of the card
  w = Math.min(w, 0.48 * CARD * a); // never taller than about half of it
  return w * 100;
}

function fitWidth(aspect: number, fit: LogoFit): number {
  let w = Math.sqrt(fit.area * aspect);
  if (w > fit.maxWidth) w = fit.maxWidth;
  if (w / aspect > fit.maxHeight) w = fit.maxHeight * aspect;
  return w;
}

/**
 * A title's logo image, sitting at the bottom left like Netflix. Sizes go by
 * the visible artwork (empty margins in the file are cropped away): `fit` in
 * rem for the hero and info page, or `cardWidth` to size it on a card.
 */
export function TitleLogoImage({
  logo,
  title,
  fit,
  cardWidth = false,
  className = '',
}: {
  logo: ResolvedLogo;
  title: string;
  fit?: LogoFit;
  /** Size as a share of the card (see cardLogoWidthPercent). */
  cardWidth?: boolean;
  className?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const va = logo.visibleAspect;
  const width = fit ? `${fitWidth(va, fit)}rem` : cardWidth ? `${cardLogoWidthPercent(va)}%` : undefined;
  const t = logo.trim;
  return (
    <div
      role="img"
      aria-label={title}
      title={title}
      className={`relative shrink-0 select-none transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'} ${className}`}
      // The shadow sits on the box, so cropping doesn't cut it off.
      style={{ width, aspectRatio: `${va}`, filter: FILTER[logo.tone] }}
    >
      <div className="absolute inset-0 overflow-hidden">
        <img
          src={logo.url}
          alt=""
          draggable={false}
          onLoad={() => setLoaded(true)}
          className="absolute max-w-none"
          style={
            t
              ? { width: `${100 / t.w}%`, left: `${(-t.x / t.w) * 100}%`, top: `${(-t.y / t.h) * 100}%` }
              : { width: '100%', left: 0, top: 0 }
          }
        />
      </div>
    </div>
  );
}
