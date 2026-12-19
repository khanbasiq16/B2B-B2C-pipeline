"use client";

import { useEffect, useRef, useState, useId } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "@/lib/cn";

export interface DropdownOption {
  value: string;
  label: string;
  prefix?: string; // e.g. flag emoji
  group?: string;
}

interface SearchableDropdownProps {
  id?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  options: DropdownOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Show grouped view when options have a `group` field */
  grouped?: boolean;
  className?: string;
  emptyLabel?: string;
}

export function SearchableDropdown({
  id,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  options,
  value,
  onChange,
  disabled,
  className,
  emptyLabel = "No results found",
}: SearchableDropdownProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Where the panel opens and how tall it may be, from the space around the trigger.
  const [placement, setPlacement] = useState<{ up: boolean; maxHeight: number }>({ up: false, maxHeight: 288 });
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const generatedId = useId();
  const dropId = id ?? generatedId;

  const selected = options.find((o) => o.value === value);

  const filtered = query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()))
    : options;

  // Group filtered options by their `group` field
  const groups = filtered.reduce<Record<string, DropdownOption[]>>((acc, o) => {
    const g = o.group ?? "";
    if (!acc[g]) acc[g] = [];
    acc[g].push(o);
    return acc;
  }, {});

  useEffect(() => {
    if (!open || !containerRef.current) return;
    const place = () => {
      const rect = containerRef.current!.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      // Open upward only when there is not enough room below and more room above.
      const up = below < 240 && above > below;
      setPlacement({ up, maxHeight: Math.max(160, Math.min(288, up ? above : below)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      // preventScroll: focusing must not scroll the (overflow-hidden) panel sideways.
      setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 60);
    }
  }, [open]);

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  function select(v: string) {
    onChange(v);
    setOpen(false);
  }

  function clear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange("");
    setOpen(false);
  }

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      {/* Trigger */}
      <button
        id={dropId}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn(
          "flex h-10 w-full items-center gap-2 rounded-md border px-3 text-base transition-colors",
          "bg-surface-raised text-ink",
          "placeholder:text-ink-subtle",
          "disabled:cursor-not-allowed disabled:opacity-50",
          open
            ? "border-accent shadow-[0_0_0_3px_rgba(91,124,250,0.15)]"
            : "border-line hover:border-line-strong",
        )}
      >
        {selected ? (
          <>
            {selected.prefix && (
              <span className="shrink-0 text-base leading-none">{selected.prefix}</span>
            )}
            <span className="min-w-0 flex-1 truncate text-left text-ink">{selected.label}</span>
            <button
              type="button"
              onClick={clear}
              aria-label="Clear selection"
              className="shrink-0 rounded p-0.5 text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <X size={12} />
            </button>
          </>
        ) : (
          <span className="flex-1 truncate text-left text-ink-subtle">{placeholder}</span>
        )}
        <ChevronDown
          size={14}
          className={cn("shrink-0 text-ink-subtle transition-transform duration-150", open && "rotate-180")}
        />
      </button>

      {/* Dropdown panel */}
      {open && (
        <div
          role="listbox"
          style={{ maxHeight: placement.maxHeight }}
          className={cn(
            "absolute left-0 right-0 z-[200] flex flex-col overflow-hidden",
            placement.up ? "bottom-full mb-1.5" : "top-full mt-1.5",
            "rounded-xl border border-line bg-surface shadow-overlay animate-scale-in",
          )}
        >
          {/* Search bar */}
          <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
            <Search size={13} className="shrink-0 text-ink-subtle" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink-subtle"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="shrink-0 text-ink-subtle hover:text-ink"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Options list */}
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-ink-subtle">{emptyLabel}</p>
            ) : (
              Object.entries(groups).map(([group, items]) => (
                <div key={group}>
                  {group && (
                    <p className="sticky top-0 bg-surface px-3 pb-1 pt-2.5 text-2xs font-semibold uppercase tracking-widest text-ink-subtle">
                      {group}
                    </p>
                  )}
                  {items.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={opt.value === value}
                      onClick={() => select(opt.value)}
                      className={cn(
                        "flex w-full items-center gap-2.5 px-3 py-2 text-left text-base transition-colors",
                        opt.value === value
                          ? "bg-accent-soft text-accent"
                          : "text-ink hover:bg-surface-hover",
                      )}
                    >
                      {opt.prefix && (
                        <span className="shrink-0 text-base leading-none">{opt.prefix}</span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      {opt.value === value && (
                        <Check size={13} className="shrink-0 text-accent" />
                      )}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
