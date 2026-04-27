import { useEffect, useRef, useState } from "react";

export interface SelectOption {
  value: string;
  label: string;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function SelectField({ value, options, onChange, placeholder, disabled, className }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find(o => o.value === value);
  const label    = selected?.label ?? placeholder ?? value;

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  function handleSelect(val: string) {
    onChange(val);
    setOpen(false);
  }

  return (
    <div
      ref={rootRef}
      className={`sf-root${className ? ` ${className}` : ""}${disabled ? " sf-root--disabled" : ""}`}
    >
      <button
        type="button"
        className={`sf-trigger${open ? " sf-trigger--open" : ""}`}
        onClick={() => !disabled && setOpen(v => !v)}
        disabled={disabled}
      >
        <span className="sf-trigger-label">{label}</span>
        <svg className="sf-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2 4.5L6 8.5L10 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </button>

      {open && (
        <div className="sf-dropdown">
          {options.map(opt => (
            <button
              key={opt.value}
              type="button"
              className={`sf-option${opt.value === value ? " sf-option--selected" : ""}`}
              onClick={() => handleSelect(opt.value)}
            >
              {opt.label}
              {opt.value === value && (
                <svg className="sf-check" width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path d="M2 6L5 9L10 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
