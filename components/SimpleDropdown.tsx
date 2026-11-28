"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

export type DropdownOption<T extends string> = {
  value: T;
  label: string;
  /** Second, quieter line under the label — e.g. a mailbox's address under its owner's name. */
  description?: string;
};

/** A search box appears in the list once there are this many options. */
const SEARCH_FROM = 8;

/**
 * Small custom dropdown (button + floating panel) — used where a native
 * <select> doesn't fit the visual language (e.g. Calls page filters).
 * Closes on outside click or Escape. The button keeps a fixed maximum width (long names are
 * cut with an ellipsis and shown in full on hover), and the list scrolls with a search box once
 * it gets long, so it stays tidy however many options there are.
 */
export function SimpleDropdown<T extends string>({
  label,
  value,
  options,
  onChange,
  align = "left",
}: {
  label: string;
  value: T;
  options: DropdownOption<T>[];
  onChange: (v: T) => void;
  /** Which edge of the button the list lines up with — "right" where the button sits at the right edge of a panel. */
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);
  const searchable = options.length >= SEARCH_FROM;
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? options.filter((o) => `${o.label} ${o.description ?? ""}`.toLowerCase().includes(needle))
    : options;

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    setQuery("");
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current ? `${current.label}${current.description ? ` (${current.description})` : ""}` : undefined}
        className="flex max-w-[16rem] items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-offset)]"
      >
        <span className="shrink-0 text-[var(--color-text-muted)]">{label}:</span>
        <span className="min-w-0 flex-1 truncate text-left">{current?.label ?? "—"}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className={`absolute ${align === "right" ? "right-0" : "left-0"} top-full z-20 mt-1 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg`}>
          {searchable && (
            <div className="relative border-b border-[var(--color-border)] p-2">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-copper)]" strokeWidth={2} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                aria-label={`Search ${label.toLowerCase()}`}
                className="h-8 w-full rounded-lg pl-8 pr-2 text-[12.5px] outline-none search-field"
              />
            </div>
          )}
          <div role="listbox" className="max-h-72 overflow-y-auto py-1">
            {shown.length === 0 ? (
              <p className="px-3 py-3 text-center text-[12.5px] text-[var(--color-text-faint)]">No matches</p>
            ) : (
              shown.map((opt) => {
                const selected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    title={opt.description ? `${opt.label} (${opt.description})` : opt.label}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left transition-colors ${
                      selected
                        ? "bg-[var(--color-surface-offset)] text-[var(--color-text)]"
                        : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-offset)] hover:text-[var(--color-text)]"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[13px] ${selected ? "font-semibold" : "font-medium"}`}>{opt.label}</span>
                      {opt.description && (
                        <span className="block truncate text-[11.5px] text-[var(--color-text-faint)]">{opt.description}</span>
                      )}
                    </span>
                    {selected && <Check className="h-4 w-4 shrink-0 text-[var(--color-copper)]" strokeWidth={2.25} />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
