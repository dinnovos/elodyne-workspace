import { useDesktopStore } from "../canvas/layout/store";
import { LAYOUT_TEMPLATES, computeLayout, type LayoutTemplate } from "../canvas/layout/layouts";
import { showToast } from "../hooks/toastStore";

// ---------------------------------------------------------------------------
// Layout icon — SVG derived from the template data
// ---------------------------------------------------------------------------

function LayoutIcon({ template }: { template: LayoutTemplate }) {
  const W = 44;
  const H = 30;
  const GAP = 1.5;

  const cellW = (W - GAP * (template.cols - 1)) / template.cols;
  const cellH = (H - GAP * (template.rows - 1)) / template.rows;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      {template.slots.map((slot, i) => (
        <rect
          key={i}
          x={slot.col * (cellW + GAP)}
          y={slot.row * (cellH + GAP)}
          width={Math.max(0, cellW * slot.colSpan + GAP * (slot.colSpan - 1))}
          height={Math.max(0, cellH * slot.rowSpan + GAP * (slot.rowSpan - 1))}
          rx={1.5}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// LayoutPicker panel
// ---------------------------------------------------------------------------

interface Props {
  onClose: () => void;
}

export function LayoutPicker({ onClose }: Props) {
  const widgets     = useDesktopStore(s => s.widgets);
  const batchArrange = useDesktopStore(s => s.batchArrange);
  const minimizeAll  = useDesktopStore(s => s.minimizeAll);
  const restoreAll   = useDesktopStore(s => s.restoreAll);

  function applyTemplate(template: LayoutTemplate) {
    const updates = computeLayout(template, widgets);
    if (updates.length === 0) {
      showToast("No hay widgets visibles para organizar");
      onClose();
      return;
    }
    batchArrange(updates);
    const extra = widgets.filter(w => !w.minimized).length - updates.length;
    if (extra > 0) {
      showToast(`Layout aplicado · ${extra} widget${extra > 1 ? "s" : ""} sin cambios`);
    }
    onClose();
  }

  function handleMinimizeAll() {
    minimizeAll();
    onClose();
  }

  function handleRestoreAll() {
    restoreAll();
    onClose();
  }

  const visibleCount = widgets.filter(w => !w.minimized).length;
  const minimizedCount = widgets.filter(w => w.minimized).length;

  return (
    <div className="qb-menu qb-layout-panel" role="dialog" aria-label="Organizar widgets">
      <div className="qb-menu-section">
        <span className="qb-menu-label">Organizar widgets</span>
        <div className="qblp-grid">
          {LAYOUT_TEMPLATES.map(t => (
            <button
              key={t.id}
              className="qblp-card"
              onClick={() => applyTemplate(t)}
              title={`${t.label} (${t.slots.length} slots)`}
              disabled={visibleCount === 0}
            >
              <span className="qblp-icon">
                <LayoutIcon template={t} />
              </span>
              <span className="qblp-label">{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="qb-menu-divider" />

      <div className="qblp-actions">
        <button
          className="qblp-action-btn"
          onClick={handleMinimizeAll}
          disabled={visibleCount === 0}
          title="Ocultar todos los widgets temporalmente"
        >
          <svg viewBox="0 0 14 14" fill="currentColor" width="12" height="12" aria-hidden="true">
            <rect x="1" y="6" width="12" height="2" rx="1"/>
          </svg>
          Minimizar todos
        </button>
        <button
          className="qblp-action-btn"
          onClick={handleRestoreAll}
          disabled={minimizedCount === 0}
          title="Restaurar todos los widgets minimizados"
        >
          <svg viewBox="0 0 14 14" fill="currentColor" width="12" height="12" aria-hidden="true">
            <rect x="1" y="1" width="12" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5"/>
            <rect x="4"  y="4" width="6"  height="6"  rx="1"/>
          </svg>
          Restaurar todos
        </button>
      </div>
    </div>
  );
}
