// The graph of what came out of the conversation: the same graph the History widget draws (RelationsView),
// centred on the conversation itself, so its saved items are the first ring and what they touch the second.
// "Centrar aquí" walks to another neighbourhood and "← Atrás" comes back; a saved item asked to be seen
// here (`focus`) becomes the centre. The detail of an item is the History modal, with its connections.

import { useEffect, useState } from "react";
import type { Entity } from "../history/api";
import { EntityOpener } from "../history/EntityOpener";
import { RelationsView } from "../history/RelationsView";
import type { ItemActions } from "./useItemActions";
import "../history/HistoryWidget.css";

/** Asks the tab to show the neighbourhood of an item; `nonce` makes asking twice for the same one count. */
export interface GraphFocus {
  id: string;
  nonce: number;
}

export function RelationsTab({ conversationId, projectId, actions, focus }: {
  conversationId: string; projectId: string | null; actions: ItemActions; focus: GraphFocus | null;
}) {
  /** The way walked: the conversation first, the centre last. */
  const [path, setPath] = useState<string[]>([conversationId]);
  const [opened, setOpened] = useState<Entity | null>(null);

  // Another conversation in the same terminal (after /clear) starts over.
  useEffect(() => { setPath([conversationId]); }, [conversationId]);
  useEffect(() => {
    if (!focus) return;
    setPath(focus.id === conversationId ? [conversationId] : [conversationId, focus.id]);
  }, [focus, conversationId]);

  const centre = path[path.length - 1];
  const recentre = (id: string) => setPath(p => (p[p.length - 1] === id ? p : [...p, id]));

  return (
    <>
      <RelationsView
        centerId={centre}
        onOpen={recentre}
        onBack={path.length > 1 ? () => setPath(p => p.slice(0, -1)) : undefined}
        onOpenEntity={setOpened}
      />
      {opened && (
        <EntityOpener
          entity={opened}
          projectId={projectId ?? ""}
          actions={actions}
          onOpenRelations={id => { setOpened(null); recentre(id); }}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
