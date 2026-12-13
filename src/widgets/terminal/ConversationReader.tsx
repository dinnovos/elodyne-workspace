// The conversation, to read: what the person wrote as bubbles, what Claude answered as a document,
// the days it happened on, where Claude compacted, and what it did folded away. It reads like a chat:
// it opens at the end, follows what Claude adds, and reaching the top offers the earlier messages
// without moving what is on screen. What it shows is Elodyne's own copy, so it reads whole even when
// Claude Code has compacted, forgotten or deleted its file.
// Searching it (Ctrl+F anywhere in the panel) lists the messages that have the words; picking one loads the page it is on
// (with its neighbours), takes the reader there and marks it. Until the person goes back to the end,
// the reader stays on that part and stops following what Claude adds.
// Selecting a piece of text offers to keep it (as a note or any kind of memory), like the terminal does.
// All text: nothing here is HTML.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { ArrowDown } from "lucide-react";
import type { Entity } from "../history/api";
import { dayLabel, kindColor, kindLabel, localDay, localTime } from "../history/format";
import { KindIcon } from "./kindIcons";
import { MessageImages, textWithoutImages } from "./MessageImages";
import { RichText } from "./RichText";
import { SelectionToolbar } from "./SelectionToolbar";
import { MIN_QUERY_CHARS, SearchBox, SearchResultsPanel, useMessageSearch } from "./ReaderSearch";
import { fetchMessages, searchMessages, type CopyStatus, type Message, type MessageHit } from "./transcriptApi";
import type { JumpTarget } from "./originJump";
import { marksBySeq, sameMarks } from "./savedMarks";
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
/** How long the message a search took the reader to stays marked. */
const HIT_MARK_MS = 2200;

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

/** Most chips under a message; the rest are told as a count. */
const MARKS_SHOWN = 3;

/** What was saved out of a message, as chips that open the item. */
function SavedMarks({ marks, onOpen }: { marks: Entity[]; onOpen: (entity: Entity) => void }) {
  const shown = marks.slice(0, MARKS_SHOWN);
  return (
    <div className="rd-marks" role="group" aria-label="Guardado a partir de este mensaje">
      {shown.map(entity => (
        <button key={entity.id} type="button" className="rd-mark" style={{ "--k": kindColor(entity.kind) } as CSSProperties}
          title={`${kindLabel(entity.kind, entity.subtype)}: ${entity.title}`} aria-label={`Abrir ${kindLabel(entity.kind, entity.subtype)} «${entity.title}»`}
          onClick={() => onOpen(entity)}>
          <KindIcon kind={entity.kind} /><span>{entity.title}</span>
        </button>
      ))}
      {marks.length > shown.length && <span className="rd-mark-more">+{marks.length - shown.length}</span>}
    </div>
  );
}

/** One entry. Memoized: a long conversation must not draw its markdown again on every poll. */
const EntryView = memo(function EntryView({ entry, projectId, session, marks, onOpenItem }: {
  entry: Entry; projectId: string; session: string;
  /** What was saved out of this message. */
  marks?: Entity[]; onOpenItem?: (entity: Entity) => void;
}) {
  if (entry.type === "day") return <div className="rd-day"><span>{entry.label}</span></div>;
  const { message } = entry;
  const time = message.at ? localTime(message.at) : "";
  if (entry.type === "compact") {
    return (
      <details className="rd-compact" data-seq={message.seq}>
        <summary>Claude compactó la conversación aquí{time ? ` · ${time}` : ""}</summary>
        <RichText text={message.text} />
      </details>
    );
  }
  if (entry.type === "actions") {
    const lines = message.text.split("\n");
    return (
      <details className="rd-actions" data-seq={message.seq}>
        <summary>{actionsSummary(lines)}</summary>
        <ul>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
      </details>
    );
  }
  const mine = message.role === "user";
  const shownText = mine ? textWithoutImages(message.text, message.images) : message.text;
  return (
    <article className={`rd-message ${mine ? "rd-user" : "rd-claude"}${entry.header ? " rd-first" : ""}`} data-seq={message.seq}>
      {entry.header && <header className="rd-who">{mine ? "Tú" : "Claude"}{time ? <span className="rd-time">{time}</span> : null}</header>}
      {shownText && <RichText text={shownText} />}
      {mine && message.images?.length ? <MessageImages projectId={projectId} session={session} seq={message.seq} images={message.images} /> : null}
      {message.cut && <p className="cv-muted rd-cut">Mensaje muy largo: se muestra solo el principio.</p>}
      {marks && marks.length > 0 && onOpenItem && <SavedMarks marks={marks} onOpen={onOpenItem} />}
    </article>
  );
}, (before, after) => sameEntry(before.entry, after.entry) && before.projectId === after.projectId && before.session === after.session
  && before.onOpenItem === after.onOpenItem && sameMarks(before.marks, after.marks));

/** The message a selection starts in: the nearest one marked with its place, or null when it is none. */
function seqOfSelection(picked: Selection): number | null {
  if (picked.rangeCount === 0) return null;
  const start = picked.getRangeAt(0).startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  const marked = element?.closest<HTMLElement>("[data-seq]")?.dataset.seq;
  if (!marked) return null;
  const seq = Number(marked);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
}

/**
 * `focusSearch`: a number that goes up each time the person asks for the search box (Ctrl+F).
 * `jumpTo`: go to where something was said (a saved item's "Ver dónde se dijo"); `onJumpHandled` runs
 * once it has been taken, so coming back to this tab later does not jump again.
 */
export function ConversationReader({ projectId, conversation, focusSearch = 0, jumpTo = null, onJumpHandled, saved, onOpenItem }: {
  projectId: string; conversation: TerminalConversation; focusSearch?: number;
  jumpTo?: JumpTarget | null; onJumpHandled?: () => void;
  /** What came out of the conversation: the messages it came from get a mark. */
  saved?: readonly Entity[]; onOpenItem?: (entity: Entity) => void;
}) {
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
  const [selection, setSelection] = useState<{ text: string; anchor: SelectionAnchor; seq: number | null } | null>(null);
  /** Showing a part found by a search, not the end: what Claude adds is not followed. */
  const [detached, setDetached] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  /** Why going to a message, or to what came after it, failed. */
  const [jumpError, setJumpError] = useState<string | null>(null);
  /** The list of results is showing over the conversation. */
  const [resultsOpen, setResultsOpen] = useState(false);
  /** Changes to start over from the end of the conversation. */
  const [reload, setReload] = useState(0);
  const search = useMessageSearch(projectId, session);

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const detachedRef = useRef(false);
  /** The newest page loaded while detached. */
  const newestPageRef = useRef(0);
  /** Pages the conversation has, as of the last answer. */
  const pagesRef = useRef(1);
  /** Messages per page, as of the last answer. */
  const pageSizeRef = useRef(0);
  /** The message to scroll to once it is drawn. */
  const pendingSeq = useRef<number | null>(null);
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
    detachedRef.current = false;
    pendingSeq.current = null;
    setItems([]); setStatus(null); setError(null); setOldest(0); setOlderError(null); setAtEnd(true); setSeenSeq(null); setDetached(false); setJumpError(null);

    const current = (call: number) => alive && generation.current === mine && call === sequence;
    const load = async () => {
      const call = ++sequence;
      try {
        const newest = await fetchMessages(projectId, session);
        if (!current(call)) return;
        pagesRef.current = newest.pages;
        pageSizeRef.current = newest.page_size;
        const known = itemsRef.current;
        if (detachedRef.current) {
          // Showing a part found by a search: only the count moves.
          setStatus(prev => (prev && prev.total === newest.total && prev.copy.state === newest.copy.state && prev.copy.done === newest.copy.done
            ? prev : { total: newest.total, copy: newest.copy }));
          setError(null);
          return;
        }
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
  }, [projectId, session, reload]);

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

  /** Takes the list to a message that is drawn and marks it for a moment. False when it is not there. */
  const scrollToSeq = (seq: number): boolean => {
    const target = listRef.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (!target) return false;
    following.current = false;
    target.scrollIntoView?.({ block: "center" });
    target.classList.add("rd-hit");
    window.setTimeout(() => target.classList.remove("rd-hit"), HIT_MARK_MS);
    return true;
  };

  /** Back to the end of the conversation, following it again. */
  const goLive = () => {
    setResultsOpen(false);
    setReload(k => k + 1);
  };

  /** A search result was picked: show that message, loading the page it is on and its neighbours. */
  const goTo = async (hit: Pick<MessageHit, "seq" | "page">) => {
    setResultsOpen(false);
    setJumpError(null);
    if (itemsRef.current.some(m => m.seq === hit.seq)) {
      scrollToSeq(hit.seq);
      return;
    }
    const mine = generation.current;
    const first = Math.max(0, hit.page - 1);
    const last = Math.min(hit.page + 1, Math.max(0, pagesRef.current - 1));
    try {
      const pages = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => fetchMessages(projectId, session, first + i)));
      if (generation.current !== mine) return;
      const reachesEnd = last >= pagesRef.current - 1;
      detachedRef.current = !reachesEnd;
      setDetached(!reachesEnd);
      following.current = false;
      pendingSeq.current = hit.seq;
      newestPageRef.current = last;
      oldestRef.current = first;
      keepFrom.current = null;
      show(mergeMessages([], pages.flatMap(p => p.items)));
      setOldest(first);
      setOlderError(null);
    } catch (e) {
      if (generation.current === mine) setJumpError(`No pude ir a ese mensaje: ${errorText(e)}`);
    }
  };

  /** While showing a part found by a search: the page after the newest one shown. */
  const loadNewer = async () => {
    const page = newestPageRef.current + 1;
    if (page > pagesRef.current - 1 || loadingNewer) return;
    const mine = generation.current;
    setLoadingNewer(true);
    setJumpError(null);
    try {
      const newer = await fetchMessages(projectId, session, page);
      if (generation.current !== mine) return;
      show(mergeMessages(itemsRef.current, newer.items));
      newestPageRef.current = page;
      if (page >= pagesRef.current - 1) {
        detachedRef.current = false;
        setDetached(false);
      }
    } catch (e) {
      if (generation.current === mine) setJumpError(`No pude traer los mensajes siguientes: ${errorText(e)}`);
    } finally {
      if (generation.current === mine) setLoadingNewer(false);
    }
  };

  // Earlier messages went above: keep what was on screen where it was. Otherwise, while the person
  // is at the end, what Claude adds stays in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const kept = keepFrom.current;
    if (pendingSeq.current !== null && scrollToSeq(pendingSeq.current)) {
      pendingSeq.current = null;
    } else if (kept) {
      keepFrom.current = null;
      list.scrollTop = kept.top + (list.scrollHeight - kept.height);
    } else if (following.current && !detachedRef.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [items, oldest]);

  // The search box was asked for. It exists once the first page has arrived.
  const askedFor = useRef(0);
  const ready = status !== null;
  useEffect(() => {
    if (!ready || focusSearch === askedFor.current) return;
    askedFor.current = focusSearch;
    setResultsOpen(true);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSearch, ready]);

  // Leaving the tab ends what was asked of the reader: an answer that arrives later is dropped.
  useEffect(() => () => { generation.current += 1; }, []);

  // Where a saved item was said. The first page has to be there to know how many messages a page holds.
  useEffect(() => {
    if (!ready || !jumpTo) return;
    onJumpHandled?.();
    const total = status?.total ?? 0;
    if (jumpTo.seq !== undefined && jumpTo.seq < total && pageSizeRef.current > 0) {
      void goTo({ seq: jumpTo.seq, page: Math.floor(jumpTo.seq / pageSizeRef.current) });
      return;
    }
    if (jumpTo.quote === undefined) {
      setJumpError(status?.copy.state === "copying"
        ? "La copia de la conversación todavía se está haciendo: vuelve a intentarlo en un momento."
        : "Ese mensaje ya no está en la copia de la conversación.");
      return;
    }
    const mine = generation.current;
    searchMessages(projectId, session, jumpTo.quote)
      .then(found => {
        if (generation.current !== mine) return;
        const hit = found.items[0];
        if (hit) void goTo(hit);
        else setJumpError("No encontré esas palabras en la conversación: puede que Claude las haya resumido en vez de copiarlas.");
      })
      .catch(e => { if (generation.current === mine) setJumpError(`No pude buscar el mensaje: ${errorText(e)}`); });
  }, [jumpTo, ready]); // eslint-disable-line react-hooks/exhaustive-deps -- runs once per request, when the reader is ready

  const entries = useMemo(() => entriesOf(items), [items]);
  const marks = useMemo(() => (saved ? marksBySeq(saved, items) : null), [saved, items]);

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
    setSelection({ text, anchor: { x: e.clientX, y: e.clientY }, seq: seqOfSelection(picked) });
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
      <SearchBox
        search={search} inputRef={inputRef}
        onOpen={() => setResultsOpen(true)}
        onClose={() => { if (!resultsOpen) return false; setResultsOpen(false); return true; }}
        onSubmit={() => {
          const first = search.state.status === "done" ? search.state.results.items[0] : undefined;
          if (first) void goTo(first);
        }}
        onDown={() => resultsRef.current?.querySelector<HTMLElement>(".rd-found")?.focus()}
      />
      {jumpError && <p className="cv-error" role="alert">{jumpError}</p>}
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
          {entries.map(entry => <EntryView key={entry.key} entry={entry} projectId={projectId} session={session}
            marks={entry.type === "message" ? marks?.get(entry.message.seq) : undefined} onOpenItem={onOpenItem} />)}
          {detached && (
            <div className="rd-older rd-newer">
              <button type="button" disabled={loadingNewer} onClick={() => void loadNewer()}>
                {loadingNewer ? "Cargando…" : "Ver mensajes siguientes"}
              </button>
            </div>
          )}
        </div>
        {resultsOpen && [...search.query.trim()].length >= MIN_QUERY_CHARS && (
          <SearchResultsPanel search={search} onPick={hit => void goTo(hit)} listRef={resultsRef} />
        )}
        {!atEnd && !detached && !resultsOpen && (
          <button type="button" className="rd-jump" onClick={goToEnd} aria-label={unseen > 0 ? `Ir al final · ${unseen} nuevos` : "Ir al final"}>
            <ArrowDown size={16} aria-hidden="true" />
            {unseen > 0 && <span className="rd-unseen">{unseen}</span>}
          </button>
        )}
      </div>
      {detached && (
        <div className="rd-detached" role="status">
          <span>Estás en un punto anterior de la conversación.</span>
          <button type="button" onClick={goLive}>Ir al final</button>
        </div>
      )}
      {selection && (
        <SelectionToolbar
          text={selection.text}
          anchor={selection.anchor}
          projectId={projectId}
          session={session}
          seq={selection.seq}
          onDismiss={() => { setSelection(null); window.getSelection()?.removeAllRanges(); }}
        />
      )}
    </div>
  );
}
