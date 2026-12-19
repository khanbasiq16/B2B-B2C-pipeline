"use client";

import PhoneInput, { type Country } from "react-phone-number-input";
import flags from "react-phone-number-input/flags";
import "react-phone-number-input/style.css";
import { cn } from "@/lib/cn";

export function PhoneField({
  id,
  value,
  onChange,
  defaultCountry = "PK",
  className,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  defaultCountry?: Country;
  className?: string;
}) {
  return (
    <PhoneInput
      id={id}
      international
      flags={flags}
      defaultCountry={defaultCountry}
      value={value}
      onChange={(val) => onChange(val || "")}
      className={cn(
        "phone-field flex h-8 w-full items-center gap-2 rounded-md border border-line bg-surface-raised px-2.5 text-base text-ink transition-colors hover:border-line-strong focus-within:border-accent focus-within:outline-none",
        className,
      )}
      numberInputProps={{
        className:
          "flex-1 min-w-0 border-0 bg-transparent p-0 text-base text-ink outline-none placeholder:text-ink-subtle",
      }}
    />
  );
}
