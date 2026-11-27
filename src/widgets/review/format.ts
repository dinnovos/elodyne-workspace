// Small texts of the review widget.

import { dayLabel, localDay } from "../history/format";

const relative = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

/** "hace 12 minutos", "ayer", or the date once it is old enough that "hace" stops helping. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "ahora mismo";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 14) return relative.format(-days, "day");
  return dayLabel(localDay(iso));
}
