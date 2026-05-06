import { useDesktopStore } from "../layout/store";
import { computeSnapRect, WORLD_TOP } from "../engine/snap";
import "./SnapOverlay.css";

/**
 * Ghost preview that appears at the target snap zone while the user drags a
 * widget toward a screen edge. Reads the active snap zone from the store and
 * positions itself accordingly; renders nothing when no zone is active.
 */
export function SnapOverlay() {
  const snapZone = useDesktopStore(s => s.snapZone);

  if (!snapZone) return null;

  const { pos, size } = computeSnapRect(snapZone, window.innerWidth, window.innerHeight - WORLD_TOP);

  return (
    <div
      className="snap-overlay"
      style={{
        left:   pos[0],
        top:    pos[1],
        width:  size[0],
        height: size[1],
      }}
    />
  );
}
