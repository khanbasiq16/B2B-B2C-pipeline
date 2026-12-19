import { cn } from "@/lib/cn";

// Deterministic tint per company so the same lead always looks the same,
// without needing a stored logo. Muted on purpose — this is an accent, not art.
const TINTS = [
  "bg-[#1e2b45] text-[#8fb0f5]",
  "bg-[#1c3630] text-[#79cfab]",
  "bg-[#3a2a1c] text-[#e0b476]",
  "bg-[#332030] text-[#d59ac4]",
  "bg-[#22303a] text-[#8cc2e0]",
  "bg-[#2c2440] text-[#b3a0e8]",
];

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function tintFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return TINTS[hash % TINTS.length];
}

export function CompanyAvatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 select-none items-center justify-center rounded-lg font-semibold",
        size === "sm" ? "h-7 w-7 text-xs" : "h-9 w-9 text-sm",
        tintFor(name)
      )}
    >
      {initials(name)}
    </span>
  );
}
