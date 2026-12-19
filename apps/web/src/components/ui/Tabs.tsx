"use client";

import * as RadixTabs from "@radix-ui/react-tabs";
import { cn } from "@/lib/cn";

export function Tabs({
  value,
  onValueChange,
  className,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <RadixTabs.Root value={value} onValueChange={onValueChange} className={className}>
      {children}
    </RadixTabs.Root>
  );
}

export function TabsList({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <RadixTabs.List
      className={cn("scrollbar-none flex gap-1 overflow-x-auto border-b border-line", className)}
    >
      {children}
    </RadixTabs.List>
  );
}

export function TabsTrigger({
  value,
  count,
  children,
}: {
  value: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <RadixTabs.Trigger
      value={value}
      className={cn(
        "-mb-px flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 py-2.5",
        "text-base font-medium text-ink-muted transition-colors",
        "hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink"
      )}
    >
      {children}
      {count !== undefined && (
        <span className="tabular rounded bg-surface-hover px-1.5 py-0.5 text-xs text-ink-muted">{count}</span>
      )}
    </RadixTabs.Trigger>
  );
}

export function TabsContent({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <RadixTabs.Content value={value} className="pt-5 focus-visible:outline-none">
      {children}
    </RadixTabs.Content>
  );
}
