export type ColumnId =
  | "company"
  | "contact"
  | "location"
  | "rating"
  | "opportunity"
  | "qualification"
  | "emailStatus";

export interface ColumnDef {
  id: ColumnId;
  label: string;
  /**
   * Narrowest table width (px) at which this column is worth showing. Applied
   * in JS rather than CSS so the <colgroup> only ever describes columns that
   * are actually rendered — otherwise hidden columns still eat their share of
   * the width and squeeze the visible ones.
   */
  minTableWidth: number;
  /** Relative share of the flexible table width. */
  weight: number;
}

export const COLUMNS: ColumnDef[] = [
  { id: "company", label: "Company", minTableWidth: 0, weight: 26 },
  { id: "contact", label: "Contact", minTableWidth: 880, weight: 22 },
  { id: "location", label: "Location", minTableWidth: 1120, weight: 13 },
  { id: "rating", label: "Rating", minTableWidth: 1010, weight: 10 },
  { id: "opportunity", label: "Opportunity", minTableWidth: 800, weight: 12 },
  { id: "qualification", label: "Qualification", minTableWidth: 640, weight: 13 },
  { id: "emailStatus", label: "Email Status", minTableWidth: 0, weight: 17 },
];

/** Company is the row's identity, so it is never hideable. */
export const TOGGLEABLE_COLUMNS = COLUMNS.filter((c) => c.id !== "company");

export const DEFAULT_VISIBLE_COLUMNS: ColumnId[] = COLUMNS.map((c) => c.id);

/**
 * Columns that are both user-enabled and wide enough to show, with their
 * widths renormalised so they always add up to the full table.
 */
export function resolveColumns(
  enabled: Set<ColumnId>,
  tableWidth: number
): { col: ColumnDef; widthPct: number }[] {
  const shown = COLUMNS.filter((c) => enabled.has(c.id) && tableWidth >= c.minTableWidth);
  const totalWeight = shown.reduce((sum, c) => sum + c.weight, 0) || 1;
  return shown.map((col) => ({ col, widthPct: (col.weight / totalWeight) * 100 }));
}
