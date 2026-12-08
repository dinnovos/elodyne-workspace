// The conversation, to read: what the person wrote as bubbles, what Claude answered as a document,
// the days it happened on, where Claude compacted, and what it did folded away. It reads like a chat:
// it opens at the end, follows what Claude adds, and reaching the top offers the earlier messages
// without moving what is on screen. What it shows is Elodyne's own copy, so it reads whole even when
// Claude Code has compacted, forgotten or deleted its file.
// Selecting a piece of text offers to keep it (as a note or any kind of memory), like the terminal does.
// All text: nothing here is HTML.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { ArrowDown } from "lucide-react";
import { dayLabel, localDay, localTime } from "../history/format";
import { RichText } from "./RichText";
import { SelectionToolbar } from "./SelectionToolbar";
import { fetchMessages, type CopyStatus, type Message } from "./transcriptApi";
import type { SelectionAnchor } from "./useTerminal";
import type { TerminalConversation } from "./useTerminalConversation";

const POLL_MS = 3000;
export const FONT_STORAGE_KEY = "elodyne.readerFontPx";
export const FONT_DEFAULT_PX = 13;
export const FONT_MIN_PX = 11;
export const FONT_MAX_PX = 20;
/** Closer than this to the end counts as reading the end: new messages keep it in view. */
const FOLLOW_PX = 80;
/** A selection shorter than this is a stray click, not something to keep. */
const MIN_SELECTION_CHARS = 3;
const ACTIONS_PREVIEW = 4;
/** Pages a poll fills in when Claude added more than a page since the last one; past it, it starts
 *  over from the newest page (the earlier ones are still there behind "Ver mensajes anteriores"). */
const MAX_GAP_PAGES = 5;

type Entry =
  | { type: "day"; key: string; label: string }
  | { type: "message"; key: string; message: Message; header: boolean }
  | { type: "actions"; key: string; message: Message }
  | { type: "compact"; key: string; message: Message };

function storedFont(): number {
  try {
    const value = Number(window.localStorage.getItem(FONT_STORAGE_KEY));
    return Number.isFinite(value) && value >= FONT_MIN_PX && value <= FONT_MAX_PX ? value : FONT_DEFAULT_PX;
  } catch {
    return FONT_DEFAULT_PX;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** `known` with `fresh` put in their places by seq. Returns `known` itself when nothing changed, and
 *  keeps every unchanged message as the same object, so what is drawn is not drawn again. */
export function mergeMessages(known: Message[], fresh: Message[]): Message[] {
  const bySeq = new Map(known.map(m => [m.seq, m]));
  let changed = false;
  for (const m of fresh) {
    const had = bySeq.get(m.seq);
    if (had && had.id === m.id && had.text === m.text && had.cut === m.cut) continue;
    bySeq.set(m.seq, m);
    changed = true;
  }
  return changed ? [...bySeq.values()].sort((a, b) => a.seq - b.seq) : known;
}

/** What is drawn: days, bubbles, folded actions and compaction marks. */
export function entriesOf(items: Message[]): Entry[] {
  const entries: Entry[] = [];
  let day: string | null = null;
  /** Who spoke just before, when what came right before was a message. */
  let speaker: Message["role"] | null = null;
  for (const message of items) {
    const messageDay = message.at ? localDay(message.at) : null;
    if (messageDay && messageDay !== day) {
      day = messageDay;
      speaker = null;
      entries.push({ type: "day", key: `day-${messageDay}-${message.seq}`, label: dayLabel(messageDay) });
    }
    const key = `m-${message.seq}`;
    if (message.kind === "action") {
      speaker = null;
      entries.push({ type: "actions", key, message });
    } else if (message.kind === "compact") {
      speaker = null;
      entries.push({ type: "compact", key, message });
    } else {
      entries.push({ type: "message", key, message, header: speaker !== message.role });
      speaker = message.role;
    }
  }
  return entries;
}

/** "4 acciones · Read ×2, Edit, Bash": what Claude did, without the detail. */
function actionsSummary(lines: string[]): string {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const name = line.split(" · ")[0];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const names = [...counts.entries()].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
  const shown = names.slice(0, ACTIONS_PREVIEW).join(", ");
  return `${lines.length} ${lines.length === 1 ? "acción" : "acciones"} · ${shown}${names.length > ACTIONS_PREVIEW ? "…" : ""}`;
}

/** Two entries draw the same: the same message (the same object, see mergeMessages) in the same place. */
function sameEntry(a: Entry, b: Entry): boolean {
  if (a.key !== b.key || a.type !== b.type) return false;
  if (a.type === "day" || b.type === "day") return a.type === "day" && b.type === "day" && a.label === b.label;
  return a.message === b.message && (a.type !== "message" || b.type !== "message" || a.header === b.header);
}

/** One entry. Memoized: a long conversation must not draw its markdown again on every poll. */
const EntryView = memo(function EntryView({ entry }: { entry: Entry }) {
  if (entry.type === "day") return <div className="rd-day"><span>{entry.label}</span></div>;
  const { message } = entry;
  const time = message.at ? localTime(message.at) : "";
  if (entry.type === "compact") {
    return (
      <details className="rd-compact">
        <summary>Claude compactó la conversación aquí{time ? ` · ${time}` : ""}</summary>
        <RichText text={message.text} />
      </details>
    );
  }
  if (entry.type === "actions") {
    const lines = message.text.split("\n");
    return (
      <details className="rd-actions">
        <summary>{actionsSummary(lines)}</summary>
        <ul>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
      </details>
    );
  }
  const mine = message.role === "user";
  return (
    <article className={`rd-message ${mine ? "rd-user" : "rd-claude"}${entry.header ? " rd-first" : ""}`}>
      {entry.header && <header className="rd-who">{mine ? "Tú" : "Claude"}{time ? <span className="rd-time">{time}</span> : null}</header>}
      <RichText text={message.text} />
      {message.cut && <p className="cv-muted rd-cut">Mensaje muy largo: se muestra solo el principio.</p>}
    </article>
  );
}, (before, after) => sameEntry(before.entry, after.entry));

export function ConversationReader({ projectId, conversation }: { projectId: string; conversation: TerminalConversation }) {
  const session = conversation.session_id;
  const [items, setItems] = useState<Message[]>([]);
  /** Null until the first answer arrives. */
  const [status, setStatus] = useState<{ total: number; copy: CopyStatus } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The earliest page loaded; 0 means the conversation is shown from its start. */
  const [oldest, setOldest] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  /** The last message seen at the end before scrolling up: what came after it is new. */
  const [seenSeq, setSeenSeq] = useState<number | null>(null);
  const [fontPx, setFontPx] = useState(storedFont);
  const [selection, setSelection] = useState<{ text: string; anchor: SelectionAnchor } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<Message[]>([]);
  const oldestRef = useRef(0);
  const following = useRef(true);
  /** Where the screen was before earlier messages were put above it, to keep it still. */
  const keepFrom = useRef<{ height: number; top: number } | null>(null);
  /** Changes with the conversation: an answer for an earlier one is dropped. */
  const generation = useRef(0);

  const show = (next: Message[]) => {
    if (next === itemsRef.current) return;
    itemsRef.current = next;
    setItems(next);
  };

  useEffect(() => {
    const mine = ++generation.current;
    let alive = true;
    let sequence = 0;
    itemsRef.current = [];
    oldestRef.current = 0;
    following.current = true;
    setItems([]); setStatus(null); setError(null); setOldest(0); setOlderError(null); setAtEnd(true); setSeenSeq(null);

    const current = (call: number) => alive && generation.current === mine && call === sequence;
    const load = async () => {
      const call = ++sequence;
      try {
        const newest = await fetchMessages(projectId, session);
        if (!current(call)) return;
        const known = itemsRef.current;
        const last = known[known.length - 1];
        // Nothing yet, or the copy is shorter than what is shown (it was wiped): start from the end.
        let restart = !last || newest.total <= last.seq;
        let fresh = newest.items;
        if (!restart && last && newest.page_size > 0) {
          const lastPage = Math.floor(last.seq / newest.page_size);
          if (newest.page - lastPage > MAX_GAP_PAGES) {
            restart = true;
          } else if (newest.page > lastPage) {
            // Claude added more than what was left of the last page: fill the pages in between.
            const between = await Promise.all(
              Array.from({ length: newest.page - lastPage }, (_, i) => fetchMessages(projectId, session, lastPage + i)),
            );
            if (!current(call)) return;
            fresh = [...between.flatMap(p => p.items), ...newest.items];
          }
        }
        if (restart) {
          const next = mergeMessages([], newest.items);
          show(next.length === 0 && itemsRef.current.length === 0 ? itemsRef.current : next);
          oldestRef.current = newest.page;
          setOldest(newest.page);
        } else {
          show(mergeMessages(itemsRef.current, fresh));
        }
        setStatus(prev => (prev && prev.total === newest.total && prev.copy.state === newest.copy.state && prev.copy.done === newest.copy.done
          ? prev : { total: newest.total, copy: newest.copy }));
        setError(null);
      } catch (e) {
        if (current(call)) setError(errorText(e));
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [projectId, session]);

  const loadOlder = async () => {
    const page = oldestRef.current - 1;
    if (page < 0 || loadingOlder) return;
    const mine = generation.current;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const older = await fetchMessages(projectId, session, page);
      if (generation.current !== mine) return;
      const list = listRef.current;
      if (list) keepFrom.current = { height: list.scrollHeight, top: list.scrollTop };
      show(mergeMessages(itemsRef.current, older.items));
      oldestRef.current = page;
      setOldest(page);
    } catch (e) {
      if (generation.current === mine) setOlderError(errorText(e));
    } finally {
      if (generation.current === mine) setLoadingOlder(false);
    }
  };

  // Earlier messages went above: keep what was on screen where it was. Otherwise, while the person
  // is at the end, what Claude adds stays in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const kept = keepFrom.current;
    if (kept) {
      keepFrom.current = null;
      list.scrollTop = kept.top + (list.scrollHeight - kept.height);
    } else if (following.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [items, oldest]);

  const entries = useMemo(() => entriesOf(items), [items]);

  const unseen = useMemo(() => {
    if (atEnd || seenSeq === null) return 0;
    let count = 0;
    for (let i = items.length - 1; i >= 0 && items[i].seq > seenSeq; i--) if (items[i].kind === "message") count++;
    return count;
  }, [items, atEnd, seenSeq]);

  const changeFont = (delta: number) => {
    const next = Math.min(FONT_MAX_PX, Math.max(FONT_MIN_PX, fontPx + delta));
    setFontPx(next);
    try { window.localStorage.setItem(FONT_STORAGE_KEY, String(next)); } catch { /* not remembered */ }
  };

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < FOLLOW_PX;
    following.current = near;
    if (near !== atEnd) {
      setAtEnd(near);
      setSeenSeq(near ? null : (itemsRef.current[itemsRef.current.length - 1]?.seq ?? null));
    }
  };

  const goToEnd = () => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    following.current = true;
    setAtEnd(true);
    setSeenSeq(null);
  };

  const onMouseUp = useCallback((e: MouseEvent) => {
    const picked = window.getSelection();
    const text = picked?.toString().trim() ?? "";
    if (text.length < MIN_SELECTION_CHARS || !picked?.anchorNode || !listRef.current?.contains(picked.anchorNode)) return;
    setSelection({ text, anchor: { x: e.clientX, y: e.clientY } });
  }, []);

  if (error && !status) return <p className="cv-error">No pude leer la conversación: {error}</p>;
  if (!status) return <p className="cv-muted">Cargando…</p>;

  const copying = status.copy.state === "copying";
  return (
    <div className="rd-root" style={{ "--rd-font": `${fontPx}px` } as CSSProperties}>
      <div className="rd-bar">
        <span className="cv-muted">{status.total} entradas</span>
        <span className="rd-font" role="group" aria-label="Tamaño de la letra">
          <button type="button" aria-label="Letra más pequeña" disabled={fontPx <= FONT_MIN_PX} onClick={() => changeFont(-1)}>A−</button>
          <button type="button" aria-label="Letra más grande" disabled={fontPx >= FONT_MAX_PX} onClick={() => changeFont(1)}>A+</button>
        </span>
      </div>
      {copying && (
        <p className="cv-muted rd-status" role="status">
          Copiando la conversación{status.copy.total ? ` · ${Math.floor(((status.copy.done ?? 0) / status.copy.total) * 100)} %` : ""}…
        </p>
      )}
      <div className="rd-stage">
        <div className="rd-list" ref={listRef} onScroll={onScroll} onMouseUp={onMouseUp}>
          {oldest > 0 ? (
            <div className="rd-older">
              <button type="button" disabled={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? "Cargando…" : "Ver mensajes anteriores"}
              </button>
              {olderError && <p className="cv-error" role="alert">No pude traer los mensajes anteriores: {olderError}</p>}
            </div>
          ) : items.length > 0 && <p className="rd-start">Inicio de la conversación</p>}
          {entries.length === 0 && !copying && <p className="cv-muted">Esta conversación todavía no tiene mensajes.</p>}
          {entries.map(entry => <EntryView key={entry.key} entry={entry} />)}
        </div>
        {!atEnd && (
          <button type="button" className="rd-jump" onClick={goToEnd} aria-label={unseen > 0 ? `Ir al final · ${unseen} nuevos` : "Ir al final"}>
            <ArrowDown size={16} aria-hidden="true" />
            {unseen > 0 && <span className="rd-unseen">{unseen}</span>}
          </button>
        )}
      </div>
      {selection && (
        <SelectionToolbar
          text={selection.text}
          anchor={selection.anchor}
          session={session}
          onDismiss={() => { setSelection(null); window.getSelection()?.removeAllRanges(); }}
        />
      )}
    </div>
  );
}
