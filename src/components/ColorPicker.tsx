import { useEffect, useRef, useState } from 'react';

type Hsv = { h: number; s: number; v: number };

/** `#abc`, `abc`, `#aabbcc` or `aabbcc` -> `#aabbcc`; anything else -> null. */
export function normalizeHex(input: string): string | null {
  const raw = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw.split('').map((c) => c + c).join('')}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw}`.toLowerCase();
  return null;
}

function hexToHsv(hex: string): Hsv {
  const n = parseInt((normalizeHex(hex) ?? '#000000').slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    const c = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(5)}${f(3)}${f(1)}`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Pointer drag over an element, reporting the position as 0..1 fractions. */
function useDrag(onMove: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const report = (e: React.PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    onMove(clamp01((e.clientX - rect.left) / rect.width), clamp01((e.clientY - rect.top) / rect.height));
  };
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      report(e);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) report(e);
    },
  };
}

/** Saturation/brightness area plus a hue strip. */
export function ColorPickerPanel({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  // Kept locally so the hue survives dragging to grey/black, where hex loses it.
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  useEffect(() => {
    if (hsvToHex(hsv) !== normalizeHex(value)) setHsv(hexToHsv(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const update = (next: Hsv) => {
    setHsv(next);
    onChange(hsvToHex(next));
  };

  const area = useDrag((x, y) => update({ ...hsv, s: x, v: 1 - y }));
  const hue = useDrag((x) => update({ ...hsv, h: x * 360 }));
  const current = hsvToHex(hsv);

  return (
    <div className="space-y-3 select-none">
      <div
        {...area}
        className="relative h-32 rounded cursor-crosshair touch-none"
        style={{
          background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
        }}
      >
        <span
          className="absolute w-4 h-4 -ml-2 -mt-2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4),0_1px_4px_rgba(0,0,0,0.5)] pointer-events-none"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, backgroundColor: current }}
        />
      </div>
      <div
        {...hue}
        className="relative h-3 rounded-full cursor-pointer touch-none"
        style={{ background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' }}
      >
        <span
          className="absolute top-1/2 w-4 h-4 -ml-2 -mt-2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4),0_1px_4px_rgba(0,0,0,0.5)] pointer-events-none"
          style={{ left: `${(hsv.h / 360) * 100}%`, backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        />
      </div>
    </div>
  );
}

/** Text box showing the current hex; applies what the user types once it's a valid colour. */
export function HexInput({ value, onChange, className = '' }: { value: string; onChange: (hex: string) => void; className?: string }) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);

  const valid = normalizeHex(draft) !== null;
  return (
    <input
      type="text"
      value={focused ? draft : value.toUpperCase()}
      spellCheck={false}
      maxLength={7}
      aria-label="Hex colour code"
      onFocus={(e) => { setFocused(true); setDraft(value.toUpperCase()); e.currentTarget.select(); }}
      onBlur={() => {
        setFocused(false);
        const hex = normalizeHex(draft); // also accepts shorthand like #f0a
        if (hex && hex !== value.toLowerCase()) onChange(hex);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(value); e.currentTarget.blur(); }
      }}
      onChange={(e) => {
        const text = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
        setDraft(text.toUpperCase());
        if (/^#[0-9a-f]{6}$/i.test(text)) onChange(text.toLowerCase());
      }}
      className={`${className} font-mono uppercase ${focused && !valid ? '!border-red-500/70' : ''}`}
    />
  );
}
