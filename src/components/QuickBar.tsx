import { useRef, useState } from "react";
import { useTheme, MINIMAL_THEMES, ANIMATED_THEMES } from "../hooks/useTheme";
import { useOpacity } from "../hooks/useOpacity";
import { useClickOutside } from "../hooks/useClickOutside";
import { setSfxEnabled, isSfxEnabled } from "../hooks/sfx";
import { LayoutPicker } from "./LayoutPicker";
import { CanvasTabs } from "./CanvasTabs";
import { WidgetButtons } from "./WidgetButtons";
import "./QuickBar.css";

// ---------------------------------------------------------------------------
// Settings menu — theme, opacity, background
// ---------------------------------------------------------------------------

function SettingsMenu({ onClose }: { onClose: () => void }) {
  const { theme, setTheme } = useTheme();
  const { opacity, setOpacity } = useOpacity();
  const [sfxOn, setSfxOn]       = useState(isSfxEnabled);

  function toggleSfx() {
    const next = !sfxOn;
    setSfxOn(next);
    setSfxEnabled(next);
  }

  return (
    <div className="qb-menu">
      {/* Theme selector — two groups */}
      <div className="qb-menu-section">
        <span className="qb-menu-label">Tema</span>
        <div className="qb-theme-rows">

          <div className="qb-theme-row">
            <span className="qb-theme-row-label">Minimal</span>
            <div className="qb-menu-swatches">
              {MINIMAL_THEMES.map(t => (
                <button
                  key={t.id}
                  className={`qb-swatch${theme === t.id ? " qb-swatch--active" : ""}`}
                  title={t.label}
                  style={{ "--swatch-color": t.color } as React.CSSProperties}
                  onClick={() => { setTheme(t.id); onClose(); }}
                />
              ))}
            </div>
          </div>

          <div className="qb-theme-row">
            <span className="qb-theme-row-label">Animado</span>
            <div className="qb-menu-swatches">
              {ANIMATED_THEMES.map(t => (
                <button
                  key={t.id}
                  className={`qb-swatch qb-swatch--animated${theme === t.id ? " qb-swatch--active" : ""}`}
                  title={t.label}
                  style={{ "--swatch-color": t.color } as React.CSSProperties}
                  onClick={() => { setTheme(t.id); onClose(); }}
                />
              ))}
            </div>
          </div>

        </div>
      </div>

      <div className="qb-menu-divider" />

      {/* Opacity slider */}
      <div className="qb-menu-section">
        <span className="qb-menu-label">Opacidad  <strong>{opacity}%</strong></span>
        <input
          type="range"
          className="qb-menu-slider"
          min={0} max={100} step={1}
          value={opacity}
          onChange={e => setOpacity(Number(e.target.value))}
          style={{ "--val": opacity } as React.CSSProperties}
        />
      </div>

      <div className="qb-menu-divider" />

      {/* SFX toggle */}
      <div className="qb-menu-section">
        <button className="qb-sfx-toggle" onClick={toggleSfx}>
          {sfxOn ? (
            <svg viewBox="0 0 12 12" fill="currentColor" width="13" height="13">
              <path d="M1 4h2l3-3v10L3 8H1V4z"/>
              <path d="M8 3.5c.8.7 1.3 1.6 1.3 2.5s-.5 1.8-1.3 2.5" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round"/>
              <path d="M9.5 1.5c1.4 1.2 2.2 2.8 2.2 4.5s-.8 3.3-2.2 4.5" stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round"/>
            </svg>
          ) : (
            <svg viewBox="0 0 12 12" fill="currentColor" width="13" height="13">
              <path d="M1 4h2l3-3v10L3 8H1V4z" opacity="0.45"/>
              <path d="M8 4l3 4M11 4l-3 4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none"/>
            </svg>
          )}
          <span className="qb-menu-label" style={{ margin: 0 }}>
            Efectos de sonido
          </span>
          <span className={`qb-sfx-pill${sfxOn ? " qb-sfx-pill--on" : ""}`}>
            {sfxOn ? "On" : "Off"}
          </span>
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// QuickBar
// ---------------------------------------------------------------------------

export function QuickBar() {
  const [menuOpen, setMenuOpen]     = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  function resetMenus() {
    setMenuOpen(false);
    setLayoutOpen(false);
  }

  useClickOutside(menuRef, resetMenus, menuOpen || layoutOpen);

  return (
    <div className="quickbar">
      <div ref={menuRef} className="qb-menu-anchor">
        {menuOpen   && <SettingsMenu onClose={resetMenus} />}
        {layoutOpen && <LayoutPicker onClose={resetMenus} />}

        <div className="quickbar-inner">
          {/* Menu toggle */}
          <button
            className={`quickbar-btn quickbar-btn--menu${menuOpen ? " quickbar-btn--active" : ""}`}
            title="Ajustes del canvas"
            onClick={() => { const next = !menuOpen; resetMenus(); setMenuOpen(next); }}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" width="14" height="14">
              <circle cx="8" cy="3"  r="1.4"/>
              <circle cx="8" cy="8"  r="1.4"/>
              <circle cx="8" cy="13" r="1.4"/>
            </svg>
          </button>

          {/* Layout picker toggle */}
          <button
            className={`quickbar-btn quickbar-btn--layout${layoutOpen ? " quickbar-btn--active" : ""}`}
            title="Organizar widgets"
            onClick={() => { const next = !layoutOpen; resetMenus(); setLayoutOpen(next); }}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" width="14" height="14">
              <rect x="1" y="1" width="6" height="6" rx="1.2"/>
              <rect x="9" y="1" width="6" height="6" rx="1.2"/>
              <rect x="1" y="9" width="6" height="6" rx="1.2"/>
              <rect x="9" y="9" width="6" height="6" rx="1.2"/>
            </svg>
          </button>

          <div className="qb-separator" />

          <WidgetButtons />

          <div className="qb-separator" />

          <CanvasTabs />
        </div>
      </div>
    </div>
  );
}
