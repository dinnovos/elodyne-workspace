const DOMAIN_ICONS: Record<string, string> = {
  personal:      "◈",
  work:          "⬡",
  preferences:   "◇",
  relationships: "◉",
  health:        "◎",
  finance:       "◆",
  goals:         "▷",
};

export function domainIcon(domain: string): string {
  return DOMAIN_ICONS[domain.toLowerCase()] ?? "○";
}
