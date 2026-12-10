// What the screen around the graph asks of whatever draws it, the same for the 3D scene and the
// flat one: it is given the graph, where each node sits and what is visible, and tells back what
// was clicked. Neither knows React, the server or what a relation is called.

import type { GraphEdge } from "../api";
import type { Point3 } from "./layout";
import type { GraphIndex } from "./model";
import type { GraphPalette } from "./palette";

export interface SceneCallbacks {
  /** A node was clicked (its id), or the empty space (null). */
  onSelect: (id: string | null) => void;
  /** A node was double-clicked: the person wants its content. */
  onOpen: (id: string) => void;
  /** The browser took the graphics context away (it will not come back by itself). */
  onContextLost: () => void;
}

export interface SceneOptions {
  /** How a relation reads from the selected node ("Salió de", "Generó"...). */
  edgeText: (edge: GraphEdge, selectedId: string) => string;
  reducedMotion: boolean;
}

export interface GraphView {
  /** Draws a graph where `positions` says. Selection and camera are kept when they still make sense. */
  setGraph(index: GraphIndex, positions: ReadonlyMap<string, Point3>): void;
  /** What the filters leave on screen. */
  setVisible(visible: ReadonlySet<string>): void;
  /** Marks a node as the selected one (null clears it); `fly` moves the camera to it. */
  setSelection(id: string | null, fly: boolean): void;
  /** The whole graph in view. */
  fit(animate?: boolean): void;
  /** Makes these nodes announce themselves with a ripple: they arrived while the graph was open. */
  pulse(ids: Iterable<string>): void;
  setOptions(options: Partial<SceneOptions>): void;
  /** The colours of the theme, for a view that cannot read them from the stylesheet by itself. */
  setPalette?(palette: GraphPalette): void;
  dispose(): void;
}
