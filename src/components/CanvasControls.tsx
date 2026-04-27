import { useState, useRef, type RefObject } from "react";
import type { ViewportHandle } from "../canvas/engine/viewport";
import { PAN_ENABLED } from "../canvas/engine/viewport";
import { useDesktopStore } from "../canvas/layout/store";
import { useTheme, THEMES } from "../hooks/useTheme";
import { useOpacity } from "../hooks/useOpacity";
import { useBackground } from "../hooks/useBackground";
import { useClickOutside } from "../hooks/useClickOutside";
import { BACKGROUNDS } from "../canvas/renderer/backgrounds";
import { setSfxEnabled, isSfxEnabled } from "../hooks/sfx";
import "./CanvasControls.css";

interface Props {
  viewportRef: RefObject<ViewportHandle | null>;
}

export function CanvasControls({ viewportRef }: Props) {
  const zoom = useDesktopStore(s => s.viewport.zoom);
  const pct  = Math.round(zoom * 100);
  const { theme, setTheme }           = useTheme();
  const { opacity, setOpacity }       = useOpacity();
  const { background, setBackground } = useBackground();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [sliderOpen, setSliderOpen] = useState(false);
  const [bgOpen,     setBgOpen]     = useState(false);
  const [sfxOn,      setSfxOn]      = useState(isSfxEnabled);

  const pickerRef = useRef<HTMLDivElement>(null);
  const bgRef     = useRef<HTMLDivElement>(null);

  const zoomIn    = () => viewportRef.current?.zoomIn();
  const zoomOut   = () => viewportRef.current?.zoomOut();
  const resetZoom = () => viewportRef.current?.resetZoom();

  useClickOutside(pickerRef, () => setPickerOpen(false), pickerOpen);
  useClickOutside(bgRef,     () => setBgOpen(false),     bgOpen);

  return (
    <div className="canvas-controls">
      {/* ── Zoom (only shown when pan/zoom is enabled) ────────────── */}
      {PAN_ENABLED && <>
        <button className="cc-btn" title="Reducir zoom" onClick={zoomOut}>
          <svg viewBox="0 0 12 2" fill="currentColor"><rect width="12" height="2" rx="1"/></svg>
        </button>

        <button
          className={`cc-zoom${zoom !== 1 ? " cc-zoom--active" : ""}`}
          title="Restaurar zoom"
          onClick={resetZoom}
          disabled={zoom === 1}
        >
          {pct}%
        </button>

        <button className="cc-btn" title="Aumentar zoom" onClick={zoomIn}>
          <svg viewBox="0 0 12 12" fill="currentColor">
            <rect x="5" y="0" width="2" height="12" rx="1"/>
            <rect x="0" y="5" width="12" height="2" rx="1"/>
          </svg>
        </button>

        <div className="cc-divider" />
      </>}

      {/* ── Background opacity ────────────────────────────────────── */}
      <div className={`cc-opacity-wrap${sliderOpen ? " cc-opacity-wrap--open" : ""}`}>
        <input
          type="range"
          className="cc-opacity-slider"
          min={0} max={100} step={1}
          value={opacity}
          onChange={e => setOpacity(Number(e.target.value))}
          title={`Opacidad: ${opacity}%`}
          style={{ "--val": opacity } as React.CSSProperties}
        />
        <span className="cc-opacity-label">{opacity}%</span>
      </div>

      <button
        className={`cc-btn${sliderOpen ? " cc-btn--active" : ""}`}
        title="Opacidad del fondo"
        onClick={() => setSliderOpen(v => !v)}
      >
        <svg viewBox="0 0 12 12" fill="currentColor">
          <circle cx="6" cy="6" r="4.5" opacity={opacity / 100 * 0.85 + 0.15}/>
          <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.6"/>
        </svg>
      </button>

      <div className="cc-divider" />

      {/* ── Animated background picker ────────────────────────────── */}
      <div className="cc-theme-wrap" ref={bgRef}>
        {bgOpen && (
          <div className="cc-theme-picker cc-bg-picker">
            {BACKGROUNDS.map(b => (
              <button
                key={b.id}
                className={`cc-bg-card${background === b.id ? " cc-bg-card--active" : ""}`}
                title={b.label}
                onClick={() => { setBackground(b.id); setBgOpen(false); }}
              >
                <span
                  className="cc-bg-preview"
                  style={{ background: b.color }}
                />
                <span className="cc-bg-label">{b.label}</span>
              </button>
            ))}
          </div>
        )}

        <button
          className={`cc-btn${bgOpen ? " cc-btn--active" : ""}`}
          title="Fondo animado"
          onClick={() => setBgOpen(v => !v)}
        >
          <svg viewBox="0 0 12 12" fill="currentColor">
            <path d="M1 9L4 5l2.5 3L8.5 5 11 9H1z" opacity="0.7"/>
            <circle cx="9" cy="3" r="1.5"/>
          </svg>
        </button>
      </div>

      <div className="cc-divider" />

      {/* ── Sound effects toggle ──────────────────────────────────── */}
      <button
        className={`cc-btn${sfxOn ? " cc-btn--active" : ""}`}
        title={sfxOn ? "Desactivar sonidos" : "Activar sonidos"}
        onClick={() => {
          const next = !sfxOn;
          setSfxOn(next);
          setSfxEnabled(next);
        }}
      >
        {sfxOn ? (
          <svg viewBox="0 0 12 12" fill="currentColor">
            <path d="M1 4h2l3-3v10L3 8H1V4z"/>
            <path d="M8 3.5c.8.7 1.3 1.6 1.3 2.5s-.5 1.8-1.3 2.5" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round"/>
            <path d="M9.5 1.5c1.4 1.2 2.2 2.8 2.2 4.5s-.8 3.3-2.2 4.5" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round"/>
          </svg>
        ) : (
          <svg viewBox="0 0 12 12" fill="currentColor">
            <path d="M1 4h2l3-3v10L3 8H1V4z" opacity="0.45"/>
            <path d="M8 4l3 4M11 4l-3 4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none"/>
          </svg>
        )}
      </button>

      <div className="cc-divider" />

      {/* ── Theme picker ──────────────────────────────────────────── */}
      <div className="cc-theme-wrap" ref={pickerRef}>
        {pickerOpen && (
          <div className="cc-theme-picker">
            {THEMES.map(t => (
              <button
                key={t.id}
                className={`cc-swatch${theme === t.id ? " cc-swatch--active" : ""}`}
                title={t.label}
                onClick={() => { setTheme(t.id); setPickerOpen(false); }}
                style={{ "--swatch-color": t.color } as React.CSSProperties}
              />
            ))}
          </div>
        )}

        <button
          className={`cc-btn cc-theme-btn${pickerOpen ? " cc-theme-btn--open" : ""}`}
          title="Cambiar tema"
          onClick={() => setPickerOpen(v => !v)}
          style={{ "--swatch-color": THEMES.find(t => t.id === theme)?.color } as React.CSSProperties}
        >
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="6" cy="6" r="4.5"/>
            <path d="M6 1.5v2M6 8.5v2M1.5 6h2M8.5 6h2" strokeLinecap="round"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
