// A block's text as a markdown preview. Never raw HTML: the text of a conversation is untrusted, so
// the markdown parser only ever produces React elements (HTML written in the text is shown as text),
// links are inert and images are replaced by their description. Code blocks carry a copy button.

import { useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { Check, Copy } from "lucide-react";
import remarkGfm from "remark-gfm";

/** How long the copy button says it copied. */
const COPIED_MS = 1500;

interface TreeNode {
  value?: string;
  children?: TreeNode[];
}

/** The text a node of the parsed markdown holds, to copy a code block as it is. */
function textOf(node: TreeNode | undefined): string {
  if (!node) return "";
  return (node.value ?? "") + (node.children ?? []).map(textOf).join("");
}

function InertLink({ href, children }: ComponentPropsWithoutRef<"a">): ReactNode {
  return <span className="tb-link" title={href}>{children}</span>;
}

function ImageAlt({ alt }: ComponentPropsWithoutRef<"img">): ReactNode {
  return <span className="tb-image-alt">{alt ? `[imagen: ${alt}]` : "[imagen]"}</span>;
}

function CodeBlock({ node, children }: ComponentPropsWithoutRef<"pre"> & { node?: TreeNode }): ReactNode {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(textOf(node).replace(/\n$/, "")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_MS);
    });
  };
  return (
    <div className="tb-codebox">
      <button type="button" className="tb-copy" onClick={copy} aria-label={copied ? "Copiado" : "Copiar código"} title="Copiar código">
        {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

const COMPONENTS: Components = { a: InertLink, img: ImageAlt, pre: CodeBlock };
const PLUGINS = [remarkGfm];

export function RichText({ text }: { text: string }) {
  return (
    <div className="tb-md">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>{text}</ReactMarkdown>
    </div>
  );
}
