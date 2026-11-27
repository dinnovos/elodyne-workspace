// Types and calls of the review widget (routes in elodyne-core/src/routes/reviews.rs).

import { apiGet, apiPost } from "../../lib/api/client";
import type { Entity } from "../history/api";

export interface ComponentRef {
  id: string;
  title: string;
  subtype: string;
}

export interface ReviewItem {
  id: string;
  project_id: string;
  kind: "placement" | "question";
  state: "open" | "accepted" | "dismissed";
  /** What Claude was unsure about, in its words. */
  title: string;
  detail: string;
  payload: Record<string, unknown>;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  /** What the item is about, without its full text; null when it no longer exists. */
  entity: Entity | null;
  suggested_components: ComponentRef[];
  /** Why it cannot be accepted as it is: the entity is gone, or was confirmed elsewhere. */
  stale: "gone" | "confirmed" | null;
}

export interface ReviewList {
  items: ReviewItem[];
  /** The project's components, to choose another one. */
  components: ComponentRef[];
}

export function fetchReviews(projectId: string): Promise<ReviewList> {
  return apiGet<ReviewList>(`/api/v1/projects/${encodeURIComponent(projectId)}/reviews`);
}

export function fetchReviewCount(projectId: string): Promise<{ open: number }> {
  return apiGet<{ open: number }>(`/api/v1/projects/${encodeURIComponent(projectId)}/reviews/count`);
}

/** Accepts (connecting the entity to these components) or dismisses (archives it). */
export function resolveReview(id: string, action: "accept" | "dismiss", componentIds?: string[]): Promise<unknown> {
  const body = componentIds ? { action, component_ids: componentIds } : { action };
  return apiPost(`/api/v1/reviews/${encodeURIComponent(id)}/resolve`, body);
}
