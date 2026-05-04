import { useState, useRef } from "react";
import "./OnboardingWizard.css";
import { createUser, updateUser } from "../lib/api/users";
import { apiPost } from "../lib/api/client";
import { useDesktopStore } from "../canvas/layout/store";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface KnowledgeNode {
  id: string;
  title: string;
}

interface Project {
  id: string;
}

interface Props {
  onComplete: () => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PRESET_AREAS = [
  { label: "Proyectos",       icon: "🗂️",  locked: true  },
  { label: "Familia",         icon: "👨‍👩‍👧",  locked: false },
  { label: "Estudios",        icon: "📚",  locked: false },
  { label: "Trabajo",         icon: "💼",  locked: false },
  { label: "Salud",           icon: "🏃",  locked: false },
  { label: "Hobbies",         icon: "🎨",  locked: false },
  { label: "Finanzas",        icon: "💰",  locked: false },
];

const EXAMPLE_TASKS: { title: string; priority: string }[] = [
  { title: "Definir objetivos y métricas de éxito", priority: "high"   },
  { title: "Crear plan de acción inicial",           priority: "medium" },
  { title: "Programar primera revisión de avance",   priority: "low"    },
];

const PROJECT_COLORS = [
  "#6366f1", "#007acc", "#10b981", "#f59e0b",
  "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6",
];

const TOTAL_STEPS = 4;

// ---------------------------------------------------------------------------
// OnboardingWizard
// ---------------------------------------------------------------------------

export function OnboardingWizard({ onComplete }: Props) {
  const { addWidget } = useDesktopStore();

  // ── Step 1 state ──
  const [name, setName] = useState("");

  // ── Step 2 state ──
  const [selectedAreas, setSelectedAreas] = useState<string[]>(["Proyectos"]);
  const [customAreaInput, setCustomAreaInput] = useState("");
  const [customAreas, setCustomAreas] = useState<{ label: string; icon: string }[]>([]);

  // ── Step 3 state ──
  const [projectName,  setProjectName]  = useState("");
  const [projectColor, setProjectColor] = useState(PROJECT_COLORS[0]);

  // ── Navigation ──
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // ── Step 4: Claude Code integration consent ──
  const [claudeConsent, setClaudeConsent] = useState(true);

  // ── Guard against double-click on finish ──
  const finishCalled  = useRef(false);

  // ── Created node IDs carried across steps ──
  const rootNodeId      = useRef<string | null>(null);
  const createdAreas    = useRef<{ label: string; id: string }[]>([]);
  const createdProjectId = useRef<string | null>(null);

  const progress = (step / TOTAL_STEPS) * 100;

  // ---------------------------------------------------------------------------
  // Step handlers
  // ---------------------------------------------------------------------------

  async function handleStep1() {
    if (!name.trim()) return;
    setLoading(true);
    setError("");
    try {
      // Create user record
      await createUser({ name: name.trim() });

      // Create root person node
      const node = await apiPost<KnowledgeNode>("/api/v1/knowledge/nodes", {
        title:      name.trim(),
        content:    "Nodo raíz de mi segundo cerebro.",
        node_type:  "person",
        tags:       ["persona", "raíz"],
        user_id:    "local-user",
      });
      rootNodeId.current = node.id;

      // Link root_node_id on user
      await updateUser({ root_node_id: node.id });

      setStep(2);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Error al crear el usuario");
    } finally {
      setLoading(false);
    }
  }

  async function handleStep2() {
    if (!rootNodeId.current) return;
    setLoading(true);
    setError("");
    const createdNodeIds: string[] = [];
    try {
      // Structural MOC nodes always created — parent_id links them to root
      const structuralNodes = [
        { title: "Conocimiento", content: "Todo lo que aprendo y descubro.", node_type: "moc", tags: ["estructura"] },
        { title: "Personas",     content: "Contactos, colaboradores y relaciones.", node_type: "moc", tags: ["estructura"] },
        { title: "Inbox",        content: "Nodos sin clasificar. Revisa y mueve al lugar correcto.", node_type: "concept", tags: ["__inbox__"] },
      ];

      for (const s of structuralNodes) {
        const n = await apiPost<KnowledgeNode>("/api/v1/knowledge/nodes", {
          ...s, user_id: "local-user", parent_id: rootNodeId.current,
        });
        createdNodeIds.push(n.id);
      }

      // User-selected area nodes
      const allAreas = [
        ...PRESET_AREAS.filter(a => selectedAreas.includes(a.label)),
        ...customAreas.filter(a => selectedAreas.includes(a.label)),
      ];

      const created: { label: string; id: string }[] = [];

      for (const area of allAreas) {
        const node = await apiPost<KnowledgeNode>("/api/v1/knowledge/nodes", {
          title:     area.label,
          content:   `Área de vida: ${area.label}`,
          node_type: "moc",
          tags:      ["área-de-vida"],
          user_id:   "local-user",
          parent_id: rootNodeId.current,
        });
        createdNodeIds.push(node.id);
        created.push({ label: area.label, id: node.id });
      }

      createdAreas.current = created;
      setStep(3);
    } catch (e: unknown) {
      // Cleanup orphaned nodes created before the failure
      for (const nid of createdNodeIds) {
        try { await apiPost(`/api/v1/knowledge/nodes/${nid}/archive`, {}); } catch { /* best-effort */ }
      }
      setError(e instanceof Error ? e.message : "Error al crear las áreas");
    } finally {
      setLoading(false);
    }
  }

  async function handleStep3() {
    if (!projectName.trim()) return;
    setLoading(true);
    setError("");
    try {
      // Create project entity
      const project = await apiPost<Project>("/api/v1/projects", {
        name:  projectName.trim(),
        color: projectColor,
      });
      createdProjectId.current = project.id;

      // Create example tasks for this project.
      // POST /api/v1/projects already created the knowledge_node for the project
      // server-side (create_project_graph_node) and linked it to the "Proyectos"
      // hub — no need to create it again here.
      for (const task of EXAMPLE_TASKS) {
        await apiPost("/api/v1/tasks", {
          title:       task.title,
          priority:    task.priority,
          task_status: "todo",
          project_id:  project.id,
        });
      }

      setStep(4);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Error al crear el proyecto");
    } finally {
      setLoading(false);
    }
  }

  async function handleFinish(connectClaude: boolean) {
    if (finishCalled.current) return;
    finishCalled.current = true;
    setLoading(true);
    try {
      if (connectClaude) {
        try {
          await apiPost("/api/v1/claude/connect", {});
        } catch (e) {
          // Non-fatal: MCP setup failure doesn't block onboarding completion
          console.warn("[onboarding] Claude connect failed:", e);
        }
      }
      // Mark onboarding complete only after all setup steps succeed
      await updateUser({ onboarding_completed: true });
      addWidget("knowledge", [60, 60], [860, 580]);
      addWidget("kanban",    [960, 60], [700, 580],
        createdProjectId.current ? { initialProjectId: createdProjectId.current } : {},
      );
    } catch (e) {
      finishCalled.current = false; // allow retry if updateUser fails
      setError(e instanceof Error ? e.message : "Error al finalizar el setup");
    } finally {
      setLoading(false);
      if (finishCalled.current) onComplete();
    }
  }

  // ---------------------------------------------------------------------------
  // Area chip helpers
  // ---------------------------------------------------------------------------

  function toggleArea(label: string, locked: boolean) {
    if (locked) return;
    setSelectedAreas(prev =>
      prev.includes(label) ? prev.filter(a => a !== label) : [...prev, label]
    );
  }

  function addCustomArea() {
    const label = customAreaInput.trim();
    if (!label || selectedAreas.includes(label)) return;
    setCustomAreas(prev => [...prev, { label, icon: "✨" }]);
    setSelectedAreas(prev => [...prev, label]);
    setCustomAreaInput("");
  }

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------

  const canContinueStep1 = name.trim().length >= 2;
  const canContinueStep2 = selectedAreas.length >= 1;
  const canContinueStep3 = projectName.trim().length >= 2;

  function renderStep() {
    switch (step) {
      case 1: return (
        <>
          <p className="onboarding-step-label">Paso 1 de 4</p>
          <h2 className="onboarding-title">¿Cómo te llamas?</h2>
          <p className="onboarding-subtitle">
            Tu nombre será el nodo raíz de tu segundo cerebro —&nbsp;el centro desde donde
            se conecta todo tu conocimiento.
          </p>
          <input
            className="onboarding-input"
            type="text"
            placeholder="Tu nombre o alias"
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => e.key === "Enter" && canContinueStep1 && handleStep1()}
            autoFocus
            maxLength={80}
          />
          <p className="onboarding-error">{error}</p>
          <div className="onboarding-footer">
            <div className="onboarding-footer-dots">
              {Array.from({ length: TOTAL_STEPS }, (_, i) => (
                <span key={i} className={`onboarding-dot${i + 1 === step ? " active" : ""}`} />
              ))}
            </div>
            <button
              className="onboarding-btn-primary"
              onClick={handleStep1}
              disabled={!canContinueStep1 || loading}
            >
              {loading ? <><span className="onboarding-spinner" />Creando...</> : "Continuar →"}
            </button>
          </div>
        </>
      );

      case 2: return (
        <>
          <p className="onboarding-step-label">Paso 2 de 4</p>
          <h2 className="onboarding-title">¿Qué áreas tiene tu vida?</h2>
          <p className="onboarding-subtitle">
            Cada área se convierte en un nodo de tu grafo. Puedes agregar más en cualquier
            momento desde el Knowledge Widget.
          </p>
          <div className="onboarding-areas">
            {PRESET_AREAS.map(area => (
              <button
                key={area.label}
                className={`onboarding-chip${selectedAreas.includes(area.label) ? " selected" : ""}${area.locked ? " locked" : ""}`}
                onClick={() => toggleArea(area.label, area.locked)}
              >
                <span className="onboarding-chip-icon">{area.icon}</span>
                {area.label}
              </button>
            ))}
            {customAreas.map(area => (
              <button
                key={area.label}
                className={`onboarding-chip${selectedAreas.includes(area.label) ? " selected" : ""}`}
                onClick={() => toggleArea(area.label, false)}
              >
                <span className="onboarding-chip-icon">{area.icon}</span>
                {area.label}
              </button>
            ))}
          </div>
          <div className="onboarding-add-area">
            <input
              type="text"
              placeholder="+ Agregar área personalizada"
              value={customAreaInput}
              onChange={e => setCustomAreaInput(e.target.value)}
              onKeyDown={e => e.key === "Enter" && addCustomArea()}
              maxLength={40}
            />
            <button onClick={addCustomArea}>Agregar</button>
          </div>
          <p className="onboarding-error">{error}</p>
          <div className="onboarding-footer">
            <div className="onboarding-footer-dots">
              {Array.from({ length: TOTAL_STEPS }, (_, i) => (
                <span key={i} className={`onboarding-dot${i + 1 === step ? " active" : ""}`} />
              ))}
            </div>
            <button
              className="onboarding-btn-primary"
              onClick={handleStep2}
              disabled={!canContinueStep2 || loading}
            >
              {loading ? <><span className="onboarding-spinner" />Creando nodos...</> : "Continuar →"}
            </button>
          </div>
        </>
      );

      case 3: return (
        <>
          <p className="onboarding-step-label">Paso 3 de 4</p>
          <h2 className="onboarding-title">Tu primer proyecto</h2>
          <p className="onboarding-subtitle">
            Los proyectos conectan tus tareas y notas. Podrás crear todos los que necesites
            desde el Kanban Widget.
          </p>
          <input
            className="onboarding-input"
            type="text"
            placeholder="Nombre del proyecto"
            value={projectName}
            onChange={e => setProjectName(e.target.value)}
            onKeyDown={e => e.key === "Enter" && canContinueStep3 && handleStep3()}
            autoFocus
            maxLength={80}
          />
          <div className="onboarding-colors">
            {PROJECT_COLORS.map(c => (
              <button
                key={c}
                className={`onboarding-color-dot${projectColor === c ? " selected" : ""}`}
                style={{ background: c }}
                onClick={() => setProjectColor(c)}
              />
            ))}
          </div>
          <p className="onboarding-error">{error}</p>
          <div className="onboarding-footer">
            <div className="onboarding-footer-dots">
              {Array.from({ length: TOTAL_STEPS }, (_, i) => (
                <span key={i} className={`onboarding-dot${i + 1 === step ? " active" : ""}`} />
              ))}
            </div>
            <button
              className="onboarding-btn-primary"
              onClick={handleStep3}
              disabled={!canContinueStep3 || loading}
            >
              {loading ? <><span className="onboarding-spinner" />Creando...</> : "Continuar →"}
            </button>
          </div>
        </>
      );

      case 4: return (
        <>
          <div className="onboarding-celebration">
            <span className="onboarding-celebration-icon">🧠</span>
            <h2 className="onboarding-title">¡Tu segundo cerebro está listo!</h2>
            <p className="onboarding-subtitle">
              Todo lo que crees, aprendas y decidas quedará conectado aquí. Tú y tus agentes
              podrán navegar este grafo para entender el contexto completo de tu vida y trabajo.
            </p>
            <div className="onboarding-graph-preview">
              <div className="onboarding-node">
                <div className="onboarding-node-circle root">👤</div>
                <span className="onboarding-node-label">{name}</span>
              </div>
              {createdAreas.current.slice(0, 4).flatMap((area, i) => [
                <div key={`e${i}`} className="onboarding-edge" />,
                <div key={area.id} className="onboarding-node">
                  <div className="onboarding-node-circle" style={{ background: "rgba(99,102,241,0.15)", borderColor: "rgba(99,102,241,0.40)" }}>
                    {PRESET_AREAS.find(p => p.label === area.label)?.icon ?? "✨"}
                  </div>
                  <span className="onboarding-node-label">{area.label}</span>
                </div>,
              ])}
            </div>
          </div>

          <div className="onboarding-claude-section">
            <label className="onboarding-claude-toggle">
              <input
                type="checkbox"
                checked={claudeConsent}
                onChange={e => setClaudeConsent(e.target.checked)}
              />
              <span className="onboarding-claude-toggle-text">
                Configurar Claude Code automáticamente
              </span>
            </label>
            <ul className="onboarding-claude-items">
              <li>Registrar Elodyne como MCP global (disponible en todos los proyectos)</li>
              <li>Instalar el skill <code>/elodyne</code> en Claude Code</li>
            </ul>
            {!claudeConsent && (
              <p className="onboarding-claude-manual">
                Puedes conectarlo después desde la barra de título, o manualmente:<br />
                <code>claude mcp add --scope user --transport sse elodyne http://localhost:3335/api/v1/mcp/sse</code>
              </p>
            )}
          </div>

          <div className="onboarding-footer">
            <button
              className="onboarding-btn-ghost"
              onClick={() => void handleFinish(false)}
              disabled={loading}
            >
              Omitir
            </button>
            <button
              className="onboarding-btn-primary"
              onClick={() => void handleFinish(claudeConsent)}
              disabled={loading}
            >
              {loading
                ? <><span className="onboarding-spinner" />{claudeConsent ? "Conectando..." : "Abriendo..."}</>
                : claudeConsent ? "Autorizar y explorar →" : "Explorar mi grafo →"
              }
            </button>
          </div>
        </>
      );

      default: return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="onboarding-backdrop">
      <div className="onboarding-card">
        <div className="onboarding-progress">
          <div className="onboarding-progress-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="onboarding-body">
          {renderStep()}
        </div>
      </div>
    </div>
  );
}
