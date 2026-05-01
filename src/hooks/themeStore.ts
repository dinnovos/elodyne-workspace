import type { BackgroundId } from "../canvas/renderer/backgrounds";

export type Theme = "dark" | "light" | "neo" | "jarvis" | "orb" | "fire" | "blossom" | "sage" | "lavender" | "sky";

export interface ThemeMeta {
  id:          Theme;
  label:       string;
  color:       string;
  dark:        boolean;
  background?: BackgroundId;
}

export const THEMES: ThemeMeta[] = [
  { id: "dark",     label: "Dark",     color: "#252526", dark: true  },
  { id: "light",    label: "Light",    color: "#d6ccc2", dark: false },
  { id: "neo",      label: "Neo",      color: "#00c8e8", dark: true  },
  { id: "jarvis",   label: "Jarvis",   color: "#00d4f5", dark: true,  background: "jarvis"   },
  { id: "orb",      label: "Orb",      color: "#2288ff", dark: true,  background: "orb"      },
  { id: "fire",     label: "Fire",     color: "#ff5500", dark: true,  background: "fire-orb" },
  { id: "blossom",  label: "Blossom",  color: "#f4b8c8", dark: false },
  { id: "sage",     label: "Sage",     color: "#a8d5b5", dark: false },
  { id: "lavender", label: "Lavender", color: "#c5bce8", dark: false },
  { id: "sky",      label: "Sky",      color: "#aecde8", dark: false },
];

export const MINIMAL_THEMES  = THEMES.filter(t => !t.background);
export const ANIMATED_THEMES = THEMES.filter(t =>  t.background);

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
