import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "btn-press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-semibold cursor-pointer disabled:pointer-events-none disabled:opacity-50 min-h-11 px-4 py-2 border border-transparent",
  {
    variants: {
      variant: {
        default: "bg-accent text-on-accent hover:opacity-90",
        secondary: "bg-bg-muted text-text-primary border-border hover:bg-bg-default",
        outline: "bg-bg-surface text-text-primary border-border hover:bg-bg-muted",
        destructive: "bg-danger text-on-danger hover:opacity-90",
        success: "bg-success text-on-success hover:opacity-90",
        ghost: "bg-transparent text-text-primary hover:bg-bg-muted",
        link: "bg-transparent text-accent underline-offset-4 hover:underline min-h-0 p-0",
      },
      size: {
        default: "min-h-11 px-4 py-2",
        sm: "min-h-11 sm:min-h-9 px-3 py-1.5 text-sm",
        lg: "min-h-12 px-6 py-3 text-base",
        icon: "min-h-11 min-w-11 p-2",
      },
    },
    compoundVariants: [
      {
        variant: "link",
        className: "min-h-0 px-0 py-0",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp ref={ref} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
  }
);
Button.displayName = "Button";
