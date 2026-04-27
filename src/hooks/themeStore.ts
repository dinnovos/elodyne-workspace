export type Theme = "dark" | "light" | "jarvis";

export interface ThemeMeta {
  id:    Theme;
  label: string;
  color: string;
  dark:  boolean;
}

export const THEMES: ThemeMeta[] = [
  { id: "dark",   label: "Dark",   color: "#007acc", dark: true },
  { id: "light",  label: "Light",  color: "#8B7355", dark: false },
  { id: "jarvis", label: "Jarvis", color: "#00c8e8", dark: true },
];

const KEY         = "elodyne:theme";
const ALL_CLASSES = THEMES.filter(t => t.id !== "dark").map(t => `theme-${t.id}`);
const listeners   = new Set<(theme: Theme) => void>();

export function getTheme(): Theme {
  const saved = localStorage.getItem(KEY) as Theme | null;
  if (saved && THEMES.some(t => t.id === saved)) return saved;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.remove(...ALL_CLASSES);
  if (theme !== "dark") document.documentElement.classList.add(`theme-${theme}`);
}

export function setTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  applyTheme(theme);
  listeners.forEach(fn => fn(theme));
}

export function subscribeTheme(fn: (theme: Theme) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
