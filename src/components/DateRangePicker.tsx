import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ThemedSelect } from './ThemedSelect';
import type { CustomRange } from '../utils/tasteStats';

const MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i),
  label: new Date(2000, i, 1).toLocaleDateString(undefined, { month: 'long' }),
}));
// 1 January 2024 was a Monday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
  new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 2),
);
const NAV = 'p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none transition';

/** Calendar for a range of days: the first click starts it, the second ends it. */
export function DateRangePicker({ value, onChange }: { value: CustomRange | null; onChange: (range: CustomRange) => void }) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [start, setStart] = useState<Date | null>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const [month, setMonth] = useState(() => {
    const d = value?.to ?? today;
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [y, m] = [month.getFullYear(), month.getMonth()];

  // While picking, preview up to the pointer; otherwise show the current range.
  const other = hover ?? start;
  const from = start && other ? (other < start ? other : start) : value?.from;
  const to = start && other ? (other < start ? start : other) : value?.to;

  const pick = (day: Date) => {
    if (!start) setStart(day);
    else onChange(day < start ? { from: day, to: start } : { from: start, to: day });
  };

  const blanks = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => new Date(y, m, i + 1));
  const years = Array.from({ length: today.getFullYear() - 1969 }, (_, i) => String(today.getFullYear() - i));

  return (
    <div className="w-80 rounded-md border border-white/10 bg-[#181818] shadow-2xl shadow-black/60 p-3">
      <div className="flex items-center gap-1.5 mb-3">
        <button type="button" aria-label="Previous month" className={NAV} onClick={() => setMonth(new Date(y, m - 1, 1))}>
          <ChevronLeft className="w-4 h-4" />
        </button>
        <ThemedSelect
          value={String(m)}
          onChange={(v) => setMonth(new Date(y, Number(v), 1))}
          options={MONTH_OPTIONS}
          className="flex-1"
          buttonClassName="w-full py-1"
        />
        <ThemedSelect
          value={String(y)}
          onChange={(v) => setMonth(new Date(Number(v), m, 1))}
          options={years.map((v) => ({ value: v, label: v }))}
          buttonClassName="w-[5.75rem] py-1"
        />
        <button
          type="button"
          aria-label="Next month"
          className={NAV}
          disabled={new Date(y, m + 1, 1) > today}
          onClick={() => setMonth(new Date(y, m + 1, 1))}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs" onMouseLeave={() => setHover(null)}>
        {WEEKDAYS.map((d, i) => (
          <span key={i} className="py-1 text-gray-500">{d}</span>
        ))}
        {days.map((day, i) => {
          const isEnd = day.getTime() === from?.getTime() || day.getTime() === to?.getTime();
          const inside = !!from && !!to && day >= from && day <= to;
          return (
            <button
              key={i}
              type="button"
              disabled={day > today}
              aria-label={day.toLocaleDateString(undefined, { dateStyle: 'long' })}
              aria-pressed={inside}
              onClick={() => pick(day)}
              onMouseEnter={() => setHover(day)}
              style={i === 0 ? { gridColumnStart: blanks + 1 } : undefined}
              className={`h-8 tabular-nums transition-colors disabled:text-gray-700 disabled:pointer-events-none ${
                isEnd
                  ? 'rounded bg-accent text-white font-bold'
                  : inside
                    ? 'bg-white/10 text-white'
                    : `rounded hover:bg-white/10 ${day.getTime() === today.getTime() ? 'text-white font-bold underline underline-offset-4' : 'text-gray-300'}`
              }`}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-gray-500 text-center">{start ? 'Now pick the last day' : 'Pick the first day'}</p>
    </div>
  );
}
