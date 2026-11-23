import { apiPost } from "./client";
import { showToast } from "../../hooks/toastStore";

/**
 * Installs the Claude Code hooks in the project's folder (through the same server tool the
 * agents use). The server tells us in English when it deliberately left a file alone because
 * git tracks it; we explain that to the user in Spanish.
 */
export async function setupProjectAgents(projectId: string): Promise<void> {
  const res = await apiPost<{ content: { type: string; text: string }[]; isError: boolean }>(
    "/api/v1/mcp/call",
    { name: "project_setup_agents", arguments: { project_id: projectId } },
  );
  const text = res.content[0]?.text ?? "";
  if (res.isError) throw new Error(text || "setup failed");
  if (text.includes("git tracks it")) {
    showToast(
      "Este proyecto versiona .claude/settings.local.json en git, así que no lo modifiqué: " +
      "los hooks de Claude Code no se instalaron. Todo lo demás de Elodyne funciona igual.",
    );
  }
}
