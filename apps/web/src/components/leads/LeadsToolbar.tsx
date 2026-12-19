"use client";

import { Check, ChevronDown, Columns3, Download, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { cn } from "@/lib/cn";
import {
  activeChips,
  EMAIL_AVAILABILITY_OPTIONS,
  EMAIL_STATUS_OPTIONS,
  QUALIFICATION_OPTIONS,
  RATING_OPTIONS,
  SCORE_OPTIONS,
  type LeadFilters,
} from "./leadFilters";
import type { ColumnId } from "./columns";
import { TOGGLEABLE_COLUMNS } from "./columns";

export function LeadsToolbar({
  filters,
  onFiltersChange,
  visibleColumns,
  onToggleColumn,
  onExport,
  exporting,
  locations,
  searchPlaceholder = "Search leads…",
  showColumns = true,
}: {
  filters: LeadFilters;
  onFiltersChange: (next: LeadFilters) => void;
  visibleColumns: Set<ColumnId>;
  onToggleColumn: (id: ColumnId) => void;
  onExport: () => void;
  exporting: boolean;
  locations: string[];
  searchPlaceholder?: string;
  showColumns?: boolean;
}) {
  const chips = activeChips(filters);

  function set<K extends keyof LeadFilters>(key: K, value: LeadFilters[K]) {
    onFiltersChange({ ...filters, [key]: value });
  }

  function clearAll() {
    onFiltersChange({
      search: "",
      qualificationStatus: "",
      emailStatus: "",
      minOpportunityScore: "",
      location: "",
      hasEmail: "",
      minRating: "",
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-subtle"
          />
          <input
            value={filters.search}
            onChange={(e) => set("search", e.target.value)}
            placeholder={searchPlaceholder}
            className={cn(
              "h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-8 text-base text-ink",
              "transition-colors placeholder:text-ink-subtle hover:border-line-strong focus:border-accent focus:outline-none"
            )}
          />
          {filters.search && (
            <button
              onClick={() => set("search", "")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-subtle transition-colors hover:text-ink"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <FilterSelect
          label="Qualification"
          value={filters.qualificationStatus}
          options={QUALIFICATION_OPTIONS}
          onChange={(v) => set("qualificationStatus", v)}
        />
        <FilterSelect
          label="Email Status"
          value={filters.emailStatus}
          options={EMAIL_STATUS_OPTIONS}
          onChange={(v) => set("emailStatus", v)}
        />
        <FilterSelect
          label="Score"
          value={filters.minOpportunityScore}
          options={SCORE_OPTIONS}
          onChange={(v) => set("minOpportunityScore", v)}
          className="hidden md:inline-flex"
        />
        <FilterSelect
          label="Location"
          value={filters.location}
          options={locations.map((l) => ({ value: l, label: l }))}
          onChange={(v) => set("location", v)}
          className="hidden lg:inline-flex"
          emptyMessage="No locations in the current results"
        />

        <span className="flex-1" />

        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button size="lg" className="h-10">
              <SlidersHorizontal size={13} />
              <span className="hidden sm:inline">Filters</span>
            </Button>
          </DropdownTrigger>
          <DropdownContent className="min-w-[220px]">
            <DropdownLabel>Rating</DropdownLabel>
            <CheckableItem
              label="Any rating"
              checked={!filters.minRating}
              onSelect={() => set("minRating", "")}
            />
            {RATING_OPTIONS.map((o) => (
              <CheckableItem
                key={o.value}
                label={o.label}
                checked={filters.minRating === o.value}
                onSelect={() => set("minRating", o.value)}
              />
            ))}
            <DropdownSeparator />
            <DropdownLabel>Email availability</DropdownLabel>
            <CheckableItem
              label="Any"
              checked={!filters.hasEmail}
              onSelect={() => set("hasEmail", "")}
            />
            {EMAIL_AVAILABILITY_OPTIONS.map((o) => (
              <CheckableItem
                key={o.value}
                label={o.label}
                checked={filters.hasEmail === o.value}
                onSelect={() => set("hasEmail", o.value)}
              />
            ))}
            <DropdownSeparator />
            <DropdownLabel>Score</DropdownLabel>
            <CheckableItem
              label="Any score"
              checked={!filters.minOpportunityScore}
              onSelect={() => set("minOpportunityScore", "")}
            />
            {SCORE_OPTIONS.map((o) => (
              <CheckableItem
                key={o.value}
                label={o.label}
                checked={filters.minOpportunityScore === o.value}
                onSelect={() => set("minOpportunityScore", o.value)}
              />
            ))}
          </DropdownContent>
        </DropdownMenu>

        {showColumns && (
          <DropdownMenu>
            <DropdownTrigger asChild>
              <Button size="lg" className="hidden h-10 sm:inline-flex">
                <Columns3 size={13} />
                <span className="hidden lg:inline">Columns</span>
              </Button>
            </DropdownTrigger>
            <DropdownContent>
              <DropdownLabel>Visible columns</DropdownLabel>
              {TOGGLEABLE_COLUMNS.map((col) => (
                <CheckableItem
                  key={col.id}
                  label={col.label}
                  checked={visibleColumns.has(col.id)}
                  onSelect={() => onToggleColumn(col.id)}
                />
              ))}
            </DropdownContent>
          </DropdownMenu>
        )}

        <Button size="lg" className="h-10" onClick={onExport} disabled={exporting}>
          <Download size={13} />
          <span className="hidden sm:inline">{exporting ? "Exporting…" : "Export"}</span>
        </Button>
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <button
              key={chip.key}
              onClick={() => set(chip.key, "")}
              className={cn(
                "group inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-raised",
                "py-1 pl-2.5 pr-1.5 text-sm text-ink-muted transition-colors hover:border-line-strong hover:text-ink"
              )}
            >
              {chip.label}
              <X size={11} className="text-ink-subtle transition-colors group-hover:text-danger" />
            </button>
          ))}
          <button
            onClick={clearAll}
            className="ml-1 px-1.5 py-1 text-sm font-medium text-accent transition-colors hover:text-accent-hover"
          >
            Clear filters
          </button>
        </div>
      )}
    </div>
  );
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  className,
  emptyMessage,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
  emptyMessage?: string;
}) {
  const selected = options.find((o) => o.value === value);

  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <Button size="lg" className={cn("h-10", value && "border-accent-border text-ink", className)}>
          {selected ? selected.label : label}
          <ChevronDown size={13} className="text-ink-subtle" />
        </Button>
      </DropdownTrigger>
      <DropdownContent align="start">
        <CheckableItem label={`All ${label.toLowerCase()}`} checked={!value} onSelect={() => onChange("")} />
        {options.length === 0 && emptyMessage && (
          <p className="px-2.5 py-2 text-sm text-ink-subtle">{emptyMessage}</p>
        )}
        {options.map((o) => (
          <CheckableItem
            key={o.value}
            label={o.label}
            checked={value === o.value}
            onSelect={() => onChange(o.value)}
          />
        ))}
      </DropdownContent>
    </DropdownMenu>
  );
}

function CheckableItem({
  label,
  checked,
  onSelect,
}: {
  label: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownItem
      onSelect={onSelect}
      icon={
        <span className="flex h-3.5 w-3.5 items-center justify-center">
          {checked && <Check size={12} className="text-accent" />}
        </span>
      }
    >
      {label}
    </DropdownItem>
  );
}
