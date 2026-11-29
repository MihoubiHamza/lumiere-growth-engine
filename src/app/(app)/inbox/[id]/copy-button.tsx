"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Copies a draft's text to the clipboard (the only way a draft leaves the app: by hand). */
export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? "Copied" : "Copy text"}
    </Button>
  );
}
