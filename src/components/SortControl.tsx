import { ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import { ThemedSelect } from './ThemedSelect';
import {
  DEFAULT_SORT_DIR,
  SORT_FIELD_LABELS,
  sortDirLabel,
  type SearchSortField,
  type SortState,
} from '../utils/sorting';

/** Sort field dropdown + ascending/descending toggle. */
export function SortControl<F extends SearchSortField>({
  fields,
  value,
  onChange,
  menuZIndex,
  className = '',
}: {
  fields: F[];
  value: SortState<F>;
  onChange: (next: SortState<F>) => void;
  menuZIndex?: number;
  className?: string;
}) {
  const hasDir = value.field !== 'relevance';
  const label = sortDirLabel(value.field, value.dir);
  return (
    <div className={`flex items-stretch gap-1.5 ${className}`}>
      <ThemedSelect
        value={value.field}
        // Picking a field starts in its natural direction (A–Z, newest, largest...).
        onChange={(field) => onChange({ field, dir: DEFAULT_SORT_DIR[field] })}
        options={fields.map((f) => ({ value: f, label: SORT_FIELD_LABELS[f] }))}
        className="w-auto"
        buttonClassName="w-auto min-w-[9.5rem]"
        menuZIndex={menuZIndex}
      />
      {hasDir && (
        <button
          type="button"
          onClick={() => onChange({ ...value, dir: value.dir === 'asc' ? 'desc' : 'asc' })}
          title={`${label} (click to reverse)`}
          aria-label={`Sort direction: ${label}`}
          className="flex items-center gap-1.5 bg-[#242424] border border-gray-600 hover:border-gray-400 rounded px-2.5 text-sm font-semibold text-white transition"
        >
          {value.dir === 'asc' ? <ArrowUpNarrowWide className="w-4 h-4" /> : <ArrowDownWideNarrow className="w-4 h-4" />}
          <span className="hidden sm:inline text-xs text-gray-300">{label}</span>
        </button>
      )}
    </div>
  );
}
