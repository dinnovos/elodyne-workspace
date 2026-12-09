import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Terminal } from "@xterm/xterm";
import type { ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import { SERVER_URL } from "../../config";
import { openExternal } from "../../lib/openExternal";
import { getTheme, subscribeTheme } from "../../hooks/themeStore";
import type { Theme } from "../../hooks/themeStore";

export type TerminalStatus = "connecting" | "connected" | "exited" | "error";

/** A Claude Code conversation the new shell continues; `fork` continues a copy of it. */
export interface ResumeConversation {
  id: string;
  fork: boolean;
}

export interface SelectionAnchor {
  x: number;
  y: number;
}

export interface DragState {
  active: boolean;
  x: number;
  y: number;
  text: string;
}

export interface UseTerminalResult {
  status: TerminalStatus;
  /** Title the running program gives the terminal (Claude Code names its session). */
  title: string;
  selectedText: string;
  selectionAnchor: SelectionAnchor | null;
  dragState: DragState;
  clearSelection: () => void;
  reconnect: () => void;
  /**
   * Types text at the terminal's prompt as a paste: it is never submitted (no Enter), so the person
   * reads it first. False when the shell is not connected, and nothing is typed.
   */
  typeText: (text: string) => boolean;
}

const DRAG_THRESHOLD    = 8;
const MIN_SELECTION_LEN = 3;
/** Characters per input frame: at most 3 bytes each in UTF-8, under the server's 64 KB limit. */
const INPUT_CHUNK_CHARS = 16_000;

/** Splits large input (a big paste) into frames, never between the two halves of an emoji. */
function inputChunks(data: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < data.length) {
    let end = Math.min(start + INPUT_CHUNK_CHARS, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end -= 1; // high surrogate
    chunks.push(data.slice(start, end));
    start = end;
  }
  return chunks;
}

function copyToClipboard(text: string): void {
  navigator.clipboard.writeText(text).catch((e: unknown) => console.error("copy failed", e));
}

// ── Theme system ──────────────────────────────────────────────────────────────
// Background, foreground, cursor and selection are read from the live CSS
// custom properties so they automatically track the active theme.
// The 16 ANSI colors are hardcoded per theme because they have no CSS-var
// equivalents — they need to be readable on each theme's specific background.

type AnsiPalette = Pick<ITheme,
  "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white" |
  "brightBlack" | "brightRed" | "brightGreen" | "brightYellow" |
  "brightBlue" | "brightMagenta" | "brightCyan" | "brightWhite"
>;

const ANSI: Record<Theme, AnsiPalette> = {
  // GitHub Dark — pairs with dark #131313 bg
  dark: {
    black: "#484f58", red: "#ff7b72", green: "#3fb950", yellow: "#d29922",
    blue: "#58a6ff", magenta: "#bc8cff", cyan: "#39c5cf", white: "#b1bac4",
    brightBlack: "#6e7681", brightRed: "#ffa198", brightGreen: "#56d364", brightYellow: "#e3b341",
    brightBlue: "#79c0ff", brightMagenta: "#d2a8ff", brightCyan: "#56d4dd", brightWhite: "#f0f6fc",
  },
  // GitHub Light — pairs with light #edede9 bg
  light: {
    black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#4d2d00",
    blue: "#0550ae", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
    brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#1a7f37", brightYellow: "#633c01",
    brightBlue: "#0969da", brightMagenta: "#8250df", brightCyan: "#1b7c83", brightWhite: "#8c959f",
  },
  // Cyan monochrome — pairs with deep-blue #020b18 bg
  neo: {
    black: "#0a1520", red: "#ff4060", green: "#00e5c0", yellow: "#f5c500",
    blue: "#0088ff", magenta: "#bb66ff", cyan: "#00c8e8", white: "#9ec8e0",
    brightBlack: "#1a3048", brightRed: "#ff6680", brightGreen: "#00ffcc", brightYellow: "#ffe033",
    brightBlue: "#40aaff", brightMagenta: "#dd88ff", brightCyan: "#55eeff", brightWhite: "#d7f0fa",
  },
  // Sci-fi teal — pairs with near-black #000810 bg
  jarvis: {
    black: "#0a1520", red: "#ff3366", green: "#00ffcc", yellow: "#ffe44d",
    blue: "#00a8ff", magenta: "#8844ff", cyan: "#00d4f5", white: "#a0e4f0",
    brightBlack: "#1a2e44", brightRed: "#ff6688", brightGreen: "#55ffcc", brightYellow: "#ffee88",
    brightBlue: "#44ccff", brightMagenta: "#aa66ff", brightCyan: "#55eeff", brightWhite: "#e0faff",
  },
  // Cosmic blue — pairs with space-black #000418 bg
  orb: {
    black: "#04091c", red: "#ff4477", green: "#22ffaa", yellow: "#ffcc44",
    blue: "#2288ff", magenta: "#9966ff", cyan: "#44bbff", white: "#8cbbff",
    brightBlack: "#0d1640", brightRed: "#ff77aa", brightGreen: "#66ffcc", brightYellow: "#ffdd88",
    brightBlue: "#66aaff", brightMagenta: "#bb99ff", brightCyan: "#77ccff", brightWhite: "#dceeff",
  },
  // Volcanic ember — pairs with near-black #0c0200 bg
  fire: {
    black: "#1a0a00", red: "#ff3311", green: "#aacc00", yellow: "#ffaa00",
    blue: "#4488ff", magenta: "#cc44ff", cyan: "#ff8844", white: "#ffcc99",
    brightBlack: "#3d1500", brightRed: "#ff6644", brightGreen: "#ccee44", brightYellow: "#ffcc22",
    brightBlue: "#66aaff", brightMagenta: "#ee66ff", brightCyan: "#ffaa66", brightWhite: "#fff4e2",
  },
  // Warm rose — pairs with light #fdf0f2 bg
  blossom: {
    black: "#2d1a20", red: "#c04060", green: "#5a9e6f", yellow: "#c08840",
    blue: "#7060b8", magenta: "#c96080", cyan: "#4a8870", white: "#9a6878",
    brightBlack: "#5a3040", brightRed: "#e05070", brightGreen: "#72b882", brightYellow: "#d8a060",
    brightBlue: "#9080d0", brightMagenta: "#e0849a", brightCyan: "#6aaa90", brightWhite: "#2d1a20",
  },
  // Natural green — pairs with light #eef4ef bg
  sage: {
    black: "#1a2d22", red: "#b04040", green: "#3a7a52", yellow: "#a07820",
    blue: "#4e8c68", magenta: "#7060b8", cyan: "#2a8e6c", white: "#6a8c72",
    brightBlack: "#3a5442", brightRed: "#cc5555", brightGreen: "#50a06a", brightYellow: "#c09030",
    brightBlue: "#72aa88", brightMagenta: "#9080d0", brightCyan: "#44aa88", brightWhite: "#1a2d22",
  },
  // Dusty violet — pairs with light #f2f0f9 bg
  lavender: {
    black: "#1e1a2e", red: "#b04060", green: "#4a8870", yellow: "#9878b0",
    blue: "#7060b8", magenta: "#c96080", cyan: "#4a8870", white: "#7868a0",
    brightBlack: "#3e3460", brightRed: "#cc5578", brightGreen: "#6aaa90", brightYellow: "#b090cc",
    brightBlue: "#9080d0", brightMagenta: "#e0849a", brightCyan: "#6aaa90", brightWhite: "#1e1a2e",
  },
  // Sky blue — pairs with light #eef4fb bg
  sky: {
    black: "#162030", red: "#b84060", green: "#2a8e6c", yellow: "#9878a0",
    blue: "#4080c0", magenta: "#7060b8", cyan: "#2a8e6c", white: "#5878a0",
    brightBlack: "#2a4060", brightRed: "#d05878", brightGreen: "#44aa88", brightYellow: "#b090b8",
    brightBlue: "#60a0d8", brightMagenta: "#9080d0", brightCyan: "#44aa88", brightWhite: "#162030",
  },
};

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function buildXtermTheme(theme: Theme): ITheme {
  const bg     = cssVar("--bg-void");
  const fg     = cssVar("--text-primary");
  const cursor = cssVar("--accent");
  const sel    = cssVar("--accent-glow");
  return {
    background:          bg     || "#131313",
    foreground:          fg     || "#d4d4d4",
    cursor:              cursor || "#007acc",
    cursorAccent:        bg     || "#131313",
    selectionBackground: sel    || "rgba(0,122,204,0.25)",
    ...ANSI[theme],
  };
}

// ─────────────────────────────────────────────────────────────────────────────

const DRAG_IDLE: DragState = { active: false, x: 0, y: 0, text: "" };

/**
 * Where a terminal connects. `resume` is only used by a new shell: one that already exists keeps
 * what it was running.
 */
export function terminalSocketUrl(sessionKey: string, projectId: string | null, resume: ResumeConversation | null): string {
  const params = new URLSearchParams({ session: sessionKey });
  if (projectId) params.set("project_id", projectId);
  if (resume) {
    params.set("resume", resume.id);
    if (resume.fork) params.set("fork", "true");
  }
  return SERVER_URL.replace(/^http/, "ws") + "/api/v1/terminal/ws?" + params.toString();
}

/** The project a terminal was opened for from the "Proyectos" widget, when it has one of its own. */
export function projectFrom(config: Record<string, unknown>): string | null {
  const id = config.projectId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** What the conversations widget leaves in the config of the terminal it opens. */
export function resumeFrom(config: Record<string, unknown>): ResumeConversation | null {
  const id = config.resumeSessionId;
  return typeof id === "string" && id !== "" ? { id, fork: config.resumeFork === true } : null;
}

/**
 * `sessionKey`: the widget's id. The shell lives on the server under that key, so hiding the
 * widget (another desktop, a reload) only detaches; showing it again replays the recent output
 * and continues the same shell. Closing the widget ends it (see `endTerminalSessions`).
 * `projectId`: the shell starts in that project's folder (the server resolves the id; the
 * client never sends a path). `null` keeps the default shell location.
 * `resume`: a new shell starts by continuing that Claude Code conversation (the server only
 * accepts a UUID, and only when it knows the project's folder).
 */
export function useTerminal(
  containerRef: RefObject<HTMLDivElement | null>,
  onDrop: (text: string, x: number, y: number) => void,
  sessionKey: string,
  projectId: string | null = null,
  resume: ResumeConversation | null = null,
): UseTerminalResult {
  const [status, setStatus]             = useState<TerminalStatus>("connecting");
  const [title, setTitle]               = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [selectionAnchor, setAnchor]    = useState<SelectionAnchor | null>(null);
  const [dragState, setDragState]       = useState<DragState>(DRAG_IDLE);
  const [connection, setConnection]     = useState(0);

  const termRef          = useRef<Terminal | null>(null);
  const onDropRef        = useRef(onDrop);
  onDropRef.current = onDrop;
  // Read when a session opens, so a project change never tears down a running shell.
  const projectIdRef     = useRef(projectId);
  projectIdRef.current = projectId;
  const resumeRef        = useRef(resume);
  resumeRef.current = resume;

  const clearSelection = () => {
    termRef.current?.clearSelection();
    setSelectedText("");
    setAnchor(null);
  };

  const reconnect = () => setConnection(k => k + 1);

  // The socket itself, not the status: a socket the server closed cleanly leaves the status at
  // "connected", and typing into it would drop the text and start a reconnect.
  const socketRef = useRef<WebSocket | null>(null);
  // `paste` wraps the text in bracketed-paste marks when the program asked for them (Claude Code
  // does), so a newline or a "/" at the start is not taken as a command.
  const typeText = useCallback((text: string): boolean => {
    const term = termRef.current;
    if (!term || socketRef.current?.readyState !== WebSocket.OPEN) return false;
    term.paste(text);
    term.focus();
    return true;
  }, []);

  // Subscribe to theme changes and update xterm colours without reconnecting.
  useEffect(() => {
    return subscribeTheme((theme) => {
      if (termRef.current) {
        termRef.current.options.theme = buildXtermTheme(theme);
      }
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setStatus("connecting");
    setSelectedText("");
    setAnchor(null);
    setDragState(DRAG_IDLE);

    const term = new Terminal({
      cursorBlink: true,
      fontSize:    13,
      fontFamily:  '"Cascadia Code", "Fira Code", Consolas, monospace',
      theme:       buildXtermTheme(getTheme()),
      scrollback:  10000,
      // Needed by the Unicode 11 widths below.
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    // Links open in the user's browser, not inside the app.
    term.loadAddon(new WebLinksAddon((_event, uri) => openExternal(uri)));
    // Modern character widths, so emoji and symbols in Claude Code's output stay aligned.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.open(container);
    termRef.current = term;

    // ── WebSocket ──────────────────────────────────────────────────────────────
    const ws = new WebSocket(terminalSocketUrl(sessionKey, projectIdRef.current, resumeRef.current));
    ws.binaryType = "arraybuffer";
    socketRef.current = ws;

    const sendInput = (data: string) => {
      for (const chunk of inputChunks(data)) {
        ws.send(JSON.stringify({ type: "input", data: chunk }));
      }
    };

    // Keys a browser terminal would otherwise get wrong for Claude Code:
    // - Shift+Enter inserts a new line (Ctrl+J) instead of sending the message;
    // - Ctrl+C copies when text is selected (else it interrupts, as usual); Ctrl+Shift+C copies;
    // - Ctrl+V / Ctrl+Shift+V paste through the browser's paste event (bracketed paste)
    //   instead of sending a raw Ctrl+V byte;
    // - Shift+PageUp / Shift+PageDown scroll the terminal.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const plainCtrl = e.ctrlKey && !e.altKey && !e.metaKey;
      if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (ws.readyState === WebSocket.OPEN) sendInput("\n");
        return false;
      }
      if (plainCtrl && (e.key === "c" || e.key === "C") && (e.shiftKey || term.hasSelection())) {
        if (term.hasSelection()) {
          copyToClipboard(term.getSelection());
          term.clearSelection();
        }
        return false;
      }
      if (plainCtrl && (e.key === "v" || e.key === "V")) return false;
      // Shift+PageUp / Shift+PageDown scroll the terminal itself, as in most terminals.
      if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "PageUp" || e.key === "PageDown")) {
        term.scrollPages(e.key === "PageUp" ? -1 : 1);
        return false;
      }
      return true;
    });

    const titleDispose = term.onTitleChange(setTitle);

    let lastSentCols    = 0;
    let lastSentRows    = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const sendResize = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const dims = fitAddon.proposeDimensions();
      if (!dims) return;
      if (dims.cols === lastSentCols && dims.rows === lastSentRows) return;
      lastSentCols = dims.cols;
      lastSentRows = dims.rows;
      ws.send(JSON.stringify({ type: "resize", cols: dims.cols, rows: dims.rows }));
    };

    const debouncedSendResize = () => {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        sendResize();
      }, 400);
    };

    ws.onopen = () => {
      setStatus("connected");
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      requestAnimationFrame(sendResize);
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      } else {
        try {
          const msg = JSON.parse(event.data as string) as Record<string, unknown>;
          if (msg.type === "exit") {
            const code = (msg.code as number) ?? 0;
            setStatus("exited");
            term.writeln(`\r\n\x1b[90m[Proceso finalizado (código ${code}). Presiona cualquier tecla para reconectar.]\x1b[0m`);
          }
        } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;
        }
      }
    };

    const detachWs = () => {
      ws.onopen    = null;
      ws.onmessage = null;
      ws.onerror   = null;
      ws.onclose   = null;
    };

    ws.onerror = () => setStatus("error");
    ws.onclose = (e) => {
      if (!e.wasClean) setStatus(prev => prev === "exited" ? prev : "error");
    };

    const dataDispose = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        sendInput(data);
      } else {
        setConnection(k => k + 1);
      }
    });

    // ── Selection tracking ────────────────────────────────────────────────────
    const selDispose = term.onSelectionChange(() => {
      const sel = term.getSelection();
      if (!sel || sel.length < MIN_SELECTION_LEN) {
        setSelectedText("");
        setAnchor(null);
      }
    });

    let mousedownY = 0;

    const onMouseUpContainer = (e: MouseEvent) => {
      const capturedUpY = e.clientY;
      requestAnimationFrame(() => {
        const sel = term.getSelection();
        if (sel.length < MIN_SELECTION_LEN) return;

        const containerRect = container.getBoundingClientRect();
        const topY    = Math.min(mousedownY, capturedUpY);
        const anchorY = Math.max(topY, containerRect.top + 4);

        setSelectedText(sel);
        setAnchor({ x: containerRect.left + containerRect.width / 2, y: anchorY });
      });
    };
    container.addEventListener("mouseup", onMouseUpContainer);

    // ── Drag detection ────────────────────────────────────────────────────────
    const drag = { text: "", startX: 0, startY: 0, active: false };

    const onMouseDownCapture = (e: MouseEvent) => {
      mousedownY = e.clientY;

      const sel = term.getSelection();
      if (sel.length >= MIN_SELECTION_LEN) {
        drag.text   = sel;
        drag.startX = e.clientX;
        drag.startY = e.clientY;
        drag.active = false;
      } else {
        drag.text = "";
      }
    };

    const onDocMouseMove = (e: MouseEvent) => {
      if (!drag.text) return;

      const currentSel = term.getSelection();
      if (!currentSel) {
        drag.text = "";
        return;
      }

      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.active && Math.sqrt(dx * dx + dy * dy) > DRAG_THRESHOLD) {
        drag.active = true;
        setDragState({ active: true, x: e.clientX, y: e.clientY, text: drag.text });
      } else if (drag.active) {
        setDragState(prev => ({ ...prev, x: e.clientX, y: e.clientY }));
      }
    };

    const onDocMouseUp = (e: MouseEvent) => {
      if (drag.active) {
        onDropRef.current(drag.text, e.clientX, e.clientY);
      }
      drag.text   = "";
      drag.active = false;
      setDragState(DRAG_IDLE);
    };

    const onWindowBlur = () => {
      if (drag.active) {
        drag.text   = "";
        drag.active = false;
        setDragState(DRAG_IDLE);
      }
    };

    container.addEventListener("mousedown", onMouseDownCapture, { capture: true });
    document.addEventListener("mousemove",  onDocMouseMove);
    document.addEventListener("mouseup",    onDocMouseUp);
    window.addEventListener("blur",         onWindowBlur);

    // ── Resize observer ───────────────────────────────────────────────────────
    const observer = new ResizeObserver(() => {
      fitAddon.fit();
      debouncedSendResize();
    });
    observer.observe(container);

    return () => {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      observer.disconnect();
      container.removeEventListener("mouseup",   onMouseUpContainer);
      container.removeEventListener("mousedown", onMouseDownCapture, { capture: true } as EventListenerOptions);
      document.removeEventListener("mousemove",  onDocMouseMove);
      document.removeEventListener("mouseup",    onDocMouseUp);
      window.removeEventListener("blur",         onWindowBlur);
      dataDispose.dispose();
      selDispose.dispose();
      titleDispose.dispose();
      detachWs();
      socketRef.current = null;
      // Detaches only: the shell keeps running on the server.
      ws.close();
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, sessionKey, connection]);

  return { status, title, selectedText, selectionAnchor, dragState, clearSelection, reconnect, typeText };
}
