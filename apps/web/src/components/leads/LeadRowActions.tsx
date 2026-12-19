"use client";

import {
  Ban,
  Eye,
  Loader2,
  Mail,
  MoreHorizontal,
  RefreshCw,
  Search,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  ACTION_PENDING_LABEL,
  leadActionSpecs,
  primaryAction,
  type LeadActionId,
} from "@/lib/leadActions";
import type { Lead } from "@/types";

const ACTION_ICONS: Record<LeadActionId, React.ReactNode> = {
  analyze: <Search size={13} />,
  "generate-email": <Mail size={13} />,
  "send-email": <Send size={13} />,
  retry: <RefreshCw size={13} />,
  block: <Ban size={13} />,
};

export function LeadRowActions({
  lead,
  pendingAction,
  onAction,
  onOpen,
}: {
  lead: Lead;
  pendingAction: LeadActionId | null;
  onAction: (lead: Lead, action: LeadActionId) => void;
  onOpen: (lead: Lead, tab?: "overview" | "email" | "activity") => void;
}) {
  const primary = primaryAction(lead);
  const specs = leadActionSpecs(lead);
  const busy = pendingAction !== null;

  return (
    <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
      <Button
        size="sm"
        variant={primary.variant}
        disabled={busy}
        onClick={() => {
          if (primary.kind === "action" && primary.actionId) onAction(lead, primary.actionId);
          else onOpen(lead, primary.tab);
        }}
        className="min-w-[76px] justify-center"
      >
        {busy ? (
          <>
            <Loader2 size={12} className="animate-spin" />
            {ACTION_PENDING_LABEL[pendingAction]}
          </>
        ) : (
          primary.label
        )}
      </Button>

      <DropdownMenu>
        <DropdownTrigger asChild>
          <Button size="icon" variant="ghost" aria-label={`Actions for ${lead.companyName}`}>
            <MoreHorizontal size={15} />
          </Button>
        </DropdownTrigger>
        <DropdownContent>
          <DropdownItem icon={<Eye size={13} />} onSelect={() => onOpen(lead)}>
            View Details
          </DropdownItem>
          <DropdownSeparator />
          {specs
            .filter((spec) => spec.id !== "block")
            .map((spec) => (
              <MenuAction
                key={spec.id}
                spec={spec}
                busy={busy}
                onSelect={() => onAction(lead, spec.id)}
              />
            ))}
          <DropdownSeparator />
          <DropdownItem
            icon={ACTION_ICONS.block}
            destructive
            disabled={busy}
            onSelect={() => onAction(lead, "block")}
          >
            Block Lead
          </DropdownItem>
        </DropdownContent>
      </DropdownMenu>
    </div>
  );
}

function MenuAction({
  spec,
  busy,
  onSelect,
}: {
  spec: ReturnType<typeof leadActionSpecs>[number];
  busy: boolean;
  onSelect: () => void;
}) {
  const item = (
    <DropdownItem
      icon={ACTION_ICONS[spec.id]}
      disabled={busy || Boolean(spec.disabledReason)}
      onSelect={onSelect}
    >
      {spec.label}
    </DropdownItem>
  );

  if (!spec.disabledReason) return item;

  // A disabled Radix item swallows pointer events, so the tooltip explaining
  // *why* it is disabled has to wrap it in a still-hoverable span.
  return (
    <Tooltip content={spec.disabledReason} side="left">
      <span className="block">{item}</span>
    </Tooltip>
  );
}
