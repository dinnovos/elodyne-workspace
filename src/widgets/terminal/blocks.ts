// Cuts a message of a conversation into the blocks a person saves one by one: a paragraph, a
// list item (with what is nested under it), a heading, or a fenced code block kept whole.
// Pure text in, plain strings out: nothing here produces HTML.

export type BlockKind = "paragraph" | "item" | "heading" | "code";

export interface Block {
  /** Position inside the message, from 0. */
  index: number;
  kind: BlockKind;
  text: string;
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+\S/;
const ITEM = /^\s{0,1}(?:[-*+]|\d{1,3}[.)])\s+\S/;

/** The id a block is saved under: its message's id and its position. */
export function blockId(messageId: string, index: number): string {
  return `${messageId}#${index}`;
}

export function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let kind: BlockKind = "paragraph";
  let fence: string | null = null;

  const close = () => {
    const joined = lines.join("\n").replace(/\s+$/, "");
    if (joined.trim()) blocks.push({ index: blocks.length, kind, text: joined });
    lines = [];
  };

  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      lines.push(line);
      const closing = FENCE.exec(line);
      if (closing && closing[1] === fence) { close(); fence = null; }
      continue;
    }
    const opening = FENCE.exec(line);
    if (opening) {
      close();
      kind = "code";
      fence = opening[1];
      lines.push(line);
      continue;
    }
    if (!line.trim()) { close(); continue; }
    if (HEADING.test(line)) { close(); kind = "heading"; lines.push(line); close(); continue; }
    if (ITEM.test(line)) { close(); kind = "item"; lines.push(line); continue; }
    if (lines.length === 0) kind = "paragraph";
    lines.push(line);
  }
  close();
  return blocks;
}

const MAX_TITLE_CHARS = 80;
const MARKUP = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d{1,3}[.)]\s+|```\w*|~~~\w*)/;

/** A first line to name the saved block: no list marker or heading hashes, no bold or code ticks. */
export function blockTitle(text: string): string {
  const first = text.split("\n").map(l => l.replace(MARKUP, "").trim()).find(Boolean) ?? "";
  const plain = first.replace(/\*\*|__|`/g, "").trim();
  if (plain.length <= MAX_TITLE_CHARS) return plain;
  return `${plain.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}
