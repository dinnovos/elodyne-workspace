// Accepts, from the panel, something that was saved with a doubt. The doubt waits in the project's review
// inbox as an item that points at the entity; accepting it without components only confirms it (the same
// button of the Review widget). Nothing is accepted that is not found there.

import { fetchReviews, resolveReview } from "../review/api";

export const DOUBT_NOT_FOUND_NOTE = "Ya no está por revisar: puede que se haya confirmado en otro sitio.";

/** Confirms the entity as it is; false when its review is gone (confirmed or dismissed elsewhere). */
export async function confirmDoubt(projectId: string, entityId: string): Promise<boolean> {
  const { items } = await fetchReviews(projectId);
  const review = items.find(item => item.entity?.id === entityId && item.state === "open" && item.stale === null);
  if (!review) return false;
  await resolveReview(review.id, "accept");
  return true;
}
