// Relations mode: the 3D graph where the browser can draw it, the list where it cannot (no WebGL,
// or the graphics were taken away). The graph is loaded on demand: the list does not pay for it.

import { Suspense, lazy, useState } from "react";
import type { Entity } from "./api";
import { Relations } from "./Relations";
import { webglAvailable } from "./graph/webgl";

const RelationsGraph = lazy(() => import("./RelationsGraph").then(m => ({ default: m.RelationsGraph })));

interface Props {
  centerId: string;
  trail: string[];
  onOpen: (id: string) => void;
  onBack: () => void;
  onShowInTimeline: (entity: Entity) => void;
  onShowPerson?: (personId: string) => void;
  onSearch?: () => void;
  onOpenEntity: (entity: Entity) => void;
}

export function RelationsView({ onOpenEntity, trail, ...shared }: Props) {
  const [graphics, setGraphics] = useState(webglAvailable);
  if (!graphics) {
    return (
      <>
        <div className="hw-note">Este equipo no puede dibujar el grafo en 3D: se muestran las relaciones en lista.</div>
        <Relations trail={trail} {...shared} />
      </>
    );
  }
  return (
    <Suspense fallback={<div className="hw-empty">Cargando…</div>}>
      <RelationsGraph {...shared} onOpenEntity={onOpenEntity} onUnavailable={() => setGraphics(false)} />
    </Suspense>
  );
}
