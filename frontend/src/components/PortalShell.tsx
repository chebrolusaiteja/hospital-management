import React, { useEffect, useState } from "react";
import {
  Languages,
  LogOut,
  Moon,
  RefreshCw,
  ShieldAlert,
  Sun,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { CheckDrawIcon, OrbitalLoader, SignalMeter } from "@/components/MotionPrimitives";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { User } from "@/types/hms";

export interface NavItem {
  id: string;
  label: string;
  badge?: number;
  icon: React.ReactNode;
}

export interface ToastMessage {
  id: number;
  text: string;
  variant: "success" | "error";
}

interface PortalShellProps {
  title: string;
  user: User;
  navItems: NavItem[];
  activeTab: string;
  onTabChange: (id: string) => void;
  onLogout: () => void;
  toast: ToastMessage | null;
  children: React.ReactNode;
}

export function PortalShell({
  title,
  user: _user,
  navItems,
  activeTab,
  onTabChange,
  onLogout,
  toast,
  children,
}: PortalShellProps) {
  const [dark, setDark] = useState(false);
  const [rtl, setRtl] = useState(false);
  const [online, setOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  useEffect(() => {
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [rtl]);

  useEffect(() => {
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener("online", onUp);
    window.addEventListener("offline", onDown);
    return () => {
      window.removeEventListener("online", onUp);
      window.removeEventListener("offline", onDown);
    };
  }, []);

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-bg-default text-text-primary pb-20 lg:pb-0">
        <header className="sticky top-0 z-30 border-b border-border bg-bg-surface">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="min-w-0">
              <h1 className="sr-only">{title}</h1>
              <BrandLogo />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={rtl ? "Switch to left-to-right" : "Switch to right-to-left"}
                onClick={() => setRtl((v) => !v)}
              >
                <Languages className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
                onClick={() => setDark((v) => !v)}
              >
                {dark ? (
                  <Sun className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                )}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={onLogout}>
                <LogOut className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </Button>
            </div>
          </div>
        </header>

        {!online && (
          <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
            <Alert variant="warning" title="Offline connection">
              <span className="inline-flex items-center gap-2">
                <SignalMeter className="h-4 w-4" />
                Searching for signal. Changes cannot be saved until your connection returns.
              </span>
            </Alert>
          </div>
        )}

        <div aria-live="polite" className="mx-auto max-w-7xl px-4 pt-3 sm:px-6">
          {toast && (
            <Alert
              key={toast.id}
              variant={toast.variant === "error" ? "error" : "success"}
              className={toast.variant === "error" ? "motion-error-nudge" : undefined}
            >
              <span className="inline-flex items-center gap-2">
                {toast.variant === "success" && <CheckDrawIcon />}
                <span>{toast.text}</span>
              </span>
            </Alert>
          )}
        </div>

        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
          <aside className="hidden lg:block lg:col-span-3">
            <nav aria-label="Portal sections" className="sticky top-20 flex flex-col gap-1.5 rounded-lg border border-border bg-bg-surface p-3">
              {navItems.map((item) => {
                const active = item.id === activeTab;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant={active ? "default" : "ghost"}
                    className="justify-between w-full"
                    onClick={() => onTabChange(item.id)}
                  >
                    <span className="flex items-center gap-2 truncate">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.badge === "number" && item.badge > 0 && (
                      <Badge variant={active ? "default" : "warning"}>{item.badge}</Badge>
                    )}
                  </Button>
                );
              })}
            </nav>
          </aside>

          <main className="lg:col-span-9 space-y-6 min-w-0">{children}</main>
        </div>

        <nav
          aria-label="Mobile navigation"
          className="no-print pb-safe fixed bottom-0 inset-x-0 z-30 flex items-center gap-1 overflow-x-auto border-t border-border bg-bg-surface px-2 pt-2 lg:hidden"
        >
          {navItems.map((item) => {
            const active = item.id === activeTab;
            return (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={active ? "default" : "ghost"}
                className="shrink-0"
                onClick={() => onTabChange(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </Button>
            );
          })}
        </nav>
      </div>
    </TooltipProvider>
  );
}

export function TruncatedText({ text, className }: { text: string; className?: string }) {
  if (!text || text.length < 36) return <span className={className}>{text || "—"}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={`block max-w-xs truncate cursor-help ${className || ""}`}>{text}</span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

export function LoadingPanel() {
  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div className="flex items-center gap-2.5 text-sm text-text-muted">
          <OrbitalLoader className="h-5 w-5" />
          <span>Syncing clinical records...</span>
        </div>
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-32 w-full" />
      </CardContent>
    </Card>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-border bg-bg-muted p-6">
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="text-sm text-text-muted max-w-prose">{description}</p>
      {actionLabel && onAction && (
        <Button type="button" variant="outline" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

export function ErrorRetryState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert variant="error" title="Could not load data">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span>{message}</span>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Retry
        </Button>
      </div>
    </Alert>
  );
}

export function PermissionDeniedState({ role }: { role: string }) {
  return (
    <Alert variant="warning" title="Permission denied">
      <span className="inline-flex items-center gap-2">
        <ShieldAlert className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        Your account does not have {role} access. Sign in with an authorized account.
      </span>
    </Alert>
  );
}

export function formatDateWithDay(iso?: string | null): string {
  if (!iso) return "—";
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return iso;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function countLeaveDays(start?: string | null, end?: string | null): number | null {
  if (!start || !end) return null;
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return null;
  return Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
}

export function StatusBadge({ status }: { status: string }) {
  const variant =
    status === "Completed" || status === "Approved" || status === "Available" || status === "Paid"
      ? "success"
      : status === "Cancelled" || status === "Rejected" || status === "Occupied" || status === "Out of Stock"
      ? "danger"
      : status === "Pending Routing" || status === "Pending" || status === "Cleaning"
      ? "warning"
      : "default";
  return <Badge variant={variant} className="motion-status-wipe">{status}</Badge>;
}
