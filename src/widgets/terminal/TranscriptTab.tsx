// The conversation, message by message and block by block, so a block can be saved as an idea,
// decision, question, task, error or lesson without retyping it. Text only; nothing is HTML.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { kindColor, kindLabel } from "../history/format";
import { useConversationItems } from "../conversations/useConversationItems";
import { blockId, blockTitle, splitBlocks, type Block } from "./blocks";
import { RichText } from "./RichText";
import {
  DUPLICATE_ERROR, SAVE_KINDS, fetchMessages, saveBlock,
  type Message, type SaveKind, type Transcript,
} from "./transcriptApi";
import type { TerminalConversation } from "./useTerminalConversation";

const POLL_MS = 3000;
/** A block longer than this is shown folded until the person opens it. */
const LONG_BLOCK_CHARS = 400;
/** The most blocks one save takes: each is a request and a row in the memory. */
export const MAX_BLOCKS_PER_SAVE = 20;

const KIND_ICON: Record<SaveKind, string> = {
  idea: "💡", decision: "✅", question: "❓", task: "📋", error: "🐞", lesson: "📚",
};
const KIND_BUTTON: Record<SaveKind, string> = {
  idea: "Idea", decision: "Decisión", question: "Pregunta", task: "Tarea", error: "Error", lesson: "Conocimiento",
};

interface Row { message: Message; blocks: Block[] }
type Mode = "each" | "joined";

function sameTranscript(a: Transcript | null, b: Transcript): boolean {
  if (!a || a.older !== b.older || a.items.length !== b.items.length) return false;
  const last = (t: Transcript) => t.items[t.items.length - 1];
  return last(a)?.id === last(b)?.id && last(a)?.text.length === last(b)?.text.length;
}

export function TranscriptTab({ projectId, conversation }: { projectId: string; conversation: TerminalConversation }) {
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>("each");
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [justSaved, setJustSaved] = useState<Map<string, SaveKind>>(new Map());
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const { items: saved } = useConversationItems(conversation.entity_id);

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    setTranscript(null);
    setError(null);
    first.current = true;
    const load = () => {
      const mine = ++sequence;
      fetchMessages(projectId, conversation.session_id)
        .then(t => { if (alive && mine === sequence) { setTranscript(prev => (sameTranscript(prev, t) ? prev : t)); setError(null); } })
        .catch(e => { if (alive && mine === sequence) setError(e instanceof Error ? e.message : String(e)); });
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [projectId, conversation.session_id]);

  useEffect(() => {
    if (transcript && first.current && listRef.current) {
      first.current = false;
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [transcript]);

  const rows: Row[] = useMemo(
    () => (transcript?.items ?? []).map(message => ({ message, blocks: splitBlocks(message.text) })).filter(r => r.blocks.length > 0),
    [transcript],
  );

  const savedKinds = useMemo(() => {
    const map = new Map<string, SaveKind>(justSaved);
    for (const entity of saved ?? []) {
      const ref = entity.origin?.message;
      if (typeof ref === "string" && (SAVE_KINDS as readonly string[]).includes(entity.kind)) map.set(ref, entity.kind as SaveKind);
    }
    return map;
  }, [saved, justSaved]);

  const order = useMemo(() => rows.flatMap(r => r.blocks.map(b => blockId(r.message.id, b.index))), [rows]);
  const lookup = useMemo(() => {
    const map = new Map<string, { block: Block; message: Message }>();
    for (const r of rows) for (const b of r.blocks) map.set(blockId(r.message.id, b.index), { block: b, message: r.message });
    return map;
  }, [rows]);

  const toggle = useCallback((id: string, range: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      const from = anchor.current ? order.indexOf(anchor.current) : -1;
      if (range && from >= 0) {
        const to = order.indexOf(id);
        const [a, b] = from < to ? [from, to] : [to, from];
        for (const other of order.slice(a, b + 1)) if (!savedKinds.has(other)) next.add(other);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchor.current = id;
  }, [order, savedKinds]);

  const markWhole = (row: Row) => {
    setSelected(prev => {
      const next = new Set(prev);
      for (const b of row.blocks) {
        const id = blockId(row.message.id, b.index);
        if (!savedKinds.has(id)) next.add(id);
      }
      return next;
    });
  };

  const save = async (ids: string[], kind: SaveKind, how: Mode) => {
    const picked = ids.filter(id => lookup.has(id) && !savedKinds.has(id));
    if (picked.length === 0 || saving) return;
    if (picked.length > MAX_BLOCKS_PER_SAVE) {
      setNotice(`Son demasiados bloques a la vez (máximo ${MAX_BLOCKS_PER_SAVE}). Quita algunos.`);
      return;
    }
    setSaving(true);
    setNotice(null);
    const jobs = how === "joined"
      ? [{ ids: picked, content: picked.map(id => lookup.get(id)!.block.text).join("\n\n") }]
      : picked.map(id => ({ ids: [id], content: lookup.get(id)!.block.text }));
    let done = 0;
    const duplicates: string[] = [];
    const failures: string[] = [];
    const done_ids: string[] = [];
    for (const job of jobs) {
      const head = lookup.get(job.ids[0])!;
      try {
        await saveBlock({
          kind, title: blockTitle(job.content), content: job.content, projectId,
          session: conversation.session_id, message: job.ids[0], occurredAt: head.message.at,
        });
        done += 1;
        done_ids.push(...job.ids);
        setJustSaved(prev => new Map(prev).set(job.ids[0], kind));
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        (text === DUPLICATE_ERROR ? duplicates : failures).push(blockTitle(job.content));
        if (text !== DUPLICATE_ERROR) failures[failures.length - 1] = `${blockTitle(job.content)} (${text})`;
      }
    }
    setSelected(prev => { const next = new Set(prev); done_ids.forEach(id => next.delete(id)); return next; });
    const parts = [`Guardé ${done} como ${kindLabel(kind).toLowerCase()}.`];
    if (duplicates.length) parts.push(`Ya existía algo con ese título: ${duplicates.join("; ")}.`);
    if (failures.length) parts.push(`No pude guardar: ${failures.join("; ")}.`);
    setNotice(parts.join(" "));
    setSaving(false);
  };

  if (error && !transcript) return <p className="cv-error">No pude leer la conversación: {error}</p>;
  if (!transcript) return <p className="cv-muted">Cargando…</p>;
  if (rows.length === 0) return <p className="cv-muted">Esta conversación todavía no tiene mensajes.</p>;

  const count = selected.size;
  return (
    <div className="tb-root">
      <div className="tb-list" ref={listRef}>
        {transcript.older && <p className="cv-muted tb-older">Hay mensajes anteriores que no se muestran.</p>}
        {rows.map(row => (
          <section key={row.message.id} className={`tb-message tb-${row.message.role}`}>
            <header className="tb-message-head">
              <span className="cv-label">{row.message.role === "user" ? "Tú" : "Claude"}</span>
              <button type="button" className="tw-panel-btn" onClick={() => markWhole(row)}>Marcar todo</button>
            </header>
            {row.blocks.map(block => {
              const id = blockId(row.message.id, block.index);
              const kind = savedKinds.get(id);
              return (
                <div key={id} className={`tb-block${selected.has(id) ? " tb-picked" : ""}${kind ? " tb-saved" : ""}`}>
                  <input
                    type="checkbox" className="tb-check" checked={selected.has(id)} disabled={!!kind}
                    aria-label="Marcar bloque"
                    onChange={() => undefined}
                    onClick={e => toggle(id, e.shiftKey)}
                  />
                  <div className={block.text.length > LONG_BLOCK_CHARS && !expanded.has(id) ? "tb-clamped" : undefined}>
                    <RichText kind={block.kind} text={block.text} />
                  </div>
                  {block.text.length > LONG_BLOCK_CHARS && (
                    <button type="button" className="tb-more" onClick={() => setExpanded(prev => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; })}>
                      {expanded.has(id) ? "Ver menos" : "Ver más"}
                    </button>
                  )}
                  {kind ? (
                    <span className="tb-badge" style={{ color: kindColor(kind) }}>Guardado: {kindLabel(kind)}</span>
                  ) : (
                    <div className="tb-actions" role="group" aria-label="Guardar este bloque como">
                      {SAVE_KINDS.map(k => (
                        <button
                          key={k} type="button" className="tw-panel-btn" disabled={saving}
                          title={`Guardar como ${KIND_BUTTON[k].toLowerCase()}`}
                          onClick={() => void save([id], k, "each")}
                        >{KIND_ICON[k]}</button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {notice && <p className="tb-notice" role="status">{notice}</p>}
      {count > 0 && (
        <div className="tb-bar">
          <div>{count} {count === 1 ? "bloque marcado" : "bloques marcados"}
            <button type="button" className="tw-panel-btn" onClick={() => setSelected(new Set())}>Quitar</button>
          </div>
          <div className="tb-bar-kinds">
            {SAVE_KINDS.map(k => (
              <button key={k} type="button" className="tw-panel-btn" disabled={saving}
                onClick={() => void save(order.filter(id => selected.has(id)), k, mode)}
              >{KIND_ICON[k]} {KIND_BUTTON[k]}</button>
            ))}
          </div>
          <label><input type="radio" name="tb-mode" checked={mode === "each"} onChange={() => setMode("each")} /> Cada uno por separado</label>
          <label><input type="radio" name="tb-mode" checked={mode === "joined"} onChange={() => setMode("joined")} /> Juntos en uno</label>
        </div>
      )}
    </div>
  );
}
