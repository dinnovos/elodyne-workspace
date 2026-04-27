import { useEffect, useState } from "react";
import { getTheme, setTheme, subscribeTheme, THEMES } from "./themeStore";
import type { Theme, ThemeMeta } from "./themeStore";

export type { Theme, ThemeMeta };
export { THEMES };

export function useTheme() {
  const [theme, setLocal] = useState<Theme>(getTheme);

  useEffect(() => subscribeTheme(setLocal), []);

  return { theme, setTheme };
}
