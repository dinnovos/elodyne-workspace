// One diagram on screen: reads its spec, lays it out (ELK in a worker, loaded on demand) and draws it. It reads
// again when the memory changes, so a diagram Claude updates redraws on its own; the picture is replaced only when
// the spec really changed, and an answer that arrives late for another diagram is thrown away.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchContent, type Entity } from "../history/api";
import { DiagramCanvas } from "./DiagramCanvas";
import { LayoutTimeoutError, layoutDiagram, type DiagramLayout } from "./layout";
import { parseSpec } from "./spec";
import { useMemoryChange } from "./useMemoryChange";

async function drawable(content: string | null): Promise<DiagramLayout> {
  const spec = parseSpec(content);
  if (!spec) throw new Error("el contenido no es un diagrama que se pueda dibujar");
  const { appElk, discardElk } = await import("./elkClient");
  try {
    return await layoutDiagram(spec, await appElk());
  } catch (e) {
    // The worker is still busy with it: end it, so that the next diagram starts on a fresh one.
    if (e instanceof LayoutTimeoutError) await discardElk();
    throw e;
  }
}

export function DiagramViewer({ entity }: { entity: Entity }) {
  const [layout, setLayout] = useState<DiagramLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastContent = useRef<string | null | undefined>(undefined);
  const generation = useRef(0);
  const sequence = useRef(0);
  const id = entity.id;

  const load = useCallback(async () => {
    const gen = generation.current;
    const seq = ++sequence.current;
    try {
      const { content } = await fetchContent(id);
      if (gen !== generation.current || seq !== sequence.current) return;
      if (content === lastContent.current) {
        // Nothing changed from what is drawn: a failed update that was undone is no longer a problem.
        setError(null);
        return;
      }
      const next = await drawable(content);
      if (gen !== generation.current || seq !== sequence.current) return;
      lastContent.current = content;
      setLayout(next);
      setError(null);
    } catch (e) {
      if (gen !== generation.current || seq !== sequence.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    generation.current += 1;
    lastContent.current = undefined;
    setLayout(null);
    setError(null);
    void load();
  }, [id, load]);

  useMemoryChange(load, true);

  if (error && !layout) return <p className="cv-error dg-message" role="alert">No pude dibujar el diagrama: {error}</p>;
  if (!layout) return <p className="cv-muted dg-message">Dibujando…</p>;
  return (
    <>
      {error && <p className="cv-error dg-message" role="alert">No pude actualizar el diagrama: {error}</p>}
      {layout.nodes.length === 0
        ? <p className="cv-empty dg-message">Este diagrama no tiene pasos todavía.</p>
        : <DiagramCanvas layout={layout} label={`Diagrama ${entity.title}`} />}
    </>
  );
}
