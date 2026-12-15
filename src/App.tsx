import { useEffect, useRef, useState } from "react";
import { CanvasRoot } from "./canvas/renderer/CanvasRoot";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { Splash } from "./components/Splash";
import { OnboardingWizard } from "./components/OnboardingWizard";
import { useDesktopStore } from "./canvas/layout/store";
import { loadLayout, clearLayout } from "./canvas/layout/persistence";
import { registry } from "./canvas/registry/registry";
import { lookupUserWaiting } from "./lib/api/users";
import { ServerDown } from "./components/ServerDown";
import { useAppUpdate } from "./hooks/useAppUpdate";

import "./widgets/index";

async function revealWindow() {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().show();
  } catch {
    // browser dev mode or show() failed
  }
}

export default function App() {
  const { loadLayout: applyLayout } = useDesktopStore();
  const [ready, setReady] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [serverDown, setServerDown] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    Promise.all([
      loadLayout().catch(() => null),
      lookupUserWaiting(),
    ]).then(async ([layout, lookup]) => {
      // No answer from the server is NOT a fresh install: the wizard would create a second
      // project and person in a database that already has them once the server comes back.
      if (lookup.state === "unreachable") {
        setServerDown(lookup.reason);
        return;
      }
      const user = lookup.state === "found" ? lookup.user : null;
      const isFreshInstall = !user || !user.onboarding_completed;

      if (isFreshInstall) {
        // Wipe stale layout so onboarding starts with a clean canvas
        await clearLayout().catch(() => {});
      } else if (layout?.canvases) {
        const validatedCanvases = layout.canvases.map(c => ({
          ...c,
          widgets: c.widgets.filter(w => registry.get(w.type) !== undefined),
        }));
        applyLayout({ ...layout, canvases: validatedCanvases });
      } else if (layout?.widgets) {
        const validWidgets = layout.widgets.filter(w => registry.get(w.type) !== undefined);
        applyLayout({ ...layout, widgets: validWidgets });
      }

      if (isFreshInstall) setShowOnboarding(true);
    }).finally(() => setReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return;
    revealWindow();
  }, [ready]);

  // Only once the app is usable: not behind the splash, the onboarding or a dead server.
  useAppUpdate(ready && !showOnboarding && !serverDown);

  return (
    <>
      <Splash visible={!ready} />
      <CanvasRoot />
      <ConfirmDialog />
      {ready && serverDown && <ServerDown reason={serverDown} />}
      {ready && showOnboarding && (
        <OnboardingWizard onComplete={() => setShowOnboarding(false)} />
      )}
    </>
  );
}
