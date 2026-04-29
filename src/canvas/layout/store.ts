import { create } from "zustand";
import type { Vec2, ViewportState } from "../engine/types";
import type { WidgetRecord, DesktopLayout } from "./types";
import { LAYOUT_VERSION } from "./types";
import { saveLayout } from "./persistence";
import { PAN_ENABLED } from "../engine/viewport";
import { registry } from "../registry/registry";

export interface DesktopStore {
  widgets: WidgetRecord[];
  viewport: ViewportState;
  maxZ: number;
  /** Runtime widget states reported by each widget — NOT persisted to disk. */
  widgetStates: Record<string, Record<string, unknown>>;

  // Widget lifecycle
  addWidget: (type: string, pos?: Vec2, size?: Vec2, config?: Record<string, unknown>) => string;
  removeWidget: (id: string) => void;

  // Position / size — called from drag/resize, triggers debounced save
  updatePosition: (id: string, pos: Vec2) => void;
  updateSize: (id: string, size: Vec2) => void;

  // Window states
  setMinimized: (id: string, value: boolean) => void;
  setMaximized: (id: string, value: boolean, stageSize?: Vec2) => void;

  // Z-order
  bringToFront: (id: string) => number;

  // Viewport
  updateViewport: (viewport: ViewportState) => void;

  // Widget state reporting — called by each widget to expose internal state to the agent
  setWidgetState: (id: string, state: Record<string, unknown>) => void;
  // Update persisted config of a widget (e.g. content of a dynamic widget)
  updateConfig: (id: string, partial: Record<string, unknown>) => void;
  // Batch-apply position+size changes in a single store update (for layout commands)
  batchArrange: (updates: Array<{ id: string; pos: Vec2; size: Vec2 }>) => void;
  // Maximize one widget and minimize all others in a single update
  focusOne: (id: string) => void;
  // Minimize / restore all widgets at once
  minimizeAll: () => void;
  restoreAll:  () => void;

  // Persistence
  loadLayout: (layout: DesktopLayout) => void;
  snapshot: () => DesktopLayout;
  /** Full canvas snapshot including runtime widget states — sent to the agent via WS. */
  canvasSnapshot: () => DesktopLayout & { widget_states: Record<string, Record<string, unknown>> };
}

function uid(): string {
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedSave(state: Pick<DesktopStore, "snapshot">): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveLayout(state.snapshot()).catch(console.error);
  }, 500);
}

export const useDesktopStore = create<DesktopStore>((set, get) => ({
  widgets: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  maxZ: 10,
  widgetStates: {},

  addWidget(type, pos = [80, 80], size, config = {}) {
    const id = uid();
    const defaultSize: Vec2 = size ?? registry.get(type)?.defaultSize ?? [420, 520];
    const record: WidgetRecord = {
      id, type, pos,
      size: defaultSize,
      zIndex: get().maxZ + 1,
      minimized: false,
      maximized: false,
      savedRect: null,
      config,
    };
    set(s => ({ widgets: [...s.widgets, record], maxZ: s.maxZ + 1 }));
    debouncedSave(get());
    return id;
  },

  removeWidget(id) {
    set(s => {
      const { [id]: _, ...rest } = s.widgetStates;
      return { widgets: s.widgets.filter(w => w.id !== id), widgetStates: rest };
    });
    debouncedSave(get());
  },

  updatePosition(id, pos) {
    set(s => ({
      widgets: s.widgets.map(w => w.id === id ? { ...w, pos } : w),
    }));
    debouncedSave(get());
  },

  updateSize(id, size) {
    set(s => ({
      widgets: s.widgets.map(w => w.id === id ? { ...w, size } : w),
    }));
    debouncedSave(get());
  },

  setMinimized(id, value) {
    set(s => ({
      widgets: s.widgets.map(w => {
        if (w.id !== id) return w;
        if (value && w.maximized) {
          // Restore from maximized first, then minimize
          return {
            ...w,
            minimized: true,
            maximized: false,
            pos:  w.savedRect?.pos  ?? w.pos,
            size: w.savedRect?.size ?? w.size,
            savedRect: null,
          };
        }
        return { ...w, minimized: value };
      }),
    }));
    debouncedSave(get());
  },

  setMaximized(id, value, stageSize) {
    set(s => ({
      widgets: s.widgets.map(w => {
        if (w.id !== id) return w;
        if (value) {
          const stage = stageSize ?? [window.innerWidth, window.innerHeight];
          const w80 = Math.round(stage[0] * 0.8);
          const h80 = Math.round(stage[1] * 0.8);
          const x   = Math.round((stage[0] - w80) / 2);
          const y   = Math.round((stage[1] - h80) / 2);
          return {
            ...w,
            maximized: true,
            minimized: false,
            savedRect: w.savedRect ?? { pos: w.pos, size: w.size },
            pos:  [x, y] as Vec2,
            size: [w80, h80] as Vec2,
          };
        }
        // Restore from maximized
        return {
          ...w,
          maximized: false,
          minimized: false,
          pos:  w.savedRect?.pos  ?? w.pos,
          size: w.savedRect?.size ?? w.size,
          savedRect: null,
        };
      }),
    }));
    debouncedSave(get());
  },

  bringToFront(id) {
    const next = get().maxZ + 1;
    set(s => ({
      widgets: s.widgets.map(w => w.id === id ? { ...w, zIndex: next } : w),
      maxZ: next,
    }));
    return next;
  },

  updateViewport(viewport) {
    set({ viewport });
    debouncedSave(get());
  },

  loadLayout(layout) {
    const maxZ = layout.widgets.reduce((m, w) => Math.max(m, w.zIndex), 10);
    const viewport = PAN_ENABLED ? layout.viewport : { x: 0, y: 0, zoom: 1 };
    // Clamp positions so no widget starts hidden under the app titlebar or off-screen.
    const vw = window.innerWidth;
    const vh = window.innerHeight - 32; // ed-world starts at 32px
    const sanitized = layout.widgets.map(w => ({
      ...w,
      pos: [
        Math.min(Math.max(0, w.pos[0]), Math.max(0, vw  - (w.size[0] ?? 280) - 4)),
        Math.min(Math.max(0, w.pos[1]), Math.max(0, vh  - (w.size[1] ?? 160) - 4)),
      ] as Vec2,
    }));
    set({ widgets: sanitized, viewport, maxZ });
  },

  setWidgetState(id, state) {
    set(s => ({ widgetStates: { ...s.widgetStates, [id]: state } }));
  },

  updateConfig(id, partial) {
    set(s => ({
      widgets: s.widgets.map(w =>
        w.id === id ? { ...w, config: { ...w.config, ...partial } } : w
      ),
    }));
    debouncedSave(get());
  },

  batchArrange(updates) {
    const index = new Map(updates.map(u => [u.id, u]));
    set(s => ({
      widgets: s.widgets.map(w => {
        const u = index.get(w.id);
        return u ? { ...w, pos: u.pos, size: u.size, minimized: false, maximized: false } : w;
      }),
    }));
    debouncedSave(get());
  },

  focusOne(id) {
    set(s => ({
      maxZ: s.maxZ + 1,
      widgets: s.widgets.map(w => {
        if (w.id === id) {
          const stage: Vec2 = [window.innerWidth, window.innerHeight];
          const w80 = Math.round(stage[0] * 0.8);
          const h80 = Math.round(stage[1] * 0.8);
          return {
            ...w,
            maximized: true,
            minimized: false,
            zIndex: s.maxZ + 1,
            savedRect: w.savedRect ?? { pos: w.pos, size: w.size },
            pos: [Math.round((stage[0] - w80) / 2), Math.round((stage[1] - h80) / 2)] as Vec2,
            size: [w80, h80] as Vec2,
          };
        }
        return { ...w, minimized: true, maximized: false };
      }),
    }));
    debouncedSave(get());
  },

  minimizeAll() {
    set(s => ({
      widgets: s.widgets.map(w => ({
        ...w,
        minimized: true,
        maximized: false,
        pos:  w.savedRect?.pos  ?? w.pos,
        size: w.savedRect?.size ?? w.size,
        savedRect: null,
      })),
    }));
    debouncedSave(get());
  },

  restoreAll() {
    set(s => ({
      widgets: s.widgets.map(w => ({ ...w, minimized: false })),
    }));
    debouncedSave(get());
  },

  snapshot() {
    const { widgets, viewport } = get();
    return { version: LAYOUT_VERSION, viewport, widgets };
  },

  canvasSnapshot() {
    const { widgets, viewport, widgetStates } = get();
    return {
      version: LAYOUT_VERSION,
      viewport,
      screen_size: { width: window.innerWidth, height: window.innerHeight },
      widgets,
      widget_states: widgetStates,
    };
  },
}));
