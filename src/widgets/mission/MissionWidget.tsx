import { useEffect, useState } from "react";
import { useAgentPresence } from "../../canvas/sync/agentPresenceStore";
import type { AgentSlot, AgentActivity } from "../../canvas/sync/agentPresenceStore";
import { useKanban } from "../kanban/useKanban";
import type { KanbanProject, KanbanTask } from "../kanban/types";
import { ACTIVITY_LABELS } from "../../canvas/sync/activityLabels";
import "./MissionWidget.css";

const ACTIVE_WINDOW_MS = 8_000;

function isSlotVisible(slot: AgentSlot): boolean {
  const hasProgress = Object.keys(slot.progress).length > 0;
  const hasRecentActivity =
    slot.lastActivityAt !== null &&
    Date.now() - slot.lastActivityAt < ACTIVE_WINDOW_MS;
  return slot.isThinking || hasProgress || hasRecentActivity;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1_000));
  if (diffSec < 5)    return "ahora";
  if (diffSec < 60)   return `hace ${diffSec}s`;
  if (diffSec < 3600) return `hace ${Math.floor(diffSec / 60)}m`;
  return `hace ${Math.floor(diffSec / 3600)}h`;
}

// ---------------------------------------------------------------------------
// AgentRow
// ---------------------------------------------------------------------------

function AgentRow({ slot, task }: { slot: AgentSlot; task: KanbanTask | undefined }) {
  const progressList = Object.values(slot.progress);
  const mod = slot.isThinking ? "thinking" : progressList.length > 0 ? "progress" : "active";

  return (
    <div className="mc-agent-row">
      <div className="mc-agent-header">
        <span className={`mc-agent-dot mc-agent-dot--${mod}`} aria-hidden="true" />
        <span className="mc-agent-name">{slot.agentName}</span>
        {task && (
          <span className="mc-agent-task-ref" title={task.title}>→ {task.title}</span>
        )}
      </div>

      {slot.isThinking && slot.thinkingTask && (
        <div className="mc-agent-thinking">{slot.thinkingTask}</div>
      )}

      {progressList.map(prog => {
        const pct = Math.round((prog.current / prog.total) * 100);
        return (
          <div key={prog.operationId} className="mc-progress">
            <div className="mc-progress-top">
              <span className="mc-progress-label">{prog.label}</span>
              <span className="mc-progress-pct">{pct}%</span>
            </div>
            <div
              className="mc-progress-track"
              role="progressbar"
              aria-valuenow={prog.current}
              aria-valuemin={0}
              aria-valuemax={prog.total}
              aria-label={`${prog.label}: ${pct}%`}
            >
              <div
                className="mc-progress-fill"
                style={{ "--pct": `${pct}%` } as React.CSSProperties}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProjectCard
// ---------------------------------------------------------------------------

function ProjectCard({
  project,
  slots,
  tasks,
}: {
  project: KanbanProject | undefined;
  slots:   AgentSlot[];
  tasks:   KanbanTask[];
}) {
  const color = project?.color ?? "#6366f1";
  const name  = project?.name  ?? "Sin proyecto";

  const activeTaskIds = new Set(slots.map(s => s.taskId).filter(Boolean) as string[]);

  const doingTasks = tasks.filter(t =>
    project ? t.project_id === project.id && t.status === "doing" : !t.project_id && t.status === "doing"
  );

  return (
    <div
      className="mc-project-card"
      style={{ "--project-color": color } as React.CSSProperties}
    >
      <div className="mc-project-header">
        <span className="mc-project-dot" aria-hidden="true" />
        <span className="mc-project-name" title={name}>{name}</span>
        <span className="mc-project-agent-count">
          {slots.length} agente{slots.length !== 1 ? "s" : ""}
        </span>
      </div>

      <div className="mc-agents-list">
        {slots.map(slot => (
          <AgentRow
            key={slot.agentId}
            slot={slot}
            task={slot.taskId ? tasks.find(t => t.id === slot.taskId) : undefined}
          />
        ))}
      </div>

      {doingTasks.length > 0 && (
        <div className="mc-doing-tasks">
          {doingTasks.slice(0, 4).map(t => (
            <div
              key={t.id}
              className={`mc-doing-task ${activeTaskIds.has(t.id) ? "mc-doing-task--linked" : ""}`}
            >
              <span className="mc-doing-arrow" aria-hidden="true">▶</span>
              <span className="mc-doing-title" title={t.title}>{t.title}</span>
            </div>
          ))}
          {doingTasks.length > 4 && (
            <div className="mc-doing-more">+{doingTasks.length - 4} más en curso</div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// FeedStrip
// ---------------------------------------------------------------------------

function FeedStrip({ feed }: { feed: AgentActivity[] }) {
  const recent = feed.slice(0, 4);
  if (recent.length === 0) return null;

  return (
    <div className="mc-feed" aria-label="Actividad reciente">
      {recent.map(entry => (
        <div key={entry.id} className="mc-feed-item">
          <span className="mc-feed-agent">{entry.agentName}</span>
          <span className="mc-feed-action">
            {ACTIVITY_LABELS[entry.action] ?? entry.action}
          </span>
          {entry.detail && (
            <span className="mc-feed-detail" title={entry.detail}>
              — {entry.detail}
            </span>
          )}
          <span className="mc-feed-time">{formatRelativeTime(entry.timestamp)}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MissionWidget
// ---------------------------------------------------------------------------

export function MissionWidget() {
  const agentSlots = useAgentPresence(s => s.agentSlots);
  const feed       = useAgentPresence(s => s.feed);
  const { tasks, projects } = useKanban();

  // Re-render every 5s to keep relative timestamps fresh
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 5_000);
    return () => clearInterval(id);
  }, []);

  const visibleSlots = Object.values(agentSlots).filter(isSlotVisible);

  // Group slots by projectId (null = no project)
  const byProject = new Map<string | null, AgentSlot[]>();
  for (const slot of visibleSlots) {
    const pid = slot.projectId ?? null;
    if (!byProject.has(pid)) byProject.set(pid, []);
    byProject.get(pid)!.push(slot);
  }

  const totalAgents = visibleSlots.length;

  return (
    <div className="mc-panel">
      <div className="mc-header">
        <span className="mc-title">Mission Control</span>
        {totalAgents > 0 && (
          <span className="mc-badge">
            ● {totalAgents} agente{totalAgents !== 1 ? "s" : ""} activo{totalAgents !== 1 ? "s" : ""}
          </span>
        )}
      </div>

      {totalAgents === 0 ? (
        <div className="mc-empty">Sin actividad de agentes</div>
      ) : (
        <div className="mc-projects">
          {Array.from(byProject.entries()).map(([pid, slots]) => {
            const project = pid ? projects.find(p => p.id === pid) : undefined;
            return (
              <ProjectCard
                key={pid ?? "__none__"}
                project={project}
                slots={slots}
                tasks={tasks}
              />
            );
          })}
        </div>
      )}

      <FeedStrip feed={feed} />
    </div>
  );
}
