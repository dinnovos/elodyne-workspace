import { useEffect, useState } from "react";
import type { BackgroundId } from "../canvas/renderer/backgrounds";

const KEY = "elodyne:background";
const listeners = new Set<(id: BackgroundId) => void>();

export function getBackground(): BackgroundId {
  return (localStorage.getItem(KEY) as BackgroundId) ?? "none";
}

export function setBackground(id: BackgroundId): void {
  localStorage.setItem(KEY, id);
  listeners.forEach(fn => fn(id));
}

export function subscribeBackground(fn: (id: BackgroundId) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useBackground() {
  const [background, setLocal] = useState<BackgroundId>(getBackground);

  useEffect(() => subscribeBackground(setLocal), []);

  return { background, setBackground };
}
