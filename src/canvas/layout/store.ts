import { create } from "zustand";
import type { Vec2, ViewportState } from "../engine/types";
import type { WidgetRecord, DesktopLayout, CanvasTab } from "./types";
import { LAYOUT_VERSION } from "./types";
import { MAIN_CANVAS_ID, MAIN_CANVAS_LABEL, emptyCanvas, withMainDesktop } from "./desktopKind";
import { saveLayout } from "./persistence";
import { PAN_ENABLED } from "../engine/viewport";
import { registry } from "../registry/registry";
import type { SnapZone } from "../engine/snap";
import { computeSnapRect } from "../engine/snap";
import { endTerminalSessions } from "../../widgets/terminal/sessions";

export interface SnapAssistState {
  /** The empty half-zone where the user will pick a widget to fill. */
  zone: "left" | "right";
  /** ID of the widget that just snapped — excluded from the candidates list. */
  excludeId: string;
}

function uid(): string {
  return `w-${crypto.randomUUID()}`;
}

function cid(): string {
  return `c-${crypto.randomUUID()}`;
}

/** Widget types that no longer exist: a saved desktop that still holds one drops it instead of showing "no registrado". */
export const RETIRED_WIDGET_TYPES: ReadonlySet<string> = new Set(["conversations"]);

function sanitizeWidgets(widgets: WidgetRecord[]): WidgetRecord[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight - 32;
  return widgets.filter(w => !RETIRED_WIDGET_TYPES.has(w.type)).map(w => ({
    ...w,
    pos: [
      Math.min(Math.max(0, w.pos[0]), Math.max(0, vw  - (w.size[0] ?? 280) - 4)),
      Math.min(Math.max(0, w.pos[1]), Math.max(0, vh  - (w.size[1] ?? 160) - 4)),
    ] as Vec2,
  }));
}


export interface DesktopStore {
  // Multi-canvas
  canvases: CanvasTab[];
  activeCanvasId: string;

  // Active canvas flat state — mirrors active canvas, kept for component compat
  widgets: WidgetRecord[];
  viewport: ViewportState;
  maxZ: number;

  // Canvas management
  addCanvas: (label?: string) => string;
  removeCanvas: (id: string) => void;
  /** Closes a tab: project desktops are hidden (layout kept), free desktops removed. */
  closeCanvas: (id: string) => void;
  /** Shows the project's desktop, creating it (with a terminal in the project folder) on first use. */
  openProjectDesktop: (projectId: string, projectName: string) => string;
  /**
   * Reconciles project desktops with the current project list: desktops of deleted
   * projects are removed, labels follow renamed projects unless renamed by the user.
   */
  syncProjectDesktops: (projects: { id: string; name: string }[]) => void;
  switchCanvas: (id: string) => void;
  renameCanvas: (id: string, label: string) => void;
  setBackgroundWidget: (canvasId: string, type: string | null, config?: Record<string, unknown>) => void;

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

  // Widget state reporting
  updateConfig: (id: string, partial: Record<string, unknown>) => void;
  batchArrange: (updates: Array<{ id: string; pos: Vec2; size: Vec2 }>) => void;
  focusOne: (id: string) => void;
  minimizeAll: () => void;
  restoreAll:  () => void;

  // Persistence
  loadLayout: (layout: DesktopLayout) => void;
  snapshot: () => DesktopLayout;

  // Ephemeral snap state — not persisted, cleared when drag ends
  snapZone: SnapZone;
  setSnapZone: (zone: SnapZone) => void;

  // Ephemeral snap-assist state — shown after a left/right snap to fill the other half
  snapAssist: SnapAssistState | null;
  setSnapAssist: (state: SnapAssistState | null) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedSave(state: Pick<DesktopStore, "snapshot">): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveLayout(state.snapshot()).catch(console.error);
  }, 500);
}

// Syncs current flat widgets/viewport/maxZ back into canvases for the active canvas.
function syncActive(
  s: Pick<DesktopStore, "canvases" | "activeCanvasId">,
  widgets: WidgetRecord[],
  viewport: ViewportState,
  maxZ: number,
): CanvasTab[] {
  return s.canvases.map(c =>
    c.id === s.activeCanvasId ? { ...c, widgets, viewport, maxZ } : c
  );
}

/** Margins that keep a new project desktop's widgets clear of the title bar and the bottom bar. */
const PROJECT_DESKTOP_TOP = 48;
const PROJECT_DESKTOP_BOTTOM = 110;
const PROJECT_DESKTOP_GAP = 16;

/**
 * A new project desktop: a terminal in the project's folder and, beside it, the project's
 * History. Both read the project from the desktop, so they need no config of their own.
 */
function makeProjectCanvas(id: string, projectId: string, projectName: string): CanvasTab {
  const width = typeof window !== "undefined" ? window.innerWidth : 1440;
  const height = typeof window !== "undefined" ? window.innerHeight : 900;
  const usableH = Math.max(320, height - PROJECT_DESKTOP_TOP - PROJECT_DESKTOP_BOTTOM);
  const usableW = width - PROJECT_DESKTOP_GAP * 3;
  const terminalW = Math.round(usableW * 0.56);
  const terminal: WidgetRecord = {
    id: uid(), type: "terminal",
    pos: [PROJECT_DESKTOP_GAP, PROJECT_DESKTOP_TOP],
    size: [terminalW, usableH],
    zIndex: 11, minimized: false, maximized: false, savedRect: null, config: {},
  };
  const history: WidgetRecord = {
    id: uid(), type: "history",
    pos: [PROJECT_DESKTOP_GAP * 2 + terminalW, PROJECT_DESKTOP_TOP],
    size: [usableW - terminalW, usableH],
    zIndex: 12, minimized: false, maximized: false, savedRect: null, config: {},
  };
  return {
    id,
    label: projectName,
    projectId,
    widgets: [terminal, history],
    viewport: { x: 0, y: 0, zoom: 1 },
    maxZ: 12,
  };
}

/**
 * Activates the nearest visible desktop after `leavingId` was closed or removed.
 * `before` is the list as it was (for the position), `after` the new list.
 */
function activateAfterLeaving(
  set: (partial: Partial<DesktopStore>) => void,
  before: CanvasTab[],
  leavingId: string,
  after: CanvasTab[],
): void {
  const idx = Math.max(0, before.findIndex(c => c.id === leavingId));
  const visible = after.filter(c => !c.hidden);
  const next = visible.find(c => after.indexOf(c) >= idx) ?? visible[visible.length - 1];
  if (!next) return;
  set({
    canvases: after,
    activeCanvasId: next.id,
    widgets: next.widgets,
    viewport: PAN_ENABLED ? next.viewport : { x: 0, y: 0, zoom: 1 },
    maxZ: next.maxZ,
  });
}

export const useDesktopStore = create<DesktopStore>((set, get) => ({
  canvases: [emptyCanvas(MAIN_CANVAS_ID, MAIN_CANVAS_LABEL)],
  activeCanvasId: MAIN_CANVAS_ID,
  widgets: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  maxZ: 10,
  snapZone: null,
  setSnapZone(zone) { set({ snapZone: zone }); },
  snapAssist: null,
  setSnapAssist(state) { set({ snapAssist: state }); },

  // ── Canvas management ───────────────────────────────────────────────────────

  addCanvas(label) {
    const id = cid();
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    const canvas = emptyCanvas(id, label ?? `Canvas ${canvases.length + 1}`);
    set({
      canvases: [...syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ), canvas],
      activeCanvasId: id,
      widgets: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      maxZ: 10,
    });
    debouncedSave(get());
    return id;
  },

  removeCanvas(id) {
    if (id === MAIN_CANVAS_ID) return; // the main desktop always exists
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    const synced = syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ);
    const remaining = synced.filter(c => c.id !== id);
    if (!remaining.some(c => !c.hidden)) return; // always keep one visible desktop
    endTerminalSessions(synced.find(c => c.id === id)?.widgets ?? []);

    if (id !== activeCanvasId) {
      set({ canvases: remaining });
    } else {
      activateAfterLeaving(set, canvases, id, remaining);
    }
    debouncedSave(get());
  },

  closeCanvas(id) {
    if (id === MAIN_CANVAS_ID) return; // the main desktop always exists
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    const target = canvases.find(c => c.id === id);
    if (!target) return;
    if (!target.projectId) {
      get().removeCanvas(id);
      return;
    }
    const synced = syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ)
      .map(c => (c.id === id ? { ...c, hidden: true } : c));
    if (!synced.some(c => !c.hidden)) return; // always keep one visible desktop

    if (id !== activeCanvasId) {
      set({ canvases: synced });
    } else {
      activateAfterLeaving(set, canvases, id, synced);
    }
    debouncedSave(get());
  },

  openProjectDesktop(projectId, projectName) {
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    const synced = syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ);
    const existing = synced.find(c => c.projectId === projectId);

    const desktop: CanvasTab = existing
      ? { ...existing, hidden: false }
      : makeProjectCanvas(cid(), projectId, projectName);
    const nextCanvases = existing
      ? synced.map(c => (c.id === existing.id ? desktop : c))
      : [...synced, desktop];

    set({
      canvases: nextCanvases,
      activeCanvasId: desktop.id,
      widgets: desktop.widgets,
      viewport: PAN_ENABLED ? desktop.viewport : { x: 0, y: 0, zoom: 1 },
      maxZ: desktop.maxZ,
    });
    debouncedSave(get());
    return desktop.id;
  },

  syncProjectDesktops(projects) {
    const names = new Map(projects.map(p => [p.id, p.name]));
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    let changed = false;
    const synced = syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ);
    const kept = synced
      .filter(c => {
        const orphan = !!c.projectId && !names.has(c.projectId);
        if (orphan) {
          changed = true;
          endTerminalSessions(c.widgets);
        }
        return !orphan;
      })
      .map(c => {
        const name = c.projectId ? names.get(c.projectId) : undefined;
        if (name && !c.customLabel && c.label !== name) {
          changed = true;
          return { ...c, label: name };
        }
        return c;
      });
    if (!changed) return;

    // Never end up without a visible desktop (e.g. the only open one belonged to a
    // project that was just deleted): the main desktop is the one that is always there.
    const withVisible = kept.some(c => !c.hidden)
      ? kept
      : withMainDesktop(kept, activeCanvasId).canvases;

    if (withVisible.some(c => c.id === activeCanvasId && !c.hidden)) {
      set({ canvases: withVisible });
    } else {
      activateAfterLeaving(set, canvases, activeCanvasId, withVisible);
    }
    debouncedSave(get());
  },

  switchCanvas(id) {
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    if (id === activeCanvasId) return;
    const target = canvases.find(c => c.id === id);
    if (!target) return;
    set({
      canvases: syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ),
      activeCanvasId: id,
      widgets: target.widgets,
      viewport: PAN_ENABLED ? target.viewport : { x: 0, y: 0, zoom: 1 },
      maxZ: target.maxZ,
    });
  },

  renameCanvas(id, label) {
    // A renamed project desktop keeps the user's name instead of following the project's.
    set(s => ({
      canvases: s.canvases.map(c => c.id === id ? { ...c, label, customLabel: c.projectId ? true : c.customLabel } : c),
    }));
    debouncedSave(get());
  },

  setBackgroundWidget(canvasId, type, config = {}) {
    set(s => ({
      canvases: s.canvases.map(c =>
        c.id === canvasId
          ? { ...c, backgroundWidget: type ? { type, config } : undefined }
          : c
      ),
    }));
    debouncedSave(get());
  },

  // ── Widget lifecycle ────────────────────────────────────────────────────────

  addWidget(type, pos = [80, 80], size, config = {}) {
    const def = registry.get(type);

    // Enforce singleton: return existing widget id without creating a duplicate.
    if (def?.singleton) {
      const existing = get().widgets.find(w => w.type === type);
      if (existing) return existing.id;
    }

    const id = uid();
    const defaultSize: Vec2 = size ?? def?.defaultSize ?? [420, 520];
    const record: WidgetRecord = {
      id, type, pos,
      size: defaultSize,
      zIndex: get().maxZ + 1,
      minimized: false,
      maximized: false,
      savedRect: null,
      config,
    };
    set(s => {
      const newWidgets = [...s.widgets, record];
      const newMaxZ = s.maxZ + 1;
      return {
        widgets: newWidgets,
        maxZ: newMaxZ,
        canvases: syncActive(s, newWidgets, s.viewport, newMaxZ),
      };
    });
    debouncedSave(get());
    return id;
  },

  removeWidget(id) {
    endTerminalSessions(get().widgets.filter(w => w.id === id));
    set(s => {
      const newWidgets = s.widgets.filter(w => w.id !== id);
      return {
        widgets: newWidgets,
        canvases: syncActive(s, newWidgets, s.viewport, s.maxZ),
      };
    });
    debouncedSave(get());
  },

  updatePosition(id, pos) {
    set(s => {
      const newWidgets = s.widgets.map(w => w.id === id ? { ...w, pos } : w);
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  updateSize(id, size) {
    set(s => {
      const newWidgets = s.widgets.map(w => w.id === id ? { ...w, size } : w);
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  setMinimized(id, value) {
    set(s => {
      const newWidgets = s.widgets.map(w => {
        if (w.id !== id) return w;
        if (value && w.maximized) {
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
      });
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  setMaximized(id, value, stageSize) {
    set(s => {
      const newWidgets = s.widgets.map(w => {
        if (w.id !== id) return w;
        if (value) {
          const stage = stageSize ?? [window.innerWidth, window.innerHeight];
          // Use the same rect as the drag-to-snap "maximize" zone for consistency
          const { pos, size } = computeSnapRect("maximize", stage[0], stage[1]);
          return {
            ...w,
            maximized: true,
            minimized: false,
            savedRect: w.savedRect ?? { pos: w.pos, size: w.size },
            pos,
            size,
          };
        }
        return {
          ...w,
          maximized: false,
          minimized: false,
          pos:  w.savedRect?.pos  ?? w.pos,
          size: w.savedRect?.size ?? w.size,
          savedRect: null,
        };
      });
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  bringToFront(id) {
    let next = 0;
    set(s => {
      next = s.maxZ + 1;
      const newWidgets = s.widgets.map(w => w.id === id ? { ...w, zIndex: next } : w);
      return {
        widgets: newWidgets,
        maxZ: next,
        canvases: syncActive(s, newWidgets, s.viewport, next),
      };
    });
    return next;
  },

  updateViewport(viewport) {
    set(s => ({
      viewport,
      canvases: syncActive(s, s.widgets, viewport, s.maxZ),
    }));
    debouncedSave(get());
  },

  updateConfig(id, partial) {
    set(s => {
      const newWidgets = s.widgets.map(w =>
        w.id === id ? { ...w, config: { ...w.config, ...partial } } : w
      );
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  batchArrange(updates) {
    const index = new Map(updates.map(u => [u.id, u]));
    set(s => {
      const newWidgets = s.widgets.map(w => {
        const u = index.get(w.id);
        return u ? { ...w, pos: u.pos, size: u.size, minimized: false, maximized: false } : w;
      });
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  focusOne(id) {
    set(s => {
      const newMaxZ = s.maxZ + 1;
      const newWidgets = s.widgets.map(w => {
        if (w.id === id) {
          const stage: Vec2 = [window.innerWidth, window.innerHeight];
          const w80 = Math.round(stage[0] * 0.8);
          const h80 = Math.round(stage[1] * 0.8);
          return {
            ...w,
            maximized: true,
            minimized: false,
            zIndex: newMaxZ,
            savedRect: w.savedRect ?? { pos: w.pos, size: w.size },
            pos: [Math.round((stage[0] - w80) / 2), Math.round((stage[1] - h80) / 2)] as Vec2,
            size: [w80, h80] as Vec2,
          };
        }
        return { ...w, minimized: true, maximized: false };
      });
      return {
        maxZ: newMaxZ,
        widgets: newWidgets,
        canvases: syncActive(s, newWidgets, s.viewport, newMaxZ),
      };
    });
    debouncedSave(get());
  },

  minimizeAll() {
    set(s => {
      const newWidgets = s.widgets.map(w => ({
        ...w,
        minimized: true,
        maximized: false,
        pos:  w.savedRect?.pos  ?? w.pos,
        size: w.savedRect?.size ?? w.size,
        savedRect: null,
      }));
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  restoreAll() {
    set(s => {
      const newWidgets = s.widgets.map(w => ({ ...w, minimized: false }));
      return { widgets: newWidgets, canvases: syncActive(s, newWidgets, s.viewport, s.maxZ) };
    });
    debouncedSave(get());
  },

  loadLayout(layout) {
    if (layout.canvases && layout.canvases.length > 0) {
      // v1.1+ multi-canvas format. The main desktop always exists, even in layouts saved
      // before it was named (`canvas-1`) or after its tab was closed by an older version.
      const normalized = withMainDesktop(layout.canvases, layout.activeCanvasId);
      const loaded = normalized.canvases;
      const activeId = normalized.activeCanvasId ?? loaded[0].id;
      const active = loaded.find(c => c.id === activeId && !c.hidden)
        ?? loaded.find(c => !c.hidden)
        ?? loaded[0];
      // Sanitize all canvases so off-screen widgets are clamped regardless of activation order
      const allSanitized = loaded.map(c => ({ ...c, widgets: sanitizeWidgets(c.widgets) }));
      const sanitizedActive = allSanitized.find(c => c.id === active.id)!;
      const viewport = PAN_ENABLED ? sanitizedActive.viewport : { x: 0, y: 0, zoom: 1 };
      set({
        canvases: allSanitized.map(c => c.id === active.id ? { ...c, viewport } : c),
        activeCanvasId: active.id,
        widgets: sanitizedActive.widgets,
        viewport,
        maxZ: sanitizedActive.maxZ,
      });
    } else if (layout.widgets) {
      // v1.0 legacy single-canvas — migrate automatically
      const maxZ = layout.widgets.reduce((m, w) => Math.max(m, w.zIndex), 10);
      const viewport = PAN_ENABLED
        ? (layout.viewport ?? { x: 0, y: 0, zoom: 1 })
        : { x: 0, y: 0, zoom: 1 };
      const sanitized = sanitizeWidgets(layout.widgets);
      const firstCanvas: CanvasTab = {
        id: MAIN_CANVAS_ID,
        label: MAIN_CANVAS_LABEL,
        widgets: sanitized,
        viewport,
        maxZ,
      };
      set({
        canvases: [firstCanvas],
        activeCanvasId: MAIN_CANVAS_ID,
        widgets: sanitized,
        viewport,
        maxZ,
      });
    }
  },

  snapshot() {
    const { canvases, activeCanvasId, widgets, viewport, maxZ } = get();
    const updatedCanvases = syncActive({ canvases, activeCanvasId }, widgets, viewport, maxZ);
    return { version: LAYOUT_VERSION, canvases: updatedCanvases, activeCanvasId };
  },
}));

/**
 * Project of the active desktop, or `null` on a free desktop. Widgets render on the active
 * desktop only, so this is "the project this widget is scoped to".
 */
export function useDesktopProjectId(): string | null {
  return useDesktopStore(s => s.canvases.find(c => c.id === s.activeCanvasId)?.projectId ?? null);
}
