"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "./Button";

/** Copies text to the clipboard; falls back to a hidden textarea where the Clipboard API is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

/** A labelled "Copy …" button whose text is built only when clicked (logs can be long). */
export function CopyTextButton({ getText, label = "Copy logs", disabled }: { getText: () => string | Promise<string>; label?: string; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function onClick() {
    let text = "";
    try {
      text = await getText();
    } catch {
      setState("failed");
      setTimeout(() => setState("idle"), 1800);
      return;
    }
    const ok = await copyText(text);
    setState(ok ? "copied" : "failed");
    setTimeout(() => setState("idle"), 1800);
  }
  return (
    <Button size="sm" type="button" onClick={onClick} disabled={disabled}>
      {state === "copied" ? <Check size={12} className="text-success" /> : <Copy size={12} />}
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}
    </Button>
  );
}
