/**
 * Botones del sistema (design/tokens.md §6). Componente puro sin hooks:
 * el estado loading/disabled lo controla quien lo usa (isla de cliente o
 * Server Component estático), así sirve en ambos contextos.
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { SpinnerIcon } from "@/components/icons";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "accent-soft"
  | "danger";

const BASE =
  "inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 disabled:cursor-wait disabled:opacity-80";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-accent-500 text-accent-on shadow-glow hover:bg-accent-400 active:bg-accent-600 disabled:bg-accent-600",
  secondary:
    "border border-line-strong bg-elevated font-medium text-content-primary hover:border-accent-400/50 hover:text-accent-300",
  ghost:
    "border border-line bg-elevated font-medium text-content-secondary hover:border-line-strong hover:text-content-primary",
  "accent-soft":
    "border border-accent-400/30 bg-accent-glow text-accent-300 hover:border-accent-400/50",
  danger:
    "border border-danger-400/30 font-semibold text-danger-300 hover:bg-danger-500/10",
};

/**
 * Tamaños: en móvil (390) el área interactiva es ≥ 44 px (tokens.md §10);
 * en escritorio se compacta a la altura del mockup.
 */
export function buttonClasses(
  variant: ButtonVariant,
  size: "sm" | "md" | "lg" = "md",
  className = "",
): string {
  const sizes = {
    sm: "h-11 px-3 text-[12px] md:h-8",
    md: "h-11 px-4 text-sm md:h-10",
    lg: "h-11 px-4 text-sm",
  } as const;
  return [BASE, VARIANTS[variant], sizes[size], className].filter(Boolean).join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  className = "",
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      className={buttonClasses(variant, size, className)}
      {...rest}
    >
      {loading ? <SpinnerIcon className="h-4 w-4 animate-spin" /> : null}
      {children}
    </button>
  );
}
