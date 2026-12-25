import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

export function BrandMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="36"
        height="36"
        rx="8"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M13.5 24.5L20 11L26.5 24.5M15.7 20.2H24.3"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <rect x="13.5" y="28" width="13" height="1.75" fill="currentColor" />
    </svg>
  );
}

export function BrandLogo({
  subtitle,
  align = "start",
  showTagline = true,
}: {
  subtitle?: string;
  align?: "start" | "center";
  showTagline?: boolean;
}) {
  return (
    <div className={`flex flex-col ${align === "center" ? "items-center" : "items-start"}`}>
      <span className="text-base font-medium uppercase tracking-[0.2em] text-text-primary">
        ANSHINKAN
      </span>
      {showTagline && (
        <span className="mt-1 text-[10px] font-medium uppercase tracking-[0.22em] text-text-muted">
          Calm Clinical Care
        </span>
      )}
      {subtitle && (
        <span className="mt-0.5 text-xs text-text-muted">{subtitle}</span>
      )}
    </div>
  );
}

const INTRO_STORAGE_KEY = "anshinkan_intro_seen";

export function PreLandingIntro({ onComplete }: { onComplete: () => void }) {
  const [exiting, setExiting] = useState(false);

  function finish() {
    if (exiting) return;
    setExiting(true);
    try {
      sessionStorage.setItem(INTRO_STORAGE_KEY, "1");
    } catch {
      // Ignore storage restrictions
    }
    window.setTimeout(onComplete, 220);
  }

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const holdMs = prefersReduced ? 120 : 850;
    const timer = window.setTimeout(finish, holdMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      role="dialog"
      aria-label="Anshinkan introduction"
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-bg-default text-text-primary transition-opacity duration-200 ${
        exiting ? "opacity-0 pointer-events-none" : "opacity-100"
      }`}
    >
      <div className="flex flex-col items-center px-6 text-center">
        <span className="intro-wordmark text-2xl font-medium uppercase tracking-[0.22em] sm:text-3xl">
          ANSHINKAN
        </span>
        <span className="intro-tagline mt-2.5 text-xs font-medium uppercase tracking-[0.26em] text-text-muted">
          Calm Clinical Care
        </span>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={finish}
        className="mt-8 text-xs text-text-muted"
      >
        Skip
      </Button>
    </div>
  );
}

export function shouldShowPreLandingIntro(): boolean {
  try {
    return sessionStorage.getItem(INTRO_STORAGE_KEY) !== "1";
  } catch {
    return false;
  }
}
