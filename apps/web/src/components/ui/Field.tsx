"use client";

import { forwardRef } from "react";
import { cn } from "@/lib/cn";

const CONTROL =
  "h-8 w-full rounded-md border border-line bg-surface-raised px-2.5 text-base text-ink transition-colors " +
  "placeholder:text-ink-subtle hover:border-line-strong focus:border-accent focus:outline-none " +
  "disabled:cursor-not-allowed disabled:opacity-50";

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return <input ref={ref} className={cn(CONTROL, className)} {...props} />;
  }
);

export const Select = forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <select ref={ref} className={cn(CONTROL, "cursor-pointer pr-7", className)} {...props}>
        {children}
      </select>
    );
  }
);

export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return <textarea ref={ref} className={cn(CONTROL, "h-auto py-2 leading-relaxed", className)} {...props} />;
  }
);

export function Field({
  label,
  hint,
  htmlFor,
  className,
  action,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  className?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={htmlFor} className="block text-sm font-medium text-ink-muted">
          {label}
        </label>
        {action}
      </div>
      {children}
      {hint && <p className="text-sm text-ink-subtle">{hint}</p>}
    </div>
  );
}
