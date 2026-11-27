// The title bar's counter: how many items wait for the user in the project on screen. Quiet when
// there are none. Pressing it opens the review widget (or brings the open one to the front).

import { useDesktopProjectId, useDesktopStore } from "../../canvas/layout/store";
import { useReviewCount } from "./useReviewCount";
import "../semantic-colors.css";
import "./ReviewBadge.css";

export function ReviewBadge() {
  const projectId = useDesktopProjectId();
  const open = useReviewCount(projectId);
  if (!projectId || open === 0) return null;

  const show = () => {
    const desktop = useDesktopStore.getState();
    // A singleton: it gives back the one that exists instead of making a second.
    const id = desktop.addWidget("review");
    desktop.setMinimized(id, false);
    desktop.bringToFront(id);
  };

  const label = open === 1 ? "1 por revisar" : `${open} por revisar`;
  return (
    <button type="button" className="rv-root rv-badge" onClick={show} title="Abrir la bandeja de revisión" aria-label={`${label}: abrir la bandeja`}>
      <span className="rv-badge-dot" aria-hidden="true" />
      {label}
    </button>
  );
}
