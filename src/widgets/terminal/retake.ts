// What "Retomar en Claude" types into the terminal: a pointer to the saved item, not its content.
// Claude reads the item itself from Elodyne (the `resume-item` skill), so a long text never has to
// travel through the shell. Not even the title is typed: it is data an agent or an imported document
// can write, and the line may land at a bare shell prompt where `$(...)` or a backtick would run when
// Enter is pressed. What is typed is only the kind and the id, cut down to letters, digits and a few
// plain signs, so nothing in it can mean anything to a shell, end a paste, or hide behind invisible text.

import type { PointerEvent as ReactPointerEvent } from "react";
import type { Entity } from "../history/api";
import { kindLabel } from "../history/format";

/** What the terminal offers the panel: type an item at its prompt, or drag one toward it. */
export interface Retake {
  /** Types the item's pointer at the terminal's prompt (never submitted); false when the terminal is not connected. */
  send: (entity: Entity) => boolean;
  /** Types the pointer to a document used in the conversation (to read it, not to retake it); same rules as `send`. */
  sendDocument: (entity: Entity) => boolean;
  /** Starts tracking a press on an item; `onDrop` runs when it is released over the terminal. */
  beginDrag: (entity: Entity, event: ReactPointerEvent, onDrop: () => void) => void;
}

/** Letters, digits and the signs an id is made of; anything else (controls, invisible, shell signs) goes. */
function plain(text: string): string {
  return text.replace(/[^\p{L}\p{N}:_.-]+/gu, " ").replace(/\s+/g, " ").trim();
}

export function retakePrompt(entity: Pick<Entity, "id" | "kind" | "subtype">): string {
  const kind = plain(kindLabel(entity.kind, entity.subtype)).toLowerCase();
  const id = plain(entity.id).replace(/ /g, "");
  return `Retoma esto de Elodyne: ${kind} ${id}. Léelo con entity_get y propón cómo seguir.`;
}

/**
 * What "Analizar con Claude" types for a source: the same kind of pointer (kind and id only, never the
 * title or the text), asking Claude to read it and say what falls to the person. The text of a source is
 * written by someone else: it is read by Claude through `entity_get`, never typed.
 */
export function analyzePrompt(entity: Pick<Entity, "id" | "kind" | "subtype">): string {
  const kind = plain(kindLabel(entity.kind, entity.subtype)).toLowerCase();
  const id = plain(entity.id).replace(/ /g, "");
  return `Analiza esta fuente de Elodyne: ${kind} ${id}. Léela entera con entity_get y full=true, extrae lo importante: decisiones, tareas y preguntas. Dime qué me toca hacer a mí.`;
}

/**
 * What "Pedir a Claude" types for a document of the conversation: kind and id only, as above. It asks
 * Claude to read it and keep it in mind, not to extract anything: that is what "Analizar" is for.
 */
export function readPrompt(entity: Pick<Entity, "id" | "kind" | "subtype">): string {
  const kind = plain(kindLabel(entity.kind, entity.subtype)).toLowerCase();
  const id = plain(entity.id).replace(/ /g, "");
  return `Lee este documento de Elodyne: ${kind} ${id}. Léelo entero con entity_get y full=true y tenlo en cuenta en esta conversación.`;
}

/**
 * What picking something from the memory search types: the same kind of pointer (kind and id only, never the
 * title or the text), asking Claude to read it and bear it in mind before going on. It is not "retomar":
 * the item may be a person, a component or a decision of another conversation.
 */
export function mentionPrompt(entity: Pick<Entity, "id" | "kind" | "subtype">): string {
  const kind = plain(kindLabel(entity.kind, entity.subtype)).toLowerCase();
  const id = plain(entity.id).replace(/ /g, "");
  return `Ten presente esto de Elodyne: ${kind} ${id}. Léelo con entity_get antes de seguir.`;
}

export const READ_TYPED_NOTE = "Escrito en la terminal. Pulsa Enter para que Claude lo lea.";

export const ANALYZE_TYPED_NOTE = "Escrito en la terminal. Pulsa Enter para que Claude analice la fuente.";

/** What the person is told once the pointer is typed, and when it could not be. */
export const RETAKE_TYPED_NOTE = "Escrito en la terminal. Pulsa Enter para que Claude lo retome.";
export const RETAKE_NOT_CONNECTED_NOTE = "La terminal no está conectada: reconéctala y vuelve a intentarlo.";
