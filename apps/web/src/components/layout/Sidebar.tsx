"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Compass,
  ChevronDown,
  ChevronsUpDown,
  LayoutDashboard,
  LogOut,
  Mail,
  MessageCircle,
  Rocket,
  Settings,
  Target,
  Users,
} from "lucide-react";
import {
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { cn } from "@/lib/cn";
import { initialsOf } from "@/lib/format";
import type { SessionUser, SmtpStatus } from "@/types";

export interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  /** Rendered indented beneath the parent when the section is active. */
  children?: { href: string; label: string }[];
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/campaigns", label: "Campaigns", icon: Target },
  { href: "/leads", label: "Leads", icon: Users },
  { href: "/emails", label: "Email Activity", icon: Mail },
  {
    href: "/discovery",
    label: "Lead Discovery",
    icon: Compass,
    children: [
      { href: "/discovery", label: "Overview" },
      { href: "/discovery/new", label: "New Discovery" },
      { href: "/discovery/custom", label: "Custom Crawler" },
      { href: "/discovery/jobs", label: "Discovery Jobs" },
      { href: "/discovery/leads", label: "Leads Database" },
      { href: "/discovery/sources", label: "Sources" },
    ],
  },
  { href: "/whatsapp", label: "WhatsApp Integration", icon: MessageCircle },
  { href: "/activity", label: "Live Activity", icon: Activity },
  {
    href: "/settings",
    label: "Settings",
    icon: Settings,
    children: [
      { href: "/settings", label: "General" },
      { href: "/settings/ai", label: "AI Providers" },
      { href: "/settings/outreach-profiles", label: "AI Outreach Profiles" },
      { href: "/settings/models", label: "Models" },
      { href: "/settings/local", label: "Local AI" },
      { href: "/settings/routing", label: "AI Routing" },
      { href: "/settings/mcp", label: "MCP Servers" },
      { href: "/settings/scrapers", label: "Scrapers" },
      { href: "/settings/smtp", label: "Email / SMTP" },
      { href: "/settings/admins", label: "Admin Users" },
      { href: "/settings/extension", label: "Extension Tokens" },
    ],
  },
];

export function isActiveRoute(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

/** Sub-items use an exact match so "General" isn't lit up on /settings/ai. */
function isExactRoute(pathname: string, href: string): boolean {
  return pathname === href;
}

export function SidebarContent({
  smtp,
  session,
  onLogout,
  onNavigate,
}: {
  smtp: SmtpStatus | null;
  session: SessionUser | null;
  onLogout: () => void;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});

  useEffect(() => {
    for (const item of NAV_ITEMS) {
      if (item.children && isActiveRoute(pathname, item.href)) {
        setOpenSections((current) => ({ ...current, [item.href]: true }));
      }
    }
  }, [pathname]);

  return (
    <>
      <div className="flex shrink-0 items-center gap-2.5 px-5 py-5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-white">
          <Rocket size={17} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-md font-semibold leading-tight text-ink">B2B/B2C Lead Gen</p>
          <p className="truncate text-sm leading-tight text-ink-subtle">Pipeline</p>
        </div>
      </div>

      <nav className="scroll-thin flex-1 overflow-y-auto px-3 pb-4">
        <ul className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const active = isActiveRoute(pathname, item.href);
            const expanded = item.children ? (openSections[item.href] ?? active) : false;
            const Icon = item.icon;
            return (
              <li key={item.href}>
                {item.children ? (
                  <div
                    className={cn(
                      "flex items-center rounded-lg text-md font-medium transition-colors",
                      active
                        ? "bg-accent-soft text-accent"
                        : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                    )}
                  >
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5"
                    >
                      <Icon size={17} className="shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </Link>
                    <button
                      type="button"
                      aria-label={expanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                      aria-expanded={expanded}
                      className="mr-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-current transition-colors hover:bg-white/10"
                      onClick={() => setOpenSections((current) => ({ ...current, [item.href]: !expanded }))}
                    >
                      <ChevronDown
                        size={15}
                        className={cn("transition-transform duration-200 ease-out", expanded && "rotate-180")}
                      />
                    </button>
                  </div>
                ) : (
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-3 rounded-lg px-3 py-2.5 text-md font-medium transition-colors",
                      active
                        ? "bg-accent-soft text-accent"
                        : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                    )}
                  >
                    <Icon size={17} className="shrink-0" />
                    {item.label}
                  </Link>
                )}

                {item.children && (
                  <div
                    className={cn(
                      "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
                      expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                    )}
                  >
                    <div className="overflow-hidden">
                      <ul className="ml-[26px] mt-1 space-y-0.5 border-l border-line pl-3">
                        {item.children.map((child) => {
                          const childActive = isExactRoute(pathname, child.href);
                          return (
                            <li key={child.href}>
                              <Link
                                href={child.href}
                                onClick={onNavigate}
                                aria-current={childActive ? "page" : undefined}
                                className={cn(
                                  "block rounded-md px-2.5 py-1.5 text-base transition-colors",
                                  childActive
                                    ? "bg-accent-soft font-medium text-accent"
                                    : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                                )}
                              >
                                {child.label}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="shrink-0 border-t border-line px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">SMTP Status</p>
        <div className="mt-2 flex items-center gap-2">
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              smtp === null ? "bg-ink-subtle" : smtp.ok ? "bg-success" : smtp.configured ? "bg-warning" : "bg-danger"
            )}
          />
          <span className="truncate text-md font-medium text-ink">
            {smtp === null ? "Checking…" : smtp.ok ? "Connected" : smtp.configured ? "Check failed" : "Not configured"}
          </span>
        </div>
        <p className="mt-1 truncate text-sm text-ink-subtle">
          {smtp === null
            ? "Verifying connection"
            : smtp.ok
              ? "All systems operational"
              : (smtp.lastError ?? "Needs attention")}
        </p>
      </div>

      <div className="shrink-0 border-t border-line p-3">
        <DropdownMenu>
          <DropdownTrigger asChild>
            <button className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-hover">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
                {initialsOf(session?.displayName ?? session?.user ?? "")}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-md font-medium leading-tight text-ink">
                  {session?.displayName ?? session?.user ?? "…"}
                </span>
                <span className="block truncate text-sm leading-tight text-ink-subtle">
                  {session?.role ?? "Admin"}
                </span>
              </span>
              <ChevronsUpDown size={14} className="shrink-0 text-ink-subtle" />
            </button>
          </DropdownTrigger>
          <DropdownContent align="start" className="w-[200px]">
            <DropdownLabel>{session?.user ?? "Account"}</DropdownLabel>
            <DropdownItem icon={<Settings size={13} />} onSelect={() => (window.location.href = "/settings")}>
              Settings
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem icon={<LogOut size={13} />} destructive onSelect={onLogout}>
              Log out
            </DropdownItem>
          </DropdownContent>
        </DropdownMenu>
      </div>
    </>
  );
}
