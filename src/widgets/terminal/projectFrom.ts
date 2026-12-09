/** The project a terminal was opened for from the "Proyectos" widget, when it has one of its own. */
export function projectFrom(config: Record<string, unknown>): string | null {
  const id = config.projectId;
  return typeof id === "string" && id !== "" ? id : null;
}
