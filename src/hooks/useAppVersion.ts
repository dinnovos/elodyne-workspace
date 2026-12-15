import { useEffect, useState } from "react";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The desktop app's own version (`0.2.0`); `null` in a browser, or until it is read. */
export function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!IS_TAURI) return;
    let active = true;
    import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then(value => { if (active) setVersion(value); })
      .catch((error: unknown) => console.warn("could not read the app version", error));
    return () => { active = false; };
  }, []);

  return version;
}
