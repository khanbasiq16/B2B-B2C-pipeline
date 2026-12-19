"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { cn } from "@/lib/cn";

export const DropdownMenu = Menu.Root;
export const DropdownTrigger = Menu.Trigger;

export function DropdownContent({
  align = "end",
  className,
  children,
}: {
  align?: "start" | "center" | "end";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Menu.Portal>
      <Menu.Content
        align={align}
        sideOffset={6}
        className={cn(
          "z-50 min-w-[180px] overflow-hidden rounded-lg border border-line bg-surface-raised p-1",
          "shadow-overlay animate-scale-in",
          className
        )}
      >
        {children}
      </Menu.Content>
    </Menu.Portal>
  );
}

export function DropdownItem({
  onSelect,
  destructive = false,
  disabled = false,
  icon,
  children,
}: {
  onSelect?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Menu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        "flex cursor-pointer select-none items-center gap-2.5 rounded px-2.5 py-1.5 text-base outline-none",
        "transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40",
        destructive
          ? "text-danger data-[highlighted]:bg-danger-soft"
          : "text-ink-muted data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink"
      )}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      {children}
    </Menu.Item>
  );
}

export function DropdownSeparator() {
  return <Menu.Separator className="my-1 h-px bg-line" />;
}

export function DropdownLabel({ children }: { children: React.ReactNode }) {
  return <Menu.Label className="px-2.5 py-1.5 text-xs font-medium uppercase tracking-wide text-ink-subtle">{children}</Menu.Label>;
}
