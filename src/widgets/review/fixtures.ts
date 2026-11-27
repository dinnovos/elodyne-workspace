// Test builders for the review widget.

import { entity } from "../history/fixtures";
import type { ComponentRef, ReviewItem, ReviewList } from "./api";

export const BILLING: ComponentRef = { id: "entity:billing", title: "Billing", subtype: "module" };
export const SEARCH: ComponentRef = { id: "entity:search", title: "Search", subtype: "module" };
export const REPORTS: ComponentRef = { id: "entity:reports", title: "Reportes Superset", subtype: "module" };

export function reviewItem(id: string, over: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id, project_id: "p1", kind: "placement", state: "open",
    title: "¿A qué componente afecta?", detail: "decision: Cachear consultas", payload: {},
    created_by: "agent", created_by_name: "Claude", created_at: new Date(Date.now() - 12 * 60_000).toISOString(),
    entity: entity(`e-${id}`, "Cachear consultas de Superset 10 minutos", "2026-11-19T17:10:00+00:00", {
      fields: { rationale: "Los reportes se consultan en bloque al cierre" }, confirmation: "suggested",
      origin: { kind: "file", ref: "decisions.md" },
    }),
    suggested_components: [REPORTS], stale: null, ...over,
  };
}

export function reviewList(items: ReviewItem[], components: ComponentRef[] = [REPORTS, BILLING, SEARCH]): ReviewList {
  return { items, components };
}
