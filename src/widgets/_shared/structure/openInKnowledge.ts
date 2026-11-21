import { useDesktopStore } from "../../../canvas/layout/store";

/** Size of a Knowledge widget opened on demand. */
const KNOWLEDGE_WIDGET_POSITION: [number, number] = [200, 80];
const KNOWLEDGE_WIDGET_SIZE: [number, number] = [860, 580];

/** Shows a node in the Knowledge widget, opening the widget if it isn't on the canvas. */
export function openInKnowledge(nodeId: string): void {
  const store = useDesktopStore.getState();
  const existing = store.widgets.find(w => w.type === "knowledge");
  if (existing) {
    store.bringToFront(existing.id);
    window.dispatchEvent(new CustomEvent("kg:open-node", { detail: { id: nodeId } }));
  } else {
    try { sessionStorage.setItem("kg:pending-open", nodeId); } catch { /* storage unavailable */ }
    store.addWidget("knowledge", KNOWLEDGE_WIDGET_POSITION, KNOWLEDGE_WIDGET_SIZE, {});
  }
}
