// Searches the project's folders by file or folder name, a moment after the person stops typing.

import { useEffect, useState } from "react";
import type { ProjectRoot } from "../../lib/types/project";
import { searchTree, type NameHit } from "./filesApi";

/** Quiet time after a key before the search goes out. */
const SEARCH_DEBOUNCE_MS = 250;
/** The longest text a name search takes (the server refuses more). */
export const SEARCH_MAX_CHARS = 200;

export interface RootHit extends NameHit {
  root: string;
  rootLabel: string;
}

export interface NameSearch {
  /** The text is empty: there is nothing to search or show. */
  idle: boolean;
  loading: boolean;
  /** Why it failed, when every folder failed; a folder that failed alone just has no hits. */
  error: string | null;
  hits: RootHit[];
  truncated: boolean;
}

const IDLE: NameSearch = { idle: true, loading: false, error: null, hits: [], truncated: false };

export function useNameSearch(projectId: string, roots: readonly ProjectRoot[], text: string): NameSearch {
  const [state, setState] = useState<NameSearch>(IDLE);
  const wanted = text.trim();

  useEffect(() => {
    if (wanted === "") {
      setState(IDLE);
      return undefined;
    }
    let alive = true;
    setState(prev => ({ ...prev, idle: false, loading: true, error: null }));
    const timer = setTimeout(() => {
      void Promise.allSettled(roots.map(root => searchTree(projectId, root.id, wanted))).then(settled => {
        if (!alive) return;
        const hits: RootHit[] = [];
        let truncated = false;
        let failure: string | null = null;
        let ok = 0;
        settled.forEach((result, i) => {
          if (result.status === "rejected") {
            failure = result.reason instanceof Error ? result.reason.message : String(result.reason);
            return;
          }
          ok += 1;
          truncated ||= result.value.truncated;
          for (const hit of result.value.hits) hits.push({ ...hit, root: roots[i].id, rootLabel: roots[i].label });
        });
        setState({ idle: false, loading: false, error: ok === 0 ? failure : null, hits, truncated });
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [projectId, roots, wanted]);

  // Nothing typed is idle at once, not on the next render.
  return wanted === "" ? IDLE : state;
}
