import { useState } from "react";
import { useDock } from "./useDock";
import "./Dock.css";

export function Dock() {
  const [open, setOpen] = useState(false);
  const { addWidgetByType, openTypes, widgets, backgroundType } = useDock(() => setOpen(false));

  return (
    <div className="dock">
      {open && (
        <>
          <div className="dock-backdrop" onClick={() => setOpen(false)} />
          <div className="dock-panel">
            <p className="dock-panel-title">Agregar widget</p>
            <div className="dock-list">
              {widgets.map(w => {
                const isBackground = backgroundType === w.type;
                return (
                  <button
                    key={w.type}
                    className={[
                      "dock-item",
                      openTypes.has(w.type) ? "dock-item--open"       : "",
                      isBackground          ? "dock-item--background" : "",
                    ].filter(Boolean).join(" ")}
                    onClick={() => addWidgetByType(w.type)}
                    disabled={isBackground}
                    title={isBackground ? "Ya es el widget de fondo en este canvas" : undefined}
                  >
                    <span
                      className="dock-item-icon"
                      dangerouslySetInnerHTML={{ __html: w.icon }}
                    />
                    <span className="dock-item-label">{w.label}</span>
                    {isBackground && (
                      <span className="dock-item-bg-badge">fondo</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      <button
        className={`dock-fab${open ? " dock-fab--open" : ""}`}
        onClick={() => setOpen(v => !v)}
        title="Agregar widget"
        aria-label="Abrir lanzador de widgets"
      >
        <span className="dock-fab-plus">+</span>
      </button>
    </div>
  );
}
