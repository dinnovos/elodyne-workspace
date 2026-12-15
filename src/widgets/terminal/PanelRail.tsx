// The strip of icons at the right edge of an Agente widget: one icon per tab of the conversation panel (the open
// one underlined, with what is open on "Lo guardado") and, at its foot, the two actions that write at the
// terminal's prompt (search the memory, attach files). It stays when the panel is folded: a click on a tab opens the
// panel on it, a click on the open one folds it. Arrow keys move between the tabs.

import { useRef, type KeyboardEvent } from "react";
import { Paperclip, Search } from "lucide-react";
import type { Tab } from "./ConversationPanel";
import { TABS } from "./ConversationPanel";

const ICON_PX = 16;

export interface RailCounts {
  /** What is open of what the conversation saved. */
  open: number;
  /** Saved with a doubt. */
  doubts: number;
}

export function PanelRail({ id, tabs, active, panelOpen, blocked = false, counts, onTab, search, attach }: {
  /** Id prefix shared with the panel, so the open tab labels it. */
  id: string;
  /** The tabs on offer; empty when there is no conversation yet. */
  tabs: readonly (typeof TABS)[number][];
  active: Tab;
  panelOpen: boolean;
  /** The widget is too narrow to show the panel, whatever is chosen. */
  blocked?: boolean;
  counts: RailCounts;
  /** A click on a tab: the widget opens, switches or folds the panel. */
  onTab: (tab: Tab) => void;
  /** The memory search; absent without a project. */
  search?: { open: boolean; disabled: boolean; onClick: () => void };
  /** Attaching files; absent where the system gives no file picker. */
  attach?: { disabled: boolean; onClick: () => void };
}) {
  const list = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex(t => t.id === active);
    const to = e.key === "ArrowDown" ? (at + 1) % tabs.length
      : e.key === "ArrowUp" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    // Home on the first tab (or End on the last) only keeps the focus there: it must not fold the panel.
    if (tabs[to].id !== active) onTab(tabs[to].id);
    list.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };

  return (
    <nav className="pr-rail" aria-label="Paneles y acciones de la terminal">
      {tabs.length > 0 && (
        <div className="pr-tabs" role="tablist" aria-orientation="vertical" ref={list} onKeyDown={onKeyDown}>
          {tabs.map(t => {
            const Icon = t.icon;
            const selected = panelOpen && active === t.id;
            const open = t.id === "saved" ? counts.open : 0;
            const doubts = t.id === "saved" ? counts.doubts : 0;
            // With a label of its own the button's content is not read, so the counts go into the name.
            const name = `${t.label}${open > 0 ? `, ${open} abiertos` : ""}${doubts > 0 ? `, ${doubts} sin confirmar` : ""}`;
            const hint = blocked ? `${name} (ensancha el widget para ver el panel)` : name;
            return (
              <button key={t.id} type="button" role="tab" id={`${id}-tab-${t.id}`} className="pr-btn" aria-selected={selected}
                aria-controls={selected ? `${id}-pane` : undefined} aria-label={name} title={hint} tabIndex={active === t.id ? 0 : -1}
                onClick={() => onTab(t.id)}>
                <Icon size={ICON_PX} aria-hidden="true" />
                {open > 0 && <span className="pr-badge" aria-hidden="true">{open}</span>}
                {doubts > 0 && <span className="pr-badge pr-badge--doubt" aria-hidden="true">?</span>}
              </button>
            );
          })}
        </div>
      )}
      <span className="pr-spacer" />
      {search && (
        <button type="button" className="pr-btn" aria-label="Buscar en la memoria del proyecto" aria-expanded={search.open}
          title="Buscar en la memoria y señalárselo a Claude: escribe un puntero en la terminal" disabled={search.disabled} onClick={search.onClick}>
          <Search size={ICON_PX} aria-hidden="true" />
        </button>
      )}
      {attach && (
        <button type="button" className="pr-btn" aria-label="Adjuntar archivos…"
          title="Adjuntar archivos: escribe su ruta en la terminal para que Claude los lea" disabled={attach.disabled} onClick={attach.onClick}>
          <Paperclip size={ICON_PX} aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}
