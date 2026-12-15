// Small line icons of the History widget: one for each kind of thing and one for each state, so
// that neither is told apart by color alone (a person who cannot tell red from green still sees
// a triangle for an error and a flag for what waits for review).

import type { ReactNode } from "react";
import type { KindKey } from "../kinds";
import { own } from "./format";

const KIND_PATHS: Record<KindKey, ReactNode> = {
  decision: <path d="M8 1.5 14.5 8 8 14.5 1.5 8z" />,
  task: <><rect x="2" y="2" width="12" height="12" rx="2.5" /><path d="M5.3 8.2 7.1 10 10.8 6" /></>,
  plan: <><circle cx="3.6" cy="12.4" r="1.7" /><circle cx="12.4" cy="3.6" r="1.7" /><path d="M5.3 12.4h3.4a2.3 2.3 0 0 0 0-4.6H7.3a2.3 2.3 0 0 1 0-4.6h3.4" /></>,
  error: <><path d="M8 2 14.5 13.5h-13z" /><path d="M8 6.5v3.2M8 11.7v.1" /></>,
  idea: <path d="m8 1.8 1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.1l-3.7 2.2.8-4.2L2 6.2l4.2-.5z" />,
  source: <><path d="M4 1.8h5.5L13 5.3v8.9H4z" /><path d="M9.5 1.8v3.6H13" /></>,
  question: <><circle cx="8" cy="8" r="6.2" /><path d="M6.2 6.3a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.4M8 11.6v.1" /></>,
  requirement: <path d="M3 4h10M3 8h10M3 12h6" />,
  lesson: <><path d="M3 2.5h7.5a2 2 0 0 1 2 2V13.5H5a2 2 0 0 1-2-2z" /><path d="M3 11.5a2 2 0 0 1 2-2h7.5" /></>,
  diagram: <><rect x="1.8" y="2" width="4.4" height="3.6" rx="1" /><rect x="9.8" y="10.4" width="4.4" height="3.6" rx="1" /><path d="M4 5.6v3.2a1.6 1.6 0 0 0 1.6 1.6h4.2" /></>,
  commits: <><circle cx="8" cy="8" r="2.6" /><path d="M1.5 8h3.9M10.6 8h3.9" /></>,
  person: <><circle cx="8" cy="5.5" r="2.6" /><path d="M2.8 14c.6-2.6 2.6-4 5.2-4s4.6 1.4 5.2 4" /></>,
  component: <><path d="M8 1.8 13.6 5v6L8 14.2 2.4 11V5z" /><path d="M2.6 5 8 8.2 13.4 5M8 8.2v6" /></>,
};
const OTHER_KIND = <circle cx="8" cy="8" r="3.2" />;

const STATE_PATHS = {
  review: <path d="M3.5 14V2.5M3.5 3h8l-1.8 2.8 1.8 2.7h-8" />,
  open: <circle cx="8" cy="8" r="4.8" />,
  done: <><circle cx="8" cy="8" r="5.5" /><path d="M5.6 8.2l1.7 1.7 3.2-3.5" /></>,
  filter: <path d="M2 3.5h12M4.5 8h7M6.8 12.5h2.4" />,
};

export type StateGlyphName = keyof typeof STATE_PATHS;

/** The icon of a kind (decision, task, error...), in the current text color. */
export function KindIcon({ kind }: { kind: string | null | undefined }) {
  return (
    <svg className="hw-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {own(KIND_PATHS, kind) ?? OTHER_KIND}
    </svg>
  );
}

/** A small icon for a state (waits for review, open, attended) or for the filter button. */
export function Glyph({ name }: { name: StateGlyphName }) {
  return (
    <svg className="hw-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {STATE_PATHS[name]}
    </svg>
  );
}
