import { Search, X } from 'lucide-react';

/**
 * The search box above a list: icon, input, and a clear button once there is
 * something to clear. `label` names the input for assistive tech; a
 * placeholder is not a label and vanishes as soon as the user types.
 */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  className = 'flex-1 min-w-[200px]',
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  /** Sizing of the box within its row. */
  className?: string;
}) {
  return (
    <div
      className={`search-field flex items-center gap-2 border hairline-strong px-3 py-1.5 ${className}`}
      style={{ background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)' }}
    >
      <Search size={12} aria-hidden style={{ color: 'var(--text-mute)' }} />
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-transparent text-[13px] placeholder:opacity-50 [&::-webkit-search-cancel-button]:hidden"
        style={{ outline: 'none' }}
      />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label="Clear search" title="Clear search" style={{ color: 'var(--text-mute)' }}>
          <X size={12} />
        </button>
      )}
    </div>
  );
}
