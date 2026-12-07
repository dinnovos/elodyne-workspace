// A block's text as React elements: **bold**, `code` and fenced code. Everything else is shown as
// written. Never HTML: the text of a conversation is untrusted, so it only ever becomes text nodes.

import type { ReactNode } from "react";
import type { BlockKind } from "./blocks";

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

export function RichText({ kind, text }: { kind: BlockKind; text: string }) {
  if (kind === "code") {
    const lines = text.split("\n");
    const body = lines.slice(1, /^\s*(```|~~~)\s*$/.test(lines[lines.length - 1]) && lines.length > 1 ? -1 : undefined);
    return <pre className="tb-code">{body.join("\n")}</pre>;
  }
  return <div className={kind === "heading" ? "tb-text tb-heading" : "tb-text"}>{inline(kind === "heading" ? text.replace(/^\s*#{1,6}\s+/, "") : text)}</div>;
}
