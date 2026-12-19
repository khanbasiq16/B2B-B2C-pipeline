import type { BadgeTone } from "@/components/ui/Badge";
import type { AIModelAvailability, AIModel, PricingTier } from "@/types";

export const PRICING_LABEL: Record<PricingTier, string> = {
  FREE: "Free",
  LOW_COST: "Low cost",
  PAID: "Paid",
  LOCAL: "Local",
  UNKNOWN: "Pricing unknown",
};

export const PRICING_TONE: Record<PricingTier, BadgeTone> = {
  FREE: "success",
  LOW_COST: "accent",
  PAID: "warning",
  LOCAL: "info",
  UNKNOWN: "neutral",
};

export const AVAILABILITY_LABEL: Record<AIModelAvailability, string> = {
  AVAILABLE: "Available",
  NOT_TESTED: "Not tested",
  INVALID_KEY: "Invalid key",
  MODEL_UNAVAILABLE: "Model unavailable",
  BILLING_REQUIRED: "Billing required",
  RATE_LIMITED: "Rate limited",
  OFFLINE: "Offline",
  ERROR: "Error",
};

export const AVAILABILITY_TONE: Record<AIModelAvailability, BadgeTone> = {
  AVAILABLE: "success",
  NOT_TESTED: "neutral",
  INVALID_KEY: "danger",
  MODEL_UNAVAILABLE: "warning",
  BILLING_REQUIRED: "warning",
  RATE_LIMITED: "warning",
  OFFLINE: "danger",
  ERROR: "danger",
};

/** Cost per million tokens, only when the provider actually reported it. */
export function formatCost(model: AIModel): string {
  if (model.pricingTier === "LOCAL") return "No per-token cost";
  if (model.promptCostPerMTok == null || model.completionCostPerMTok == null) {
    return "Not reported";
  }
  if (model.promptCostPerMTok === 0 && model.completionCostPerMTok === 0) return "$0";
  const fmt = (n: number) => (n < 1 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`);
  return `${fmt(model.promptCostPerMTok)} in / ${fmt(model.completionCostPerMTok)} out per 1M`;
}

export type ModelFilter =
  | "ALL"
  | "ENABLED"
  | "FREE"
  | "LOW_COST"
  | "LOCAL"
  | "VISION"
  | "TOOLS"
  | "JSON";

export const MODEL_FILTERS: { id: ModelFilter; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "ENABLED", label: "Enabled" },
  { id: "FREE", label: "No cost" },
  { id: "LOW_COST", label: "Low cost" },
  { id: "LOCAL", label: "Local" },
  { id: "VISION", label: "Vision" },
  { id: "TOOLS", label: "Tool calling" },
  { id: "JSON", label: "JSON" },
];

/**
 * Capability filters match only on what the provider positively reported —
 * an unknown capability is never treated as present.
 */
export function matchesFilter(model: AIModel, filter: ModelFilter): boolean {
  switch (filter) {
    case "ALL": return true;
    case "ENABLED": return model.enabled;
    case "FREE": return model.pricingTier === "FREE";
    case "LOW_COST": return model.pricingTier === "LOW_COST" || model.pricingTier === "FREE";
    case "LOCAL": return model.pricingTier === "LOCAL";
    case "VISION": return model.supportsVision === true;
    case "TOOLS": return model.supportsTools === true;
    case "JSON": return model.supportsJson === true;
  }
}
