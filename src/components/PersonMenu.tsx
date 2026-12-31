import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { fetchPersonImdbId } from '../utils/tmdb';
import { letterboxdPersonUrl, type PersonRole } from '../utils/personLinks';
import { ImdbIcon, LetterboxdIcon } from './BrandIcons';
import { PortalPopover } from './UserListsMenu';

/** IMDb page when TMDB knows it, else the TMDB page, else an IMDb name search. */
async function openImdb(name: string, personId?: number) {
  let url = `https://www.imdb.com/find/?s=nm&q=${encodeURIComponent(name)}`;
  if (personId) {
    const imdbId = await fetchPersonImdbId(personId);
    url = imdbId ? `https://www.imdb.com/name/${imdbId}/` : `https://www.themoviedb.org/person/${personId}`;
  }
  window.open(url, '_blank', 'noreferrer');
}

const ITEM =
  'w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm text-gray-200 hover:text-white hover:bg-white/10 focus-visible:bg-white/10 outline-none transition';

/** A cast or crew name; clicking it offers a library search, IMDb and Letterboxd. */
export function PersonMenu({ name, personId, role, onSearch }: {
  name: string;
  personId?: number;
  role: PersonRole;
  onSearch?: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!anchorRef.current?.contains(t) && !popoverRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // the info page underneath stays open
      setOpen(false);
      anchorRef.current?.focus();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`hover:text-white hover:underline underline-offset-2 text-left ${open ? 'text-white underline' : 'text-gray-300'}`}
      >
        {name}
      </button>
      <AnimatePresence>
        {open && (
          <PortalPopover anchorRef={anchorRef} popoverRef={popoverRef} placement="below" width={240}>
            <motion.div
              role="menu"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
              className="w-60 rounded-md border border-white/10 bg-[#1f1f1f] shadow-2xl shadow-black/60 overflow-hidden"
            >
              <p className="px-3 pt-2.5 pb-1.5 text-xs font-semibold text-gray-500 truncate">{name}</p>
              {onSearch && (
                <button type="button" role="menuitem" autoFocus className={ITEM} onClick={choose(() => onSearch(name))}>
                  <Search className="w-4 h-4 text-gray-400" /> Search in your library
                </button>
              )}
              <button type="button" role="menuitem" className={ITEM} onClick={choose(() => void openImdb(name, personId))}>
                <ImdbIcon /> <ArrowUpRight className="w-4 h-4 text-gray-400" /> Open in IMDb
              </button>
              <button
                type="button"
                role="menuitem"
                className={ITEM}
                onClick={choose(() => window.open(letterboxdPersonUrl(name, role), '_blank', 'noreferrer'))}
              >
                <LetterboxdIcon /> <ArrowUpRight className="w-4 h-4 text-gray-400" /> Open in Letterboxd
              </button>
            </motion.div>
          </PortalPopover>
        )}
      </AnimatePresence>
    </>
  );
}
