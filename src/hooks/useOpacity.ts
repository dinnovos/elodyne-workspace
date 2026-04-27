import { useEffect, useState } from "react";

const KEY = "elodyne:bg-opacity";

function readInitial(): number {
  const saved = localStorage.getItem(KEY);
  return saved !== null ? Math.max(0, Math.min(100, Number(saved))) : 100;
}

export function useOpacity() {
  const [opacity, setOpacityState] = useState<number>(readInitial);

  useEffect(() => {
    document.documentElement.style.setProperty("--bg-layer-opacity", String(opacity / 100));
    localStorage.setItem(KEY, String(opacity));
  }, [opacity]);

  return { opacity, setOpacity: setOpacityState };
}
