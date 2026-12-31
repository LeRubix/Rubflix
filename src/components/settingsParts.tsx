/** Building blocks shared by the settings pages. */

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">{title}</h4>
      <div className="rounded-md bg-white/[0.03] border border-white/[0.08] divide-y divide-white/[0.08]">{children}</div>
    </section>
  );
}

export function Row({ title, description, disabled = false, children }: { title: string; description?: string; disabled?: boolean; children?: React.ReactNode }) {
  return (
    <div className={`flex items-center justify-between gap-6 px-4 py-3.5 ${disabled ? 'opacity-40 pointer-events-none' : ''}`} aria-disabled={disabled || undefined}>
      <div className="min-w-0">
        <p className="text-sm text-white">{title}</p>
        {description && <p className="text-xs text-gray-400 mt-0.5 leading-snug text-pretty [overflow-wrap:anywhere]">{description}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative w-10 h-[22px] rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-white/20'}`}
    >
      <span className={`absolute top-[3px] left-[3px] w-4 h-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[18px]' : ''}`} />
    </button>
  );
}

export const BTN =
  'inline-flex items-center gap-2 rounded px-3 py-1.5 text-sm font-semibold text-white bg-white/10 hover:bg-white/20 disabled:opacity-50 transition';
export const BTN_GHOST =
  'inline-flex items-center gap-2 rounded px-3 py-1.5 text-sm font-semibold text-gray-300 hover:text-white hover:bg-white/10 transition';
export const BTN_PRIMARY =
  'inline-flex items-center justify-center gap-2 rounded px-4 py-1.5 text-sm font-bold text-black bg-white hover:bg-white/85 transition';
