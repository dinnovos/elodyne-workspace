import type { WidgetDefinition } from "./types";

const definitions = new Map<string, WidgetDefinition>();

export const registry = {
  register(def: WidgetDefinition): void {
    definitions.set(def.type, def);
  },

  get(type: string): WidgetDefinition | undefined {
    return definitions.get(type);
  },

  list(): WidgetDefinition[] {
    return Array.from(definitions.values()).filter(d => !d.hidden);
  },
};
