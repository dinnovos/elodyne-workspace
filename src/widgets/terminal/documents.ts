// Calls that say which documents were used in a conversation (routes in
// elodyne-core/src/routes/sources.rs). The link is `used_in`, from the document to the
// conversation's entity; taking it away never deletes the document.

import { apiDelete, apiPut } from "../../lib/api/client";

export const USED_IN = "used_in";

const path = (documentId: string, conversationId: string) =>
  `/api/v1/entities/${encodeURIComponent(documentId)}/used-in/${encodeURIComponent(conversationId)}`;

/** Says the document was used in the conversation. Saying it twice changes nothing. */
export function linkDocument(documentId: string, conversationId: string): Promise<{ created: boolean }> {
  return apiPut(path(documentId, conversationId), {});
}

/** Takes the link away; the document stays among the project's sources. */
export function unlinkDocument(documentId: string, conversationId: string): Promise<void> {
  return apiDelete(path(documentId, conversationId));
}
