import { useRef, useState } from "react";
import { registry } from "../../canvas/registry/registry";
import { useDesktopStore } from "../../canvas/layout/store";

interface RenameState {
  sessionId: string;
  value: string;
}

export function useSessionsActions() {
  const { addWidget, bringToFront, setMinimized, widgets } = useDesktopStore();
  const [renaming, setRenaming] = useState<RenameState | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  function openSession(sessionId: string) {
    const existing = widgets.find(
      w => w.type === "chat" && w.config.sessionId === sessionId
    );
    if (existing) {
      bringToFront(existing.id);
      if (existing.minimized) setMinimized(existing.id, false);
      return;
    }
    const def = registry.get("chat");
    if (!def) return;
    const [w, h] = def.defaultSize;
    const x = Math.max(60, (window.innerWidth  - w) / 2 + (Math.random() - 0.5) * 100);
    const y = Math.max(60, (window.innerHeight - h) / 2 + (Math.random() - 0.5) * 60);
    addWidget("chat", [Math.round(x), Math.round(y)], def.defaultSize, { sessionId });
  }

  function newSession() {
    const def = registry.get("chat");
    if (!def) return;
    const [w, h] = def.defaultSize;
    const x = Math.max(60, (window.innerWidth  - w) / 2 + (Math.random() - 0.5) * 100);
    const y = Math.max(60, (window.innerHeight - h) / 2 + (Math.random() - 0.5) * 60);
    const config = def.initConfig?.() ?? {};
    addWidget("chat", [Math.round(x), Math.round(y)], def.defaultSize, config);
  }

  function startRename(sessionId: string, currentName: string, e: React.MouseEvent) {
    e.stopPropagation();
    setRenaming({ sessionId, value: currentName });
    setTimeout(() => renameInputRef.current?.select(), 30);
  }

  function updateRenameValue(value: string) {
    setRenaming(r => r ? { ...r, value } : r);
  }

  function commitRename(onRename: (id: string, name: string) => void) {
    if (!renaming) return;
    onRename(renaming.sessionId, renaming.value);
    setRenaming(null);
  }

  function cancelRename() {
    setRenaming(null);
  }

  return {
    renaming,
    renameInputRef,
    openSession,
    newSession,
    startRename,
    updateRenameValue,
    commitRename,
    cancelRename,
  };
}
