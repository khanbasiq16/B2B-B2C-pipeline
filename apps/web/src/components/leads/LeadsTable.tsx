"use client";

import { ExternalLink } from "lucide-react";
import { CopyButton } from "@/components/ui/CopyButton";
import { cn } from "@/lib/cn";
import { formatLocation } from "@/lib/format";
import type { LeadActionId } from "@/lib/leadActions";
import { CompanyAvatar } from "./CompanyAvatar";
import { resolveColumns, type ColumnId } from "./columns";
import { LeadRowActions } from "./LeadRowActions";
import { EmailStatusCell, OpportunityCell, QualificationCell, RatingCell } from "./LeadStatusCells";
import type { DrawerTab } from "./LeadDrawer";
import type { Lead } from "@/types";

export function LeadsTable({
  leads,
  visibleColumns,
  tableWidth,
  selectedIds,
  pendingActions,
  onToggleRow,
  onToggleAll,
  onOpen,
  onAction,
}: {
  leads: Lead[];
  visibleColumns: Set<ColumnId>;
  /** Measured width of the table's container, drives responsive columns. */
  tableWidth: number;
  selectedIds: Set<string>;
  pendingActions: Record<string, LeadActionId>;
  onToggleRow: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (lead: Lead, tab?: DrawerTab) => void;
  onAction: (lead: Lead, action: LeadActionId) => void;
}) {
  const cols = resolveColumns(visibleColumns, tableWidth);
  const allSelected = leads.length > 0 && leads.every((l) => selectedIds.has(l.id));
  const someSelected = leads.some((l) => selectedIds.has(l.id));

  return (
    <table className="w-full table-fixed border-collapse">
      <colgroup>
        <col className="w-11" />
        {cols.map(({ col, widthPct }) => (
          <col key={col.id} style={{ width: `${widthPct}%` }} />
        ))}
        <col className="w-[150px]" />
      </colgroup>

      <thead>
        <tr className="border-b border-line">
          <th className="bg-surface px-4 py-2.5">
            <input
              type="checkbox"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected && !allSelected;
              }}
              onChange={(e) => onToggleAll(e.target.checked)}
              aria-label="Select all leads on this page"
              className="h-3.5 w-3.5 cursor-pointer accent-accent"
            />
          </th>
          {cols.map(({ col }) => (
            <th
              key={col.id}
              className="bg-surface px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-ink-subtle"
            >
              {col.label}
            </th>
          ))}
          <th className="bg-surface px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wider text-ink-subtle">
            Action
          </th>
        </tr>
      </thead>

      <tbody>
        {leads.map((lead) => {
          const selected = selectedIds.has(lead.id);
          return (
            <tr
              key={lead.id}
              onClick={() => onOpen(lead)}
              className={cn(
                "group h-[68px] cursor-pointer border-b border-line transition-colors last:border-b-0",
                selected ? "bg-accent-soft" : "hover:bg-surface-hover"
              )}
            >
              <td className="px-4" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => onToggleRow(lead.id)}
                  aria-label={`Select ${lead.companyName}`}
                  className="h-3.5 w-3.5 cursor-pointer accent-accent"
                />
              </td>

              {cols.map(({ col }) => (
                <td key={col.id} className="overflow-hidden px-3">
                  <Cell col={col.id} lead={lead} onOpen={onOpen} />
                </td>
              ))}

              <td className="px-4">
                <LeadRowActions
                  lead={lead}
                  pendingAction={pendingActions[lead.id] ?? null}
                  onAction={onAction}
                  onOpen={onOpen}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Cell({
  col,
  lead,
  onOpen,
}: {
  col: ColumnId;
  lead: Lead;
  onOpen: (lead: Lead, tab?: DrawerTab) => void;
}) {
  switch (col) {
    case "company":
      return (
        <div className="flex min-w-0 items-center gap-2.5">
          <CompanyAvatar name={lead.companyName} />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink transition-colors group-hover:text-accent">
              {lead.companyName}
            </p>
            {lead.domain ? (
              <a
                href={lead.website ?? `https://${lead.domain}`}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="mt-0.5 inline-flex max-w-full items-center gap-1 text-sm text-ink-subtle transition-colors hover:text-accent"
              >
                <span className="truncate">{lead.domain}</span>
                <ExternalLink size={9} className="shrink-0" />
              </a>
            ) : (
              <p className="mt-0.5 text-sm text-ink-subtle">No website</p>
            )}
          </div>
        </div>
      );

    case "contact":
      return (
        <div className="min-w-0">
          {lead.email ? (
            <div className="flex min-w-0 items-center gap-1">
              <span className="truncate text-base text-ink">{lead.email}</span>
              <span onClick={(e) => e.stopPropagation()} className="opacity-0 transition-opacity group-hover:opacity-100">
                <CopyButton value={lead.email} label="Copy email" />
              </span>
            </div>
          ) : (
            <span className="text-base text-ink-subtle">No email found</span>
          )}
          {lead.phone ? (
            <div className="mt-0.5 flex min-w-0 items-center gap-1">
              <span className="truncate text-sm text-ink-muted">{lead.phone}</span>
              <span onClick={(e) => e.stopPropagation()} className="opacity-0 transition-opacity group-hover:opacity-100">
                <CopyButton value={lead.phone} label="Copy phone" />
              </span>
            </div>
          ) : null}
        </div>
      );

    case "location": {
      const location = formatLocation(lead);
      return location ? (
        <span className="block truncate text-base text-ink-muted">{location}</span>
      ) : (
        <span className="text-ink-subtle">—</span>
      );
    }

    case "rating":
      return <RatingCell lead={lead} />;

    case "opportunity":
      return <OpportunityCell score={lead.websiteOpportunityScore} />;

    case "qualification":
      return <QualificationCell lead={lead} />;

    case "emailStatus":
      return <EmailStatusCell lead={lead} onViewError={(l) => onOpen(l, "email")} />;
  }
}
