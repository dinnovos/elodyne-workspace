// Relations mode: the graph, flat or in 3D. The person's choice is remembered; where the browser
// cannot draw in 3D (no WebGL, or the graphics were taken away) it is flat. The graph is loaded on demand.

import { Suspense, lazy, useCallback, useState } from "react";
import type { Entity } from "./api";
import { initialMode, saveMode, type GraphMode } from "./graph/mode";
import { webglAvailable } from "./graph/webgl";

const RelationsGraph = lazy(() => import("./RelationsGraph").then(m => ({ default: m.RelationsGraph })));

interface Props {
  centerId: string;
  onOpen: (id: string) => void;
  onBack?: () => void;
  onShowInTimeline?: (entity: Entity) => void;
  onShowPerson?: (personId: string) => void;
  onSearch?: () => void;
  onOpenEntity: (entity: Entity) => void;
}

export function RelationsView(props: Props) {
  const [canUse3d, setCanUse3d] = useState(webglAvailable);
  const [mode, setMode] = useState<GraphMode>(() => initialMode(canUse3d));
  const choose = useCallback((next: GraphMode) => { saveMode(next); setMode(next); }, []);
  // Losing the graphics is not a choice: it is flat for now and the saved preference stays.
  const unavailable = useCallback(() => { setCanUse3d(false); setMode("2d"); }, []);
  return (
    <Suspense fallback={<div className="hw-empty">Cargando…</div>}>
      <RelationsGraph {...props} mode={mode} canUse3d={canUse3d} onModeChange={choose} onUnavailable={unavailable} />
    </Suspense>
  );
}
