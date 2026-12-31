import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BarChart3, History, Users } from 'lucide-react';

interface Props {
  avatar: string;
  name?: string;
  /** The profile's colour, shown as a border on hover. */
  color?: string;
  onHistory: () => void;
  onStats: () => void;
  onSwitchProfile: () => void;
}

/** Avatar button with a dropdown: History, Stats, Switch Profile. */
export function ProfileMenu({ avatar, name, color, onHistory, onStats, onSwitchProfile }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  const items = [
    { label: 'History', icon: History, onClick: choose(onHistory) },
    { label: 'Stats', icon: BarChart3, onClick: choose(onStats) },
    { label: 'Switch Profile', icon: Users, onClick: choose(onSwitchProfile) },
  ];

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`group/avatar p-1 rounded transition ${open ? 'bg-white/10' : 'hover:bg-white/10'}`}
        aria-label="Profile menu"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <img
          src={avatar}
          className={`w-10 h-10 rounded-md object-cover border-2 transition-colors ${open ? 'border-[var(--profile-color)]' : 'border-transparent group-hover/avatar:border-[var(--profile-color)]'}`}
          style={{ '--profile-color': color || '#ffffff' } as React.CSSProperties}
          alt="Profile"
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            style={{ transformOrigin: 'top right' }}
            className="absolute right-0 top-full mt-2 w-56 rounded-md border border-white/10 bg-[#181818]/95 backdrop-blur-md shadow-2xl shadow-black/60 overflow-hidden"
          >
            {name && (
              <div className="flex items-center gap-3 px-4 py-3 border-b border-white/10">
                <img src={avatar} className="w-7 h-7 rounded object-cover" alt="" />
                <span className="text-sm font-semibold text-white truncate">{name}</span>
              </div>
            )}
            <div className="py-1">
              {items.map(({ label, icon: Icon, onClick }, i) => (
                <motion.button
                  key={label}
                  type="button"
                  role="menuitem"
                  onClick={onClick}
                  initial={{ opacity: 0, x: 6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.16, delay: 0.03 + i * 0.03 }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-300 hover:text-white hover:bg-white/10 transition-colors text-left"
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {label}
                </motion.button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
