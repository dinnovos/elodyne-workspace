// How a relation reads, in Spanish, from either of its ends. Shared by the list and the graph.

import { own } from "./format";

export type Side = "left" | "right" | "chain";

/** How a relation reads from the centre, and on which side it goes. */
export const OUTGOING: Record<string, [Side, string]> = {
  came_from: ["left", "Salió de"],
  decided_by: ["left", "Decidió"],
  requested_by: ["left", "Lo pidió"],
  reported_by: ["left", "Lo reportó"],
  born_from: ["left", "Nació de"],
  answers: ["left", "Responde a"],
  depends_on: ["left", "Depende de"],
  part_of: ["left", "Es parte de"],
  used_in: ["right", "Se usó en"],
  took_part_in: ["right", "Participó en"],
  assigned_to: ["right", "Asignada a"],
  affects: ["right", "Afecta a"],
  related_to: ["right", "Relacionado con"],
  replaces: ["chain", "Reemplaza a"],
};
export const INCOMING: Record<string, [Side, string]> = {
  came_from: ["right", "Generó"],
  decided_by: ["right", "Decidió"],
  requested_by: ["right", "Pidió"],
  reported_by: ["right", "Reportó"],
  born_from: ["right", "Dio origen a"],
  answers: ["right", "Respondida por"],
  depends_on: ["right", "Lo necesitan"],
  part_of: ["right", "Contiene"],
  used_in: ["left", "Documento usado"],
  took_part_in: ["left", "Participaron"],
  assigned_to: ["right", "Tiene asignado"],
  affects: ["left", "Lo afectan"],
  related_to: ["right", "Relacionado con"],
  replaces: ["chain", "Reemplazada por"],
};

/** How a relation reads from the entity it is seen from ("Salió de", "Generó"...); the raw name if unknown. */
export function relationLabel(relation: string, direction: "outgoing" | "incoming"): string {
  return own(direction === "outgoing" ? OUTGOING : INCOMING, relation)?.[1] ?? relation;
}
