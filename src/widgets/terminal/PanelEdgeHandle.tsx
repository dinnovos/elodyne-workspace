// The edge between a side panel and the terminal: dragged to resize, double click (or Enter) to fold.
// While dragging it says the width, and under the minimum it says that letting go folds the panel.

import { type PanelEdge } from "./usePanels";

interface Props {
  edge: PanelEdge;
  label: string;
}

export function PanelEdgeHandle({ edge, label }: Props) {
  const { dragging, foldOnRelease } = edge;
  return (
    <div
      className={`tw-resizer${dragging ? " tw-resizer--active" : ""}${foldOnRelease ? " tw-resizer--fold" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={edge.min}
      aria-valuemax={edge.max}
      aria-valuenow={edge.width}
      title="Arrastra para cambiar el ancho · doble clic para plegar"
      tabIndex={0}
      {...edge.separatorProps}
    >
      {dragging && (
        <span className="tw-edge-tip" role="status">
          {foldOnRelease ? "Suelta para plegar" : `${edge.width} px`}
        </span>
      )}
    </div>
  );
}
