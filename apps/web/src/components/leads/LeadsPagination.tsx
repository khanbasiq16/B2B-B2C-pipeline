"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

const PAGE_SIZES = [20, 50, 100];

/** Windowed page numbers with gaps, so 500 pages never blow out the footer. */
function pageNumbers(current: number, totalPages: number): (number | "gap")[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);

  const pages = new Set<number>([1, totalPages, current]);
  if (current - 1 > 1) pages.add(current - 1);
  if (current + 1 < totalPages) pages.add(current + 1);

  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push("gap");
    out.push(sorted[i]);
  }
  return out;
}

export function LeadsPagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-line px-4 py-3">
      <p className="tabular text-sm text-ink-muted">
        Showing {from}–{to} of {total} leads
      </p>

      <label className="flex items-center gap-2 text-sm text-ink-muted">
        Rows per page
        <select
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="h-7 cursor-pointer rounded-md border border-line bg-surface-raised pl-2 pr-6 text-sm text-ink transition-colors hover:border-line-strong focus:border-accent focus:outline-none"
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>

      <span className="flex-1" />

      <div className="flex items-center gap-1">
        <Button size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft size={13} />
          <span className="hidden sm:inline">Previous</span>
        </Button>

        <div className="hidden items-center gap-0.5 px-1 sm:flex">
          {pageNumbers(page, totalPages).map((p, i) =>
            p === "gap" ? (
              <span key={`gap-${i}`} className="px-1 text-sm text-ink-subtle">
                …
              </span>
            ) : (
              <button
                key={p}
                onClick={() => onPageChange(p)}
                aria-current={p === page ? "page" : undefined}
                className={cn(
                  "tabular h-7 min-w-[28px] rounded-md px-1.5 text-sm font-medium transition-colors",
                  p === page
                    ? "bg-accent-soft text-accent"
                    : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                )}
              >
                {p}
              </button>
            )
          )}
        </div>

        <span className="tabular px-1 text-sm text-ink-muted sm:hidden">
          {page} / {totalPages}
        </span>

        <Button size="sm" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
          <span className="hidden sm:inline">Next</span>
          <ChevronRight size={13} />
        </Button>
      </div>
    </div>
  );
}
