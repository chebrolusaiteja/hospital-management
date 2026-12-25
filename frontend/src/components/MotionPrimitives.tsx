export function OrbitalLoader({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={`motion-orbital shrink-0 text-accent ${className}`}
      aria-hidden="true"
    >
      <circle
        cx="16"
        cy="16"
        r="12"
        className="stroke-border"
        strokeWidth="2.5"
      />
      <circle
        cx="16"
        cy="16"
        r="12"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        className="motion-orbital-arc"
      />
    </svg>
  );
}

export function SignalMeter({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      className={`shrink-0 text-warning ${className}`}
      aria-hidden="true"
    >
      <rect x="2" y="12" width="3.5" height="6" rx="1" fill="currentColor" className="motion-signal-1" />
      <rect x="8.25" y="8" width="3.5" height="10" rx="1" fill="currentColor" className="motion-signal-2" />
      <rect x="14.5" y="4" width="3.5" height="14" rx="1" fill="currentColor" className="motion-signal-3" />
    </svg>
  );
}

export function SyncCountdownRing({
  cycleKey,
  className = "h-4 w-4",
}: {
  cycleKey: number;
  className?: string;
}) {
  return (
    <svg
      key={cycleKey}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 -rotate-90 text-accent ${className}`}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" className="stroke-border" strokeWidth="2" />
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className="motion-sync-ring"
      />
    </svg>
  );
}

export function CheckDrawIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      className={`shrink-0 text-success ${className}`}
      aria-hidden="true"
    >
      <path
        d="M4.5 10.5L8.5 14.5L15.5 6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="motion-check-draw"
      />
    </svg>
  );
}

export function RadialGauge({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label: string;
}) {
  const safeMax = max > 0 ? max : 1;
  const pct = Math.max(0, Math.min(100, Math.round((value / safeMax) * 100)));
  const circumference = 188.5;
  const dashOffset = circumference - (pct / 100) * circumference;

  return (
    <div className="flex items-center gap-3">
      <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
        <svg viewBox="0 0 72 72" fill="none" className="h-16 w-16 -rotate-90" aria-hidden="true">
          <circle cx="36" cy="36" r="30" className="stroke-border" strokeWidth="6" />
          <circle
            cx="36"
            cy="36"
            r="30"
            className="motion-arc-draw stroke-accent"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span className="absolute font-mono text-xs font-bold tabular-num">{pct}%</span>
      </div>
      <div>
        <p className="text-sm font-semibold">{label}</p>
        <p className="text-xs text-text-muted tabular-num">
          {value} of {max} beds occupied
        </p>
      </div>
    </div>
  );
}

export function CapacityBar({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label?: string;
}) {
  const safeMax = max > 0 ? max : 1;
  const pct = Math.max(0, Math.min(100, Math.round((value / safeMax) * 100)));
  const toneClass = pct >= 90 ? "bg-danger" : pct >= 70 ? "bg-warning" : "bg-accent";

  return (
    <div className="space-y-1">
      {label && (
        <div className="flex items-center justify-between text-xs text-text-muted tabular-num">
          <span>{label}</span>
          <span>{value}/{max}</span>
        </div>
      )}
      <div
        role="progressbar"
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        className="h-2 w-full overflow-hidden rounded-full bg-bg-muted"
      >
        <svg viewBox="0 0 100 8" preserveAspectRatio="none" className="h-2 w-full block" aria-hidden="true">
          <rect
            x="0"
            y="0"
            width={pct}
            height="8"
            rx="4"
            className={`motion-bar-fill ${toneClass.replace("bg-", "fill-")}`}
          />
        </svg>
      </div>
    </div>
  );
}

export function TrendSparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const maxVal = Math.max(...points, 1);
  const width = 220;
  const height = 44;
  const pad = 4;
  const stepX = (width - pad * 2) / (points.length - 1);

  const d = points
    .map((v, i) => {
      const x = pad + i * stepX;
      const y = height - pad - (v / maxVal) * (height - pad * 2);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      className="h-11 w-full max-w-xs text-accent"
      aria-label="Treatment volume trend"
    >
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="motion-line-draw"
      />
    </svg>
  );
}
