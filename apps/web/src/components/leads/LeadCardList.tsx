"use client";

import { MapPin, Star } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatLocation } from "@/lib/format";
import type { LeadActionId } from "@/lib/leadActions";
import { CompanyAvatar } from "./CompanyAvatar";
import { LeadRowActions } from "./LeadRowActions";
import { EmailStatusCell, QualificationCell } from "./LeadStatusCells";
import type { DrawerTab } from "./LeadDrawer";
import type { Lead } from "@/types";

/**
 * Mobile presentation. The desktop table is never squeezed onto small
 * screens — each lead becomes a self-contained card instead.
 */
export function LeadCardList({
  leads,
  selectedIds,
  pendingActions,
  onToggleRow,
  onOpen,
  onAction,
}: {
  leads: Lead[];
  selectedIds: Set<string>;
  pendingActions: Record<string, LeadActionId>;
  onToggleRow: (id: string) => void;
  onOpen: (lead: Lead, tab?: DrawerTab) => void;
  onAction: (lead: Lead, action: LeadActionId) => void;
}) {
  return (
    <ul className="divide-y divide-line">
      {leads.map((lead) => {
        const selected = selectedIds.has(lead.id);
        const location = formatLocation(lead);

        return (
          <li
            key={lead.id}
            onClick={() => onOpen(lead)}
            className={cn("cursor-pointer px-4 py-4 transition-colors", selected ? "bg-accent-soft" : "active:bg-surface-hover")}
          >
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={selected}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggleRow(lead.id)}
                aria-label={`Select ${lead.companyName}`}
                className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent"
              />
              <CompanyAvatar name={lead.companyName} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink">{lead.companyName}</p>
                <p className="mt-0.5 truncate text-sm text-ink-subtle">
                  {lead.email ?? lead.domain ?? "No email found"}
                </p>
              </div>
              <QualificationCell lead={lead} />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 pl-[30px] text-sm text-ink-muted">
              {location && (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={11} className="text-ink-subtle" />
                  {location}
                </span>
              )}
              {lead.rating != null && (
                <span className="tabular inline-flex items-center gap-1">
                  <Star size={11} className="fill-warning text-warning" />
                  {lead.rating.toFixed(1)}
                </span>
              )}
              {lead.websiteOpportunityScore != null && (
                <span className="tabular">Score {lead.websiteOpportunityScore}/10</span>
              )}
            </div>

            <div className="mt-3 pl-[30px]">
              <p className="mb-1 text-xs uppercase tracking-wide text-ink-subtle">Email</p>
              <div className="min-w-0">
                <EmailStatusCell lead={lead} onViewError={(l) => onOpen(l, "email")} />
              </div>
              <div className="mt-3 flex justify-end">
                <LeadRowActions
                  lead={lead}
                  pendingAction={pendingActions[lead.id] ?? null}
                  onAction={onAction}
                  onOpen={onOpen}
                />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
