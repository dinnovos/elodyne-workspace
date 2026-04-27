import { useEffect, type RefObject } from "react";

export function useClickOutside(
  refs: RefObject<HTMLElement | null> | RefObject<HTMLElement | null>[],
  handler: () => void,
  active = true,
): void {
  useEffect(() => {
    if (!active) return;
    const targets = Array.isArray(refs) ? refs : [refs];
    const onMouseDown = (e: MouseEvent) => {
      const inside = targets.some(r => r.current?.contains(e.target as Node));
      if (!inside) handler();
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [active, handler, refs]);
}
