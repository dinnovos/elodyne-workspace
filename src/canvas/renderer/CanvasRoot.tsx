import { useEffect, useRef } from "react";
import { initViewport }          from "../engine/viewport";
import type { ViewportHandle }   from "../engine/viewport";
import { useDesktopStore }       from "../layout/store";
import { Background }            from "./Background";
import { WidgetHost }            from "./WidgetHost";
import { BackgroundWidgetHost }  from "./BackgroundWidgetHost";
import { Dock }                  from "../../components/Dock";
import { QuickBar }              from "../../components/QuickBar";
import { TitleBar }              from "../../components/TitleBar";
import { useBackground }         from "../../hooks/useBackground";
import { useCanvasSync }         from "../sync/useCanvasSync";
import { ToastContainer }        from "../../components/Toast";
import { SnapOverlay }           from "./SnapOverlay";
import { SnapAssistPanel }       from "./SnapAssistPanel";
import {
  JarvisBackground,
  AuroraBackground,
  NebulaBackground,
  OrbBackground,
  FireOrbBackground,
} from "./backgrounds";
import "./CanvasRoot.css";

const STARTUP_WINDOW_MS  = 3000;
const STARTUP_STAGGER_MS = 80;

export function CanvasRoot() {
  useCanvasSync();
  const stageRef    = useRef<HTMLDivElement>(null);
  const worldRef    = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<ViewportHandle | null>(null);
  const isStartup   = useRef(true);
  const widgets        = useDesktopStore(s => s.widgets);
  const viewport       = useDesktopStore(s => s.viewport);
  const updateViewport = useDesktopStore(s => s.updateViewport);
  const { background } = useBackground();

  useEffect(() => {
    const stage = stageRef.current;
    const world = worldRef.current;
    if (!stage || !world) return;
    return initViewport(stage, world, viewport, updateViewport, viewportRef);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const t = setTimeout(() => { isStartup.current = false; }, STARTUP_WINDOW_MS);
    return () => clearTimeout(t);
  }, []);

  return (
    <div ref={stageRef} className="ed-stage">
      <div className="ed-bg-layer" />
      {background === "aurora"  && <AuroraBackground />}
      {background === "jarvis"  && <JarvisBackground />}
      {background === "nebula"  && <NebulaBackground />}
      {background === "orb"     && <OrbBackground />}
      {background === "fire-orb" && <FireOrbBackground />}
      <TitleBar />
      <ToastContainer />
      <Background />
      <div ref={worldRef} className="ed-world" data-canvas-world>
        <SnapOverlay />
        <SnapAssistPanel />
        <BackgroundWidgetHost />
        {widgets.map((record, index) => (
          <WidgetHost
            key={record.id}
            record={record}
            startupDelay={isStartup.current ? index * STARTUP_STAGGER_MS : 0}
          />
        ))}
      </div>
      <QuickBar />
      <Dock />
    </div>
  );
}
