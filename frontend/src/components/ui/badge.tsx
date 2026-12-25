import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-semibold",
  {
    variants: {
      variant: {
        default: "border-border bg-bg-muted text-text-primary",
        accent: "border-accent bg-accent text-on-accent",
        success: "border-success bg-bg-success text-success",
        warning: "border-warning bg-bg-warning text-warning",
        danger: "border-danger bg-bg-danger text-danger",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />;
}
