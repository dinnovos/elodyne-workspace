import "./Background.css";

/**
 * Canvas background layer.
 * Sits behind all widgets (z-index: 0).
 * Renders the dot grid today; Three.js animations go here in the future.
 */
export function Background() {
  return <div className="ed-background" aria-hidden />;
}
