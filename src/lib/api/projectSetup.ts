import { apiPost } from "./client";
import { showToast } from "../../hooks/toastStore";

interface SetupResult {
  written: string[];
  skipped: string[];
  errors:  string[];
}

/**
 * Installs Elodyne's Claude Code hook and context file in the project's folder. The server
 * tells us in English when it deliberately left a file alone because git tracks it; we
 * explain that to the user in Spanish.
 */
export async function setupProjectAgents(projectId: string): Promise<void> {
  const res = await apiPost<SetupResult>(`/api/v1/projects/${projectId}/setup`, {});
  if (res.errors.length > 0) throw new Error(res.errors.join("; "));
  if (res.skipped.some(note => note.includes("git tracks it"))) {
    showToast(
      "Este proyecto versiona .claude/settings.local.json en git, así que no lo modifiqué: " +
      "los hooks de Claude Code no se instalaron. Todo lo demás de Elodyne funciona igual.",
    );
  }
}
