// A block's text as a markdown preview. Never raw HTML: the text of a conversation is untrusted, so
// the markdown parser only ever produces React elements (HTML written in the text is shown as text),
// links are inert and images are replaced by their description.

import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

function InertLink({ href, children }: ComponentPropsWithoutRef<"a">): ReactNode {
  return <span className="tb-link" title={href}>{children}</span>;
}

function ImageAlt({ alt }: ComponentPropsWithoutRef<"img">): ReactNode {
  return <span className="tb-image-alt">{alt ? `[imagen: ${alt}]` : "[imagen]"}</span>;
}

const COMPONENTS: Components = { a: InertLink, img: ImageAlt };
const PLUGINS = [remarkGfm];

export function RichText({ text }: { text: string }) {
  return (
    <div className="tb-md">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>{text}</ReactMarkdown>
    </div>
  );
}
