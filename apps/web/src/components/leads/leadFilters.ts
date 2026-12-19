export interface LeadFilters {
  search: string;
  qualificationStatus: string;
  emailStatus: string;
  minOpportunityScore: string;
  location: string;
  hasEmail: string;
  minRating: string;
}

export const EMPTY_FILTERS: LeadFilters = {
  search: "",
  qualificationStatus: "",
  emailStatus: "",
  minOpportunityScore: "",
  location: "",
  hasEmail: "",
  minRating: "",
};

// Values mirror the DB enums in packages/shared/src/enums.ts exactly.
export const QUALIFICATION_OPTIONS = [
  { value: "PENDING", label: "Pending" },
  { value: "ANALYZING", label: "Analyzing" },
  { value: "QUALIFIED", label: "Qualified" },
  { value: "DISQUALIFIED", label: "Disqualified" },
  { value: "FAILED", label: "Failed" },
];

export const EMAIL_STATUS_OPTIONS = [
  { value: "NOT_READY", label: "No Email" },
  { value: "READY", label: "Ready" },
  { value: "QUEUED", label: "Queued" },
  { value: "SENDING", label: "Sending" },
  { value: "SENT", label: "Sent" },
  { value: "FAILED", label: "Failed" },
  { value: "REPLIED", label: "Replied" },
  { value: "UNSUBSCRIBED", label: "Unsubscribed" },
];

export const SCORE_OPTIONS = [3, 5, 7, 9].map((n) => ({ value: String(n), label: `Score ${n}+` }));

export const RATING_OPTIONS = [3, 3.5, 4, 4.5].map((n) => ({
  value: String(n),
  label: `${n.toFixed(1)}★ & up`,
}));

export const EMAIL_AVAILABILITY_OPTIONS = [
  { value: "true", label: "Has email" },
  { value: "false", label: "No email" },
];

export interface ActiveChip {
  key: keyof LeadFilters;
  label: string;
}

function optionLabel(options: { value: string; label: string }[], value: string) {
  return options.find((o) => o.value === value)?.label ?? value;
}

export function activeChips(filters: LeadFilters): ActiveChip[] {
  const chips: ActiveChip[] = [];
  if (filters.search) chips.push({ key: "search", label: `"${filters.search}"` });
  if (filters.qualificationStatus)
    chips.push({
      key: "qualificationStatus",
      label: optionLabel(QUALIFICATION_OPTIONS, filters.qualificationStatus),
    });
  if (filters.emailStatus)
    chips.push({
      key: "emailStatus",
      label: `Email: ${optionLabel(EMAIL_STATUS_OPTIONS, filters.emailStatus)}`,
    });
  if (filters.minOpportunityScore)
    chips.push({ key: "minOpportunityScore", label: `Score ${filters.minOpportunityScore}+` });
  if (filters.minRating) chips.push({ key: "minRating", label: `${filters.minRating}★ & up` });
  if (filters.hasEmail)
    chips.push({ key: "hasEmail", label: optionLabel(EMAIL_AVAILABILITY_OPTIONS, filters.hasEmail) });
  if (filters.location) chips.push({ key: "location", label: filters.location });
  return chips;
}

export function hasActiveFilters(filters: LeadFilters): boolean {
  return activeChips(filters).length > 0;
}

/** Builds the querystring for both the scoped and global lead endpoints. */
export function buildLeadQuery(filters: LeadFilters, page: number, pageSize: number): string {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filters.search) qs.set("search", filters.search);
  if (filters.qualificationStatus) qs.set("qualificationStatus", filters.qualificationStatus);
  if (filters.emailStatus) qs.set("emailStatus", filters.emailStatus);
  if (filters.minRating) qs.set("minRating", filters.minRating);
  if (filters.hasEmail) qs.set("hasEmail", filters.hasEmail);
  if (filters.minOpportunityScore) qs.set("minOpportunityScore", filters.minOpportunityScore);
  if (filters.location) qs.set("location", filters.location);
  return qs.toString();
}
