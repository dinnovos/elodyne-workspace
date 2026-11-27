// "Por revisar": what Claude saved with a doubt, waiting for one click. Accepting acts at once;
// dismissing asks first, because it archives what Claude saved.

import { useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopProjectId } from "../../canvas/layout/store";
import { confirm } from "../../hooks/useConfirm";
import { resolveReview, type ReviewItem } from "./api";
import { ReviewCard } from "./ReviewCard";
import { useReviews } from "./useReviews";
import "../semantic-colors.css";
import "./ReviewWidget.css";

export function ReviewWidget(_props: WidgetProps) {
  const projectId = useDesktopProjectId();
  const { items, components, loading, error, reload, remove } = useReviews(projectId);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<Record<string, string>>({});

  const resolve = async (item: ReviewItem, action: "accept" | "dismiss", componentIds?: string[]) => {
    setBusy(b => new Set(b).add(item.id));
    setFailures(f => { const { [item.id]: _gone, ...rest } = f; return rest; });
    try {
      await resolveReview(item.id, action, componentIds);
      remove(item.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setFailures(f => ({ ...f, [item.id]: message }));
      // Someone else (Claude, another window) got there first: what is listed is out of date.
      if (/already resolved/i.test(message)) reload();
    } finally {
      setBusy(b => { const next = new Set(b); next.delete(item.id); return next; });
    }
  };

  const dismiss = (item: ReviewItem) => {
    // What is gone or already confirmed has nothing to lose: no question.
    if (item.stale) { void resolve(item, "dismiss"); return; }
    confirm({
      title: "Descartar",
      message: `¿Descartar «${item.entity?.title ?? item.title}»? Se archiva y deja de aparecer en la historia; Claude puede restaurarlo si se lo pides.`,
      confirmLabel: "Descartar",
      danger: true,
      onConfirm: () => void resolve(item, "dismiss"),
    });
  };

  if (!projectId) {
    return (
      <div className="rv-root rv-widget">
        <p className="rv-empty">La bandeja es de un proyecto: abre este widget en el escritorio de un proyecto.</p>
      </div>
    );
  }

  return (
    <div className="rv-root rv-widget">
      <div className="rv-toolbar">
        <h2 className="rv-heading">Por revisar</h2>
        {items.length > 0 && <span className="rv-count">{items.length}</span>}
      </div>

      {error && (
        <p className="rv-error rv-banner" role="alert">
          No pude leer la bandeja: {error}{" "}
          <button type="button" className="rv-btn rv-btn-small" onClick={reload}>Reintentar</button>
        </p>
      )}

      <div className="rv-list">
        {loading && items.length === 0 && <p className="rv-empty">Cargando…</p>}
        {!loading && !error && items.length === 0 && (
          <p className="rv-empty">
            <strong>Nada por revisar.</strong>
            <br />
            Lo que Claude guarde con una duda aparecerá aquí.
          </p>
        )}
        <ul className="rv-cards">
          {items.map(item => (
            <li key={item.id}>
              <ReviewCard
                item={item}
                components={components}
                busy={busy.has(item.id)}
                error={failures[item.id]}
                onAccept={ids => void resolve(item, "accept", ids)}
                onDismiss={() => dismiss(item)}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
