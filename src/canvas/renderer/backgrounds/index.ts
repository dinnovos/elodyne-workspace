export { JarvisBackground }   from "./JarvisBackground";
export { AuroraBackground }   from "./AuroraBackground";
export { NebulaBackground }   from "./NebulaBackground";
export { OrbBackground }      from "./OrbBackground";
export { FireOrbBackground }  from "./FireOrbBackground";

export type BackgroundId = "none" | "aurora" | "jarvis" | "nebula" | "orb" | "fire-orb";

export interface BackgroundMeta {
  id:    BackgroundId;
  label: string;
  color: string;   // preview swatch color
}

export const BACKGROUNDS: BackgroundMeta[] = [
  { id: "none",     label: "Ninguno",  color: "transparent" },
  { id: "aurora",   label: "Aurora",   color: "conic-gradient(from 0deg, #7c5cfc, #00d68f, #f0508c, #7c5cfc)" },
  { id: "jarvis",   label: "Jarvis",   color: "#00c8e8" },
  { id: "nebula",   label: "Nebula",   color: "#b4a0ff" },
  { id: "orb",      label: "Orb",      color: "radial-gradient(circle, #0051bb, #00bbff)" },
  { id: "fire-orb", label: "Fire Orb", color: "radial-gradient(circle, #aa2200, #ff6600)" },
];
