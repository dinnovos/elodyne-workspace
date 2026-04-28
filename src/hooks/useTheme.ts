import { useEffect, useState } from "react";
import {
  getTheme, setTheme as _setTheme, subscribeTheme,
  THEMES, MINIMAL_THEMES, ANIMATED_THEMES,
} from "./themeStore";
import { setBackground } from "./useBackground";
import type { Theme, ThemeMeta } from "./themeStore";

export type { Theme, ThemeMeta };
export { THEMES, MINIMAL_THEMES, ANIMATED_THEMES };

// Sets the theme and auto-applies the paired background (or resets to "none").
function setTheme(theme: Theme): void {
  _setTheme(theme);
  const meta = THEMES.find(t => t.id === theme);
  setBackground(meta?.background ?? "none");
}

export function useTheme() {
  const [theme, setLocal] = useState<Theme>(getTheme);

  useEffect(() => subscribeTheme(setLocal), []);

  return { theme, setTheme };
}
