"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Circle,
  ExternalLink,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Send,
  Star,
  X,
} from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { CompanyAvatar } from "./CompanyAvatar";
import { LeadEvidencePanel } from "./LeadEvidencePanel";
import { leadErrorText } from "./LeadStatusCells";
import { FAILURE_STAGE_LABEL, isAIFailure } from "@/components/ai/aiStatus";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime, formatLocation, formatTime } from "@/lib/format";
import { ACTION_PENDING_LABEL, type LeadActionId } from "@/lib/leadActions";
import { emailDisplayStatus, eventTone, leadDisplayStatus } from "@/lib/leadStatus";
import type { Lead, LeadEvent } from "@/types";

export type DrawerTab = "overview" | "email" | "activity" | "discovery";

const TABS: { id: DrawerTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "email", label: "Email" },
  { id: "activity", label: "Activity" },
  { id: "discovery", label: "Discovery" },
];

export function LeadDrawer({
  lead,
  initialTab = "overview",
  pendingAction,
  onAction,
  onClose,
}: {
  lead: Lead | null;
  initialTab?: DrawerTab;
  pendingAction: LeadActionId | null;
  onAction: (lead: Lead, action: LeadActionId) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<DrawerTab>(initialTab);

  useEffect(() => {
    if (lead) setTab(initialTab);
  }, [lead?.id, initialTab]);

  const status = lead ? leadDisplayStatus(lead) : null;

  return (
    <Dialog.Root open={Boolean(lead)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60 animate-fade-in" />
        <Dialog.Content
          className={cn(
            "fixed right-0 top-0 z-50 flex h-full w-full max-w-[540px] flex-col",
            "border-l border-line bg-surface shadow-overlay animate-slide-in-right focus:outline-none"
          )}
        >
          {lead && status && (
            <>
              <div className="shrink-0 border-b border-line px-5 pt-5">
                <div className="flex items-start gap-3">
                  <CompanyAvatar name={lead.companyName} />
                  <div className="min-w-0 flex-1">
                    <Dialog.Title className="truncate text-lg font-semibold text-ink">
                      {lead.companyName}
                    </Dialog.Title>
                    {lead.domain ? (
                      <a
                        href={lead.website ?? `https://${lead.domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-0.5 inline-flex items-center gap-1 text-base text-ink-muted transition-colors hover:text-accent"
                      >
                        {lead.domain}
                        <ExternalLink size={11} />
                      </a>
                    ) : (
                      <p className="mt-0.5 text-base text-ink-subtle">No website</p>
                    )}
                  </div>
                  <Badge tone={status.tone} dot>
                    {status.label}
                  </Badge>
                  <Dialog.Close
                    className="-mr-1 rounded-md p-1.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                    aria-label="Close"
                  >
                    <X size={16} />
                  </Dialog.Close>
                </div>

                <div className="mt-4 flex gap-1">
                  {TABS.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setTab(t.id)}
                      className={cn(
                        "-mb-px border-b-2 px-3 py-2 text-base font-medium transition-colors",
                        tab === t.id
                          ? "border-accent text-ink"
                          : "border-transparent text-ink-muted hover:text-ink"
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-5">
                {tab === "overview" && <OverviewTab lead={lead} />}
                {tab === "email" && (
                  <EmailTab lead={lead} pendingAction={pendingAction} onAction={onAction} />
                )}
                {tab === "activity" && <ActivityTab lead={lead} />}
                {tab === "discovery" && <LeadEvidencePanel leadId={lead.id} />}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ------------------------------------------------------------------ */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6 last:mb-0">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-subtle">{title}</h3>
      <div className="overflow-hidden rounded-lg border border-line bg-surface-raised">{children}</div>
    </section>
  );
}

function Row({
  icon,
  label,
  value,
  action,
}: {
  icon?: React.ReactNode;
  label: string;
  value: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
      {icon && <span className="shrink-0 text-ink-subtle">{icon}</span>}
      <span className="w-[104px] shrink-0 text-base text-ink-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-base text-ink">{value}</span>
      {action}
    </div>
  );
}

const NONE = <span className="text-ink-subtle">Not available</span>;

function OverviewTab({ lead }: { lead: Lead }) {
  const location = formatLocation(lead);

  return (
    <>
      <Section title="Contact Information">
        <Row
          icon={<Mail size={13} />}
          label="Email"
          value={lead.email ?? <span className="text-ink-subtle">No email found</span>}
          action={lead.email ? <CopyButton value={lead.email} label="Copy email" /> : undefined}
        />
        <Row
          icon={<Phone size={13} />}
          label="Phone"
          value={lead.phone ?? NONE}
          action={lead.phone ? <CopyButton value={lead.phone} label="Copy phone" /> : undefined}
        />
        {lead.contactName && <Row label="Contact" value={lead.contactName} />}
        <Row icon={<MapPin size={13} />} label="Location" value={location || NONE} />
        <Row
          icon={<ExternalLink size={13} />}
          label="Website"
          value={
            lead.website ? (
              <a
                href={lead.website}
                target="_blank"
                rel="noreferrer"
                className="text-accent transition-colors hover:text-accent-hover"
              >
                {lead.domain ?? lead.website}
              </a>
            ) : (
              NONE
            )
          }
          action={
            lead.website ? (
              <a
                href={lead.website}
                target="_blank"
                rel="noreferrer"
                aria-label="Open website"
                className="shrink-0 rounded p-1 text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <ExternalLink size={12} />
              </a>
            ) : undefined
          }
        />
        {lead.address && <Row label="Address" value={lead.address} />}
      </Section>

      <Section title="Business Quality">
        <Row
          label="Rating"
          value={
            lead.rating != null ? (
              <span className="tabular flex items-center gap-1.5">
                <Star size={12} className="fill-warning text-warning" />
                {lead.rating.toFixed(1)}
              </span>
            ) : (
              NONE
            )
          }
        />
        <Row
          label="Reviews"
          value={lead.reviewCount != null ? <span className="tabular">{lead.reviewCount}</span> : NONE}
        />
        <Row
          label="Opportunity"
          value={
            lead.websiteOpportunityScore != null ? (
              <span className="tabular">{lead.websiteOpportunityScore} / 10</span>
            ) : (
              NONE
            )
          }
        />
        <Row label="Qualification" value={leadDisplayStatus(lead).label} />
        {lead.category && <Row label="Category" value={lead.category} />}
      </Section>

      {lead.websiteIssues && lead.websiteIssues.length > 0 && (
        <Section title="Website Issues">
          <ul className="space-y-2 px-3.5 py-3">
            {lead.websiteIssues.map((issue, i) => (
              <li key={i} className="flex gap-2 text-base text-ink-muted">
                <Circle size={5} className="mt-1.5 shrink-0 fill-ink-subtle text-ink-subtle" />
                {issue}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */

function EmailTab({
  lead,
  pendingAction,
  onAction,
}: {
  lead: Lead;
  pendingAction: LeadActionId | null;
  onAction: (lead: Lead, action: LeadActionId) => void;
}) {
  const error = leadErrorText(lead);
  const status = emailDisplayStatus(lead);
  const hasEmail = Boolean(lead.emailSubject || lead.emailBody);
  const plainText = lead.emailPlainTextBody || lead.emailBody || "";
  const metadata = lead.generationMetadata as
    | {
        observations?: unknown;
        reasoningTags?: unknown;
        confidence?: unknown;
        greetingUsed?: unknown;
        recipientNameUsed?: unknown;
        recipientCompanyUsed?: unknown;
        promptVersion?: unknown;
        generationSource?: unknown;
        validationWarnings?: unknown;
      }
    | null;
  const observations = Array.isArray(metadata?.observations)
    ? metadata.observations.filter((value): value is string => typeof value === "string")
    : [];
  const tags = Array.isArray(metadata?.reasoningTags)
    ? metadata.reasoningTags.filter((value): value is string => typeof value === "string")
    : [];
  const greetingUsed = typeof metadata?.greetingUsed === "string" ? metadata.greetingUsed : null;
  const recipientUsed =
    typeof metadata?.recipientNameUsed === "string"
      ? metadata.recipientNameUsed
      : typeof metadata?.recipientCompanyUsed === "string"
        ? metadata.recipientCompanyUsed
        : null;
  const promptVersion = typeof metadata?.promptVersion === "string" ? metadata.promptVersion : null;
  const validationWarnings = Array.isArray(metadata?.validationWarnings)
    ? metadata.validationWarnings.filter((value): value is string => typeof value === "string")
    : [];

  if (!hasEmail && lead.emailStatus === "NOT_READY") {
    return (
      <div className="rounded-lg border border-line bg-surface-raised px-5 py-10 text-center">
        <Mail size={20} className="mx-auto mb-3 text-ink-subtle" />
        <p className="text-md font-medium text-ink">No email generated yet</p>
        <p className="mx-auto mt-1.5 max-w-xs text-base leading-relaxed text-ink-muted">
          {lead.email
            ? "This lead has an address but no message has been written for it yet."
            : "No email address was discovered for this lead, so no message can be generated."}
        </p>
        {lead.email && (
          <Button
            variant="primary"
            className="mt-5"
            disabled={pendingAction !== null}
            onClick={() => onAction(lead, "generate-email")}
          >
            {pendingAction === "generate-email" ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                {ACTION_PENDING_LABEL["generate-email"]}
              </>
            ) : (
              "Generate Email"
            )}
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      <div
        className={cn(
          "mb-5 flex items-start gap-3 rounded-lg border px-4 py-3",
          lead.emailStatus === "FAILED"
            ? "border-danger-border bg-danger-soft"
            : lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED"
              ? "border-success-border bg-success-soft"
              : "border-line bg-surface-raised"
        )}
      >
        <span className="mt-0.5 shrink-0">
          {lead.emailStatus === "FAILED" ? (
            <AlertTriangle size={15} className="text-danger" />
          ) : lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED" ? (
            <Check size={15} className="text-success" />
          ) : (
            <Mail size={15} className="text-ink-muted" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              "text-md font-semibold",
              lead.emailStatus === "FAILED"
                ? "text-danger"
                : lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED"
                  ? "text-success"
                  : "text-ink"
            )}
          >
            {lead.emailStatus === "FAILED"
              ? (FAILURE_STAGE_LABEL[lead.failureStage ?? ""] ?? "Delivery Failed")
              : lead.emailStatus === "SENT"
                ? "Email Sent"
                : lead.emailStatus === "REPLIED"
                  ? "Replied"
                  : `Email ${status.label}`}
          </p>
          {lead.emailStatus === "SENT" && lead.emailSentAt && (
            <p className="mt-0.5 text-base text-ink-muted">Sent {formatDateTime(lead.emailSentAt)}</p>
          )}
          {lead.emailStatus === "FAILED" && (
            <>
              <p className="mt-1 break-words text-base leading-relaxed text-ink-muted">
                {error ?? "No error detail was recorded for this send."}
              </p>
              <dl className="mt-2 space-y-1">
                {lead.emailErrorCode && (
                  <div className="flex gap-2 text-sm">
                    <dt className="text-ink-subtle">Code</dt>
                    <dd className="font-mono text-ink-muted">{lead.emailErrorCode}</dd>
                  </div>
                )}
                {lead.emailFailedAt && (
                  <div className="flex gap-2 text-sm">
                    <dt className="text-ink-subtle">Failed at</dt>
                    <dd className="text-ink-muted">{formatDateTime(lead.emailFailedAt)}</dd>
                  </div>
                )}
                {lead.retryCount > 0 && (
                  <div className="flex gap-2 text-sm">
                    <dt className="text-ink-subtle">Retries</dt>
                    <dd className="text-ink-muted">{lead.retryCount}</dd>
                  </div>
                )}
                {isAIFailure(lead.failureStage) && (
                  <div className="pt-1.5">
                    <a
                      href="/settings/ai"
                      className="inline-flex items-center gap-1 text-sm font-medium text-accent transition-colors hover:text-accent-hover"
                    >
                      Open AI Settings
                      <ExternalLink size={11} />
                    </a>
                  </div>
                )}
              </dl>
            </>
          )}
        </div>
      </div>

      <Section title="Message">
        <Row
          label="To"
          value={lead.email ?? NONE}
          action={lead.email ? <CopyButton value={lead.email} label="Copy address" /> : undefined}
        />
        <Row
          label="Subject"
          value={lead.emailSubject ?? <span className="text-ink-subtle">Not generated</span>}
          action={lead.emailSubject ? <CopyButton value={lead.emailSubject} label="Copy subject" /> : undefined}
        />
        {plainText ? (
          <div className="border-t border-line">
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-base text-ink-muted">Rendered Email</span>
              <CopyButton value={plainText} label="Copy body" />
            </div>
            {lead.emailHtmlBody ? (
              <div
                className="scroll-thin max-h-80 overflow-auto break-words border-t border-line bg-surface px-5 py-4 text-base leading-relaxed text-ink [&_a]:text-accent [&_a]:underline-offset-2 hover:[&_a]:text-accent-hover"
                dangerouslySetInnerHTML={{ __html: lead.emailHtmlBody }}
              />
            ) : (
              <pre className="scroll-thin max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-line bg-surface px-3.5 py-3 font-sans text-base leading-relaxed text-ink">
                {plainText}
              </pre>
            )}
          </div>
        ) : (
          <Row label="Body" value={<span className="text-ink-subtle">Not generated</span>} />
        )}
      </Section>

      {plainText && (
        <Section title="Plain Text">
          <pre className="scroll-thin max-h-56 overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-sans text-sm leading-relaxed text-ink-muted">
            {plainText}
          </pre>
        </Section>
      )}

      {(lead.pitchType ||
        lead.aiModel ||
        lead.emailGeneratedAt ||
        observations.length > 0 ||
        tags.length > 0 ||
        greetingUsed ||
        promptVersion) && (
        <Section title="Generation Details">
          {greetingUsed && <Row label="Greeting" value={greetingUsed} />}
          {recipientUsed && <Row label="Recipient" value={recipientUsed} />}
          {lead.pitchType && <Row label="Pitch Type" value={lead.pitchType} />}
          {lead.primaryOpportunity && <Row label="Primary" value={lead.primaryOpportunity} />}
          {lead.secondaryOpportunity && <Row label="Secondary" value={lead.secondaryOpportunity} />}
          {lead.emailVariant && <Row label="Variant" value={lead.emailVariant} />}
          {lead.aiModel && <Row label="AI Model" value={lead.aiModel} />}
          {lead.emailGeneratedAt && <Row label="Generated" value={formatDateTime(lead.emailGeneratedAt)} />}
          {promptVersion && <Row label="Prompt Version" value={promptVersion} />}
          <Row
            label="Quality Check"
            value={
              validationWarnings.length > 0 ? (
                <span className="text-warning">Passed with warnings: {validationWarnings.join(", ")}</span>
              ) : (
                <span className="text-success">Passed</span>
              )
            }
          />
          {observations.length > 0 && (
            <div className="border-b border-line px-3.5 py-2.5 last:border-b-0">
              <p className="mb-2 text-base text-ink-muted">Why this pitch</p>
              <ul className="space-y-1.5">
                {observations.map((observation, i) => (
                  <li key={i} className="flex gap-2 text-base text-ink">
                    <Circle size={5} className="mt-1.5 shrink-0 fill-ink-subtle text-ink-subtle" />
                    <span className="break-words">{observation}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3.5 py-2.5">
              {tags.map((tag) => (
                <Badge key={tag} tone="neutral">
                  {tag}
                </Badge>
              ))}
            </div>
          )}
        </Section>
      )}

      {lead.smtpResponse && (
        <Section title="Provider Response">
          <pre className="scroll-thin overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-sm leading-relaxed text-ink-muted">
            {lead.smtpResponse}
          </pre>
        </Section>
      )}

      <div className="flex gap-2">
        {lead.emailStatus === "FAILED" && (
          <Button
            variant="primary"
            disabled={pendingAction !== null}
            onClick={() => onAction(lead, "retry")}
          >
            {pendingAction === "retry" ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                {ACTION_PENDING_LABEL.retry}
              </>
            ) : (
              <>
                <Send size={12} />
                Retry Email
              </>
            )}
          </Button>
        )}
        {lead.emailStatus === "READY" && (
          <Button
            variant="primary"
            disabled={pendingAction !== null}
            onClick={() => onAction(lead, "send-email")}
          >
            {pendingAction === "send-email" ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                {ACTION_PENDING_LABEL["send-email"]}
              </>
            ) : (
              <>
                <Send size={12} />
                Send Email
              </>
            )}
          </Button>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */

interface TimelineStep {
  label: string;
  detail?: string | null;
  at?: string | null;
  state: "done" | "failed" | "pending";
}

/** Strict sequential pipeline milestones derived purely from backend status columns. */
function derivedTimeline(lead: Lead): TimelineStep[] {
  const scrapeDone = lead.scrapeStatus === "SCRAPED";
  const qualDone = scrapeDone && lead.qualificationStatus === "QUALIFIED";
  const discoveryDone = qualDone && lead.emailDiscoveryStatus === "COMPLETED";
  const genDone = discoveryDone && lead.emailGenerationStatus === "COMPLETED";

  const steps: TimelineStep[] = [
    {
      label: "Lead Scraped",
      detail: scrapeDone ? "Completed" : lead.scrapeStatus === "FAILED" ? (lead.lastError ?? "Failed") : "In progress",
      at: scrapeDone ? lead.createdAt : null,
      state: scrapeDone ? "done" : lead.scrapeStatus === "FAILED" ? "failed" : "pending",
    },
  ];

  // Stage 2: Qualification
  if (qualDone) {
    steps.push({
      label: "Qualification",
      detail: lead.websiteOpportunityScore != null ? `Completed · Score ${lead.websiteOpportunityScore}/10` : "Completed",
      state: "done",
    });
  } else if (lead.qualificationStatus === "DISQUALIFIED" || lead.qualificationStatus === "FAILED") {
    steps.push({ label: "Qualification", detail: lead.lastError ?? "Failed", state: "failed" });
  } else if (scrapeDone && lead.qualificationStatus === "ANALYZING") {
    steps.push({ label: "Qualification", detail: "In progress", state: "pending" });
  } else {
    steps.push({ label: "Qualification", detail: "Pending", state: "pending" });
  }

  // Stage 3: Email Discovery
  if (discoveryDone) {
    steps.push({
      label: "Email Discovery",
      detail: lead.email ?? "Completed",
      at: lead.emailDiscoveryCompletedAt,
      state: "done",
    });
  } else if (qualDone && lead.emailDiscoveryStatus === "FAILED") {
    steps.push({ label: "Email Discovery", detail: lead.emailDiscoveryError ?? lead.lastError ?? "Failed", state: "failed" });
  } else if (qualDone && lead.emailDiscoveryStatus === "IN_PROGRESS") {
    steps.push({ label: "Email Discovery", detail: "In progress", state: "pending" });
  } else {
    steps.push({ label: "Email Discovery", detail: "Pending", state: "pending" });
  }

  // Stage 4: AI Email Generation
  if (genDone) {
    steps.push({
      label: "AI Email Generation",
      detail: lead.emailSubject ?? "Completed",
      at: lead.emailGeneratedAt,
      state: "done",
    });
  } else if (discoveryDone && lead.emailGenerationStatus === "FAILED") {
    steps.push({ label: "AI Email Generation", detail: lead.emailGenerationError ?? lead.lastError ?? "Failed", state: "failed" });
  } else if (discoveryDone && lead.emailGenerationStatus === "IN_PROGRESS") {
    steps.push({ label: "AI Email Generation", detail: "In progress", state: "pending" });
  } else {
    steps.push({ label: "AI Email Generation", detail: "Pending", state: "pending" });
  }

  // Stage 5: Delivery
  if (genDone && (lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED")) {
    steps.push({ label: "Delivery", detail: lead.emailStatus === "REPLIED" ? "Replied" : "Completed", at: lead.emailSentAt, state: "done" });
  } else if (genDone && lead.emailStatus === "FAILED") {
    steps.push({ label: "Delivery", detail: leadErrorText(lead), at: lead.emailFailedAt, state: "failed" });
  } else if (genDone && (lead.emailStatus === "SENDING" || lead.emailStatus === "QUEUED")) {
    steps.push({ label: "Delivery", detail: "In progress", state: "pending" });
  } else {
    steps.push({ label: "Delivery", detail: genDone && lead.emailStatus === "READY" ? "Pending (ready to send)" : "Pending", state: "pending" });
  }

  return steps;
}

function ActivityTab({ lead }: { lead: Lead }) {
  const [events, setEvents] = useState<LeadEvent[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setEvents(null);
    setFailed(false);
    apiFetch<{ events: LeadEvent[] }>(`/api/leads/${lead.id}/events`)
      .then((data) => !cancelled && setEvents(data.events))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [lead.id]);

  if (events === null && !failed) {
    return (
      <div className="space-y-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="flex gap-3">
            <Skeleton className="h-5 w-5 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-2.5 w-24" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  // Recorded pipeline events are the richer source; fall back to milestones
  // derived from the lead's own columns for leads processed before events
  // were recorded (or if that request failed).
  const recorded = events ?? [];

  return (
    <>
      <ol className="relative space-y-0">
        {derivedTimeline(lead).map((step, i, all) => (
          <li key={i} className="relative flex gap-3 pb-5 last:pb-0">
            {i < all.length - 1 && (
              <span className="absolute left-[9px] top-5 h-full w-px bg-line" aria-hidden />
            )}
            <span
              className={cn(
                "relative z-10 mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border",
                step.state === "done" && "border-success-border bg-success-soft text-success",
                step.state === "failed" && "border-danger-border bg-danger-soft text-danger",
                step.state === "pending" && "border-line bg-surface-raised text-ink-subtle"
              )}
            >
              {step.state === "done" ? (
                <Check size={10} />
              ) : step.state === "failed" ? (
                <X size={10} />
              ) : (
                <Circle size={5} className="fill-current" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium text-ink">{step.label}</p>
              {step.detail && (
                <p className="mt-0.5 break-words text-base text-ink-muted">{step.detail}</p>
              )}
              {step.at && <p className="mt-0.5 text-sm text-ink-subtle">{formatDateTime(step.at)}</p>}
            </div>
          </li>
        ))}
      </ol>

      {recorded.length > 0 && (
        <section className="mt-6 border-t border-line pt-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-subtle">
            Pipeline log
          </h3>
          <div className="space-y-2">
            {recorded.map((event) => (
              <div key={event.id} className="flex items-start gap-2.5">
                <span className="tabular w-14 shrink-0 pt-0.5 text-sm text-ink-subtle">
                  {formatTime(event.createdAt)}
                </span>
                <Badge tone={eventTone(event.status)}>{event.status}</Badge>
                <span className="min-w-0 flex-1 break-words text-base text-ink-muted">
                  {event.message}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
