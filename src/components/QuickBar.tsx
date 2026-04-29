import { useEffect, useRef, useState } from "react";
import { useVoice } from "../voice/VoiceContext";
import { useStt } from "../hooks/useStt";
import { useTheme, MINIMAL_THEMES, ANIMATED_THEMES } from "../hooks/useTheme";
import { useOpacity } from "../hooks/useOpacity";
import { useClickOutside } from "../hooks/useClickOutside";
import { showToast } from "../hooks/toastStore";
import { setSfxEnabled, isSfxEnabled } from "../hooks/sfx";
import { SERVER_URL } from "../config";
import { LayoutPicker } from "./LayoutPicker";
import { ActivityFeed } from "./ActivityFeed";
import { useDesktopStore } from "../canvas/layout/store";
import { useAgentPresence } from "../canvas/sync/agentPresenceStore";
import { registry } from "../canvas/registry/registry";
import "./QuickBar.css";

const LIVE_SESSION_ID = "quickbar-live";
const LIVE_USER_ID    = "desktop-user";

// ---------------------------------------------------------------------------
// Widget list panel — focus any open widget
// ---------------------------------------------------------------------------

function WidgetList({ onClose }: { onClose: () => void }) {
  const widgets      = useDesktopStore(s => s.widgets);
  const bringToFront = useDesktopStore(s => s.bringToFront);
  const setMinimized = useDesktopStore(s => s.setMinimized);

  const visible   = widgets.filter(w => !w.minimized);
  const minimized = widgets.filter(w =>  w.minimized);

  function focus(id: string) {
    setMinimized(id, false);
    bringToFront(id);
    onClose();
  }

  if (widgets.length === 0) {
    return (
      <div className="qb-menu qb-widget-list">
        <span className="qbwl-empty">No hay widgets abiertos</span>
      </div>
    );
  }

  return (
    <div className="qb-menu qb-widget-list" role="dialog" aria-label="Lista de widgets">
      {visible.length > 0 && (
        <div className="qb-menu-section">
          <span className="qb-menu-label">Abiertos</span>
          <ul className="qbwl-list" role="list">
            {visible.map(w => {
              const def = registry.get(w.type);
              return (
                <li key={w.id}>
                  <button className="qbwl-item" onClick={() => focus(w.id)}>
                    {def?.icon && (
                      <span className="qbwl-icon" aria-hidden="true"
                        dangerouslySetInnerHTML={{ __html: def.icon }} />
                    )}
                    <span className="qbwl-label">{def?.label ?? w.type}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {visible.length > 0 && minimized.length > 0 && <div className="qb-menu-divider" />}

      {minimized.length > 0 && (
        <div className="qb-menu-section">
          <span className="qb-menu-label">Minimizados</span>
          <ul className="qbwl-list" role="list">
            {minimized.map(w => {
              const def = registry.get(w.type);
              return (
                <li key={w.id}>
                  <button className="qbwl-item qbwl-item--minimized" onClick={() => focus(w.id)}>
                    {def?.icon && (
                      <span className="qbwl-icon" aria-hidden="true"
                        dangerouslySetInnerHTML={{ __html: def.icon }} />
                    )}
                    <span className="qbwl-label">{def?.label ?? w.type}</span>
                    <span className="qbwl-badge">minimizado</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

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
  const [input, setInput]               = useState("");
  const [menuOpen, setMenuOpen]         = useState(false);
  const [layoutOpen, setLayoutOpen]     = useState(false);
  const [widgetListOpen, setWidgetListOpen] = useState(false);
  const [feedOpen, setFeedOpen]         = useState(false);
  const [pending, setPending]           = useState(false);
  const textareaRef                 = useRef<HTMLTextAreaElement>(null);
  const menuRef                     = useRef<HTMLDivElement>(null);
  const voice                       = useVoice();
  const unreadCount                 = useAgentPresence(s => s.unreadCount);
  const markFeedRead                = useAgentPresence(s => s.markFeedRead);

  // Auto-reset unread badge while the feed panel is open so new entries don't
  // accumulate a stale count when the user is already watching the feed.
  useEffect(() => {
    if (feedOpen && unreadCount > 0) markFeedRead();
  }, [feedOpen, unreadCount, markFeedRead]);

  function resetMenus() {
    setMenuOpen(false);
    setLayoutOpen(false);
    setWidgetListOpen(false);
    setFeedOpen(false);
  }

  useClickOutside(menuRef, resetMenus, menuOpen || layoutOpen || widgetListOpen || feedOpen);

  const { sttState, startRecording, stopRecording } = useStt(text => {
    setInput(prev => prev ? `${prev} ${text}` : text);
    textareaRef.current?.focus();
  });

  async function submit() {
    const msg = input.trim();
    if (!msg || pending) return;

    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setPending(true);

    try {
      const res = await fetch(`${SERVER_URL}/api/v1/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: "elodyne-quickbar",
          user_id:    "desktop-user",
          message:    msg,
        }),
      });
      if (res.ok) {
        const data = await res.json() as { response?: string };
        if (data.response?.trim()) showToast(data.response);
      }
    } catch {
      // silent — network errors don't need to surface here
    } finally {
      setPending(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function handleInput(e: React.FormEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  const isLiveActive     = voice.sessionState === "active" || voice.sessionState === "connecting";
  const isLiveConnecting = voice.sessionState === "connecting";

  function toggleLive() {
    if (isLiveActive) {
      voice.stopSession();
    } else {
      void voice.startSession(LIVE_SESSION_ID, LIVE_USER_ID, "manual");
    }
  }

  return (
    <div className="quickbar">
      {/* Settings + layout menus — open above */}
      <div ref={menuRef} className="qb-menu-anchor">
        {menuOpen        && <SettingsMenu  onClose={resetMenus} />}
        {layoutOpen      && <LayoutPicker  onClose={resetMenus} />}
        {widgetListOpen  && <WidgetList    onClose={resetMenus} />}
        {feedOpen        && <ActivityFeed  onClose={resetMenus} />}

        <div className={[
          "quickbar-inner",
          pending           ? "quickbar-inner--pending"   : "",
          voice.isListening ? "quickbar-inner--listening" : "",
          voice.isSpeaking  ? "quickbar-inner--speaking"  : "",
          isLiveActive      ? "quickbar-inner--live"       : "",
        ].filter(Boolean).join(" ")}>

          {/* Widget list toggle */}
          <button
            className={`quickbar-btn quickbar-btn--widgets${widgetListOpen ? " quickbar-btn--active" : ""}`}
            title="Lista de widgets"
            onClick={() => { const next = !widgetListOpen; resetMenus(); setWidgetListOpen(next); }}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" width="14" height="14">
              <rect x="1" y="2.5" width="5" height="1.5" rx="0.7"/>
              <rect x="8" y="2.5" width="7" height="1.5" rx="0.7"/>
              <rect x="1" y="7.2" width="5" height="1.5" rx="0.7"/>
              <rect x="8" y="7.2" width="7" height="1.5" rx="0.7"/>
              <rect x="1" y="12"  width="5" height="1.5" rx="0.7"/>
              <rect x="8" y="12"  width="7" height="1.5" rx="0.7"/>
            </svg>
          </button>

          {/* Activity feed toggle */}
          <button
            className={`quickbar-btn quickbar-btn--feed${feedOpen ? " quickbar-btn--active" : ""}`}
            title="Actividad del agente"
            onClick={() => { const next = !feedOpen; resetMenus(); setFeedOpen(next); }}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" width="14" height="14">
              <circle cx="3.5" cy="4"  r="1.3"/>
              <rect   x="7"   y="3"  width="7" height="1.5" rx="0.7"/>
              <circle cx="3.5" cy="8"  r="1.3"/>
              <rect   x="7"   y="7"  width="7" height="1.5" rx="0.7"/>
              <circle cx="3.5" cy="12" r="1.3"/>
              <rect   x="7"   y="11" width="5" height="1.5" rx="0.7"/>
            </svg>
            {unreadCount > 0 && (
              <span className="qb-feed-badge" aria-label={`${unreadCount} acciones sin leer`}>
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </button>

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

          {/* Text input */}
          <textarea
            ref={textareaRef}
            className="quickbar-input"
            placeholder={pending ? "Procesando…" : "Pídeme algo aquí"}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onInput={handleInput}
            disabled={pending}
            rows={1}
          />

          {/* STT — press and hold */}
          <button
            className={`quickbar-btn quickbar-btn--stt quickbar-btn--${sttState}`}
            title={
              sttState === "recording"    ? "Suelta para transcribir" :
              sttState === "transcribing" ? "Transcribiendo…"         :
              sttState === "error"        ? "Error de micrófono"      :
                                            "Mantén para dictar"
            }
            onMouseDown={startRecording}
            onMouseUp={stopRecording}
            onMouseLeave={() => { if (sttState === "recording") void stopRecording(); }}
            onTouchStart={e => { e.preventDefault(); void startRecording(); }}
            onTouchEnd={e =>   { e.preventDefault(); void stopRecording();  }}
            disabled={sttState === "transcribing"}
          >
            {sttState === "transcribing" ? (
              <span className="quickbar-spinner" />
            ) : (
              <svg viewBox="0 0 20 20" fill="currentColor" width="15" height="15">
                <path d="M10 13a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H3a7 7 0 0 0 6 6.93V19h2v-2.07A7 7 0 0 0 17 10h-2z"/>
              </svg>
            )}
          </button>

          {/* Live — tap to toggle real-time voice */}
          <button
            className={[
              "quickbar-btn quickbar-btn--live",
              isLiveActive     ? "quickbar-btn--live-on"         : "",
              isLiveConnecting ? "quickbar-btn--live-connecting" : "",
              voice.isSpeaking ? "quickbar-btn--live-speaking"   : "",
            ].join(" ")}
            title={isLiveActive ? "Detener sesión en vivo" : "Iniciar sesión de voz en vivo"}
            onClick={toggleLive}
            disabled={isLiveConnecting || voice.sessionState === "closing" || !voice.serverVoiceEnabled}
          >
            {isLiveConnecting ? (
              <svg className="quickbar-live-spin" viewBox="0 0 24 24" fill="none" width="15" height="15">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
                  strokeDasharray="31.4 31.4" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" fill="currentColor" width="15" height="15">
                <rect x="1"  y="8"  width="2.5" height="4"  rx="1"/>
                <rect x="5"  y="5"  width="2.5" height="10" rx="1"/>
                <rect x="9"  y="2"  width="2.5" height="16" rx="1"/>
                <rect x="13" y="5"  width="2.5" height="10" rx="1"/>
                <rect x="17" y="8"  width="2.5" height="4"  rx="1"/>
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Live status label */}
      {isLiveActive && (
        <div className="quickbar-live-status">
          {voice.isSpeaking  ? "Elodyne hablando…" :
           voice.isListening ? "Escuchando…"        :
                               "Sesión activa"}
        </div>
      )}
    </div>
  );
}
