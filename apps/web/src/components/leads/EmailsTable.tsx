"use client";

import Link from "next/link";
import { CopyButton } from "@/components/ui/CopyButton";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import type { LeadActionId } from "@/lib/leadActions";
import { CompanyAvatar } from "./CompanyAvatar";
import { LeadRowActions } from "./LeadRowActions";
import { EmailStatusCell } from "./LeadStatusCells";
import type { DrawerTab } from "./LeadDrawer";
import type { Lead } from "@/types";

/**
 * The Email Activity view: one row per email, answering "which email went to
 * which lead, when, and what happened".
 */
export function EmailsTable({
  leads,
  showCampaign,
  tableWidth,
  selectedIds,
  pendingActions,
  onToggleRow,
  onToggleAll,
  onOpen,
  onAction,
}: {
  leads: Lead[];
  showCampaign: boolean;
  tableWidth: number;
  selectedIds: Set<string>;
  pendingActions: Record<string, LeadActionId>;
  onToggleRow: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (lead: Lead, tab?: DrawerTab) => void;
  onAction: (lead: Lead, action: LeadActionId) => void;
}) {
  const wide = tableWidth >= 1040;
  const showSubject = tableWidth >= 820;
  const allSelected = leads.length > 0 && leads.every((l) => selectedIds.has(l.id));
  const someSelected = leads.some((l) => selectedIds.has(l.id));

  return (
    <table className="w-full table-fixed border-collapse">
      <colgroup>
        <col className="w-11" />
        <col className="w-[26%]" />
        {showSubject && <col className="w-[26%]" />}
        <col className="w-[16%]" />
        {wide && <col className="w-[15%]" />}
        {wide && showCampaign && <col className="w-[14%]" />}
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
              aria-label="Select all emails on this page"
              className="h-3.5 w-3.5 cursor-pointer accent-accent"
            />
          </th>
          <Th>Recipient</Th>
          {showSubject && <Th>Subject</Th>}
          <Th>Status</Th>
          {wide && <Th>Sent At</Th>}
          {wide && showCampaign && <Th>Campaign</Th>}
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
              onClick={() => onOpen(lead, "email")}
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
                  aria-label={`Select email to ${lead.companyName}`}
                  className="h-3.5 w-3.5 cursor-pointer accent-accent"
                />
              </td>

              <td className="overflow-hidden px-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <CompanyAvatar name={lead.companyName} size="sm" />
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-md text-ink">
                        {lead.email ?? <span className="text-ink-subtle">No email found</span>}
                      </span>
                      {lead.email && (
                        <span
                          onClick={(e) => e.stopPropagation()}
                          className="opacity-0 transition-opacity group-hover:opacity-100"
                        >
                          <CopyButton value={lead.email} label="Copy email" />
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ink-subtle">{lead.companyName}</p>
                  </div>
                </div>
              </td>

              {showSubject && (
                <td className="overflow-hidden px-3">
                  {lead.emailSubject ? (
                    <span className="line-clamp-2 text-md text-ink-muted">{lead.emailSubject}</span>
                  ) : (
                    <span className="text-md text-ink-subtle">Not generated</span>
                  )}
                </td>
              )}

              <td className="overflow-hidden px-3">
                <EmailStatusCell lead={lead} onViewError={(l) => onOpen(l, "email")} />
              </td>

              {wide && (
                <td className="overflow-hidden px-3">
                  <span className="text-md text-ink-muted">
                    {lead.emailSentAt ? formatDateTime(lead.emailSentAt) : "—"}
                  </span>
                </td>
              )}

              {wide && showCampaign && (
                <td className="overflow-hidden px-3" onClick={(e) => e.stopPropagation()}>
                  {lead.campaignName ? (
                    <Link
                      href={`/campaigns/${lead.campaignId}`}
                      className="block truncate text-md text-accent transition-colors hover:text-accent-hover"
                    >
                      {lead.campaignName}
                    </Link>
                  ) : (
                    <span className="text-ink-subtle">—</span>
                  )}
                </td>
              )}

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

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="bg-surface px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-ink-subtle">
      {children}
    </th>
  );
}
