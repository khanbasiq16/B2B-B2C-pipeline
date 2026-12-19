"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { Bell, ChevronRight, LogOut, Menu, Settings, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { Tooltip } from "@/components/ui/Tooltip";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/cn";
import { initialsOf } from "@/lib/format";
import { isActiveRoute, NAV_ITEMS, SidebarContent } from "./Sidebar";
import { useServerTestMode } from "@/components/campaigns/SendModeControl";
import type { SessionUser, SmtpStatus } from "@/types";

const SMTP_POLL_MS = 5 * 60 * 1000;

interface ShellValue {
  smtp: SmtpStatus | null;
  session: SessionUser | null;
  refreshSmtp: (force?: boolean) => Promise<void>;
}

const ShellContext = createContext<ShellValue>({
  smtp: null,
  session: null,
  refreshSmtp: async () => {},
});

/** Session + SMTP status, fetched once by the shell and shared with pages. */
export function useShell() {
  return useContext(ShellContext);
}

export interface Crumb {
  label: string;
  href?: string;
}

export function DashboardShell({
  breadcrumbs,
  children,
}: {
  breadcrumbs?: Crumb[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [smtp, setSmtp] = useState<SmtpStatus | null>(null);
  const [session, setSession] = useState<SessionUser | null>(null);

  const refreshSmtp = useCallback(async (force = false) => {
    try {
      const data = await apiFetch<{ smtp: SmtpStatus }>(`/api/smtp/status${force ? "?force=1" : ""}`);
      setSmtp(data.smtp);
    } catch {
      /* the sidebar pill just stays in its previous state */
    }
  }, []);

  useEffect(() => {
    apiFetch<SessionUser>("/auth/me")
      .then(setSession)
      .catch(() => {});
    refreshSmtp();
    const id = setInterval(refreshSmtp, SMTP_POLL_MS);
    return () => clearInterval(id);
  }, [refreshSmtp]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  async function logout() {
    await apiFetch("/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const value = useMemo<ShellValue>(() => ({ smtp, session, refreshSmtp }), [smtp, session, refreshSmtp]);

  const crumbs: Crumb[] =
    breadcrumbs ?? [{ label: NAV_ITEMS.find((i) => isActiveRoute(pathname, i.href))?.label ?? "Dashboard" }];

  return (
    <ShellContext.Provider value={value}>
      <div className="flex h-screen overflow-hidden bg-canvas">
        <aside className="hidden h-screen w-[240px] shrink-0 flex-col border-r border-line bg-surface lg:flex">
          <SidebarContent smtp={smtp} session={session} onLogout={logout} />
        </aside>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-black/60 animate-fade-in" onClick={() => setMobileOpen(false)} />
            <aside className="absolute left-0 top-0 flex h-full w-[264px] flex-col border-r border-line bg-surface shadow-overlay animate-slide-in-left">
              <button
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
                className="absolute right-3 top-5 z-10 rounded-md p-1.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <X size={16} />
              </button>
              <SidebarContent
                smtp={smtp}
                session={session}
                onLogout={logout}
                onNavigate={() => setMobileOpen(false)}
              />
            </aside>
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="z-30 flex h-16 shrink-0 items-center gap-3 border-b border-line bg-canvas/85 px-5 backdrop-blur lg:px-8">
            <Button
              size="icon"
              variant="ghost"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </Button>

            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
              {crumbs.map((crumb, i) => (
                <span key={i} className="flex min-w-0 items-center gap-1.5">
                  {i > 0 && <ChevronRight size={13} className="shrink-0 text-ink-subtle" />}
                  {crumb.href && i < crumbs.length - 1 ? (
                    <a
                      href={crumb.href}
                      className="truncate text-md text-ink-muted transition-colors hover:text-ink"
                    >
                      {crumb.label}
                    </a>
                  ) : (
                    <span
                      className={cn(
                        "truncate text-md",
                        i === crumbs.length - 1 ? "font-medium text-ink" : "text-ink-muted"
                      )}
                    >
                      {crumb.label}
                    </span>
                  )}
                </span>
              ))}
            </nav>

            <span className="flex-1" />

            <Tooltip content={smtp?.ok ? "SMTP connected" : "SMTP needs attention"}>
              <span className="hidden items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 sm:inline-flex">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    smtp === null ? "bg-ink-subtle" : smtp.ok ? "bg-success" : "bg-danger"
                  )}
                />
                <span className="text-sm font-medium text-ink-muted">SMTP</span>
              </span>
            </Tooltip>

            <Tooltip content="No new notifications">
              <button
                className="rounded-lg p-2 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                aria-label="Notifications"
              >
                <Bell size={17} />
              </button>
            </Tooltip>

            <DropdownMenu>
              <DropdownTrigger asChild>
                <button
                  className="flex items-center gap-1.5 rounded-lg p-1 transition-colors hover:bg-surface-hover"
                  aria-label="Account menu"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
                    {initialsOf(session?.displayName ?? session?.user ?? "")}
                  </span>
                </button>
              </DropdownTrigger>
              <DropdownContent className="w-[200px]">
                <DropdownLabel>{session?.displayName ?? "Account"}</DropdownLabel>
                <DropdownItem icon={<Settings size={13} />} onSelect={() => (window.location.href = "/settings")}>
                  Settings
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem icon={<LogOut size={13} />} destructive onSelect={logout}>
                  Log out
                </DropdownItem>
              </DropdownContent>
            </DropdownMenu>
          </header>

          <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto p-5 lg:p-8">
            <TestModeBanner />
            {children}
          </main>
        </div>
      </div>
    </ShellContext.Provider>
  );
}

/** Visible on every dashboard page while the server simulates all sends. */
function TestModeBanner() {
  const testMode = useServerTestMode();
  if (!testMode) return null;
  return (
    <div className="mb-5 rounded-lg border border-warning-border bg-warning-soft px-4 py-2.5 text-base text-ink">
      <b>TEST_MODE is on</b> — no real emails are sent; every send is simulated. Turn it off in <a href="/settings" className="underline">Settings → Email sending mode</a>
      and enable LIVE per campaign to send for real.
    </div>
  );
}
